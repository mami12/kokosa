import {createHash} from 'node:crypto';
import {pool} from '../db.mjs';
import {normalizeLiveFrame} from './live-observation-store.mjs';
import {persistVerifiedEventFacts,invalidateContradictedEventCoverage} from './match-event-facts.mjs';
import {providerResultPair} from '../match-statistics.mjs';
import {pairMatchesTimeline} from '../zizobet/event-reconciliation.mjs';

/** Independent sporting archive. It never contains prices and never pays bets. */
export const ZIZOBET_MATCH_HISTORY_SQL = [
 "create table if not exists app_zizobet_match_history (match_id bigint primary key, details jsonb not null, timeline_signature text, observed_at timestamptz not null default now());",
 "alter table app_zizobet_match_history add column if not exists evidence_observed_at timestamptz;",
 "insert into app_match_event_source_state(match_id,provider,timeline_available,timeline_complete,timeline_truncated,reconciled_kinds,observed_at) "+
  "select match_id,'zizobet',true,false,false,'{}',coalesce(evidence_observed_at,observed_at) "+
  "from app_zizobet_match_history where timeline_signature is not null "+
  "on conflict(match_id,provider) do nothing;",
 "create table if not exists app_zizobet_match_incident (match_id bigint not null, kind text not null check(kind in ('goal','corner','card','foul')), provider_event_id text not null, team text not null check(team in ('home','away')), minute integer not null check(minute between 0 and 130), sequence integer, detail jsonb not null, active boolean not null default true, first_observed_at timestamptz not null default now(), observed_at timestamptz not null default now(), primary key(match_id,kind,provider_event_id));",
 "alter table app_zizobet_match_incident add column if not exists sequence integer;",
 "create index if not exists app_zizobet_match_incident_sequence_lookup on app_zizobet_match_incident(match_id,kind,active,minute,sequence);"
].join('\n');

const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Only financially confirmed event kinds may retire provisional archive rows.
 * Live corrections need a stable second primary observation; a complete FT
 * frame may confirm the same kind in one pass.
 */
export function confirmedZizobetRetirementPlan(events=[],confirmedKinds=[]){
 const kinds=[...new Set(Array.isArray(confirmedKinds)?confirmedKinds:[])];
 return kinds.map(kind=>({
  kind,
  ids:(Array.isArray(events)?events:[]).filter(event=>event.kind===kind).map(event=>String(event.id))
 }));
}
const whole=value=>value!=null&&String(value).trim()!==''&&Number.isSafeInteger(Number(value))&&Number(value)>=0?Number(value):null;
const pair=(game,name)=>{const home=whole(game[name+'Team1']),away=whole(game[name+'Team2']);
 return home===null||away===null?null:{home,away};};
