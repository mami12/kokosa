import {marketEvidenceRequirement} from './market-evidence-requirements.mjs';

const safeObject=value=>{
 if(value&&typeof value==='object'&&!Array.isArray(value))return value;
 if(typeof value==='string'){try{const parsed=JSON.parse(value);return parsed&&typeof parsed==='object'?parsed:{};}catch{}}
 return {};
};
const count=value=>value!=null&&value!==''&&Number.isSafeInteger(Number(value))&&Number(value)>=0?Number(value):null;
const pair=(home,away)=>({home:count(home),away:count(away)});
const validPair=value=>value&&value.home!==null&&value.away!==null;
const iso=value=>{
 if(!value)return null;
 const parsed=new Date(value);
 return Number.isFinite(parsed.getTime())?parsed.toISOString():null;
};
const normalizePhase=value=>{
 const token=String(value??'').trim().toLowerCase().replace(/[^a-z0-9]/g,'');
 if(['1','1h','h1','first','firsthalf','1sthalf','half1','period1','ht'].includes(token))return 'first_half';
 if(['2','2h','h2','second','secondhalf','2ndhalf','half2','period2'].includes(token))return 'second_half';
 if(['et','extratime','aet','overtime'].includes(token))return 'extra_time';
 if(['et1','extra1','extratime1','firstextratime','extra1sthalf','et1sthalf',
  '1sthalfofextratime','firsthalfofextratime','firsthalfextratime','extratimefirsthalf',
  'extratime1sthalf'].includes(token))return 'extra_time_1';
 if(['et2','extra2','extratime2','secondextratime','extra2ndhalf','et2ndhalf',
  '2ndhalfofextratime','secondhalfofextratime','secondhalfextratime','extratimesecondhalf',
  'extratime2ndhalf'].includes(token))return 'extra_time_2';
 if(['penalties','penalty','shootout','penaltyshootout','penaltyshootoutphase',
  'awaitingpenalty','awaitingpenalties','afterpenalty','afterpenalties',
  'penaltybreak','penaltiesbreak'].includes(token))return 'penalties';
 return null;
};
const phaseOrder=value=>({
 first_half:0,second_half:1,extra_time:2,extra_time_1:2,extra_time_2:3,penalties:4
})[normalizePhase(value)]??99;
const eventTime=event=>{
 // Provider seconds are elapsed match seconds; Dashboard clock is converted
 // from its exact minute:second match time, never from wall-clock poll time.
 if(event?.seconds!=null&&Number.isFinite(Number(event.seconds))&&Number(event.seconds)>=0)
  return Number(event.seconds);
 const minute=event?.minute??event?.observedClockMinute;
 if(minute!=null&&Number.isFinite(Number(minute))&&Number(minute)>=0)
  return Number(minute)*60+Math.max(0,Math.min(59,Number(event?.observedClockSecond??0)||0));
 const observed=event?.observedAt?new Date(event.observedAt).getTime():NaN;
 return Number.isFinite(observed)?observed/1000:Number.MAX_SAFE_INTEGER;
};
const sortEvents=events=>[...(events??[])].sort((a,b)=>
 Number(a.phaseOrder??phaseOrder(a.phase))-Number(b.phaseOrder??phaseOrder(b.phase))||
 eventTime(a)-eventTime(b)||
 Number(a.counterOrdinal??0)-Number(b.counterOrdinal??0)||
 String(a.id??'').localeCompare(String(b.id??'')));

