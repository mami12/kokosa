/**
 * Durable half-time score evidence. NEVER store half-time values in
 * app_match_result, whose scores mean the 90-minute final result.
 * The first valid HT transition fixes the 1H cutoff; two matching Zizobet
 * observations at least five seconds apart confirm its score and statistics.
 */
import {getMatches,getMatchById} from '../matches.mjs';
import {matchSnapshots} from './match-snapshots.mjs';
import {query} from '../db.mjs';
import {verifiedFinalStatistics} from '../match-statistics.mjs';
import {createHash} from 'node:crypto';

export const HALFTIME_RESULT_SQL=[
 'create table if not exists app_match_half_result (match_id bigint primary key, home_team text not null, away_team text not null, half_home_score integer not null check(half_home_score between 0 and 200), half_away_score integer not null check(half_away_score between 0 and 200), signature text not null, first_seen_at timestamptz not null default now(), signature_first_seen_at timestamptz not null default now(), observed_at timestamptz not null default now(), confirmed_at timestamptz, correction_count integer not null default 0, source text not null default ' + "'UNVERIFIED_LEGACY', statistics jsonb not null default '{}'::jsonb);",
 'alter table app_match_half_result alter column source set default ' + "'UNVERIFIED_LEGACY';",
 "alter table app_match_half_result add column if not exists signature_first_seen_at timestamptz;",
 "update app_match_half_result set signature_first_seen_at=first_seen_at where signature_first_seen_at is null;",
 "alter table app_match_half_result alter column signature_first_seen_at set default now();",
 "alter table app_match_half_result alter column signature_first_seen_at set not null;",
 "alter table app_match_half_result add column if not exists statistics jsonb not null default '{}'::jsonb;",
 "alter table app_match_half_result add column if not exists evidence jsonb not null default '{}'::jsonb;",
 ''
].join('\n');

const score=v=>v!=null&&v!==''&&/^\d+$/.test(String(v))&&
 Number.isSafeInteger(Number(v))&&Number(v)<=200?Number(v):null;