const clockOf=game=>{
 const m=String(game.MatchTimeExtended??'').match(/^(\d{1,3}):([0-5]\d)$/);
 if(m)return Number(m[1])+Number(m[2])/60;
 const n=Number(game.MatchTime);
 return game.MatchTime!=null&&Number.isFinite(n)&&n>=0&&n<=130?n:null;
};
export function projectZizobetHistory(matchId,data,row={}, {verificationHold=[]}={}){
 const id=Number(matchId),game=data?.Match;
 if(!Number.isSafeInteger(id)||id<1||!game||typeof game!=='object')return null;
 const frame=normalizeLiveFrame(data);
 const heldKinds=new Set(Array.isArray(verificationHold)?verificationHold:[]);
 for(const kind of heldKinds)delete frame.coverage[kind+'Through'];
 const score=String(game.Score??'').match(/^(\d+):(\d+)$/);
 const rawPeriods=game.SetScores;
 let periods=null;
 try{
  const values=typeof rawPeriods==='string'?JSON.parse(rawPeriods):rawPeriods;
  if(Array.isArray(values)){
   const parsed=values.map(value=>{
    const m=String(value).match(/^(\d+):(\d+)$/);
    if(m)return {home:Number(m[1]),away:Number(m[2])};
    const home=whole(value?.t1),away=whole(value?.t2);
    return home===null||away===null?null:{home,away};
   });
   if(parsed.length&&parsed.every(Boolean))periods=parsed.slice(0,4);
  }
 }catch{}
 const finished=Number(game.EventStatus??game.MatchStatusID)===40;
 const cornerHT=providerResultPair(game,'RESULT_CORNERHT');
 const cornerFT=providerResultPair(game,'RESULT_CORNERFT');
 const liveCorners=pair(game,'Corners');
 const finalCorners=finished?(frame.teams.corner??cornerFT??liveCorners):liveCorners;
 const finalPairMatches=!!finalCorners&&!!cornerFT&&
  Number(finalCorners.home)===Number(cornerFT.home)&&
  Number(finalCorners.away)===Number(cornerFT.away)&&
  (!frame.eventListAvailable||frame.coverage.cornerThrough!=null);
 const cornerPeriods=cornerHT&&cornerFT&&finalPairMatches&&
  cornerFT.home>=cornerHT.home&&cornerFT.away>=cornerHT.away
  ?{firstHalf:cornerHT,secondHalf:{home:cornerFT.home-cornerHT.home,
     away:cornerFT.away-cornerHT.away},fullTime:cornerFT}:null;
 const details={
  provider:'zizobet', matchId:id, home:row.home??null, away:row.away??null,
  kickoffAt:row.start_at??null,
  phase:game.EventStatus??game.MatchStatusID??null,
  clockMinute:clockOf(game),periodScores:periods,
  goals:score?{home:Number(score[1]),away:Number(score[2])}:null,
  corners:finalCorners,cornerPeriods,
  yellowCards:pair(game,'YellowCards'),redCards:pair(game,'RedCards'),
  fouls:pair(game,'Fouls'),shots:pair(game,'Shots')
 };
 // A missing field is unknown, never a fabricated zero or stale overwrite.
 const clean=Object.fromEntries(Object.entries(details).filter(([,v])=>v!==null));
 const events=frame.eventListAvailable?frame.events.filter(e=>
  ['goal','corner','card','foul'].includes(e.type)&&['home','away'].includes(e.team)&&
  Number.isInteger(e.minute)&&e.minute>=0&&e.minute<=130&&e.id!=null&&String(e.id)
 ).map(e=>({
  id:String(e.id),kind:e.type,team:e.team,minute:e.minute,sequence:e.sequence??null,
  minuteLabel:e.minuteLabel??null,providerMinuteLabel:e.providerMinuteLabel??null,
  seconds:e.seconds??null,phase:e.phase??null,
  playerName:e.player??null,playerId:e.playerId??null,
  cardColor:e.cardColor??null,ownGoal:e.ownGoal??null
 })):[];
 const verifiedKinds=frame.eventListAvailable&&!frame.rawTimelineTruncated?
  ['goal','corner','card','foul'].filter(k=>!heldKinds.has(k)&&frame.coverage?.[k+'Through']!=null):[];
 const fingerprint=frame.eventListAvailable?hash([events,verifiedKinds]):null;
 return {id,details:clean,events,verifiedKinds,verificationHoldKinds:[...heldKinds],
  timelineAvailable:frame.eventListAvailable, timelineSignature:fingerprint,
  summarySignature:hash(clean)};
}