function canonicalCoverage(rows=[]) {
 const result={};
 for(const row of rows){
  const kind=String(row.kind??'');
  const provider=String(row.provider??'');
  if(!kind||!provider)continue;
  result[`${provider}:${kind}`]={
   provider,kind,complete:row.complete===true,confirmedAt:row.confirmed_at??row.confirmedAt??null,
   confirmed:row.confirmed_at!=null||row.confirmed===true,
   throughMinute:count(row.through_minute??row.throughMinute),
   countHome:count(row.count_home??row.countHome),countAway:count(row.count_away??row.countAway),
   dashboardCountHome:count(row.dashboard_count_home??row.dashboardCountHome),
   dashboardCountAway:count(row.dashboard_count_away??row.dashboardCountAway),
   dashboardYellowHome:count(row.dashboard_yellow_home??row.dashboardYellowHome),
   dashboardYellowAway:count(row.dashboard_yellow_away??row.dashboardYellowAway),
   dashboardRedHome:count(row.dashboard_red_home??row.dashboardRedHome),
   dashboardRedAway:count(row.dashboard_red_away??row.dashboardRedAway),
   dashboardCountComplete:row.dashboard_count_complete===true||row.dashboardCountComplete===true,
   dashboardCountConfirmedAt:row.dashboard_count_confirmed_at??row.dashboardCountConfirmedAt??null,
   cardColorsVerified:row.card_colors_verified===true||row.cardColorsVerified===true
  };
 }
 return result;
}

function canonicalObservation(row) {
 return {
  id:count(row.id),observationType:String(row.observation_type??row.observationType??'event'),
  kind:String(row.kind??''),team:row.team??null,cardColor:row.card_color??row.cardColor??null,
  observedAt:row.observed_at??row.observedAt??null,
  observedClockMinute:count(row.observed_clock_minute??row.observedClockMinute),
  observedClockSecond:count(row.observed_clock_second??row.observedClockSecond),
  beforeCount:count(row.before_count??row.beforeCount),afterCount:count(row.after_count??row.afterCount),
  counterOrdinal:count(row.counter_ordinal??row.counterOrdinal),
  phase:normalizePhase(row.phase),phaseOrder:phaseOrder(row.phase),
  displayMinute:count(row.display_minute??row.displayMinute),
  eventMinute:count(row.event_minute??row.eventMinute),
  eventSeconds:count(row.event_seconds??row.eventSeconds),
  providerEventId:row.provider_event_id??row.providerEventId??null,
  canonicalEventId:row.canonical_event_id??row.canonicalEventId??null,
  playerName:row.player_name??row.playerName??null,
  status:String(row.status??'unknown'),
  confirmationSource:row.confirmation_source??row.confirmationSource??null,
  finalConfirmation:row.final_confirmation??row.finalConfirmation??null,
  finalConfirmedAt:row.final_confirmed_at??row.finalConfirmedAt??null,
  minuteSource:row.minute_source??row.minuteSource??null,
  supplementalPlayerName:row.supplemental_player_name??row.supplementalPlayerName??null,
  supplementalVerified:row.supplemental_verified===true||row.supplementalVerified===true,
  supplementalOwnGoal:typeof (row.supplemental_own_goal??row.supplementalOwnGoal)==='boolean'
    ?(row.supplemental_own_goal??row.supplementalOwnGoal):null,
  supplementalPenalty:typeof (row.supplemental_penalty??row.supplementalPenalty)==='boolean'
    ?(row.supplemental_penalty??row.supplementalPenalty):null,
  retractedAt:row.retracted_at??row.retractedAt??null,
  retractionReason:row.retraction_reason??row.retractionReason??null
 };
}

function canonicalSnapshot(row) {
 return {
  id:count(row.id),observedAt:row.observed_at??row.observedAt??null,
  phase:normalizePhase(row.phase),finished:row.finished===true,
  observedClockMinute:count(row.observed_clock_minute??row.observedClockMinute),
  observedClockSecond:count(row.observed_clock_second??row.observedClockSecond),
  score:pair(row.score_home??row.scoreHome,row.score_away??row.scoreAway),
  corners:pair(row.corners_home??row.cornersHome,row.corners_away??row.cornersAway),
  yellow:pair(row.yellow_home??row.yellowHome,row.yellow_away??row.yellowAway),
  red:pair(row.red_home??row.redHome,row.red_away??row.redAway),
  fouls:pair(row.fouls_home??row.foulsHome,row.fouls_away??row.foulsAway)
 };
}

