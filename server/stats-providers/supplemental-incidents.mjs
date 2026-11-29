/**
 * Source-labelled event archive for opened/watched fixtures. Never use these
 * partial secondary timelines as automatic settlement evidence.
 * Primary Zizobet goals/corners/cards/fouls remain in app_match_event_fact.
 * FotMob contributes separately sourced timed corners and cards. Goal rows are display-only.
 */
import {createHash} from 'node:crypto';
import {teamsMatch} from './adapters.mjs';

export const SUPPLEMENTAL_INCIDENT_SQL=String.raw`
create table if not exists app_supplemental_match_incident (
 match_id bigint not null,
 provider text not null,
 provider_fixture_id text not null,
 provider_event_id text not null,
 kind text not null check(kind in ('goal','corner','card','foul','shot')),
 team text check(team in ('home','away')),
 minute integer check(minute between 0 and 130),
 added_minute integer check(added_minute between 0 and 30),
 seconds numeric(12,3),
 source_order integer,
 player_id text,
 player_name text,
 card_color text,
 on_target boolean,
 raw jsonb not null,
 active boolean not null default true,
 observed_at timestamptz not null default now(),
 primary key(match_id,provider,provider_event_id,kind)
);
alter table app_supplemental_match_incident add column if not exists active boolean not null default true;
create index if not exists app_supplemental_match_incident_lookup
 on app_supplemental_match_incident(match_id,kind,minute,added_minute);
create table if not exists app_supplemental_match_snapshot (
 match_id bigint not null,
 provider text not null,
 provider_fixture_id text not null,
 payload_hash text not null,
 payload jsonb not null,
 observed_at timestamptz not null default now(),
 primary key(match_id,provider,payload_hash)
);
`;
const kinds=new Set(['goal','corner','card','foul','shot']);
const providers=new Set(['fotmob','aiscore','apifootball','sportapi','goalapi','bsd','worldcup26']);
const count=v=>v!==null&&v!==undefined&&v!==''&&Number.isSafeInteger(Number(v))&&Number(v)>=0?Number(v):null;
const nameOf=v=>typeof v==='string'&&v.trim()?v.trim().slice(0,200):null;
const minutes=value=>{
 const raw=value&&typeof value==='object'
  ?value.display??value.label??value.text??
   (value.elapsed!=null?String(value.elapsed)+(value.extra!=null&&Number(value.extra)>0?'+'+value.extra:''):
    value.minute??value.min)
  :value;
 const match=String(raw??'').replace(/[\u200e\u200f\u202a-\u202e]/g,'').trim()
  .match(/^(\d{1,3})(?:\s*\+\s*(\d{1,2}))?(?:['’])?$/);
 if(!match)return {minute:null,addedMinute:null};
 const minute=Number(match[1]),addedMinute=Number(match[2]??0);
 return minute<=130&&addedMinute<=30?{minute,addedMinute}:{minute:null,addedMinute:null};
};
const eventId=(provider,kind,source,raw)=>{
 const id=raw?.eventId??raw?.event_id??raw?.id??null;
 return id!=null&&String(id).trim()?String(id).slice(0,180):
  'hash:'+createHash('sha256').update(JSON.stringify({provider,kind,source,raw})).digest('hex');
};
const identity=raw=>({
 playerId:raw?.player?.id??raw?.playerId??raw?.player_id??null,
 playerName:nameOf(raw?.player?.name??raw?.playerName??raw?.player_name??
   raw?.playerName??raw?.fullName??raw?.nameStr??raw?.player_name)
});
export function fotMobIncidents(details){
 const eventRows=details?.content?.matchFacts?.events?.events;
 const shots=details?.content?.shotmap?.shots;
 const result=[];
 const knownTeams=details?.header?.teams??[];
 const homeTeam=details?.general?.homeTeam??knownTeams?.[0]??{};
 const awayTeam=details?.general?.awayTeam??knownTeams?.[1]??{};
 const homeId=homeTeam?.id??null,awayId=awayTeam?.id??null;
 const normalize=value=>String(value??'').normalize('NFD')
  .replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]/g,'');
 const matchesTeam=(name,team)=>[team?.name,team?.shortName].some(label=>
  label&&((normalize(name)&&normalize(name)===normalize(label))||teamsMatch(name,label)));
 const teamOf=e=>{
  if(e?.isHome===true||e?.isHomeTeam===true||e?.is_home===true||e?.team?.isHome===true)return 'home';
  if(e?.isHome===false||e?.isHomeTeam===false||e?.is_home===false||e?.team?.isHome===false)return 'away';
  const side=String(e?.side??e?.teamSide??e?.team_side??(typeof e?.team==='string'?e.team:'')).toLowerCase();
  if(['home','home team','h','1'].includes(side))return 'home';
  if(['away','away team','a','2'].includes(side))return 'away';
  const id=e?.teamId??e?.team_id??e?.team?.id;
  if(id!=null&&homeId!=null&&String(id)===String(homeId))return 'home';
  if(id!=null&&awayId!=null&&String(id)===String(awayId))return 'away';
  const name=e?.teamName??e?.team_name??e?.team?.name??e?.team;
  const normalized=normalize(name);
  if(normalized&&matchesTeam(name,homeTeam))return 'home';
  if(normalized&&matchesTeam(name,awayTeam))return 'away';
  return null;
 };
 if(Array.isArray(eventRows)){
  for(const [i,e] of eventRows.entries()){
   if(e?.cancelled===true||e?.canceled===true||e?.disabled===true||
      e?.isDisallowed===true||e?.isPenaltyShootoutEvent===true)continue;
   const label=String(e?.type??e?.eventType??e?.event_type??'').trim()
    .replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase()
    .replace(/[_-]+/g,' ').replace(/\s+/g,' ');
   // FotMob goal, corner and card rows are retained as a separate display archive.
   // They are advisory only. They never become financial evidence merely by being present.
   const kind=/^(?:goal|own goal|score change|scoring)$/.test(label)?'goal':
    /corner(?: kick)?|corner awarded/.test(label)?'corner':
    /card|booking|caution|sending off|dismissal/.test(label)?'card':null;
   if(!kind)continue;
   const clock=minutes(e.time??e.timeStr??e.minute??e.clock);
   const added=count(e.addedTime??e.added_time??e.minuteAdded??e.minAdded??e.time?.added??e.time?.extra);
   if(added!==null&&added>0&&clock.minute!==null)clock.addedMinute=added;
   const actor=identity(e);
   const cardText=[e.card,e.cardType,e.card_type,e.description,e.type].filter(Boolean).join(' ');
   result.push({kind,team:teamOf(e),...clock,...actor,
    providerEventId:eventId('fotmob',kind,i,e),
    ownGoal:kind==='goal'?(e.ownGoal===true||e.shotmapEvent?.isOwnGoal===true||/own goal/i.test(label)):null,
    cardColor:kind==='card'?/red/i.test(cardText)?'red':
     /yellow/i.test(cardText)?'yellow':null:null,
    onTarget:null,sourceOrder:i,raw:e});
  }
 }
 return result;
}

/**
 * Parse FotMob's separate LTC commentary stream. Corner events are commonly
 * represented as commentary rows such as:
 * { id, type: "corner", time: { secs, label }, text: "Corner, Arsenal. Conceded by ..." }
 * The event team is taken from explicit side/team fields or the team named
 * immediately after "Corner,". The conceded-by player is never mistaken for
 * the team that won the corner.
 */
export function fotMobLivetickerIncidents(payload,details){
 const eventRows=payload?.events;
 if(!Array.isArray(eventRows)||payload?.hasUrl===false)return [];
 const knownTeams=details?.header?.teams??[];
 const homeTeam=details?.general?.homeTeam??knownTeams?.[0]??{};
 const awayTeam=details?.general?.awayTeam??knownTeams?.[1]??{};
 const normalize=value=>String(value??'').normalize('NFD')
  .replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]/g,'');
 const labelsFor=team=>[team?.name,team?.shortName]
  .map(normalize).filter(label=>label.length>=3);
 const homeLabels=labelsFor(homeTeam),awayLabels=labelsFor(awayTeam);
 const sideOfText=text=>{
  const compact=normalize(text);
  for(const [labels,side] of [[homeLabels,'home'],[awayLabels,'away']]){
   for(const label of labels){
    const at=compact.indexOf(label);
    if(at<0)continue;
    const tail=compact.slice(at+label.length,at+label.length+80);
    if(compact.startsWith('corner'+label)||compact.startsWith('cornerto'+label)||
       compact.startsWith('cornerawardedto'+label))
     return side;
    if(/^(?:win|wins|won|earn|earns|earned|get|gets|have|has|areawarded|wereawarded|force|forces|draw|draws)/.test(tail)&&tail.includes('corner'))
     return side;
    if(/^(?:another|a|the)?corner/.test(tail)||tail.startsWith('anothercorner'))
     return side;
    if(/^(?:touch|deflection|deflects|turns|puts|heads|clears|blocks)/.test(tail)&&
       tail.includes('behind')&&tail.includes('corner'))
     return side==='home'?'away':'home';
    if(tail.startsWith('concededby')&&tail.includes('corner'))
     return side==='home'?'away':'home';
   }
  }
  if(/hosts?(?:have|has|win|wins|earn|earned|get|another)[a-z0-9]*corner/.test(compact))
   return 'home';
  if(/visitors?(?:have|has|win|wins|earn|earned|get|another)[a-z0-9]*corner/.test(compact))
   return 'away';
  if(/visitors?[a-z0-9]{0,24}(?:dealwith|defend|clear|headclear|punchout)[a-z0-9]{0,36}corner/.test(compact))
   return 'home';
  if(/hosts?[a-z0-9]{0,24}(?:dealwith|defend|clear|headclear|punchout)[a-z0-9]{0,36}corner/.test(compact))
   return 'away';
  if(/corners?(?:for|to)([a-z0-9]+)/.test(compact)){
   const match=compact.match(/corners?(?:for|to)([a-z0-9]+)/);
   if(match&&homeLabels.includes(match[1]))return 'home';
   if(match&&awayLabels.includes(match[1]))return 'away';
  }
  return null;
 };
 const seenIds=new Set(),result=[];
 for(const [index,event] of eventRows.entries()){
  if(!event||typeof event!=='object'||event.cancelled===true||event.canceled===true||
     event.disabled===true||event.isDisallowed===true||event.isPenaltyShootoutEvent===true)continue;
  const labels=[event.eventType,event.event_type,event.type]
   .filter(value=>value!=null).map(value=>String(value).trim()
    .replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase()
    .replace(/[_-]+/g,' ').replace(/\s+/g,' '));
  const label=labels.find(value=>/^(?:corner(?: kick)?(?: awarded| won| taken)?)$/.test(value))||
   labels.find(value=>['comment','highlight'].includes(value))||labels[0]||'';
  const description=String(event.text??event.comment??event.description??event.message??'')
   .replace(/[\u200e\u200f\u202a-\u202e]/g,'').replace(/\s+/g,' ').trim();
  const explicitCorner=/^(?:corner(?: kick)?(?: awarded| won| taken)?)$/.test(label);
  const commentaryCorner=['comment','highlight'].includes(label)&&/\bcorner(?:s)?\b/i.test(description);
  if(!explicitCorner&&!commentaryCorner)continue;
  const structuredSide=()=>{
   if(event.isHome===true||event.isHomeTeam===true||event.is_home===true||
      event.team?.isHome===true)return 'home';
   if(event.isHome===false||event.isHomeTeam===false||event.is_home===false||
      event.team?.isHome===false)return 'away';
   const teamId=event.teamId??event.team_id??event.team?.id;
   if(teamId!=null&&homeTeam?.id!=null&&String(teamId)===String(homeTeam.id))return 'home';
   if(teamId!=null&&awayTeam?.id!=null&&String(teamId)===String(awayTeam.id))return 'away';
   const candidates=[event.side,event.teamSide,event.team_side,event.teamEvent,
    event.teamName,event.team_name,event.team?.name,
    typeof event.team==='string'?event.team:null].filter(value=>value!=null);
   for(const value of candidates){
    const side=String(value).trim().toLowerCase();
    if(['home','home team','h','1'].includes(side))return 'home';
    if(['away','away team','a','2'].includes(side))return 'away';
    if(labelsFor(homeTeam).includes(normalize(value)))return 'home';
    if(labelsFor(awayTeam).includes(normalize(value)))return 'away';
   }
   return null;
  };
  const team=sideOfText(description)??structuredSide();
  if(!team)continue;
  const rawMain=event.time?.main??event.time?.display??event.time?.label??event.time;
  const parsedMain=minutes(rawMain);
  const elapsed=count(event.elapsed);
  const rawAdded=event.time?.added??event.addedTime??event.added_time;
  const timeAdded=count(String(rawAdded??'').replace(/^\s*\+/,'')); 
  const elapsedPlus=count(event.elapsedPlus);
  const declaredAdded=timeAdded!==null&&timeAdded>0?timeAdded:
   (parsedMain.addedMinute>0?parsedMain.addedMinute:
    (elapsedPlus!==null&&elapsedPlus>0?elapsedPlus:0));
  // FotMob's elapsed clock is often already the absolute minute (47 for 45+2).
  // Keep the displayed base minute and stoppage offset separate; never add +2
  // to an already-advanced elapsed minute.
  let minute,addedMinute;
  if(declaredAdded>0){
   if(parsedMain.minute!==null){
    minute=parsedMain.minute;
    addedMinute=declaredAdded;
   }else if(elapsed!==null&&elapsed>=declaredAdded){
    minute=elapsed-declaredAdded;
    addedMinute=declaredAdded;
   }else{
    minute=elapsed;
    addedMinute=declaredAdded;
   }
  }else if(elapsed!==null){
   minute=elapsed;
   addedMinute=0;
  }else{
   minute=parsedMain.minute;
   addedMinute=parsedMain.addedMinute??0;
  }
  if(minute==null||minute<0||minute>130||Number(addedMinute??0)>30)continue;
  const absoluteMinute=minute+Number(addedMinute??0);
  if(absoluteMinute>130)continue;
  const secondsRaw=event.time?.secs??event.seconds??event.timeSeconds??event.elapsedSeconds;
  const seconds=secondsRaw==null?null:Number(secondsRaw);
  const secondsValue=Number.isFinite(seconds)&&seconds>=absoluteMinute*60&&
   seconds<(absoluteMinute+1)*60?seconds:null;
  const id=event.eventId??event.event_id??event.optaEventId??
   event.messageId??event.id??event.reactKey;
  const baseId=id!=null&&String(id).trim()?
   'ltc:'+String(id).trim().slice(0,160):
   'ltc:'+eventId('fotmob-ltc','corner',index,event);
  // One commentary/event row represents at most one corner. A sentence may
  // mention "corner" several times while describing the same phase of play;
  // counting words here used to manufacture extra corners at one timestamp.
  if(seenIds.has(baseId))continue;
  seenIds.add(baseId);
  result.push({
   id:baseId,type:'corner',kind:'corner',team,minute,
   injury:Number(addedMinute??0),addedMinute:Number(addedMinute??0),
   seconds:secondsValue,playerId:null,playerName:null,providerEventId:baseId,
   cardColor:null,onTarget:null,sourceOrder:index,raw:event
  });
 }
 return result;
}
/** Normalize an independently fixture-matched backup. No invented minutes,
 * actor IDs, foul incidents, or shot-on-target indicators from totals.
 */