/** One latest match row plus independently keyed events, not a frame per second. */
export function createZizobetHistoryArchive({database=pool,now=()=>new Date()}={}){
 const seen=new Map();
 return async function archive(matchId,data,row={},{observedAt=null}={}){
  const state=projectZizobetHistory(matchId,data,row);
  if(!state)return {stored:false,reason:'INVALID_MATCH'};
  const {id,details,events,verifiedKinds,timelineAvailable,timelineSignature,summarySignature,verificationHoldKinds}=state;
  const prior=seen.get(id);
  const unchanged=prior?.summary===summarySignature&&
    (!timelineAvailable||prior.timeline===timelineSignature);
  // Even a byte-for-byte unchanged final frame needs a SECOND observation
  // at a later time before its facts are eligible for financial settlement.
  // Archive rows can be deduplicated; evidence confirmation cannot.
  if(unchanged&&!verifiedKinds.length)return {stored:false,reason:'UNCHANGED'};
  const observed=new Date(observedAt??now());
  if(!Number.isFinite(observed.getTime()))throw Error('Invalid Zizobet observation time');
  const client=await database.connect();
  try{
   await client.query('begin');
   if(!unchanged)await client.query(
    "insert into app_zizobet_match_history(match_id,details,timeline_signature,observed_at) "+
    "values($1,$2::jsonb,$3,$4::timestamptz) on conflict(match_id) do update set "+
    "details=app_zizobet_match_history.details || excluded.details, "+
    "timeline_signature=coalesce(excluded.timeline_signature,app_zizobet_match_history.timeline_signature), "+
    "observed_at=excluded.observed_at",
    [id,JSON.stringify(details),timelineSignature,observed]);
   if(timelineAvailable&&prior?.timeline!==timelineSignature){
    if(events.length){
     await client.query(
      "insert into app_zizobet_match_incident(match_id,kind,provider_event_id,team,minute,sequence,detail,active,observed_at) "+
      "select $1,e.kind,e.id,e.team,e.minute,e.sequence,e.detail,true,$3::timestamptz "+
      "from jsonb_to_recordset($2::jsonb) as e(kind text,id text,team text,minute integer,sequence integer,detail jsonb) "+
      "on conflict(match_id,kind,provider_event_id) do update set "+
      "team=excluded.team,minute=excluded.minute,sequence=excluded.sequence, "+
      "detail=case when app_zizobet_match_incident.team=excluded.team and "+
      "app_zizobet_match_incident.minute=excluded.minute then "+
      "app_zizobet_match_incident.detail || excluded.detail else excluded.detail end, "+
      "active=true,observed_at=excluded.observed_at",
      [id,JSON.stringify(events.map(e=>({kind:e.kind,id:e.id,team:e.team,minute:e.minute,sequence:e.sequence,
       detail:Object.fromEntries(Object.entries(e).filter(([,v])=>v!==null))}))),observed]);
    }
   }
   // The verified fact store is the SINGLE canonical source for grading
   // goal/corner/card/foul contracts. The compact history above is a raw
   // forensic archive, not an alternative financial event ledger.
   let confirmedKinds=[];
   const frame=normalizeLiveFrame(data);
   for(const kind of verificationHoldKinds)delete frame.coverage[kind+'Through'];
   await invalidateContradictedEventCoverage(id,frame,client.query.bind(client),observed,
    verificationHoldKinds.length?{onlyKinds:verificationHoldKinds}:{});
   await client.query(
    "insert into app_match_event_source_state(match_id,provider,timeline_available,timeline_complete,timeline_truncated,reconciled_kinds,observed_at) "+
    "values($1,'zizobet',$2,$3,$4,$5::text[],$6::timestamptz) "+
    "on conflict(match_id,provider) do update set timeline_available=app_match_event_source_state.timeline_available OR excluded.timeline_available, "+
    "timeline_complete=excluded.timeline_complete,timeline_truncated=excluded.timeline_truncated, "+
    "reconciled_kinds=excluded.reconciled_kinds,observed_at=excluded.observed_at "+
    "where excluded.observed_at>=app_match_event_source_state.observed_at",
    [id,frame.eventListAvailable===true,frame.ended===true,frame.rawTimelineTruncated===true,verifiedKinds,observed]);
   if(verifiedKinds.length){
    await persistVerifiedEventFacts(id,frame,client.query.bind(client),observed);
    const {rows}=await client.query(
     "select kind,confirmed_at from app_match_event_coverage "+
     "where match_id=$1 and provider='zizobet' and observed_at=$2::timestamptz "+
     "and kind=any($3::text[])",[id,observed,verifiedKinds]);
    if(rows.length){
     await client.query(
      "update app_zizobet_match_history set evidence_observed_at=$2::timestamptz "+
      "where match_id=$1",[id,observed]);
     confirmedKinds=rows.filter(row=>row.confirmed_at!=null).map(row=>row.kind);
    }
   }
   // Keep removed incidents provisional until the corrected primary timeline is
   // confirmed. The first matching live sample is not enough to call a VAR.
   for(const {kind,ids} of confirmedZizobetRetirementPlan(events,confirmedKinds)){
    await client.query(
     "update app_zizobet_match_incident set active=false,observed_at=$3::timestamptz "+
     "where match_id=$1 and kind=$2 and active and not(provider_event_id=any($4::text[]))",
     [id,kind,observed,ids]);
   }
   await client.query('commit');
   seen.set(id,{summary:summarySignature,timeline:timelineSignature??prior?.timeline??null});
   if(seen.size>10000)seen.delete(seen.keys().next().value);
   return {stored:!unchanged,eventCount:events.length,verifiedKinds,confirmedKinds,verificationHoldKinds,
    ...(unchanged?{reason:'EVIDENCE_REOBSERVED'}:{})};
  }catch(error){await client.query('rollback').catch(()=>{});throw error;}
  finally{client.release();}
 };
}
export const archiveZizobetMatchHistory=createZizobetHistoryArchive();


/**
 * Persist the exact primary timeline sent through match:info to the frontend.
 *
 * These rows are an append-only observational archive. A live socket update can
 * contain a retained/partial timeline, so it must never deactivate incidents
 * that are absent from that update. This function deliberately does NOT write
 * app_match_event_fact or app_match_event_coverage: only a separately
 * reconciled Zizobet TimeLines sample may become financial settlement evidence.
 */