function canonicalEvent(row) {
 return {
  id:String(row.provider_event_id??row.providerEventId??row.id??''),
  provider:String(row.provider??''),
  kind:String(row.kind??''),
  team:row.team??null,minute:count(row.minute),seconds:row.seconds==null?null:Number(row.seconds),
  phase:normalizePhase(row.phase),phaseOrder:phaseOrder(row.phase),
  minuteSource:row.minute_source??row.minuteSource??null,
  observedAt:row.observed_at??row.observedAt??null,
  observedClockMinute:count(row.observed_clock_minute??row.observedClockMinute),
  observedClockSecond:count(row.observed_clock_second??row.observedClockSecond),
  counterOrdinal:count(row.counter_ordinal??row.counterOrdinal),
  player:row.player_name??row.playerName??row.player??null,
  playerId:row.player_id??row.playerId??null,
  cardColor:row.card_color??row.cardColor??null,
  ownGoal:typeof (row.own_goal??row.ownGoal)==='boolean'?(row.own_goal??row.ownGoal):null,
  penalty:typeof row.penalty==='boolean'?row.penalty:null,
  status:row.status??(row.active===false?'retracted':
   row.confirmed===true||row.confirmed_at!=null||row.coverage_confirmed_at!=null||row.verified===true?'confirmed':'unconfirmed'),
  confirmed:row.confirmed===true||row.confirmed_at!=null||
   row.coverage_confirmed_at!=null||row.verified===true,
  canonicalEventId:row.canonical_event_id??row.canonicalEventId??null
 };
}

/**
 * The only canonical shape used by the settlement engine and the admin
 * evidence surfaces. Inputs may be preloaded by a batch endpoint to avoid
 * per-ticket queries; all consumers still pass through this normalizer.
 */
