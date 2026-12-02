import {teamsMatch} from './adapters.mjs';

const object=value=>value&&typeof value==='object'&&!Array.isArray(value)?value:{};
const list=value=>Array.isArray(value)?value:[];
const first=(...values)=>values.find(value=>value!==undefined&&value!==null&&value!=='');
const text=value=>typeof value==='string'||typeof value==='number'?String(value).trim():'';
const canonical=value=>text(value).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]/g,'');
const name=value=>{
 const queue=[value],seen=new Set();
 // Provider payloads occasionally contain circular team/competitor references.
 // Resolve names breadth-first and cap traversal so malformed objects cannot
 // take down the entire ticket-triggered collection cycle.
 for(let index=0;index<queue.length&&index<64;index++){
  const current=queue[index];
  if(typeof current==='string'||typeof current==='number'){
   const found=text(current);if(found)return found;
   continue;
  }
  if(!current||typeof current!=='object'||seen.has(current))continue;
  seen.add(current);
  const v=object(current);
  for(const key of ['name','Name','Nm','displayName','display_name','shortName','short_name','Abr','abbr',
   'teamName','team_name','team','competitor','participant']){
   const child=v[key];
   if(typeof child==='string'||typeof child==='number'){
    const found=text(child);if(found)return found;
   }else if(child&&typeof child==='object'&&!seen.has(child))queue.push(child);
  }
 }
 return null;
};
const epoch=value=>{
 if(value==null||value==='')return null;
 if(typeof value==='number'||/^\d{10,13}$/.test(String(value))){
  const n=Number(value),ms=String(Math.trunc(n)).length<=10?n*1000:n;
  return Number.isFinite(ms)?new Date(ms).toISOString():null;
 }
 const parsed=Date.parse(String(value));
 return Number.isFinite(parsed)?new Date(parsed).toISOString():null;
};
const liveScorePacked=value=>{
 const raw=String(value??'').trim();
 const m=raw.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/);
 return m?epoch(m[1]+'-'+m[2]+'-'+m[3]+'T'+m[4]+':'+m[5]+':'+m[6]+'Z'):epoch(value);
};
const candidate=(raw,section={},provider)=>{
 const v=object(raw),s=object(section);
 const home=first(name(v.home),name(v.homeTeam),name(v.home_team),name(v.team1),name(v.Team1),
  name(v.T1?.[0]),name(v.T1),name(v.homeCompetitor),name(v.home_competitor));
 const away=first(name(v.away),name(v.awayTeam),name(v.away_team),name(v.team2),name(v.Team2),
  name(v.T2?.[0]),name(v.T2),name(v.awayCompetitor),name(v.away_competitor));
 const competitors=list(v.competitors??v.participants??v.teams);
 const side=item=>String(item?.homeAway??item?.home_away??item?.side??item?.position??'').toLowerCase();
 const homeComp=competitors.find(x=>['home','h','1'].includes(side(x)));
 const awayComp=competitors.find(x=>['away','a','2'].includes(side(x)));
 const homeName=home??name(homeComp),awayName=away??name(awayComp);
 const id=first(v.id,v.eventId,v.event_id,v.matchId,v.match_id,v.fixtureId,v.fixture_id,v.Eid,v.eid);
 if(id==null||!homeName||!awayName)return null;
 const leagueName=first(v.CompN,v.competitionName,v.competition_name,v.leagueName,v.league_name,
  name(v.competition),name(v.league),name(v.tournament),name(s.competition),s.CompN);
 const stageName=first(v.Snm,s.Snm,v.stageName,s.stageName);
 const countryCode=String(first(v.Ccd,s.Ccd,v.countryCode,v.country_code,'')).trim().toUpperCase();
 const countryByCode={ENG:'England',GBR:'United Kingdom',SCO:'Scotland',WAL:'Wales',NIR:'Northern Ireland',
  ITA:'Italy',ESP:'Spain',GER:'Germany',DEU:'Germany',FRA:'France',POR:'Portugal',PRT:'Portugal',
  NED:'Netherlands',NLD:'Netherlands',BEL:'Belgium',TUR:'Turkey',USA:'United States',MEX:'Mexico',
  ARG:'Argentina',BRA:'Brazil',ALB:'Albania',GRE:'Greece',GRC:'Greece'};
 const countryName=first(v.Cnm,s.Cnm,v.Csnm,s.Csnm,v.countryName,v.country_name,
  name(v.country),name(v.region),name(v.competition?.category),v.competition?.categoryName,
  v.Rnm,s.Rnm,v.Ctry,countryByCode[countryCode]);
 const europeanCup=/^(?:champions-league|europa-league|conference-league|uefa-champions-league|uefa-europa-league)$/i
  .test(String(first(v.Ccd,s.Ccd,'')).replace(/[^a-z-]/gi,''));
 const comp=first(leagueName,europeanCup?countryName:stageName,countryName);
 const country=europeanCup?null:countryName;
 let start=first(v.start,v.startAt,v.start_at,v.startTime,v.start_time,v.kickoff,v.kickoffTime,
  v.kickoff_time,v.startsAt,v.starts_at,v.date,v.utcTime,v.utc_time,v.Esdt,v.Esd,s.start,s.date);
 start=provider==='livescore'?liveScorePacked(start):epoch(start);
 return {id:String(id),home:String(homeName),away:String(awayName),start,
  competition:comp==null?null:String(comp),country:country==null?null:String(country),
  provider,raw:{...v,_section:s}};
};
function walk(value,visit,seen=new Set()){
 if(!value||typeof value!=='object'||seen.has(value))return;
 seen.add(value);
 if(Array.isArray(value)){for(const item of value)walk(item,visit,seen);return;}
 visit(value);
 for(const child of Object.values(value))if(child&&typeof child==='object')walk(child,visit,seen);
}
export function liveScoreFixtures(payload){
 const root=object(object(payload).data).data??object(payload).data??payload;
 const result=[];
 const sections=list(root?.Sctns??root?.sctns??root?.Stages??root?.stages);
 for(const section of sections){
  for(const event of list(section?.Events??section?.events)){
   const item=candidate(event,section,'livescore');if(item)result.push(item);
  }
 }
 if(!result.length)walk(root,v=>{
  if(v.Eid!=null&&(v.T1!=null||v.T2!=null)){const item=candidate(v,{},'livescore');if(item)result.push(item);}
 });
 return uniqueCandidates(result);
}
export function worldCupScoreboardFixtures(payload,league){
 const root=object(payload).data??payload,result=[];
 for(const event of list(root?.events??root?.Events)){
  const competition=list(event?.competitions??event?.competition)[0]??{};
  const competitors=list(competition?.competitors??event?.competitors);
  const item=candidate({...event,competitors,competition:competition.name??competition.shortName,
   country:competition?.area?.name??event?.country??event?.region}, {}, 'worldcup26');
  if(item){item.league=league;result.push(item);}
 }
 return uniqueCandidates(result);
}
export function worldCupLeagueIsAvailable(payload,league){
 const target=String(league??'').trim().toLowerCase();
 if(!target)return false;
 let found=false;
 walk(payload,value=>{
  for(const [key,entry] of Object.entries(value)){
   if(key.toLowerCase()===target&&object(entry).available===true)found=true;
  }
  const ids=[value.code,value.league,value.slug,value.key,value.id,value.abbreviation]
   .filter(item=>item!=null).map(item=>String(item).trim().toLowerCase());
  if(ids.includes(target)&&value.available===true)found=true;
 });
 return found;
}
export function worldCupMetaIsFresh(payload,now=Date.now(),maxAgeMs=5*60*1000){
 const stamps=[];
 walk(payload,value=>{
  for(const [key,raw] of Object.entries(value)){
   if(!/^(?:lastSyncedAt|last_synced_at|lastSyncAt|last_sync_at|syncedAt|synced_at|updatedAt|updated_at)$/i.test(key))continue;
   const parsed=typeof raw==='number'?raw:(/^\d{10,13}$/.test(String(raw??''))?Number(raw):Date.parse(String(raw??'')));
   const ms=typeof parsed==='number'?(String(Math.trunc(parsed)).length<=10?parsed*1000:parsed):NaN;
   if(Number.isFinite(ms))stamps.push(ms);
  }
 });
 if(!stamps.length)return false;
 const latest=Math.max(...stamps),age=now-latest;
 return age>=-30000&&age<=maxAgeMs;
}
export function cloudbetFixtures(payload){
 const root=object(payload).data??payload,result=[];
 walk(root,v=>{
  const item=candidate(v,{},'cloudbet');if(item)result.push(item);
 });
 return uniqueCandidates(result);
}
function uniqueCandidates(rows){
 const seen=new Set();
 return rows.filter(row=>{
  const key=String(row.id);if(seen.has(key))return false;seen.add(key);return true;
 });
}
const minuteParts=value=>{
 const raw=typeof value==='object'
  ?first(value.display,value.label,value.text,value.elapsed,value.minute,value.min,value.clock)
  :value;
 const m=String(raw??'').replace(/[\u200e\u200f\u202a-\u202e]/g,'').trim()
  .match(/^(\d{1,3})(?:\s*\+\s*(\d{1,2}))?(?:['’])?$/);
 if(!m)return {minute:null,addedMinute:0};
 return {minute:Number(m[1]),addedMinute:Number(m[2]??0)};
};
const phaseOf=value=>{
 const raw=String(value??'').trim().toLowerCase().replace(/[_-]+/g,' ');
 if(/penalt|shoot ?out|after pens|spot kicks/.test(raw))return 'penalties';
 if(/extra.*(?:first|1st|period 1)|(?:first|1st).*extra|et1/.test(raw))return 'extra_time_1';
 if(/extra.*(?:second|2nd|period 2)|(?:second|2nd).*extra|et2/.test(raw))return 'extra_time_2';
 if(/extra time|overtime|aet/.test(raw))return 'extra_time';
 if(/first half|1st half|period 1|half 1|\bh1\b/.test(raw))return 'first_half';
 if(/second half|2nd half|period 2|half 2|\bh2\b/.test(raw))return 'second_half';
 return null;
};
const explicitBoolean=(...values)=>{
 for(const value of values)if(typeof value==='boolean')return value;
 return null;
};
function eventArrays(payload){
 const rows=[],seen=new Set(),keys=new Set(['events','Events','event','incidents','Incidents','incident','plays','Plays','items','Items','timeline','Timeline','commentary','Commentary','matchEvents','match_events','Evs','E']);
 walk(payload,value=>{
  for(const [key,child] of Object.entries(value)){
   if(!keys.has(key)||!Array.isArray(child))continue;
   for(const event of child){
    if(!event||typeof event!=='object'||seen.has(event))continue;
    seen.add(event);rows.push(event);
   }
  }
 });
 return rows;
}
const labelOf=e=>String(first(e.type,e.eventType,e.event_type,e.incidentType,e.incident_type,
 e.kind,e.action,e.code,e.Typ,e.Tp,e.Evt,e.eventName,e.event_name,'')??'')
 .replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[_-]+/g,' ').toLowerCase().trim();
function kindOf(e){
 const label=labelOf(e),card=String(first(e.cardType,e.card_type,e.card,e.cardColor,e.card_color,'')??'').toLowerCase();
 if(/shoot ?out|penalty shootout|penalt(?:y|ies)\s*(?:miss|missed)/.test(label))return null;
 if(/own goal|goal|score(?:d| change)?|penalty goal|penalty kick|scoring play/.test(label))return 'goal';
 if(/corner/.test(label))return 'corner';
 if(/red card|second yellow|yellow card|booking|caution|sending off|dismissal/.test(label)||
  /yellow|red/.test(card))return 'card';
 return null;
}
function sideOf(e,fixture){
 const values=[e.side,e.teamSide,e.team_side,e.homeAway,e.home_away,e.TeamSide,e.Ts,typeof e.team==='string'?e.team:null,
  e.competitor?.side,e.team?.side];
 for(const value of values){
  const s=String(value??'').trim().toLowerCase();
  if(['home','h','1','team1','hometeam'].includes(s))return 'home';
  if(['away','a','2','team2','awayteam'].includes(s))return 'away';
 }
 const isHome=explicitBoolean(e.isHome,e.is_home,e.homeTeam,e.home_team,e.team?.isHome,e.competitor?.isHome);
 if(isHome===true)return 'home';if(isHome===false)return 'away';
 const teamId=first(e.teamId,e.team_id,e.team?.id,e.competitor?.id,e.participantId,e.participant_id);
 if(teamId!=null){
  const raw=object(fixture.raw);
  const homeId=first(raw.home?.id,raw.homeTeam?.id,raw.home_team?.id,raw.T1?.[0]?.ID,raw.team1?.id);
  const awayId=first(raw.away?.id,raw.awayTeam?.id,raw.away_team?.id,raw.T2?.[0]?.ID,raw.team2?.id);
  if(homeId!=null&&String(teamId)===String(homeId))return 'home';
  if(awayId!=null&&String(teamId)===String(awayId))return 'away';
 }
 const teamName=first(name(e.team),e.teamName,e.team_name,name(e.competitor),e.participantName,e.participant_name);
 if(teamName&&teamsMatch(teamName,fixture.home))return 'home';
 if(teamName&&teamsMatch(teamName,fixture.away))return 'away';
 return null;
}
function normalizedEvent(e,index,fixture){
 const kind=kindOf(e);if(!kind||e.cancelled===true||e.canceled===true||e.isDisallowed===true||e.disallowed===true)return null;
 const team=sideOf(e,fixture);if(!team)return null;
 const time=first(e.time,e.minute,e.min,e.clock,e.Elapsed,e.elapsed,e.Eps,e.eventTime,e.event_time);
 let parsed=minuteParts(time);
 if(parsed.minute==null&&e.time&&typeof e.time==='object')
  parsed=minuteParts(first(e.time.display,e.time.elapsed,e.time.minute,e.time.main));
 if(parsed.minute==null)return null;
 const explicitAdded=first(e.addedMinute,e.added_minute,e.addedTime,e.added_time,e.injuryTime,e.injury_time,
  e.time?.added,e.time?.extra,e.InjuryTime);
 const extra=Number(explicitAdded??parsed.addedMinute??0);
 const addedMinute=Number.isSafeInteger(extra)&&extra>=0&&extra<=30?extra:parsed.addedMinute;
 const minute=parsed.minute;
 if(!Number.isSafeInteger(minute)||minute<0||minute>130||minute+addedMinute>130)return null;
 const secondsRaw=first(e.seconds,e.timeSeconds,e.time_seconds,e.time?.seconds,e.time?.secs,e.second,e.Sec);
 const secondsNumber=secondsRaw==null?null:Number(secondsRaw);
 const seconds=Number.isFinite(secondsNumber)&&secondsNumber>=0?secondsNumber:null;
 const rawPhase=first(e.phase,e.period,e.periodName,e.period_name,e.half,e.stage,e.Eps,e.Epr,e.time?.period);
 let phase=phaseOf(rawPhase);
 if(!phase&&minute>120)phase='penalties';
 const label=labelOf(e),cardLabel=String(first(e.cardType,e.card_type,e.card,e.cardColor,e.card_color,'')??'').toLowerCase();
 const cardColor=kind==='card'?/red|second yellow/.test(label+' '+cardLabel)?'red':
  /yellow/.test(label+' '+cardLabel)?'yellow':null:null;
 const player=name(e.player??e.scorer??e.actor??e.participant??e.playerName??e.player_name);
 const playerId=first(e.playerId,e.player_id,e.player?.id,e.scorer?.id,e.actor?.id);
 const rawId=first(e.eventId,e.event_id,e.id,e.EventId,e.Eid);
 return {
  kind,team,minute,addedMinute,seconds,phase,
  playerName:player??null,playerId:playerId==null?null:String(playerId),
  cardColor,ownGoal:kind==='goal'?(explicitBoolean(e.ownGoal,e.own_goal,e.isOwnGoal,e.is_own_goal)??(/own goal/.test(label)?true:null)):null,
  penalty:kind==='goal'?(explicitBoolean(e.penalty,e.isPenalty,e.is_penalty,e.fromPenalty)??(/penalty/.test(label)?true:null)):null,
  providerEventId:rawId==null?String(fixture.provider)+':'+kind+':'+team+':'+minute+':'+addedMinute+':'+(seconds??index):String(rawId),
  sourceOrder:index,raw:e
 };
}
function statsPairs(payload){
 const results={};
 const aliases={
  corners:/corner/i,yellow:/yellow.?card|booking/i,red:/red.?card|sending.?off/i,
  cards:/total.?cards/i,fouls:/foul/i,shots:/total.?shots|shots$/i,
  shotsOnTarget:/shots?.?on.?target|shots?.?on.?goal/i,possession:/possession/i
 };
 const set=(key,home,away)=>{
  const h=home==null?null:Number(String(home).replace('%',''));
  const a=away==null?null:Number(String(away).replace('%',''));
  if(Number.isFinite(h)&&Number.isFinite(a)&&h>=0&&a>=0)
   results[key]={home:h,away:a};
 };
 walk(payload,v=>{
  const rows=v.statistics??v.stats??v.Statistics??v.Stats;
  if(Array.isArray(rows))for(const row of rows){
   const label=String(first(row.name,row.type,row.label,row.Name,row.Nm,row.Tp,''));
   for(const [key,re] of Object.entries(aliases))if(re.test(label)){
    set(key,first(row.home,row.homeValue,row.valueHome,row.h,row.T1,row.t1,Array.isArray(row.values)?row.values[0]:null),
     first(row.away,row.awayValue,row.valueAway,row.a,row.T2,row.t2,Array.isArray(row.values)?row.values[1]:null));
   }
  }
  const home=object(v.home),away=object(v.away);
  for(const [key] of Object.entries(aliases)){
   const h=first(home[key],home[key.toLowerCase()],home[key+'Value']);
   const a=first(away[key],away[key.toLowerCase()],away[key+'Value']);
   if(h!=null&&a!=null)set(key,h,a);
  }
 });
 return results;
}
function liveScoreIncidents(detail){
 const root=object(detail?.data??detail),incidents=object(root.Incs??root.incs??root.Event?.Incs??root.Event?.incs??root.event?.Incs??root.event?.incs??root.Match?.Incs);
 const rows=[];
 for(const [side,items] of Object.entries(incidents)){
  const team=side==='1'?'home':side==='2'?'away':null;
  if(!team||!Array.isArray(items))continue;
  for(const item of items){
   const code=String(item?.IT??item?.type??item?.Type??'').toUpperCase();
   const type=({
    G:'goal',GOAL:'goal',PG:'penalty goal',GOAL_PENALTY:'penalty goal',
    OG:'own goal',OWN_GOAL:'own goal',YC:'yellow card',YELLOW_CARD:'yellow card',
    RC:'red card',RED_CARD:'red card',Y2C:'second yellow red card',YELLOW_RED_CARD:'second yellow red card',
    PSG:'penalty shootout goal',PSM:'penalty shootout miss',PSGOL:'penalty shootout goal',
    PSMIS:'penalty shootout miss'
   })[code];
   if(!type)continue;
   rows.push({type,team,minute:item.Min??item.minute??item.Mn,
    addedMinute:item.AddedMin??item.addedMinute??item.InjuryTime??0,
    player:{name:item.Pn??item.playerName??null,id:item.Aid??item.playerId??null},
    eventId:item.Id??item.ID??item.EventId??(String(item.Sor??item.sort??[item.Min??item.minute??item.Mn,item.Aid??item.playerId??item.Pn??'']).replaceAll(',','-')+'-'+code),
    cardType:/yellow/.test(type)?'yellow':/red/.test(type)?'red':null,
    ownGoal:type==='own goal',penalty:type==='penalty goal',
    phase:/shootout/.test(type)?'penalties':item.Phase??item.phase??null,
    sort:item.Sor??item.sort??null,raw:item});
  }
 }
 return rows;
}
export function normalizeTriggeredIncidentPayload(provider,fixture,detail,statistics=null){
 const all=[...eventArrays(detail),...eventArrays(statistics),
  ...(provider==='livescore'?liveScoreIncidents(detail):[])];
 const seen=new Set(),events=[];
 for(const [index,event] of all.entries()){
  const normalized=normalizedEvent(event,index,fixture);if(!normalized)continue;
  const key=String(normalized.providerEventId)+'|'+normalized.kind;
  if(seen.has(key))continue;seen.add(key);events.push(normalized);
 }
 const stats=statsPairs({detail,statistics});
 const scoreObject=object(first(detail?.score,detail?.Score,detail?.result,detail?.Result,
  detail?.data?.score,detail?.Event,detail?.event));
 const scoreText=String(first(detail?.Score,detail?.scoreString,detail?.score_text,''));
 const scoreMatch=scoreText.match(/^(\d+)\s*[-:]\s*(\d+)$/);
 const scoreHome=first(detail?.Tr1,detail?.homeScore,detail?.home_score,scoreObject.home,scoreObject.homeScore,
  scoreMatch?.[1]);
 const scoreAway=first(detail?.Tr2,detail?.awayScore,detail?.away_score,scoreObject.away,scoreObject.awayScore,
  scoreMatch?.[2]);
 const phase=phaseOf(first(detail?.phase,detail?.period,detail?.Eps,detail?.status,detail?.event?.status));
 const completeKinds=[];
 // Yellow/red aggregates do not always equal total booking events (second-yellow
 // dismissals differ by provider). Only an explicit total-card counter certifies it.
 const cardTotals=stats.cards??null;
 for(const kind of ['goal','corner','card']){
  const totals=kind==='goal'
   ?{home:scoreHome==null?null:Number(scoreHome),away:scoreAway==null?null:Number(scoreAway)}
   :kind==='corner'?stats.corners:cardTotals;
  if(!totals||!Number.isSafeInteger(totals.home)||!Number.isSafeInteger(totals.away))continue;
  const matching=events.filter(event=>event.kind===kind&&event.phase!=='penalties');
  if(matching.length===totals.home+totals.away&&
    matching.filter(event=>event.team==='home').length===totals.home&&
    matching.filter(event=>event.team==='away').length===totals.away){
   if(kind!=='card'||matching.every(event=>['yellow','red'].includes(event.cardColor)))completeKinds.push(kind);
  }
 }
 const rawPayload={provider,fixture:{id:fixture.id,home:fixture.home,away:fixture.away,start:fixture.start,
   competition:fixture.competition,country:fixture.country},score:{home:scoreHome??null,away:scoreAway??null},
  phase:phase??null,statistics:stats,events:events.map(({raw,...event})=>event),
  detail,statisticsPayload:statistics};
 return {events,statistics:stats,score:{home:scoreHome??null,away:scoreAway??null},
  phase,completeKinds,payload:rawPayload};
}
export function incidentFixtureMatches(row,fixture){
 if(!row||!fixture||!fixture.id||!teamsMatch(row.home,fixture.home)||!teamsMatch(row.away,fixture.away))return false;
 const expected=Date.parse(row.start_at??row.startAt??''),actual=Date.parse(fixture.start??'');
 if(!Number.isFinite(expected)||!Number.isFinite(actual)||Math.abs(expected-actual)>30*60*1000)return false;
 const expectedCompetition=first(row.tournament_name,row.competition,row.league_name);
 const actualCompetition=first(fixture.competition,fixture.league,fixture.tournament);
 if(expectedCompetition&&actualCompetition&&canonical(expectedCompetition)!==canonical(actualCompetition))return false;
 const expectedCountry=first(row.category_name,row.country_name);
 const actualCountry=first(fixture.country,fixture.region);
 if(expectedCountry&&actualCountry&&canonical(expectedCountry)!==canonical(actualCountry))return false;
 return true;
}