const milliseconds=v=>v==null?NaN:new Date(v).getTime();
const phaseOf=v=>{
 const s=String(v??'').trim().toLowerCase();
 if(/^(?:ht|half.?time|half time|break time|interval|break)$/.test(s))return 'HT';
 if(/^(?:2h|h2|second half|2nd half|2nd|second period)$/.test(s))return '2H';
 if(/^(?:ft|full.?time|finished|ended)$/.test(s))return 'FT';
 return null;
};
export function extractConfirmedHalfTimeCandidate(row){
 if(!row||!Number.isSafeInteger(Number(row.match_id))||Number(row.match_id)<=0)return null;
 // A half-time scoreboard is financial evidence only when it came from Zizobet.
 if(String(row.raw?.provider??'').toUpperCase()!=='ZIZOBET')return null;
 const phase=phaseOf(row.feed_status);
 // Only the actual HT transition is a safe cutoff for live bet eligibility.
 // A later 2H/FT snapshot may contain the old half score, but cannot prove
 // whether a wager was placed before or after that period had already ended.
 if(phase!=='HT')return null;
 let periods=row.periods_score;
 if(typeof periods==='string'){try{periods=JSON.parse(periods);}catch{return null;}}
 if(!Array.isArray(periods)||periods.length===0)return null;
 const first=periods[0],home=score(first?.t1),away=score(first?.t2);
 if(home==null||away==null)return null;
 const fullHome=score(row.home_score),fullAway=score(row.away_score);
 if(fullHome==null||fullAway==null||home>fullHome||away>fullAway)return null;
 if(phase==='HT'&&(home!==fullHome||away!==fullAway))return null;
 const scoreAt=milliseconds(row.score_at),phaseAt=milliseconds(row.feed_status_at),
  clockAt=milliseconds(row.clock_at);
 // score_at and feed_status_at identify the original score/HT transition.
 // clock_at proves this is a fresh primary snapshot of the HT transition.
 if(!Number.isFinite(scoreAt)||!Number.isFinite(phaseAt)||
    !Number.isFinite(clockAt)||Math.abs(scoreAt-phaseAt)>120000||
    clockAt<Math.max(scoreAt,phaseAt))return null;
 const at=clockAt;
 const primaryHome=String(row.home??'').trim(),primaryAway=String(row.away??'').trim();
 if(!primaryHome||!primaryAway||primaryHome===primaryAway)return null;
 const rawStats=verifiedFinalStatistics(row),statistics={};
 for(const [field,pair] of Object.entries(rawStats))
  if(pair?.home!=null&&pair?.away!=null)statistics[field]=pair;
 if(statistics.yellow&&statistics.red)statistics.cards={
  home:statistics.yellow.home+statistics.red.home,
  away:statistics.yellow.away+statistics.red.away};
 return {source:'ZIZOBET',matchId:Number(row.match_id),homeTeam:primaryHome,awayTeam:primaryAway,
  home,away,statistics,observedAt:new Date(at).toISOString(),
  signature:JSON.stringify([primaryHome,primaryAway,home,away,statistics])};
}
export async function persistHalfTimeCandidate(candidate,{execute=query}={}) {
 const source=String(candidate?.source??'');
 if(source!=='WINBEAST_FEEDCONSTRUCT')return {stored:false,confirmed:false};
 if(candidate.evidence?.source!=='winbeast-feedconstruct'||
    candidate.evidence?.identityVerified!==true||
    candidate.evidence?.scoreVerified!==true||
    candidate.evidence?.timelineComplete!==true)
  return {stored:false,confirmed:false};
 if(source==='WINBEAST_FEEDCONSTRUCT'&&
    (candidate.evidence?.source!=='winbeast-feedconstruct'||
     candidate.evidence?.identityVerified!==true||
     candidate.evidence?.scoreVerified!==true||
     candidate.evidence?.timelineComplete!==true))return {stored:false,confirmed:false};
 const firstSeenAt=candidate.firstSeenAt??candidate.observedAt;
 const statement=[
  'insert into app_match_half_result (match_id,home_team,away_team,half_home_score,half_away_score,signature,observed_at,source,first_seen_at,signature_first_seen_at,confirmed_at,statistics,evidence)',
  'values ($1,$2,$3,$4,$5,$6,$7::timestamptz,$8,$9::timestamptz,$7::timestamptz,null,$10::jsonb,$11::jsonb)',
  'on conflict(match_id) do update set',
  'home_team=excluded.home_team, away_team=excluded.away_team,',
  'half_home_score=excluded.half_home_score,half_away_score=excluded.half_away_score,',
  'correction_count=app_match_half_result.correction_count+case when app_match_half_result.signature<>excluded.signature then 1 else 0 end,',
  'signature=excluded.signature,source=excluded.source,',
  "first_seen_at=case when app_match_half_result.source=excluded.source then app_match_half_result.first_seen_at else excluded.first_seen_at end,",
  "signature_first_seen_at=case when app_match_half_result.source=excluded.source and app_match_half_result.signature=excluded.signature then app_match_half_result.signature_first_seen_at else excluded.observed_at end,",
  "confirmed_at=case when app_match_half_result.source=excluded.source and app_match_half_result.signature=excluded.signature and excluded.observed_at-app_match_half_result.signature_first_seen_at>=interval '5 minutes' then coalesce(app_match_half_result.confirmed_at,now()) else null end,",
  "statistics=case when app_match_half_result.source=excluded.source and app_match_half_result.signature=excluded.signature then coalesce(app_match_half_result.statistics,'{}'::jsonb)||excluded.statistics else excluded.statistics end,",
  "evidence=case when app_match_half_result.source=excluded.source and app_match_half_result.signature=excluded.signature then coalesce(app_match_half_result.evidence,'{}'::jsonb)||excluded.evidence else excluded.evidence end,",
  'observed_at=excluded.observed_at',
  "where excluded.observed_at>app_match_half_result.observed_at and (app_match_half_result.source in ('ZIZOBET','ZIZOBET_DASHBOARD','UNVERIFIED_LEGACY') or app_match_half_result.source=excluded.source)",
  'returning confirmed_at,correction_count'
 ].join(' ');
 const r=await execute(statement,[candidate.matchId,candidate.homeTeam,candidate.awayTeam,
  candidate.home,candidate.away,candidate.signature,candidate.observedAt,source,
  firstSeenAt,JSON.stringify(candidate.statistics??{}),JSON.stringify(candidate.evidence??{})]);
 return {stored:r.rowCount>0,confirmed:r.rows[0]?.confirmed_at!=null,
  corrections:Number(r.rows[0]?.correction_count??0)};
}
const DASHBOARD_HALF_TIME_ACCEPTED=new Set([
 'confirmed-by-stable-dashboard','confirmed-by-final-result','timeline-confirmed'
]);
const dashboardPhase=value=>{
 const phase=String(value??'').trim().toLowerCase().replace(/[^a-z0-9]/g,'');
 if(['first','firsthalf','1h','h1','1','period1'].includes(phase))return 'first';
 if(['second','secondhalf','2h','h2','2','period2'].includes(phase))return 'second';
 if(['extratime','extratime1','extratime2','et','penalties','penalty','shootout'].includes(phase))return phase;
 return null;
};
const intCount=value=>value!=null&&value!==''&&Number.isSafeInteger(Number(value))&&Number(value)>=0?Number(value):null;