export function createObservedZizobetTimelineArchive({database=pool,now=()=>new Date()}={}){
 const seen=new Map();
 return async function archiveObservedTimeline(matchId,events,{observedAt=null}={}){
  const id=Number(matchId);
  if(!Number.isSafeInteger(id)||id<1||!Array.isArray(events)||!events.length)
   return {stored:0,eventCount:0,reason:'NO_VALID_EVENTS'};

  const byIdentity=new Map();
  const optionalNumber=value=>value==null||value===''?null:Number.isFinite(Number(value))?Number(value):null;
  for(const event of events){
   const type=String(event?.type??'').toLowerCase();
   const kind=type==='goal'?'goal':type==='corner'?'corner':
    type==='foul'?'foul':
    ['yellow_card','red_card','card'].includes(type)?'card':null;
   const team=event?.team==='home'||event?.team==='away'?event.team:null;
   const eventId=event?.id==null?'':String(event.id).trim();
   const minute=Number(event?.minute);
   if(!kind||!team||!eventId||!Number.isSafeInteger(minute)||minute<0||minute>130)continue;

   const explicitColor=String(event?.cardColor??'').toLowerCase();
   const cardColor=type==='yellow_card'?'yellow':type==='red_card'?'red':
    ['yellow','red'].includes(explicitColor)?explicitColor:null;
   const detail=Object.fromEntries(Object.entries({
    type,minuteLabel:event?.minuteLabel??null,providerMinuteLabel:event?.providerMinuteLabel??null,
    addedMinute:optionalNumber(event?.addedMinute),
    seconds:optionalNumber(event?.seconds),
    phase:event?.phase??null,text:event?.text??null,
    playerName:typeof event?.player==='string'?event.player.trim()||null:
     typeof event?.playerName==='string'?event.playerName.trim()||null:null,
    playerId:event?.playerId==null?null:String(event.playerId),
    cardColor,ownGoal:typeof event?.ownGoal==='boolean'?event.ownGoal:null,
    counterOrdinal:Number.isSafeInteger(Number(event?.counterOrdinal))&&Number(event.counterOrdinal)>0?Number(event.counterOrdinal):null,
    timestampQuality:event?.timestampQuality??null
   }).filter(([,value])=>value!==null&&value!==undefined));
   const sequence=Number.isSafeInteger(Number(event?.sequence))&&Number(event.sequence)>0?Number(event.sequence):null;
   byIdentity.set(kind+'|'+eventId,{kind,id:eventId,team,minute,sequence,detail});
  }
  const rows=[...byIdentity.values()];
  if(!rows.length)return {stored:0,eventCount:0,reason:'NO_VALID_EVENTS'};

  const signature=hash(rows.map(row=>[row.kind,row.id,row.team,row.minute,row.sequence,row.detail]));
  if(seen.get(id)===signature)return {stored:0,eventCount:rows.length,reason:'UNCHANGED'};
  const observed=new Date(observedAt??now());
  if(!Number.isFinite(observed.getTime()))throw new Error('Invalid observed Zizobet timeline timestamp');
  const client=await database.connect();
  try{
   await client.query('begin');
   const result=await client.query(
    "insert into app_zizobet_match_incident(match_id,kind,provider_event_id,team,minute,sequence,detail,active,observed_at) "+
    "select $1,e.kind,e.id,e.team,e.minute,e.sequence,e.detail,true,$3::timestamptz "+
    "from jsonb_to_recordset($2::jsonb) as e(kind text,id text,team text,minute integer,sequence integer,detail jsonb) "+
    "on conflict(match_id,kind,provider_event_id) do update set "+
    "team=excluded.team,minute=excluded.minute,sequence=coalesce(excluded.sequence,app_zizobet_match_incident.sequence),"+
    "detail=app_zizobet_match_incident.detail || excluded.detail,active=true,observed_at=excluded.observed_at "+
    "where app_zizobet_match_incident.team is distinct from excluded.team "+
    "or app_zizobet_match_incident.minute is distinct from excluded.minute "+
    "or app_zizobet_match_incident.sequence is distinct from coalesce(excluded.sequence,app_zizobet_match_incident.sequence) "+
    "or app_zizobet_match_incident.detail is distinct from (app_zizobet_match_incident.detail || excluded.detail) "+
    "or app_zizobet_match_incident.active=false",
    [id,JSON.stringify(rows),observed]);
   await client.query('commit');
   seen.set(id,signature);
   if(seen.size>10000)seen.delete(seen.keys().next().value);
   return {stored:result.rowCount??0,eventCount:rows.length};
  }catch(error){
   await client.query('rollback').catch(()=>{});
   throw error;
  }finally{client.release();}
 };
}

export const archiveObservedZizobetTimeline=createObservedZizobetTimelineArchive();