export function buildCanonicalMatchState(matchId,data={}) {
 const id=String(matchId);
 const result=data.result??null;
 const stats=safeObject(result?.statistics);
 const periodStats=safeObject(stats.periods);
 const penaltyRow=data.penalties??data.penaltyShootout??null;
 const penaltySource=String(penaltyRow?.source??'').toUpperCase();
 const penaltyBaselineValid=penaltySource!=='ZIZOBET'||
  count(penaltyRow?.base_home_score??penaltyRow?.baseHomeScore)===count(result?.home_score)&&
  count(penaltyRow?.base_away_score??penaltyRow?.baseAwayScore)===count(result?.away_score);
 const directPenaltyGoals=pair(penaltyRow?.home_score??penaltyRow?.homeScore,
  penaltyRow?.away_score??penaltyRow?.awayScore);
 const penaltyConfirmed=Boolean(validPair(directPenaltyGoals)&&
  ['ZIZOBET','ADMIN'].includes(penaltySource)&&penaltyBaselineValid);

 const storedHalf=data.halfTime??data.half_time??null;
 const storedHalfProof=safeObject(storedHalf?.evidence);
 const resultSource=String(result?.source??'').toUpperCase();
 const storedHalfSource=String(storedHalf?.source??'').toUpperCase();
 const storedHalfConfirmed=storedHalf?.confirmed_at!=null||storedHalf?.confirmedAt!=null;
 const validStoredHalf=storedHalfConfirmed&&(
  storedHalfSource==='ZIZOBET'||
  storedHalfSource==='ZIZOBET_DASHBOARD'&&storedHalfProof.source==='zizobet-dashboard'
 );
 const nativeResultHalf=validPair(pair(result?.half_home_score,result?.half_away_score))&&
  ['ZIZOBET','ADMIN'].includes(resultSource);
 const halfHome=count(nativeResultHalf?result?.half_home_score:validStoredHalf
  ?storedHalf?.half_home_score??storedHalf?.home:null);
 const halfAway=count(nativeResultHalf?result?.half_away_score:validStoredHalf
  ?storedHalf?.half_away_score??storedHalf?.away:null);
 const ft=pair(result?.home_score,result?.away_score);
 const ht=pair(halfHome,halfAway);
 const validHt=validPair(ft)&&validPair(ht)&&ht.home<=ft.home&&ht.away<=ft.away;
 const extraTimeOccurred=result?._periodScope?.extraTimeOccurred===true;
 const groupedSecond=pair(periodStats.secondHalf?.goals?.home,periodStats.secondHalf?.goals?.away);
 const second=validPair(groupedSecond)?groupedSecond:
  validHt&&!extraTimeOccurred
   ?{home:ft.home-ht.home,away:ft.away-ht.away}:pair(null,null);
 const extraTimeGoals=pair(periodStats.extraTime?.goals?.home,periodStats.extraTime?.goals?.away);
 const groupedPenaltyGoals=pair(periodStats.penalties?.goals?.home,periodStats.penalties?.goals?.away);
 const penaltyTimeGoals=validPair(groupedPenaltyGoals)?groupedPenaltyGoals:
  penaltyConfirmed?directPenaltyGoals:pair(null,null);
 const yellow=pair(stats.yellow?.home,stats.yellow?.away);
 const red=pair(stats.red?.home,stats.red?.away);
 const cards=pair(result?.cards_home??stats.cards?.home,result?.cards_away??stats.cards?.away);
 if(!validPair(cards)&&validPair(yellow)&&validPair(red)){
  cards.home=yellow.home+red.home;cards.away=yellow.away+red.away;
 }
 const regularTimeStats={...(periodStats.regularTime??{})};
 if(!extraTimeOccurred){
  const cumulativeRegular={
   goals:validPair(ft)?{home:ft.home,away:ft.away}:null,
   corners:pair(result?.corners_home??stats.corners?.home,result?.corners_away??stats.corners?.away),
   cards,yellow,red,
   fouls:pair(result?.fouls_home??stats.fouls?.home,result?.fouls_away??stats.fouls?.away)
  };
  for(const [key,value] of Object.entries(cumulativeRegular)){
   const current=regularTimeStats[key];
   if(!validPair(current)&&validPair(value))regularTimeStats[key]=value;
  }
 }
 const regularTimeGoals=pair(regularTimeStats.goals?.home,regularTimeStats.goals?.away);
 const counters={
  goals_home:ft.home,goals_away:ft.away,
  goals_home_regular:regularTimeGoals.home,goals_away_regular:regularTimeGoals.away,
  goals_home_extra_time:extraTimeGoals.home,goals_away_extra_time:extraTimeGoals.away,
  goals_home_penalties:penaltyTimeGoals.home,goals_away_penalties:penaltyTimeGoals.away,
  goals_home_1h:ht.home,goals_away_1h:ht.away,
  goals_home_2h:second.home,goals_away_2h:second.away,
  corners_home:count(result?.corners_home??stats.corners?.home),
  corners_away:count(result?.corners_away??stats.corners?.away),
  corners_home_regular:count(regularTimeStats.corners?.home),corners_away_regular:count(regularTimeStats.corners?.away),
  corners_home_extra_time:count(periodStats.extraTime?.corners?.home),corners_away_extra_time:count(periodStats.extraTime?.corners?.away),
  corners_home_penalties:count(periodStats.penalties?.corners?.home),corners_away_penalties:count(periodStats.penalties?.corners?.away),
  corners_home_1h:count(periodStats.firstHalf?.corners?.home),corners_away_1h:count(periodStats.firstHalf?.corners?.away),
  corners_home_2h:count(periodStats.secondHalf?.corners?.home),corners_away_2h:count(periodStats.secondHalf?.corners?.away),
  yellow_home:yellow.home,yellow_away:yellow.away,red_home:red.home,red_away:red.away,
  cards_home:cards.home,cards_away:cards.away,
  cards_home_regular:count(regularTimeStats.cards?.home),cards_away_regular:count(regularTimeStats.cards?.away),
  cards_home_extra_time:count(periodStats.extraTime?.cards?.home),cards_away_extra_time:count(periodStats.extraTime?.cards?.away),
  cards_home_penalties:count(periodStats.penalties?.cards?.home),cards_away_penalties:count(periodStats.penalties?.cards?.away),
  yellow_home_regular:count(regularTimeStats.yellow?.home),yellow_away_regular:count(regularTimeStats.yellow?.away),
  red_home_regular:count(regularTimeStats.red?.home),red_away_regular:count(regularTimeStats.red?.away),
  yellow_home_extra_time:count(periodStats.extraTime?.yellow?.home),yellow_away_extra_time:count(periodStats.extraTime?.yellow?.away),
  red_home_extra_time:count(periodStats.extraTime?.red?.home),red_away_extra_time:count(periodStats.extraTime?.red?.away),
  cards_home_1h:count(periodStats.firstHalf?.cards?.home),cards_away_1h:count(periodStats.firstHalf?.cards?.away),
  cards_home_2h:count(periodStats.secondHalf?.cards?.home),cards_away_2h:count(periodStats.secondHalf?.cards?.away),
  fouls_home:count(result?.fouls_home??stats.fouls?.home),
  fouls_away:count(result?.fouls_away??stats.fouls?.away),
  fouls_home_regular:count(regularTimeStats.fouls?.home),fouls_away_regular:count(regularTimeStats.fouls?.away),
  fouls_home_extra_time:count(periodStats.extraTime?.fouls?.home),fouls_away_extra_time:count(periodStats.extraTime?.fouls?.away),
  fouls_home_1h:count(periodStats.firstHalf?.fouls?.home),fouls_away_1h:count(periodStats.firstHalf?.fouls?.away),
  fouls_home_2h:count(periodStats.secondHalf?.fouls?.home),fouls_away_2h:count(periodStats.secondHalf?.fouls?.away)
 };
 const observations=(data.dashboardObservations??data.observations??[]).map(canonicalObservation);
 const snapshots=(data.dashboardSnapshots??data.snapshots??[]).map(canonicalSnapshot);
 const coverage=canonicalCoverage(data.eventCoverage??data.coverage??[]);
 const eventFacts=(data.eventFacts??data.events??[]).map(canonicalEvent).filter(event=>event.id&&event.kind);
 const timeline=sortEvents(data.eventTimeline??result?.event_evidence?.events??[]);
 const timelineEvents=timeline.map(event=>canonicalEvent({
  ...event,
  verified:event.verified===true||result?.event_evidence?.complete===true,
  status:event.verified===true||result?.event_evidence?.complete===true?'confirmed':'unverified'
 }));
 const dashboardEvents=observations.filter(row=>
  row.observationType==='event'&&
  ['confirmed-by-stable-dashboard','confirmed-by-final-result','timeline-confirmed'].includes(row.status)&&
  !row.retractedAt&&['goal','corner','card','foul'].includes(row.kind)&&
  ['home','away'].includes(String(row.team))&&row.counterOrdinal!=null
 ).map(row=>{
  const eventMinute=row.eventMinute??row.displayMinute??row.observedClockMinute;
  const eventSeconds=row.eventSeconds??(eventMinute==null?null:
   Number(eventMinute)*60+Number(row.observedClockSecond??0));
  return {
   id:'zizobet-dashboard:'+row.id,provider:'zizobet-dashboard',kind:row.kind,team:row.team,
   // Dashboard match clock is the event time; retain its source and exact seconds.
   minute:eventMinute,seconds:eventSeconds,phase:row.phase,
   player:row.supplementalVerified?row.supplementalPlayerName:row.playerName,
   cardColor:row.cardColor,ownGoal:row.supplementalOwnGoal,
   status:'confirmed',confirmed:true,observedAt:row.observedAt,
   observedClockMinute:row.observedClockMinute,observedClockSecond:row.observedClockSecond,
   counterOrdinal:row.counterOrdinal,canonicalEventId:row.canonicalEventId??null,
   minuteSource:row.minuteSource??'zizobet_dashboard'
  };
 });
 const combinedEvents=[...eventFacts,...timelineEvents,...dashboardEvents];
 const byIdentity=new Map();
 for(const event of combinedEvents){
  const identity=event.canonicalEventId?'canonical:'+event.canonicalEventId:
   String(event.provider)+':'+String(event.id);
  const old=byIdentity.get(identity);
  if(!old){byIdentity.set(identity,event);continue;}
  byIdentity.set(identity,{
   ...old,...event,
   minute:event.minute??old.minute,
   seconds:event.seconds??old.seconds,
   player:event.player??old.player,
   playerId:event.playerId??old.playerId,
   cardColor:event.cardColor??old.cardColor,
   ownGoal:event.ownGoal??old.ownGoal,
   penalty:event.penalty??old.penalty,
   phase:event.phase??old.phase,
   observedAt:event.observedAt??old.observedAt,
   observedClockMinute:event.observedClockMinute??old.observedClockMinute,
   observedClockSecond:event.observedClockSecond??old.observedClockSecond,
   confirmed:old.confirmed||event.confirmed,
   status:old.confirmed||event.confirmed?'confirmed':event.status??old.status
  });
 }
 const events=sortEvents([...byIdentity.values()]);
 const penalties=penaltyRow?{
  home:count(penaltyRow.home_score??penaltyRow.homeScore),
  away:count(penaltyRow.away_score??penaltyRow.awayScore),
  homeTeam:penaltyRow.home_team??penaltyRow.homeTeam??null,
  awayTeam:penaltyRow.away_team??penaltyRow.awayTeam??null,
  winner:count(penaltyRow.home_score??penaltyRow.homeScore)>count(penaltyRow.away_score??penaltyRow.awayScore)?'home':
    count(penaltyRow.away_score??penaltyRow.awayScore)>count(penaltyRow.home_score??penaltyRow.homeScore)?'away':null,
  margin:Math.abs((count(penaltyRow.home_score??penaltyRow.homeScore)??0)-(count(penaltyRow.away_score??penaltyRow.awayScore)??0)),
  source:penaltyRow.source??null,recordedAt:penaltyRow.recorded_at??penaltyRow.recordedAt??null,
  baseHomeScore:count(penaltyRow.base_home_score??penaltyRow.baseHomeScore),
  baseAwayScore:count(penaltyRow.base_away_score??penaltyRow.baseAwayScore)
 }:null;
 const source=String(result?.source??'').toUpperCase();
 const scoreConfirmed=validPair(ft)&&['ZIZOBET','ADMIN'].includes(source);
 const finalResult={
  status:scoreConfirmed?'confirmed':result?'unverified':'unavailable',
  source:result?.source??null,
  confirmedAt:result?.settled_at??result?.finished_at??null,
  finishedAt:result?.finished_at??null,
  score:ft
 };
 const countReadiness={};
 for(const [key,value] of Object.entries(coverage)){
  countReadiness[key]={
   ready:value.dashboardCountComplete&&value.dashboardCountConfirmedAt!=null,
   dashboardCountComplete:value.dashboardCountComplete,
   confirmedAt:value.dashboardCountConfirmedAt
  };
 }
 const perMarketReadiness={
  fullTimeScore:scoreConfirmed,
  regularTimeScore:!extraTimeOccurred?scoreConfirmed:validPair(regularTimeGoals),
  extraTimeScore:extraTimeOccurred&&validPair(extraTimeGoals),
  firstHalfScore:validHt&&(nativeResultHalf||validStoredHalf||
   result?._halfTimeEvidenceSource==='ZIZOBET_DASHBOARD'&&result?._halfTimeEvidenceConfirmedAt!=null),
  secondHalfScore:validPair(second),
  penalties:penaltyConfirmed,
  counters:countReadiness,
  chronology:Object.fromEntries(Object.entries(coverage).map(([key,value])=>[
   key,{ready:value.complete&&value.confirmed,complete:value.complete,confirmed:value.confirmed}
  ]))
 };
 return {
  match_id:id,
  score:{
   home:ft.home,away:ft.away,ht_home:ht.home,ht_away:ht.away,
   ft_home:ft.home,ft_away:ft.away,second_half_home:second.home,second_half_away:second.away,
   regular_home:regularTimeGoals.home,regular_away:regularTimeGoals.away,
   extra_time_home:extraTimeGoals.home,extra_time_away:extraTimeGoals.away,
   penalty_home:penaltyTimeGoals.home,penalty_away:penaltyTimeGoals.away
  },
  periods:{
   firstHalf:periodStats.firstHalf??null,secondHalf:periodStats.secondHalf??null,
   regularTime:Object.keys(regularTimeStats).length?regularTimeStats:null,extraTime:periodStats.extraTime??null,
   penalties:periodStats.penalties??null
  },
  counters,
  events,
  penalties,
  penaltyResult:penaltyRow,
  final_result:finalResult,
  evidence:{
   source:source||null,eventCoverage:coverage,eventFacts,timeline,
   dashboardObservations:observations,dashboardSnapshots:snapshots,
   halfTime:storedHalf?{...storedHalf,evidence:storedHalfProof}:null,
   statistics:stats
  },
  per_market_readiness:perMarketReadiness,
  result
 };
}