/**
 * Reconstruct only a regular-time HT score from confirmed Dashboard counter
 * ordinals. Aggregate corrections contribute a count range, never invented
 * individual events. Both phase boundaries and the final Zizobet score must
 * reconcile; uncertain cutoffs deliberately remain pending.
 */
export function deriveDashboardHalfTimeCandidate({
 matchId,homeTeam,awayTeam,finalHome,finalAway,finalStatistics={},finalCorners=null,finalCards=null,
 observations=[],snapshots=[],observedAt=new Date()
}={}) {
 const id=Number(matchId),fh=intCount(finalHome),fa=intCount(finalAway);
 const homeName=String(homeTeam??'').trim(),awayName=String(awayTeam??'').trim();
 if(!Number.isSafeInteger(id)||id<=0||fh==null||fa==null||
    !homeName||!awayName||homeName===awayName||
    !Array.isArray(observations)||!Array.isArray(snapshots))return null;
 const sides={home:fh,away:fa},ordinals={home:new Map(),away:new Map()};
 const assign=(side,ordinal,phase,evidenceId)=>{
  if(!['home','away'].includes(side)||!Number.isSafeInteger(ordinal)||ordinal<1||
     ordinal>sides[side]||!['first','second'].includes(phase)||ordinals[side].has(ordinal))return false;
  ordinals[side].set(ordinal,{phase,evidenceId});
  return true;
 };
 const baselineUncertain=observations.some(row=>{
  if(row?.kind!=='goal'||row.observation_type!=='aggregate_dashboard_correction')return false;
  let payload=row.payload;
  if(typeof payload==='string'){try{payload=JSON.parse(payload);}catch{payload={};}}
  return String(payload?.reason??'').includes('baseline_missing');
 });
 if(baselineUncertain)return null;
 const accepted=observations.filter(row=>row?.kind==='goal'&&
  ['home','away'].includes(String(row.team))&&
  DASHBOARD_HALF_TIME_ACCEPTED.has(String(row.status)));
 const relevantUnresolved=observations.some(row=>{
  if(row?.kind!=='goal'||!['home','away'].includes(String(row.team)))return false;
  if(DASHBOARD_HALF_TIME_ACCEPTED.has(String(row.status)))return false;
  if(dashboardPhase(row.phase)==='penalties')return false;
  const ordinal=Number(row.counter_ordinal??row.after_count);
  return row.observation_type==='aggregate_dashboard_correction'||
   Number.isSafeInteger(ordinal)&&ordinal<=sides[row.team];
 });
 if(relevantUnresolved)return null;
 for(const row of accepted){
  const phase=dashboardPhase(row.phase);
  if(row.observation_type==='aggregate_dashboard_correction'){
   // Timeline range reconciliation creates individual event rows. Once that
   // happens the aggregate is audit-only and must not duplicate those ordinals.
   if(row.status==='timeline-confirmed')continue;
   if(!['first','second'].includes(phase))return null;
   const before=intCount(row.before_count),after=intCount(row.after_count);
   if(before==null||after==null||after<=before)return null;
   if(after>sides[row.team])return null;
   for(let ordinal=before+1;ordinal<=after;ordinal++)
    if(!assign(row.team,ordinal,phase,Number(row.id)))return null;
   continue;
  }
  const ordinal=Number(row.counter_ordinal);
  if(ordinal>sides[row.team])continue; // separately stored shootout ordinals are outside RESULT_FT
  if(!['first','second'].includes(phase)||!assign(row.team,ordinal,phase,Number(row.id)))return null;
 }
 for(const side of ['home','away']){
  for(let ordinal=1;ordinal<=sides[side];ordinal++)
   if(!ordinals[side].has(ordinal))return null;
 }
 const firstHome=[...ordinals.home.values()].filter(item=>item.phase==='first').length;
 const firstAway=[...ordinals.away.values()].filter(item=>item.phase==='first').length;
 const orderedSnapshots=[...snapshots].sort((a,b)=>
  new Date(a.observed_at??a.observedAt).getTime()-new Date(b.observed_at??b.observedAt).getTime());
 const clock=snapshot=>intCount(snapshot.observed_clock_minute??snapshot.observedClockMinute);
 const pairMatches=(snapshot,home,away)=>
  intCount(snapshot.score_home??snapshot.scoreHome)===home&&
  intCount(snapshot.score_away??snapshot.scoreAway)===away;
 const firstClose=[...orderedSnapshots].reverse().find(snapshot=>
  dashboardPhase(snapshot.phase)==='first'&&clock(snapshot)!=null&&clock(snapshot)>=45&&
  pairMatches(snapshot,firstHome,firstAway));
 if(!firstClose)return null;
 const firstCloseAt=new Date(firstClose.observed_at??firstClose.observedAt).getTime();
 if(!Number.isFinite(firstCloseAt))return null;
 const secondBoundary=orderedSnapshots.find(snapshot=>
  dashboardPhase(snapshot.phase)==='second'&&
  new Date(snapshot.observed_at??snapshot.observedAt).getTime()>firstCloseAt&&
  clock(snapshot)!=null&&clock(snapshot)>=45&&pairMatches(snapshot,firstHome,firstAway));
 if(!secondBoundary)return null;
 const finished=orderedSnapshots.filter(snapshot=>snapshot.finished===true)
  .sort((a,b)=>new Date(b.observed_at??b.observedAt)-new Date(a.observed_at??a.observedAt))[0];
 if(!finished||!pairMatches(finished,fh,fa))return null;
 let finalStats=finalStatistics;
 if(typeof finalStats==='string'){try{finalStats=JSON.parse(finalStats||'{}');}catch{finalStats={};}}
 const verifiedPeriodStatistics={},periodCounterEvidence={};
 const readPair=(row,homeKey,awayKey)=>({
  home:intCount(row?.[homeKey]),away:intCount(row?.[awayKey])
 });
 const validPair=pair=>pair.home!==null&&pair.away!==null;
 const noGreaterThan=(part,total)=>validPair(part)&&validPair(total)&&
  part.home<=total.home&&part.away<=total.away;
 const addCounter=(field,part,total,method)=>{
  if(!noGreaterThan(part,total))return;
  verifiedPeriodStatistics[field]={home:part.home,away:part.away};
  periodCounterEvidence[field]={halfTime:part,finalTime:total,method};
 };
 const halfCorners=readPair(firstClose,'corners_home','corners_away');
 const finalDashboardCorners=readPair(finished,'corners_home','corners_away');
 const directCorners=finalCorners&&typeof finalCorners==='object'
  ?{home:intCount(finalCorners.home),away:intCount(finalCorners.away)}:{home:null,away:null};
 const officialCorners=validPair(directCorners)?directCorners:
  {home:intCount(finalStats?.corners?.home),away:intCount(finalStats?.corners?.away)};
 if(validPair(officialCorners)&&finalDashboardCorners.home===officialCorners.home&&
    finalDashboardCorners.away===officialCorners.away)
  addCounter('corners',halfCorners,officialCorners,'dashboard_phase_snapshot_vs_zizobet_final');
 const halfYellow=readPair(firstClose,'yellow_home','yellow_away');
 const halfRed=readPair(firstClose,'red_home','red_away');
 const finalYellow=readPair(finished,'yellow_home','yellow_away');
 const finalRed=readPair(finished,'red_home','red_away');
 const officialYellow={home:intCount(finalStats?.yellow?.home),away:intCount(finalStats?.yellow?.away)};
 const officialRed={home:intCount(finalStats?.red?.home),away:intCount(finalStats?.red?.away)};
 if(validPair(officialYellow)&&finalYellow.home===officialYellow.home&&finalYellow.away===officialYellow.away)
  addCounter('yellow',halfYellow,officialYellow,'dashboard_phase_snapshot_vs_zizobet_final');
 if(validPair(officialRed)&&finalRed.home===officialRed.home&&finalRed.away===officialRed.away)
  addCounter('red',halfRed,officialRed,'dashboard_phase_snapshot_vs_zizobet_final');
 const directCards=finalCards&&typeof finalCards==='object'
  ?{home:intCount(finalCards.home),away:intCount(finalCards.away)}:{home:null,away:null};
 const officialCards=validPair(directCards)?directCards:
  {home:validPair(officialYellow)&&validPair(officialRed)?officialYellow.home+officialRed.home:null,
   away:validPair(officialYellow)&&validPair(officialRed)?officialYellow.away+officialRed.away:null};
 const finalDashboardCards={
  home:finalYellow.home===null||finalRed.home===null?null:finalYellow.home+finalRed.home,
  away:finalYellow.away===null||finalRed.away===null?null:finalYellow.away+finalRed.away
 };
 const halfCards={
  home:halfYellow.home===null||halfRed.home===null?null:halfYellow.home+halfRed.home,
  away:halfYellow.away===null||halfRed.away===null?null:halfYellow.away+halfRed.away
 };
 if(validPair(officialCards)&&finalDashboardCards.home===officialCards.home&&
    finalDashboardCards.away===officialCards.away)
  addCounter('cards',halfCards,officialCards,'dashboard_yellow_plus_red_vs_zizobet_final');
 const halfFouls=readPair(firstClose,'fouls_home','fouls_away');
 const finalFouls=readPair(finished,'fouls_home','fouls_away');
 const officialFouls=readPair(finalStats?.fouls,'home','away');
 if(validPair(officialFouls)&&finalFouls.home===officialFouls.home&&finalFouls.away===officialFouls.away)
  addCounter('fouls',halfFouls,officialFouls,'dashboard_phase_snapshot_vs_zizobet_final');
 const observed=new Date(observedAt);
 if(!Number.isFinite(observed.getTime()))return null;
 const evidence={
  source:'zizobet-dashboard',
  method:'confirmed_dashboard_counters_by_phase',
  firstHalfSnapshotId:firstClose.id??null,
  secondHalfBoundarySnapshotId:secondBoundary.id??null,
  finalSnapshotId:finished.id??null,
  firstHalfSnapshotAt:new Date(firstCloseAt).toISOString(),
  secondHalfBoundaryAt:new Date(secondBoundary.observed_at??secondBoundary.observedAt).toISOString(),
  goalObservationIds:accepted.map(row=>Number(row.id)).filter(Number.isSafeInteger).sort((a,b)=>a-b),
  goalOrdinals:{home:[...ordinals.home].map(([ordinal,item])=>({ordinal,...item})),
   away:[...ordinals.away].map(([ordinal,item])=>({ordinal,...item}))},
  periodCounterEvidence
 };
 const signature=createHash('sha256').update(JSON.stringify({
  matchId:id,homeTeam:homeName,awayTeam:awayName,firstHome,firstAway,
  finalHome:fh,finalAway:fa,verifiedPeriodStatistics,evidence
 })).digest('hex');
 return {
  source:'ZIZOBET_DASHBOARD',matchId:id,homeTeam:homeName,awayTeam:awayName,
  home:firstHome,away:firstAway,statistics:verifiedPeriodStatistics,
  observedAt:observed.toISOString(),
  firstSeenAt:new Date(firstCloseAt).toISOString(),
  signature,evidence
 };
}