/** Only explicitly timed FOUL/SHOT native incidents. Never manufacture an
 * event minute or player name from aggregate team statistics.
 */
export function rawProviderIncidents(provider,raw=[]){
 if(!Array.isArray(raw))return [];
 const source=String(provider).toLowerCase();
 return raw.flatMap((e,i)=>{
  const label=String(e?.kind_name??e?.event_type??e?.type??e?.kind??'')
   .trim().toLowerCase().replace(/[_-]+/g,' ');
  const kind=/^(?:foul|foul committed)$/.test(label)?'foul':
    /^(?:shot|shot on target|shot on goal|shot off target|attempt saved)$/.test(label)?'shot':null;
  if(!kind||e?.cancelled===true||e?.disabled===true)return [];
  const team=e?.side==='home'||e?.side==='away'?e.side:
   e?.team_side==='home'||e?.team_side==='away'?e.team_side:
   e?.is_home===true||e?.isHome===true?'home':
   e?.is_home===false||e?.isHome===false?'away':null;
  const clock=minutes(e.minute??e.time?.elapsed??e.time??e.min);
  const injury=count(e.injury_time??e.added_time??e.minAdded??e.time?.extra);
  const onTarget=kind==='shot'?typeof e.isOnTarget==='boolean'?e.isOnTarget:
   typeof e.on_target==='boolean'?e.on_target:/on (?:target|goal)|attempt saved/.test(label)?true:
   /off target/.test(label)?false:null:null;
  return [{kind,team,minute:clock.minute,
   addedMinute:injury!==null&&injury<=30?injury:clock.addedMinute,
   ...identity(e),providerEventId:eventId(source,kind,i,e),
   sourceOrder:Number.isSafeInteger(Number(e.seq))?Number(e.seq):i,
   cardColor:null,onTarget,raw:e}];
 });
}
export function backupIncidents(evidence={}){
 const rows=[...(evidence.events??[]),...(evidence.cornerEvents??[]),
  ...(evidence.cardEvents??[]),...(evidence.foulEvents??[]),
  ...(evidence.shotEvents??[]),...(evidence.otherIncidents??[])];
 return rows.flatMap((e,i)=>{
  const type=String(e?.type??e?.kind??'').toLowerCase();
  const kind=type==='goal'?'goal':type==='corner'?'corner':
   type==='card'?'card':type==='foul'?'foul':
   type==='shot'||type==='shot_on_target'?'shot':null;
  if(!kind||e?.disabled===true||e?.cancelled===true||
     e?.shootout===true||e?.team!=='home'&&e?.team!=='away')return [];
  const minute=count(e.minute),injury=count(e.addedMinute??e.injury??0);
  return [{
   kind,team:e.team,minute:minute!==null&&minute<=130?minute:null,
   addedMinute:injury!==null&&injury<=30?injury:null,
   ownGoal:kind==='goal'?(e.own===true||e.ownGoal===true):null,
   playerId:e.playerId??e.player_id??null,
   playerName:nameOf(e.player??e.playerName),
   providerEventId:eventId('backup',kind,i,e),cardColor:e.cardColor??null,
   onTarget:typeof e.onTarget==='boolean'?e.onTarget:null,
   seconds:e.seconds!=null&&Number.isFinite(Number(e.seconds))?Number(e.seconds):null,
   sourceOrder:Number.isSafeInteger(Number(e.sourceOrder))?Number(e.sourceOrder):i,raw:e
  }];
 });
}
export async function storeSupplementalIncidents(matchId,provider,fixtureId,rows,{execute,payload=null,completeKinds=[]}={}){
 const id=Number(matchId),source=String(provider).toLowerCase();
 if(!Number.isSafeInteger(id)||id<=0||!providers.has(source)||
  fixtureId==null||!String(fixtureId).trim()||typeof execute!=='function'||!Array.isArray(rows))
  return {stored:0,reason:'SOURCE_FIXTURE_UNVERIFIED'};
 const normalized=rows.filter(row=>kinds.has(row?.kind)&&
  row.providerEventId!=null&&String(row.providerEventId).trim()!==''&&
  (row.team==null||['home','away'].includes(row.team))&&
  (row.minute==null||Number.isSafeInteger(row.minute)&&row.minute>=0&&row.minute<=130)&&
  (row.addedMinute==null||Number.isSafeInteger(row.addedMinute)&&row.addedMinute>=0&&row.addedMinute<=30))
  .slice(0,1500).map(row=>({
   provider_event_id:String(row.providerEventId).slice(0,180),
   kind:row.kind,team:row.team??null,minute:row.minute??null,
   added_minute:row.addedMinute??null,seconds:row.seconds??null,
   source_order:row.sourceOrder??null,
   player_id:row.playerId==null?null:String(row.playerId).slice(0,200),
   player_name:nameOf(row.playerName),
   card_color:row.cardColor??null,on_target:row.onTarget??null,
   raw:row.raw??{}
  }));
 // PostgreSQL cannot update the same ON CONFLICT key twice in one INSERT.
 // Providers occasionally repeat an incident in a single timeline response;
 // collapse those copies before sending the batch while keeping the richest
 // available representation of that provider event.
 const identityFields=['team','minute','added_minute','seconds','source_order',
  'player_id','player_name','card_color','on_target'];
 const completeness=row=>identityFields.filter(field=>row[field]!=null).length;
 const uniqueByIdentity=new Map();
 for(const row of normalized){
  const key=JSON.stringify([row.provider_event_id,row.kind]);
  const previous=uniqueByIdentity.get(key);
  if(!previous){uniqueByIdentity.set(key,row);continue;}
  const preferred=completeness(row)>=completeness(previous)?row:previous;
  const fallback=preferred===row?previous:row;
  const merged={...fallback,...preferred};
  for(const field of identityFields)merged[field]=preferred[field]??fallback[field]??null;
  merged.raw=preferred.raw??fallback.raw??{};
  uniqueByIdentity.set(key,merged);
 }
 const valid=[...uniqueByIdentity.values()];
 // Retire old source rows only when the provider's event list independently
 // reconciles with the explicit team counters. Partial corner lists are kept
 // as advisory rows and never treated as zero or as settlement proof.
 const certifiedKinds=[...new Set(completeKinds)].filter(kind=>kinds.has(kind));
 if(certifiedKinds.length){
  const ids=valid.filter(row=>certifiedKinds.includes(row.kind)).map(row=>row.provider_event_id);
  // Preserve corrections for audit, but do not keep withdrawn source events active.
  await execute("update app_supplemental_match_incident set active=false,observed_at=now() "+
   "where match_id=$1 and provider=$2 and provider_fixture_id=$3 and kind=any($4::text[]) "+
   "and not(provider_event_id=any($5::text[]))",[id,source,String(fixtureId),certifiedKinds,ids]);
 }
 if(valid.length){
  await execute(`insert into app_supplemental_match_incident
    (match_id,provider,provider_fixture_id,provider_event_id,kind,team,minute,
      added_minute,seconds,source_order,player_id,player_name,card_color,on_target,raw)
    select $1,$2,$3,x.provider_event_id,x.kind,x.team,x.minute,x.added_minute,
      x.seconds,x.source_order,x.player_id,x.player_name,x.card_color,x.on_target,x.raw
    from jsonb_to_recordset($4::jsonb) as x(
      provider_event_id text,kind text,team text,minute integer,added_minute integer,
      seconds numeric,source_order integer,player_id text,player_name text,
      card_color text,on_target boolean,raw jsonb)
    on conflict(match_id,provider,provider_event_id,kind) do update set
     team=excluded.team,minute=excluded.minute,
     added_minute=excluded.added_minute,seconds=excluded.seconds,
     source_order=excluded.source_order,player_id=excluded.player_id,
     player_name=excluded.player_name,card_color=excluded.card_color,
     on_target=excluded.on_target,raw=excluded.raw,active=true,observed_at=now()`,
   [id,source,String(fixtureId),JSON.stringify(valid)]);
 }
 if(payload!=null){
  const json=JSON.stringify(payload);
  const hash=createHash('sha256').update(json).digest('hex');
  await execute(`insert into app_supplemental_match_snapshot
    (match_id,provider,provider_fixture_id,payload_hash,payload)
    values($1,$2,$3,$4,$5::jsonb)
    on conflict(match_id,provider,payload_hash) do nothing`,
   [id,source,String(fixtureId),hash,json]);
 }
 return {stored:valid.length};
}