/**
 * Get the current match state once for a settlement decision. Admin list APIs
 * can pass the same preloaded evidence into buildCanonicalMatchState above.
 */
export async function getCanonicalMatchState(matchId,{
 execute=null,preloaded=null,includeEvidence=true,includePenalty=true
}={}) {
 const id=Number(matchId);
 if(!Number.isSafeInteger(id)||id<=0)return null;
 if(preloaded)return buildCanonicalMatchState(id,preloaded);
 const results=await import('./results.mjs');
 const runQuery=execute??(await import('../db.mjs')).query;
 const result=await results.getResult(id,{execute:runQuery});
 if(!result)return null;
 const penaltyPromise=includePenalty
  ?results.getPenaltyShootoutResult(id,{execute:runQuery}).catch(()=>null):Promise.resolve(null);
 const evidencePromise=includeEvidence?Promise.all([
  runQuery("select match_id,home_team,away_team,half_home_score,half_away_score,source,first_seen_at,confirmed_at,statistics,evidence from app_match_half_result where match_id=$1 and confirmed_at is not null",[id]).then(r=>r.rows[0]??null).catch(()=>null),
  runQuery("select provider,kind,through_minute,complete,confirmed_at,count_home,count_away,card_colors_verified,dashboard_count_home,dashboard_count_away,dashboard_yellow_home,dashboard_yellow_away,dashboard_red_home,dashboard_red_away,dashboard_count_complete,dashboard_count_confirmed_at from app_match_event_coverage where match_id=$1",[id]).then(r=>r.rows).catch(()=>[]),
  runQuery("select o.id,o.observation_type,o.kind,o.team,o.card_color,o.observed_at,o.observed_clock_minute,o.observed_clock_second,o.before_count,o.after_count,o.counter_ordinal,o.phase,o.display_minute,o.event_minute,o.event_seconds,o.provider_event_id,o.player_name,o.minute_source,o.status,o.confirmation_source,o.final_confirmation,o.final_confirmed_at,o.retracted_at,o.retraction_reason,o.canonical_event_id,f.supplemental_player_name,f.supplemental_verified,f.supplemental_own_goal,f.supplemental_penalty from app_zizobet_dashboard_observation o left join app_match_event_fact f on f.match_id=o.match_id and f.dashboard_observation_id=o.id and f.active=true where o.match_id=$1 order by o.observed_at,o.id",[id]).then(r=>r.rows).catch(()=>[]),
  runQuery("select id,observed_at,phase,finished,observed_clock_minute,observed_clock_second,score_home,score_away,corners_home,corners_away,yellow_home,yellow_away,red_home,red_away,fouls_home,fouls_away from app_zizobet_dashboard_snapshot where match_id=$1 order by observed_at,id",[id]).then(r=>r.rows).catch(()=>[]),
  runQuery("select f.provider,f.provider_event_id,f.kind,f.team,f.minute,f.seconds,f.player_name,f.player_id,f.card_color,f.own_goal,f.phase,f.active,f.canonical_event_id,f.dashboard_observation_id,c.confirmed_at as coverage_confirmed_at from app_match_event_fact f left join app_match_event_coverage c on c.match_id=f.match_id and c.provider=f.provider and c.kind=f.kind where f.match_id=$1 and f.active=true order by f.minute,f.seconds nulls last,f.provider_event_id",[id]).then(r=>r.rows).catch(()=>[])
 ]):Promise.resolve([null,[],[],[],[]]);
 const [penalties,evidence]=await Promise.all([penaltyPromise,evidencePromise]);
 const [halfTime,coverageRows,observationRows,snapshotRows,eventRows]=evidence;
 return buildCanonicalMatchState(id,{
  result,penalties,halfTime,coverage:coverageRows,observations:observationRows,
  snapshots:snapshotRows,eventFacts:eventRows
 });
}