export async function captureHalfTimeResults({
 runQuery=query,loadMatches=getMatches,loadMatch=getMatchById,
 loadSnapshots=ids=>matchSnapshots.load(ids)
}={}){
 const pend=(await runQuery([
  'select distinct l.match_id from app_ticket_line l',
  'join app_ticket t on t.id=l.ticket_id',
  "where l.status='PENDING' and t.status='PENDING'",
  'order by l.match_id limit 4000'
 ].join(' '))).rows.map(v=>Number(v.match_id));
 if(!pend.length)return {examined:0,recorded:0,confirmed:0};
 // A fresh in-memory row sometimes contains only a clock/score delta,
 // while the durable snapshot still has the native HT SetScores. Choose
 // among VALID primary candidates; an invalid header cannot mask history.
 const relevant=new Set(pend),candidates=new Map();
 const consider=row=>{
  const id=Number(row?.match_id);
  if(!relevant.has(id))return;
  const candidate=extractConfirmedHalfTimeCandidate(row);
  if(!candidate)return;
  const prior=candidates.get(id);
  if(!prior||Date.parse(candidate.observedAt)>Date.parse(prior.observedAt))
   candidates.set(id,candidate);
 };
 for(const row of await loadMatches({includeEnded:true,limit:4000}))consider(row);
 for(const snapshot of await loadSnapshots(pend))consider(snapshot);
 for(const id of pend)if(!candidates.has(id))consider(await loadMatch(id));
 let recorded=0,confirmed=0;
 for(const candidate of candidates.values()){
  try{
   const r=await persistHalfTimeCandidate(candidate,{execute:runQuery});
   if(r.stored)recorded++;
   if(r.confirmed)confirmed++;
  }catch(error){console.warn('[settle] halftime candidate capture failed',candidate.matchId,error?.message);}
 }
 return {examined:pend.length,recorded,confirmed};
}

/**
 * Derive HT evidence only after the final Zizobet result and Dashboard
 * observations have been reconciled. Runs inside the existing settlement
 * sweep; no separate payment scheduler is introduced.
 */
export async function captureDashboardHalfTimeResults({runQuery=query,now=()=>new Date()}={}) {
 const matchIds=(await runQuery([
  'select distinct l.match_id from app_ticket_line l',
  'join app_ticket t on t.id=l.ticket_id',
  "where l.status='PENDING' and t.status='PENDING'",
  'order by l.match_id limit 4000'
 ].join(' '))).rows.map(row=>Number(row.match_id));
 if(!matchIds.length)return {examined:0,recorded:0,confirmed:0};
 const [results,observations,snapshots]=await Promise.all([
  runQuery("select match_id,home_team,away_team,home_score,away_score,corners_home,corners_away,cards_home,cards_away,statistics from app_match_result where source='ZIZOBET' and match_id=any($1::bigint[])",[matchIds]),
  runQuery("select match_id,id,observation_type,kind,team,before_count,after_count,counter_ordinal,phase,status,payload from app_zizobet_dashboard_observation where match_id=any($1::bigint[]) and kind='goal' order by match_id,observed_at,id",[matchIds]),
  runQuery("select match_id,id,observed_at,observed_clock_minute,phase,finished,score_home,score_away,corners_home,corners_away,yellow_home,yellow_away,red_home,red_away,fouls_home,fouls_away from app_zizobet_dashboard_snapshot where match_id=any($1::bigint[]) order by match_id,observed_at,id",[matchIds])
 ]);
 const observationsByMatch=new Map(),snapshotsByMatch=new Map();
 for(const row of observations.rows){
  const id=Number(row.match_id);
  if(!observationsByMatch.has(id))observationsByMatch.set(id,[]);
  observationsByMatch.get(id).push(row);
 }
 for(const row of snapshots.rows){
  const id=Number(row.match_id);
  if(!snapshotsByMatch.has(id))snapshotsByMatch.set(id,[]);
  snapshotsByMatch.get(id).push(row);
 }
 let recorded=0,confirmed=0;
 for(const result of results.rows){
  const id=Number(result.match_id);
  const candidate=deriveDashboardHalfTimeCandidate({
   matchId:id,homeTeam:result.home_team,awayTeam:result.away_team,
   finalHome:result.home_score,finalAway:result.away_score,
   finalStatistics:result.statistics??{},
   finalCorners:{home:result.corners_home,away:result.corners_away},
   finalCards:{home:result.cards_home,away:result.cards_away},
   observations:observationsByMatch.get(id)??[],
   snapshots:snapshotsByMatch.get(id)??[],observedAt:now()
  });
  if(!candidate){
   // A newly observed correction or loss of required phase proof invalidates
   // an old Dashboard-derived HT candidate. Native Zizobet HT rows are untouched.
   await runQuery("update app_match_half_result set confirmed_at=null where match_id=$1 and source='ZIZOBET_DASHBOARD' and confirmed_at is not null",[id]);
   continue;
  }
  try{
   const persisted=await persistHalfTimeCandidate(candidate,{execute:runQuery});
   if(persisted.stored)recorded++;
   if(persisted.confirmed)confirmed++;
  }catch(error){console.warn('[settle] Dashboard halftime evidence failed',id,error?.message);}
 }
 return {examined:results.rows.length,recorded,confirmed};
}
