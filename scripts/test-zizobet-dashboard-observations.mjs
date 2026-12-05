import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {classifyZizobetPhase,isAwaitingZizobetPenalty,isFinalZizobetMatch,shouldProcessFinalHistoryDetail} from '../server/zizobet/status.mjs';
assert.equal(classifyZizobetPhase({phaseLabel:'1st Half',clockMinute:46}),'first',
 'explicit first-half status wins over a rounded minute 46 clock');
assert.equal(classifyZizobetPhase({phaseLabel:'2nd Half',clockMinute:45}),'second',
 'explicit second-half status wins over a stale minute 45 clock');
assert.equal(classifyZizobetPhase({phaseLabel:'Half-time',clockMinute:45}),'first',
 'half-time keeps the phase that just ended');
import {enrichDashboardActors} from '../server/stats-providers/primary-actor-enrichment.mjs';
import {backupIncidents} from '../server/stats-providers/supplemental-incidents.mjs';
import {infoOf,mergeDashboardCounterPair} from '../server/zizobet/normalize.mjs';
import {gradePenaltyShootoutWinningMargin} from '../server/ledger/penalty-shootout.mjs';
import {dashboardFinishedResultParameters} from '../server/ledger/results.mjs';
import {gradeDashboardFinalCount} from '../server/ledger/match-event-facts.mjs';
import {
 archiveZizobetDashboardObservation,
 confirmZizobetDashboardObservationsFromTimeline,
 reconcileZizobetDashboardFinalObservations,
 dashboardPenaltyResultCandidate,
 dashboardPenaltyResultFromConfirmedObservations,
 reconcileZizobetDashboardPenaltyResults,
 listZizobetDashboardObservations
} from '../server/ledger/zizobet-dashboard-observations.mjs';

// Partial Dashboard frames must retain the last value for the unchanged team.
assert.deepEqual(mergeDashboardCounterPair({home:2,away:null},{home:0,away:1}),{home:2,away:1});
assert.deepEqual(mergeDashboardCounterPair({home:null,away:2},{home:2,away:1}),{home:2,away:2});
assert.deepEqual(mergeDashboardCounterPair({},{home:2,away:2}),{home:2,away:2});
assert.equal(mergeDashboardCounterPair({home:2,away:null},{}),null);

function fakeDatabase(){
 const observations=[],snapshots=[],frames=[],facts=[],coverage=[],sourceStates=[],finals=new Map(),watching=new Set();
 const client={
  async query(sql,args=[]){
   if(['begin','commit','rollback'].includes(sql))return {rowCount:0,rows:[]};
   if(sql.includes('pg_advisory_xact_lock'))return {rowCount:1,rows:[{}]};
   if(sql.startsWith('select * from app_zizobet_dashboard_snapshot')){
    const id=Number(args[0]);
    const row=snapshots.filter(x=>x.match_id===id).sort((a,b)=>Date.parse(b.observed_at)-Date.parse(a.observed_at))[0]??null;
    return {rowCount:row?1:0,rows:row?[row]:[]};
   }
   if(sql.startsWith('insert into app_zizobet_dashboard_snapshot')){
    const [matchId,key,observedAt,clockMinute,clockSecond,phase,finished,
     scoreHome,scoreAway,cornersHome,cornersAway,yellowHome,yellowAway,redHome,redAway,
     foulsHome,foulsAway,payload]=args;
    if(snapshots.some(row=>row.snapshot_key===key))return {rowCount:0,rows:[]};
    const row={id:snapshots.length+1,match_id:Number(matchId),snapshot_key:key,
     observed_at:observedAt,observed_clock_minute:clockMinute,observed_clock_second:clockSecond,
     phase,finished,score_home:scoreHome,score_away:scoreAway,corners_home:cornersHome,
     corners_away:cornersAway,yellow_home:yellowHome,yellow_away:yellowAway,
     red_home:redHome,red_away:redAway,fouls_home:foulsHome,fouls_away:foulsAway,
     payload:JSON.parse(payload)};
    snapshots.push(row);
    return {rowCount:1,rows:[{id:row.id}]};
   }
   if(sql.startsWith('insert into app_zizobet_dashboard_observation')&&sql.includes("values($1,$2,'event'")){
    const [matchId,key,kind,team,color,observedAt,clockMinute,clockSecond,beforeCount,afterCount,
     ordinal,phase,displayMinute,eventMinute,eventSeconds,eventId,player,canonicalEventId]=args;
    const payloadText=[...args].reverse().find(value=>
     typeof value==='string'&&value.trim().startsWith('{'))??null;
    if(observations.some(row=>row.observation_key===key))return {rowCount:0,rows:[]};
    const row={id:observations.length+1,match_id:Number(matchId),observation_key:key,
     observation_type:'event',kind,team,card_color:color,observed_at:observedAt,
     observed_clock_minute:clockMinute,observed_clock_second:clockSecond,before_count:beforeCount,
     after_count:afterCount,counter_ordinal:ordinal,phase,display_minute:displayMinute,
     minute_source:'zizobet_timeline',event_minute:eventMinute,event_seconds:eventSeconds,
     provider_event_id:eventId,player_name:player,status:'timeline-confirmed',
     confirmation_source:'ZIZOBET_TIMELINE',canonical_event_id:canonicalEventId,
     primary_source:'zizobet-timeline',final_confirmation:null,final_confirmed_at:null,
     payload:payloadText?JSON.parse(payloadText):{}};
    observations.push(row);
    return {rowCount:1,rows:[{id:row.id}]};
   }
   if(sql.startsWith('insert into app_zizobet_dashboard_observation')){
    const [matchId,key,observationType,kind,team,color,observedAt,clockMinute,clockSecond,
     beforeCount,afterCount,ordinal,phase,displayMinute,eventMinute,eventSeconds,
     status,canonicalEventId,primarySource,payload]=args;
    if(observations.some(row=>row.observation_key===key))return {rowCount:0,rows:[]};
    const row={id:observations.length+1,match_id:Number(matchId),observation_key:key,
     observation_type:observationType,kind,team,card_color:color,observed_at:observedAt,
     observed_clock_minute:clockMinute,observed_clock_second:clockSecond,
     before_count:beforeCount,after_count:afterCount,counter_ordinal:ordinal,phase,
     display_minute:displayMinute,event_minute:eventMinute,event_seconds:eventSeconds,
     minute_source:'zizobet_dashboard',provider_event_id:null,player_name:null,
     retracted_at:null,retraction_reason:null,status,confirmation_source:null,
     canonical_event_id:canonicalEventId,primary_source:primarySource,
     final_confirmation:null,final_confirmed_at:null,payload:JSON.parse(payload)};
    observations.push(row);
    return {rowCount:1,rows:[{id:row.id}]};
   }
   if(sql.startsWith('select id,kind,card_color,observed_at')||sql.startsWith('select id,kind,team,card_color,observed_at')){
    const [matchId,kind]=args;
    const rows=observations.filter(row=>row.match_id===Number(matchId)&&row.kind===kind&&
     row.observation_type==='event'&&['confirmed-by-stable-dashboard','confirmed-by-final-result','timeline-confirmed'].includes(row.status))
     .map(row=>({...row}));
    return {rowCount:rows.length,rows};
   }
   if(sql.replace(/\s+/g,' ').trim().startsWith('select count(*) filter')){
    const [matchId,kind]=args;
    const rows=facts.filter(row=>row.match_id===Number(matchId)&&row.kind===kind&&row.active);
    return {rowCount:1,rows:[{
     home:rows.filter(row=>row.team==='home').length,away:rows.filter(row=>row.team==='away').length,
     yellow_home:rows.filter(row=>row.team==='home'&&row.card_color==='yellow').length,
     yellow_away:rows.filter(row=>row.team==='away'&&row.card_color==='yellow').length,
     red_home:rows.filter(row=>row.team==='home'&&row.card_color==='red').length,
     red_away:rows.filter(row=>row.team==='away'&&row.card_color==='red').length
    }]};
   }
   if(sql.startsWith('select count(*)::int as n')){
    const [matchId,kind]=args;
    const aggregate=sql.includes("observation_type='aggregate_dashboard_correction'");
    const rows=observations.filter(row=>row.match_id===Number(matchId)&&row.kind===kind&&
     (aggregate?row.observation_type==='aggregate_dashboard_correction'&&row.status!=='timeline-confirmed':
      row.observation_type==='event'&&['provisional','reversed','conflict','manual-review'].includes(row.status)));
    return {rowCount:1,rows:[{n:rows.length}]};
   }
   if(sql.startsWith('insert into app_match_event_fact')){
    const [matchId,eventId,kind,team,minute,seconds,player,color,phase,observationId,ordinal,minuteSource,clockMinute,clockSecond,canonicalEventId]=args;
    let row=facts.find(item=>item.match_id===Number(matchId)&&item.event_id===eventId&&item.kind===kind);
    if(!row){row={match_id:Number(matchId),event_id:eventId,kind};facts.push(row);}
    Object.assign(row,{team,minute,seconds,player_name:player,card_color:color,phase,
     dashboard_observation_id:Number(observationId),counter_ordinal:Number(ordinal),minute_source:minuteSource,
     source_clock_minute:clockMinute,source_clock_second:clockSecond,provider:'zizobet-dashboard',
     canonical_event_id:canonicalEventId,active:true});
    return {rowCount:1,rows:[]};
   }
   if(sql.startsWith('update app_match_event_fact set active=false')){
    const [observationId,observedAt]=args;
    const row=facts.find(item=>item.dashboard_observation_id===Number(observationId));
    if(row){row.active=false;row.observed_at=observedAt;}
    return {rowCount:row?1:0,rows:[]};
   }
   if(sql.startsWith('update app_match_event_fact f set')){
    const [observationId,minute,seconds,phase,player,observedAt,canonicalEventId]=args;
    const row=facts.find(item=>item.dashboard_observation_id===Number(observationId));
    const observation=observations.find(item=>item.id===Number(observationId));
    if(row)Object.assign(row,{
     minute:observation?.event_minute??observation?.display_minute??minute,
     seconds:observation?.event_seconds,
     phase:row.phase??phase,player_name:player??row.player_name,
     minute_source:observation?.minute_source??row.minute_source??'zizobet_timeline',
     canonical_event_id:canonicalEventId??row.canonical_event_id,
     active:true,observed_at:observedAt});
    return {rowCount:row?1:0,rows:[]};
   }
   if(sql.startsWith('insert into app_match_event_coverage')){
    const [matchId,kind,through,home,away,complete,observedAt,confirmedAt,cardColorsVerified,signature,confirmationSafe,
     dashboardHome,dashboardAway,yellowHome,yellowAway,redHome,redAway,countComplete,countConfirmedAt]=args;
    const row={match_id:Number(matchId),provider:'zizobet-dashboard',kind,through_minute:through,
     count_home:home,count_away:away,complete,observed_at:observedAt,confirmed_at:confirmationSafe?observedAt:null,
     card_colors_verified:cardColorsVerified,sample_signature:signature,
     dashboard_count_home:dashboardHome,dashboard_count_away:dashboardAway,
     dashboard_yellow_home:yellowHome,dashboard_yellow_away:yellowAway,
     dashboard_red_home:redHome,dashboard_red_away:redAway,
     dashboard_count_complete:countComplete,dashboard_count_confirmed_at:countConfirmedAt};
    const old=coverage.find(item=>item.match_id===Number(matchId)&&item.kind===kind);
    if(old)Object.assign(old,row);else coverage.push(row);
    return {rowCount:1,rows:[]};
   }
   if(sql.startsWith('insert into app_match_event_source_state')){
    const [matchId,complete,truncated,kind,observedAt]=args;
    const old=sourceStates.find(item=>item.match_id===Number(matchId));
    if(old){old.complete=complete;old.truncated=truncated;if(!old.kinds.includes(kind))old.kinds.push(kind);}
    else sourceStates.push({match_id:Number(matchId),complete,truncated,kinds:[kind],observed_at:observedAt});
    return {rowCount:1,rows:[]};
   }
   if(sql.startsWith('select id from app_zizobet_dashboard_observation')&&sql.includes("status='timeline-confirmed'")){
    const [matchId,kind,team,color,ordinal]=args;
    const rows=observations.filter(row=>row.match_id===Number(matchId)&&
     row.observation_type==='event'&&row.kind===kind&&row.team===team&&
     (row.card_color??'')===(color??'')&&row.counter_ordinal===ordinal&&
     row.status==='timeline-confirmed').sort((a,b)=>Date.parse(b.observed_at)-Date.parse(a.observed_at));
    return {rowCount:rows.length,rows:rows.slice(0,1).map(row=>({id:row.id}))};
   }
   if(sql.startsWith('select id from app_zizobet_dashboard_observation')&&sql.includes("status='timeline-confirmed'")){
    const [matchId,kind,team,color,ordinal]=args;
    const rows=observations.filter(row=>row.match_id===Number(matchId)&&
     row.observation_type==='event'&&row.kind===kind&&row.team===team&&
     (row.card_color??'')===(color??'')&&row.counter_ordinal===ordinal&&
     row.status==='timeline-confirmed').sort((a,b)=>Date.parse(b.observed_at)-Date.parse(a.observed_at));
    return {rowCount:rows.length,rows:rows.slice(0,1).map(row=>({id:row.id}))};
   }
   if(sql.startsWith('select id,kind,team,card_color,counter_ordinal,status')){
    const [matchId,kinds]=args;
    const rows=observations.filter(row=>row.match_id===Number(matchId)&&
     row.observation_type==='event'&&kinds.includes(row.kind)&&
     ['reversed','conflict'].includes(row.status)).map(row=>({...row}));
    return {rowCount:rows.length,rows};
   }
   if(sql.startsWith('select id,kind,team,card_color,before_count')){
    const [matchId]=args;
    const rows=observations.filter(row=>row.match_id===Number(matchId)&&
     row.observation_type==='aggregate_dashboard_correction'&&['manual-review','confirmed-by-final-result'].includes(row.status)).map(row=>({...row}));
    return {rowCount:rows.length,rows};
   }
   if(sql.startsWith('update app_zizobet_dashboard_observation')&&sql.includes("ZIZOBET_TIMELINE_RANGE")){
    const [id,correction,updatedAt]=args;
    const row=observations.find(item=>item.id===Number(id));
    if(row){row.status='timeline-confirmed';row.confirmation_source='ZIZOBET_TIMELINE_RANGE';
     row.correction=[...(row.correction??[]),JSON.parse(correction)];row.updated_at=updatedAt;}
    return {rowCount:row?1:0,rows:[]};
   }
   if(sql.startsWith('update app_zizobet_dashboard_observation')){
    if(sql.includes("ZIZOBET_TIMELINE_RECONCILIATION")&&sql.includes("returning id")){
     const [id,updatedAt,correction]=args;
     const row=observations.find(item=>item.id===Number(id));
     if(row){
      row.status='reversed';row.confirmation_source='ZIZOBET_TIMELINE_RECONCILIATION';
      row.final_confirmation=null;row.final_confirmed_at=null;
      row.retracted_at=row.retracted_at??updatedAt;
      row.retraction_reason=sql.includes('superseded_by_current_timeline_event')
       ?'superseded_by_current_timeline_event':'timeline_confirms_dashboard_reversal';
      row.correction=[...(row.correction??[]),JSON.parse(correction)];row.updated_at=updatedAt;
     }
     return {rowCount:row?1:0,rows:row?[{id:row.id}]:[]};
    }
    if(sql.includes("confirmation_source='ZIZOBET_TIMELINE'")){
     const [matchId,kind,team,color,ordinal,minute,seconds,eventId,player,phase,updatedAt]=args;
     const row=observations.filter(x=>x.match_id===Number(matchId)&&x.observation_type==='event'&&
      x.kind===kind&&x.team===team&&(x.card_color??'')===(color??'')&&x.counter_ordinal===ordinal&&
      ['provisional','confirmed-by-stable-dashboard','confirmed-by-final-result','reversed','conflict'].includes(x.status))
      .sort((a,b)=>Math.abs(Number(a.display_minute??a.observed_clock_minute??minute)-minute)-
       Math.abs(Number(b.display_minute??b.observed_clock_minute??minute)-minute)||
       Math.abs(Number(a.observed_clock_second??0)-Number(seconds??0)%60)-
       Math.abs(Number(b.observed_clock_second??0)-Number(seconds??0)%60)||
       Date.parse(b.observed_at)-Date.parse(a.observed_at))[0];
     if(row){
      row.status='timeline-confirmed';
      row.confirmation_source='ZIZOBET_TIMELINE';row.primary_source='zizobet-timeline';
      row.event_minute=minute;
      row.event_seconds=seconds;
      row.display_minute=row.display_minute??minute;
      row.minute_source='zizobet_timeline';
       row.payload={...(row.payload??{}),timelineConfirmation:{
        providerEventId:eventId,minute,seconds,playerName:player,phase,confirmedAt:updatedAt
       }};
      row.phase=phase??row.phase;row.provider_event_id=eventId;row.player_name=player;row.updated_at=updatedAt;
     }
     return {rowCount:row?1:0,rows:row?[{status:row.status}]:[]};
    }
    if(sql.includes("retracted_at=case")){
     const [matchId,kind,team,color,correction,updatedAt,after]=args;
     const changed=observations.filter(row=>row.match_id===Number(matchId)&&row.observation_type==='event'&&
      row.kind===kind&&row.team===team&&(row.card_color??'')===(color??'')&&
      row.counter_ordinal>after&&['provisional','timeline-confirmed','confirmed-by-stable-dashboard','confirmed-by-final-result'].includes(row.status));
     for(const row of changed){
      const prior=row.status;row.status=prior==='provisional'?'reversed':'conflict';
      row.confirmation_source='ZIZOBET_DASHBOARD_CORRECTION';
      row.final_confirmation=null;row.final_confirmed_at=null;
      row.retracted_at=prior==='provisional'?updatedAt:row.retracted_at;
      row.retraction_reason=prior==='provisional'?'dashboard_reversal':'dashboard_reversal_after_confirmation';
      row.correction=[...(row.correction??[]),JSON.parse(correction)];
     }
     return {rowCount:changed.length,rows:changed.map(row=>({id:row.id}))};
    }
    if(sql.includes("where match_id=$1 and kind='goal'")&&sql.includes("status='conflict'")){
     const [matchId,team,detail,updatedAt]=args;
     const changed=observations.filter(row=>row.match_id===Number(matchId)&&row.kind==='goal'&&
      row.team===team&&row.observation_type==='event'&&row.status==='provisional');
     for(const row of changed){row.status='conflict';row.confirmation_source='ZIZOBET_DASHBOARD_CORRECTION';row.updated_at=updatedAt;}
     return {rowCount:changed.length,rows:changed.map(row=>({id:row.id}))};
    }
    if(sql.includes("set status='confirmed-by-final-result'")){
     const row=observations.find(item=>item.id===args[0]&&['provisional','manual-review'].includes(item.status));
     if(row){row.status='confirmed-by-final-result';row.confirmation_source='RESULT_FT+ZIZOBET_FINAL_STATS';
     row.final_confirmation='RESULT_FT+ZIZOBET_FINAL_STATS';
     row.final_confirmed_at='2026-12-01T09:00:00.000Z';}
     return {rowCount:row?1:0,rows:[]};
    }
    if(sql.includes("stable_snapshot_count=stable_snapshot_count+1")){
     const [matchId,kind,team,color,updatedAt,ordinal,minimumSnapshots]=args;
     const changed=observations.filter(row=>row.match_id===Number(matchId)&&
      row.observation_type==='event'&&row.kind===kind&&row.team===team&&
      (row.card_color??'')===(color??'')&&row.counter_ordinal<=ordinal&&
      row.status==='provisional'&&Date.parse(row.observed_at)<Date.parse(updatedAt));
     for(const row of changed){
      row.stable_snapshot_count=(row.stable_snapshot_count??0)+1;
      if(row.stable_snapshot_count>=minimumSnapshots&&
         Date.parse(updatedAt)-Date.parse(row.observed_at)>=25000){
       row.status='confirmed-by-stable-dashboard';
       row.confirmation_source='ZIZOBET_DASHBOARD_STABLE_SNAPSHOT';
      }
      row.updated_at=updatedAt;
     }
     return {rowCount:changed.length,rows:changed.map(row=>({id:row.id}))};
    }
    if(sql.includes("RESULT_FT_DASHBOARD_MISMATCH")){
     const row=observations.find(item=>item.id===args[0]&&['provisional','manual-review'].includes(item.status));
     if(row){row.status='conflict';row.confirmation_source='RESULT_FT_DASHBOARD_MISMATCH';
      row.final_confirmation=null;row.final_confirmed_at=null;}
     return {rowCount:row?1:0,rows:[]};
    }
    throw Error('Unexpected Dashboard UPDATE: '+sql);
   }
   if(sql.replace(/\s+/g,' ').trim().startsWith('select count(*)::int as revision from app_zizobet_dashboard_observation')){
    const revision=observations.filter(row=>row.match_id===Number(args[0])&&
     ['reversed','conflict'].includes(row.status)).length;
    return {rowCount:1,rows:[{revision}]};
   }
   if(sql.startsWith('select 1 from app_ticket_line'))return {rowCount:watching.has(Number(args[0]))?1:0,rows:[]};
   if(sql.startsWith('insert into app_live_event_frame')){
    frames.push({match_id:Number(args[0]),fingerprint:args[1],payload:JSON.parse(args[2]),observed_at:args[3]});
    return {rowCount:1,rows:[]};
   }
   if(sql.startsWith('insert into app_live_event_cursor'))return {rowCount:1,rows:[]};
   if(sql.includes('from app_zizobet_dashboard_snapshot s')&&sql.includes('join app_match_result r')){
    const rows=snapshots.filter(snapshot=>snapshot.finished===true&&finals.has(snapshot.match_id))
     .sort((a,b)=>a.match_id-b.match_id||Date.parse(b.observed_at)-Date.parse(a.observed_at))
     .filter((row,index,all)=>index===all.findIndex(item=>item.match_id===row.match_id))
     .map(snapshot=>({match_id:snapshot.match_id,...finals.get(snapshot.match_id)}));
    return {rowCount:rows.length,rows};
   }
   if(sql.includes("from app_match_result where match_id=$1 and source='ZIZOBET'")){
    const row=finals.get(Number(args[0]))??null;
    return {rowCount:row?1:0,rows:row?[row]:[]};
   }
   if(sql.includes('from app_zizobet_dashboard_observation o')&&sql.includes('join app_match_result r')){
    const rows=observations.filter(row=>['provisional','confirmed-by-stable-dashboard','manual-review'].includes(row.status)).flatMap(row=>{
     const result=finals.get(row.match_id);
     return result?[{
      match_id:row.match_id,id:row.id,kind:row.kind,team:row.team,card_color:row.card_color,
      counter_ordinal:row.counter_ordinal,observation_type:row.observation_type,after_count:row.after_count,
      ...result
     }]:[];
    });
    return {rowCount:rows.length,rows};
   }
   if(sql.startsWith('select o.id,o.observation_type,o.kind,o.team,o.card_color,o.observed_at')){
    const [matchId,limit]=args;
    const rows=observations.filter(row=>row.match_id===Number(matchId)).slice(0,Number(limit)).map(row=>{
     const fact=facts.find(item=>item.match_id===Number(matchId)&&
      item.dashboard_observation_id===row.id&&item.provider==='zizobet-dashboard'&&item.active);
     return {...row,
      supplemental_own_goal:fact?.supplemental_own_goal??null,
      supplemental_penalty:fact?.supplemental_penalty??null,
      supplemental_method_provider:fact?.supplemental_method_provider??null,
      supplemental_method_verified:fact?.supplemental_method_verified??false,
      supplemental_method_conflict:fact?.supplemental_method_conflict??false};
    });
    return {rowCount:rows.length,rows};
   }
   throw Error('Unexpected Dashboard SQL: '+sql.slice(0,180));
  },
  release(){}
 };
 return {
  observations,snapshots,frames,facts,coverage,sourceStates,finals,watching,
  async connect(){return client;},
  async query(sql,args){return client.query(sql,args);}
 };
}

const db=fakeDatabase();
const at=(seconds)=>new Date(Date.parse('2026-12-01T09:00:00.000Z')+seconds*1000).toISOString();
const snapshot=(matchId,seconds,clock,score,counters,finished=false)=>archiveZizobetDashboardObservation({
 matchId,source:'zizobet-dashboard',observedAt:at(seconds),
 observedClock:{minute:clock,second:seconds%60},phase:clock<45?'first':'second',
 finished,score,counters
},{database:db});

// 1. The zero baseline is saved at kickoff; a goal, corner and yellow card
// are discovered and archived from the next live Dashboard snapshot, without
// waiting for minute 88 and without requiring an active ticket.
let first=await snapshot(8801,0,0,{home:0,away:0},{
 corner:{home:0,away:0},yellow:{home:0,away:0},red:{home:0,away:0}
});
assert.equal(first.snapshots,1);
assert.equal(first.frames,0);
const second=await snapshot(8801,725,12,{home:1,away:0},{
 corner:{home:1,away:0},yellow:{home:1,away:0},red:{home:0,away:0}
});
assert.equal(second.snapshots,1);
assert.equal(second.stored,3);
assert.deepEqual(second.changes.map(change=>[change.kind,change.kind==='card'?change.cardColor:change.team,change.delta]),[
 ['goal','home',1],['corner','home',1],['card','yellow',1]
 ],'durable Dashboard deltas are the shared source for notifications and ticket-scoped enrichment');
assert.equal(db.snapshots.filter(x=>x.match_id===8801).length,2);
const goal=db.observations.find(row=>row.match_id===8801&&row.kind==='goal');
assert.equal(goal.status,'provisional');
assert.equal(goal.canonical_event_id,'zizobet:8801:goal:home:none:1');
assert.equal(goal.primary_source,'zizobet-dashboard');
assert.equal(goal.display_minute,12);
assert.equal(goal.event_minute,12,'Dashboard-supplied event minute is stored in the canonical event-time field');
assert.equal(goal.event_seconds,12*60+5,'Dashboard match-clock seconds are stored as elapsed event seconds');
assert.equal(goal.minute_source,'zizobet_dashboard');

// 2. Two corners observed during the same match minute remain distinct,
// because their counter ordinal and their observation records differ.
const third=await snapshot(8801,735,12,{home:1,away:0},{
 corner:{home:2,away:0},yellow:{home:1,away:0},red:{home:0,away:0}
});
const corners=db.observations.filter(row=>row.match_id===8801&&row.kind==='corner'&&row.observation_type==='event');
assert.deepEqual(third.changes.map(change=>[change.kind,change.team,change.delta]),[
 ['corner','home',1]
 ],'each new Dashboard counter increment produces one durable notification delta');
assert.equal(corners.length,2);
assert.deepEqual(corners.map(row=>row.counter_ordinal),[1,2]);
assert.equal(corners[0].observed_clock_minute,corners[1].observed_clock_minute);

// 3. A fully reconciled Timeline enriches the same Dashboard event and
// replaces the delayed Dashboard observation clock with the precise event time.
const timeline=await confirmZizobetDashboardObservationsFromTimeline(8801,[{
 id:'provider-goal-12',type:'goal',team:'home',minute:12,seconds:12*60+18,player:'Player From Timeline',phase:'first'
}],{database:db,now:()=>new Date(at(750))});
assert.equal(timeline.confirmed,1);
assert.equal(goal.status,'timeline-confirmed');
assert.equal(goal.canonical_event_id,'zizobet:8801:goal:home:none:1');
assert.equal(goal.primary_source,'zizobet-timeline');
assert.equal(goal.event_minute,12);
assert.equal(goal.event_seconds,12*60+18,
 'Timeline confirmation replaces the delayed Dashboard second with the exact provider event second');
assert.equal(goal.display_minute,12);
assert.equal(goal.minute_source,'zizobet_timeline',
 'A reconciled Timeline becomes the authoritative occurrence clock');
assert.equal(goal.payload.timelineConfirmation.seconds,12*60+18,
 'The exact Timeline clock remains available as confirmation evidence');
assert.equal(goal.provider_event_id,'provider-goal-12');
assert.equal(goal.player_name,'Player From Timeline');
assert.equal(db.observations.filter(row=>row.match_id===8801&&row.kind==='goal').length,1);

// 3a. A complete counter list is not enough if the Timeline places an event
// after the Dashboard's current match clock. Keep the observation provisional.
await snapshot(990001,0,0,{home:0,away:0},{corner:{home:0,away:0}});
await snapshot(990001,120,2,{home:0,away:0},{corner:{home:1,away:0}});
const futureTimeline=await confirmZizobetDashboardObservationsFromTimeline(990001,[
 {id:'future-corner',type:'corner',team:'home',minute:10,seconds:10*60+2}
],{database:db,now:()=>new Date(at(130))});
assert.equal(futureTimeline.confirmed,0,'future-dated Timeline rows cannot confirm a Dashboard incident');
assert.equal(db.observations.find(row=>row.match_id===990001&&row.kind==='corner').status,'provisional');

// 3b. If the reconciled Timeline supplies no seconds, do not fall back to the
// inaccurate Dashboard observation second.
await snapshot(990002,0,0,{home:0,away:0},{corner:{home:0,away:0}});
await snapshot(990002,120,2,{home:0,away:0},{corner:{home:1,away:0}});
await confirmZizobetDashboardObservationsFromTimeline(990002,[
 {id:'minute-only-corner',type:'corner',team:'home',minute:2,seconds:null}
],{database:db,now:()=>new Date(at(130))});
const minuteOnlyCorner=db.observations.find(row=>row.match_id===990002&&row.kind==='corner');
assert.equal(minuteOnlyCorner.status,'timeline-confirmed');
assert.equal(minuteOnlyCorner.minute_source,'zizobet_timeline');
assert.equal(minuteOnlyCorner.event_seconds,null,
 'missing Timeline seconds must not expose the delayed Dashboard second');

// 4. VAR reversal before Timeline: keep the audit row, retract it from
// active evidence and store the exact correction clock.
await snapshot(8802,0,0,{home:0,away:0},{corner:{home:0,away:0}});
await snapshot(8802,60,1,{home:1,away:0},{corner:{home:0,away:0}});
const provisionalVar=db.observations.find(row=>row.match_id===8802&&row.kind==='goal');
await snapshot(8802,90,1,{home:0,away:0},{corner:{home:0,away:0}});
assert.equal(provisionalVar.status,'reversed');
assert.equal(provisionalVar.retraction_reason,'dashboard_reversal');
assert.equal(new Date(provisionalVar.retracted_at).toISOString(),at(90));

// 5. A previously stable Dashboard fact is removed from active financial evidence
// when the next primary Dashboard counter reverses it.
await snapshot(8808,0,0,{home:0,away:0},{corner:{home:0,away:0}});
await snapshot(8808,60,1,{home:0,away:0},{corner:{home:1,away:0}});
await snapshot(8808,75,1,{home:0,away:0},{corner:{home:1,away:0}});
const earlyStableCorner=db.observations.find(row=>row.match_id===8808&&row.kind==='corner');
assert.equal(earlyStableCorner.status,'provisional',
 'one unchanged follow-up snapshot must not confirm the Dashboard event');
await snapshot(8808,90,1,{home:0,away:0},{corner:{home:1,away:0}});
await snapshot(8808,105,1,{home:0,away:0},{corner:{home:1,away:0}});
await snapshot(8808,120,1,{home:0,away:0},{corner:{home:1,away:0}});
await snapshot(8808,135,1,{home:0,away:0},{corner:{home:1,away:0}});
const stableCorner=db.observations.find(row=>row.match_id===8808&&row.kind==='corner');
const stableFact=db.facts.find(row=>row.dashboard_observation_id===stableCorner.id);
assert.equal(stableCorner.stable_snapshot_count,5);
assert.equal(stableCorner.status,'confirmed-by-stable-dashboard');
assert.ok(stableFact?.active,JSON.stringify({stableCorner,facts:db.facts.filter(row=>row.match_id===8808),observations:db.observations.filter(row=>row.match_id===8808)}));
await snapshot(8808,150,1,{home:0,away:0},{corner:{home:0,away:0}});
assert.equal(stableCorner.status,'conflict');
assert.equal(stableFact.active,false,'reversed Dashboard fact must not remain settleable');
assert.equal(db.coverage.find(row=>row.match_id===8808&&row.kind==='corner')?.confirmed_at,null,
 'conflicting chronology must not publish a confirmed coverage timestamp');

// A complete zero-event Timeline clears a Dashboard VAR conflict but keeps
// its old observation as a retracted audit row, not an active event.
await snapshot(8814,0,0,{home:0,away:0},{corner:{home:0,away:0}});
await snapshot(8814,60,1,{home:1,away:0},{corner:{home:0,away:0}});
await snapshot(8814,61,1,{home:1,away:0},{corner:{home:0,away:0}});
const varGoal=db.observations.find(row=>row.match_id===8814&&row.kind==='goal');
const varFact=db.facts.find(row=>row.dashboard_observation_id===varGoal.id);
assert.equal(varGoal.status,'provisional',
 'a single unchanged snapshot must leave an event provisional');
assert.equal(varFact,undefined,
 'a still-provisional Dashboard event is not promoted into an active settlement fact');
await snapshot(8814,65,1,{home:0,away:0},{corner:{home:0,away:0}});
assert.equal(varGoal.status,'reversed',
 'a correction received before the stable window retracts the provisional event without a false conflict');
assert.equal(varFact,undefined);
const emptyTimeline=await confirmZizobetDashboardObservationsFromTimeline(8814,[],{
 database:db,confirmedKinds:['goal'],now:()=>new Date(at(70))
});
assert.equal(emptyTimeline.conflicts,1);
assert.equal(varGoal.status,'reversed');
assert.equal(varGoal.retraction_reason,'timeline_confirms_dashboard_reversal');
assert.equal(varFact,undefined);
assert.equal(db.coverage.find(row=>row.match_id===8814&&row.kind==='goal')?.count_home,0);

// A replacement event with the same counter ordinal must attach to the newer
// Dashboard observation nearest its Timeline minute, not resurrect the old VAR row.
await snapshot(8815,0,0,{home:0,away:0},{corner:{home:0,away:0}});
await snapshot(8815,60,1,{home:1,away:0},{corner:{home:0,away:0}});
await snapshot(8815,61,1,{home:1,away:0},{corner:{home:0,away:0}});
const oldGoal=db.observations.find(row=>row.match_id===8815&&row.kind==='goal');
const oldFact=db.facts.find(row=>row.dashboard_observation_id===oldGoal.id);
await snapshot(8815,65,1,{home:0,away:0},{corner:{home:0,away:0}});
assert.equal(oldGoal.status,'reversed');
assert.equal(oldFact,undefined,
 'a Dashboard event retracted before stability never becomes a settlement fact');
await snapshot(8815,75,75,{home:1,away:0},{corner:{home:0,away:0}});
await snapshot(8815,76,76,{home:1,away:0},{corner:{home:0,away:0}});
const newGoal=db.observations.filter(row=>row.match_id===8815&&row.kind==='goal'&&row.id!==oldGoal.id)
 .sort((a,b)=>b.id-a.id)[0];
assert.ok(newGoal);
const replacementTimeline=await confirmZizobetDashboardObservationsFromTimeline(8815,[{
 id:'replacement-goal',type:'goal',team:'home',minute:75,seconds:4507,player:'Replacement Scorer'
}],{database:db,confirmedKinds:['goal'],now:()=>new Date(at(80))});
assert.equal(replacementTimeline.confirmed,1);
assert.equal(newGoal.status,'timeline-confirmed');
assert.equal(newGoal.event_minute,75);
assert.equal(oldGoal.status,'reversed');
assert.equal(db.facts.filter(row=>row.match_id===8815&&row.kind==='goal'&&row.active).length,1);
assert.equal(db.facts.find(row=>row.match_id===8815&&row.dashboard_observation_id===newGoal.id)?.minute,75);

// 6. A multi-goal score jump is an aggregate correction, not invented
// individual goals at one clock. It waits for Timeline/final reconciliation.
await snapshot(8803,0,0,{home:0,away:0},{corner:{home:0,away:0}});
await snapshot(8803,120,2,{home:2,away:1},{corner:{home:0,away:0}});
const jumpRows=db.observations.filter(row=>row.match_id===8803&&row.kind==='goal');
assert.equal(jumpRows.filter(row=>row.observation_type==='event').length,0);
assert.equal(jumpRows.filter(row=>row.observation_type==='aggregate_dashboard_correction').length,2);
assert.ok(jumpRows.every(row=>row.status==='manual-review'));
assert.ok(jumpRows.every(row=>row.event_minute==null&&row.event_seconds==null),
 'An aggregate correction has no single individual event time');

// 7. Final Zizobet result reconciles a late Dashboard goal without inventing
// a Timeline minute, scorer, or provider event ID.
await snapshot(8804,0,0,{home:0,away:0},{corner:{home:0,away:0}});
await snapshot(8804,5700,95,{home:1,away:0},{corner:{home:0,away:0}},true);
db.finals.set(8804,{
 home_score:1,away_score:0,corners_home:0,corners_away:0,cards_home:0,cards_away:0,
 statistics:{yellow:{home:0,away:0},red:{home:0,away:0}},source:'ZIZOBET'
});
const final=await reconcileZizobetDashboardFinalObservations({database:db});
assert.equal(final.confirmed,1);
const finalGoal=db.observations.find(row=>row.match_id===8804&&row.kind==='goal');
assert.equal(finalGoal.status,'confirmed-by-final-result');
assert.equal(finalGoal.final_confirmation,'RESULT_FT+ZIZOBET_FINAL_STATS');
assert.equal(finalGoal.final_confirmed_at,'2026-12-01T09:00:00.000Z');
assert.equal(finalGoal.canonical_event_id,'zizobet:8804:goal:home:none:1');
assert.equal(finalGoal.display_minute,95);
assert.equal(finalGoal.event_minute,95,
 'The Dashboard event clock is stored as event minute, not just a display label');
assert.equal(finalGoal.event_seconds,95*60,
 'Dashboard event seconds preserve the match-clock timestamp');
assert.equal(finalGoal.minute_source,'zizobet_dashboard');
assert.equal(finalGoal.provider_event_id,null);

// 8. Aggregate count corrections can be reconciled against authoritative FT totals,
// but remain aggregate evidence, never event-by-event chronology.
db.finals.set(8803,{
 home_score:2,away_score:1,corners_home:0,corners_away:0,cards_home:0,cards_away:0,
 statistics:{yellow:{home:0,away:0},red:{home:0,away:0}},source:'ZIZOBET'
});
const aggregateFinal=await reconcileZizobetDashboardFinalObservations({database:db});
assert.equal(aggregateFinal.confirmed,2);
assert.ok(jumpRows.every(row=>row.status==='confirmed-by-final-result'));

// 9. A complete Timeline can resolve a skipped Dashboard counter range without
// inventing clock times: each missing corner becomes a separate Timeline fact.
await snapshot(8809,0,0,{home:0,away:0},{corner:{home:0,away:0}});
await snapshot(8809,1200,20,{home:0,away:0},{corner:{home:2,away:1}});
const aggregateTimeline=await confirmZizobetDashboardObservationsFromTimeline(8809,[
 {id:'corner-home-1',type:'corner',team:'home',minute:4,seconds:4*60+20},
 {id:'corner-home-2',type:'corner',team:'home',minute:9,seconds:9*60+11},
 {id:'corner-away-1',type:'corner',team:'away',minute:10,seconds:10*60+2}
],{database:db,now:()=>new Date(at(130))});
assert.equal(aggregateTimeline.confirmed,3,'both home corners and the away corner become individual Timeline-confirmed events');
const resolvedAggregate=db.observations.find(row=>row.match_id===8809&&
 row.observation_type==='aggregate_dashboard_correction');
assert.equal(resolvedAggregate.status,'timeline-confirmed');
const recoveredCorners=db.observations.filter(row=>row.match_id===8809&&row.kind==='corner'&&
 row.team==='home'&&row.observation_type==='event');
assert.equal(recoveredCorners.length,2);
assert.deepEqual(recoveredCorners.map(row=>row.event_minute),[4,9]);
assert.ok(recoveredCorners.every(row=>row.minute_source==='zizobet_timeline'));
const recoveredAwayCorner=db.observations.find(row=>row.match_id===8809&&row.kind==='corner'&&
 row.team==='away'&&row.observation_type==='event');
assert.equal(recoveredAwayCorner.event_minute,10,
 'a reconciled Timeline replaces the delayed Dashboard-observed minute');
assert.equal(recoveredAwayCorner.event_seconds,10*60+2,
 'a reconciled Timeline replaces the delayed Dashboard-observed second');
assert.equal(recoveredAwayCorner.minute_source,'zizobet_timeline',
 'the reconciled Timeline owns the precise event clock');
assert.equal(recoveredAwayCorner.payload.timelineConfirmation.minute,10,
 'the precise Timeline minute remains available as confirmation evidence');
assert.equal(recoveredAwayCorner.payload.timelineConfirmation.seconds,10*60+2,
 'the precise Timeline seconds remain available as confirmation evidence');
assert.equal(new Date(db.coverage.find(row=>row.match_id===8809&&row.kind==='corner')?.confirmed_at).toISOString(),at(130));

// 10. A final-result conflict is limited to the affected Dashboard observation.
await snapshot(8805,0,0,{home:0,away:0},{corner:{home:0,away:0}});
await snapshot(8805,600,10,{home:0,away:1},{corner:{home:0,away:0}},true);
db.finals.set(8805,{
 home_score:0,away_score:0,corners_home:0,corners_away:0,cards_home:0,cards_away:0,
 statistics:{yellow:{home:0,away:0},red:{home:0,away:0}},source:'ZIZOBET'
});
await reconcileZizobetDashboardFinalObservations({database:db});
assert.equal(db.observations.find(row=>row.match_id===8805&&row.kind==='goal').status,'conflict');

// Final Zizobet counters can prove aggregate totals without inventing
// individual event minutes when Dashboard polls skipped multiple changes.
await snapshot(8812,90,0,{home:2,away:1},{
 corner:{home:2,away:1},yellow:{home:1,away:0},red:{home:0,away:1}
},true);
db.finals.set(8812,{
 home_score:2,away_score:1,corners_home:2,corners_away:1,
 cards_home:3,cards_away:1,source:'ZIZOBET',
 statistics:{yellow:{home:1,away:0},red:{home:0,away:1},fouls:{home:0,away:0}}
});
await reconcileZizobetDashboardFinalObservations({database:db});
const verifiedCornerCounts=db.coverage.find(row=>row.match_id===8812&&row.kind==='corner');
assert.equal(verifiedCornerCounts?.dashboard_count_complete,true);
assert.deepEqual([verifiedCornerCounts.dashboard_count_home,verifiedCornerCounts.dashboard_count_away],[2,1]);
const verifiedGoalCounts=db.coverage.find(row=>row.match_id===8812&&row.kind==='goal');
assert.equal(verifiedGoalCounts?.dashboard_count_complete,true,
 'A finished Dashboard goal counter reconciled to Zizobet FT proves full-time goal count markets');
assert.equal(verifiedGoalCounts?.complete,false,
 'Counter proof must not imply that individual goal chronology is complete');
assert.equal(db.facts.filter(row=>row.match_id===8812&&row.kind==='goal'&&row.active).length,0,
 'Aggregate goal proof never fabricates individual goal facts');
const verifiedCardCounts=db.coverage.find(row=>row.match_id===8812&&row.kind==='card');
assert.equal(verifiedCardCounts?.dashboard_count_complete,true);
assert.deepEqual([
 verifiedCardCounts.dashboard_yellow_home,verifiedCardCounts.dashboard_yellow_away,
 verifiedCardCounts.dashboard_red_home,verifiedCardCounts.dashboard_red_away
],[1,0,0,1]);
assert.equal(db.facts.filter(row=>row.match_id===8812&&row.kind==='corner'&&row.active).length,0,
 'A final aggregate counter proof must not fabricate per-event fact rows');

// Aggregate card totals remain verifiable when Zizobet provides the final
// total but omits the yellow/red split. This must not unlock color-specific bets.
await snapshot(8815,0,0,{home:0,away:0},{
 yellow:{home:0,away:0},red:{home:0,away:0},corner:{home:0,away:0}
});
await snapshot(8815,90,0,{home:0,away:0},{
 yellow:{home:2,away:1},red:{home:1,away:0},corner:{home:0,away:0}
},true);
const unclassifiedCard=db.observations.find(row=>row.match_id===8815&&row.kind==='card');
assert.ok(unclassifiedCard);
unclassifiedCard.card_color=null;
db.finals.set(8815,{
 home_score:0,away_score:0,corners_home:0,corners_away:0,
 cards_home:3,cards_away:1,source:'ZIZOBET',statistics:{}
});
await reconcileZizobetDashboardFinalObservations({database:db});
assert.equal(unclassifiedCard.status,'confirmed-by-final-result',
 'An unclassified card delta can be confirmed by the official aggregate card total');
const aggregateCardCoverage=db.coverage.find(row=>row.match_id===8815&&row.kind==='card');
assert.equal(aggregateCardCoverage?.dashboard_count_complete,true,
 'Dashboard yellow+red totals reconcile with Zizobet aggregate cards without requiring a color split');
assert.deepEqual([aggregateCardCoverage?.dashboard_count_home,aggregateCardCoverage?.dashboard_count_away],[3,1]);
assert.equal(aggregateCardCoverage?.complete,false,
 'A final aggregate card-count proof must not claim that its individual chronology is complete');

// A two-card event Timeline may remain incomplete while the independently
// verified Winbeast + FeedConstruct final counter proves the full card count.
// Aggregate markets use the confirmed count; color-qualified markets need the split.
const dashboardCardProofState={
 periodScopes:{extraTimeDetected:false},
 evidence:{eventCoverage:{'winbeast-feedconstruct:card':{
  dashboardCountHome:3,dashboardCountAway:1,
  dashboardYellowHome:2,dashboardYellowAway:0,
  dashboardRedHome:1,dashboardRedAway:1,
  dashboardCountComplete:true,dashboardCountConfirmedAt:at(3600)
 }}}
};
const dashboardCardResult={source:'WINBEAST_FEEDCONSTRUCT',cards_home:3,cards_away:1,
 statistics:{yellow:{home:2,away:0},red:{home:1,away:1}}};
assert.equal(await gradeDashboardFinalCount({
 market_name:'Total Cards',period:0,
 live_contract:{version:1,kind:'under',event:'card',threshold:2.5}
},dashboardCardResult,{canonicalState:dashboardCardProofState}),'LOST',
 'Total Cards Under 2.5 loses from the verified primary-provider 3-1 count despite incomplete event chronology');
assert.equal(await gradeDashboardFinalCount({
 market_name:'Total Cards',period:0,
 live_contract:{version:1,kind:'over',event:'card',threshold:2.5}
},dashboardCardResult,{canonicalState:dashboardCardProofState}),'WON',
 'Total Cards Over 2.5 wins from the same verified primary-provider final count');
assert.equal(await gradeDashboardFinalCount({
 market_name:'Total Yellow Cards',period:0,
 live_contract:{version:1,kind:'under',event:'card',cardColor:'yellow',threshold:2.5}
},dashboardCardResult,{canonicalState:dashboardCardProofState}),'WON',
 'Yellow-card markets use the separately confirmed yellow count');
assert.equal(await gradeDashboardFinalCount({
 market_name:'Total Red Cards',period:0,
 live_contract:{version:1,kind:'under',event:'card',cardColor:'red',threshold:0.5}
},dashboardCardResult,{canonicalState:dashboardCardProofState}),'LOST',
 'Red-card markets use the separately confirmed red count');

// A finished 0-0 match with no incident rows still gets an exact zero-count proof.
await snapshot(8813,90,0,{home:0,away:0},{corner:{home:0,away:0}},true);
db.finals.set(8813,{
 home_score:0,away_score:0,corners_home:0,corners_away:0,
 cards_home:0,cards_away:0,source:'ZIZOBET',
 statistics:{yellow:{home:0,away:0},red:{home:0,away:0},fouls:{home:0,away:0}}
});
await reconcileZizobetDashboardFinalObservations({database:db});
const zeroCornerCounts=db.coverage.find(row=>row.match_id===8813&&row.kind==='corner');
assert.equal(zeroCornerCounts?.dashboard_count_complete,true);
assert.deepEqual([zeroCornerCounts.dashboard_count_home,zeroCornerCounts.dashboard_count_away],[0,0]);

// 11. A match with no active ticket still has every Dashboard snapshot in durable storage.
await snapshot(8806,0,0,{home:0,away:0},{corner:{home:0,away:0}});
await snapshot(8806,60,1,{home:0,away:0},{corner:{home:1,away:0}});
assert.equal(db.snapshots.filter(row=>row.match_id===8806).length,2);
assert.equal(db.frames.some(row=>row.match_id===8806),false);

// 12. Generated anonymous Timeline fingerprints are not persisted as provider IDs.
await snapshot(8807,0,0,{home:0,away:0},{corner:{home:0,away:0}});
await snapshot(8807,60,1,{home:1,away:0},{corner:{home:0,away:0}});
const anonymous=await confirmZizobetDashboardObservationsFromTimeline(8807,[{
 id:'anonymous:internal-fingerprint',type:'goal',team:'home',minute:1,seconds:65,player:'Timeline Actor'
}],{database:db,now:()=>new Date(at(70))});
assert.equal(anonymous.confirmed,1);
assert.equal(db.observations.find(row=>row.match_id===8807&&row.kind==='goal').provider_event_id,null);

// 13. Admin reads include the new audit provenance, including corrections and retractions.
const audit=await listZizobetDashboardObservations(8802,{database:db});
assert.equal(audit.length,1);
assert.equal(audit[0].retractionReason,'dashboard_reversal');
assert.equal(audit[0].observationType,'event');
assert.ok(audit[0].canonicalEventId,'Admin/public audit returns canonical event id');
assert.equal(audit[0].primarySource,'zizobet-dashboard');
assert.equal(audit[0].finalConfirmation,null);


// 14. A yellow card that is later retracted is invalidated and never remains an active fact.
await snapshot(8816,0,0,{home:0,away:0},{
 yellow:{home:0,away:0},red:{home:0,away:0}
});
await snapshot(8816,60,1,{home:0,away:0},{
 yellow:{home:1,away:0},red:{home:0,away:0}
});
await snapshot(8816,61,1,{home:0,away:0},{
 yellow:{home:1,away:0},red:{home:0,away:0}
});
const retractedCard=db.observations.find(row=>row.match_id===8816&&row.kind==='card'&&row.card_color==='yellow');
const retractedCardFact=db.facts.find(row=>row.dashboard_observation_id===retractedCard.id);
assert.ok(retractedCard);
assert.equal(retractedCard.status,'provisional',
 'a single follow-up card snapshot must remain provisional');
await snapshot(8816,65,1,{home:0,away:0},{
 yellow:{home:0,away:0},red:{home:0,away:0}
});
assert.equal(retractedCard.status,'reversed',
 'a card corrected before the stable window is reversed rather than treated as a confirmed conflict');
assert.equal(retractedCardFact,undefined,
 'a provisional card event is not a settlement fact before stable confirmation');
const cardRetraction=await confirmZizobetDashboardObservationsFromTimeline(8816,[],{
 database:db,confirmedKinds:['card'],now:()=>new Date(at(70))
});
assert.equal(cardRetraction.conflicts,1);
assert.equal(retractedCard.status,'reversed');
assert.equal(retractedCardFact,undefined,
 'a provisional card event is not a settlement fact before stable confirmation');

// 15. Backup adapters preserve known penalty/own-goal flags but keep unknown data null.
const backupMethodRows=backupIncidents({events:[
 {type:'goal',team:'home',minute:24,own:false,penalty:true},
 {type:'goal',team:'away',minute:83}
]});
assert.equal(backupMethodRows[0].ownGoal,false);
assert.equal(backupMethodRows[0].penalty,true);
assert.equal(backupMethodRows[1].ownGoal,null);
assert.equal(backupMethodRows[1].penalty,null);

// 16. Secondary method facts are attached by canonical ordinal and never overwrite
// Zizobet's own_goal/penalty columns. A provider disagreement is flagged for review.
const methodWrites=[];
const methodEnrichment=await enrichDashboardActors(8817,'bsd',[
 {dashboard_observation_id:171,kind:'goal',team:'home',counter_ordinal:1,
  canonical_event_id:'zizobet:8817:goal:home:none:1',own_goal:null,penalty:null,
  supplemental_method_verified:false,player_name:null,active:true},
 {dashboard_observation_id:172,kind:'goal',team:'away',counter_ordinal:1,
  canonical_event_id:'zizobet:8817:goal:away:none:1',own_goal:null,penalty:null,
  supplemental_method_verified:false,player_name:null,active:true}
],[
 {kind:'goal',team:'home',minute:24,seconds:1487,ownGoal:false,penalty:true,sourceOrder:1},
 {kind:'goal',team:'away',minute:83,seconds:5030,ownGoal:true,penalty:false,playerName:'Own Goal Actor',sourceOrder:1}
],{execute:async(sql,args)=>{
 if(sql.includes('set supplemental_own_goal')){
  methodWrites.push({sql,args});
  return {rowCount:2,rows:[]};
 }
 if(sql.includes('set payload=coalesce(payload')){
  return {rowCount:1,rows:[]};
 }
 throw new Error('Unexpected goal-method enrichment write: '+sql);
}});
assert.equal(methodEnrichment.methodUpdated,4);
assert.equal(methodEnrichment.updated,0);
assert.equal(methodWrites.length,2);
assert.deepEqual(methodWrites.map(write=>write.args.slice(1,5)),[
 ['zizobet:8817:goal:home:none:1',false,true,'bsd'],
 ['zizobet:8817:goal:away:none:1',true,false,'bsd']
]);
assert.ok(methodWrites.every(write=>write.sql.includes('supplemental_method_conflict')));
assert.ok(methodWrites.every(write=>write.sql.includes("provider in ('zizobet','zizobet-dashboard')")));
assert.ok(methodWrites.every(write=>!write.sql.includes('set own_goal=')));
console.log('PASS secondary goal-method evidence: explicit flags only, canonical ordinal matching, conflicts audited, Zizobet fields untouched');

// Secondary actors attach by verified per-team event ordinal only; they never
// replace Dashboard minutes or manufacture incidents.
const actorWrites=[];
const actorResult=await enrichDashboardActors(8810,'bsd',[
 {dashboard_observation_id:101,kind:'goal',team:'home',counter_ordinal:1,minute:32,
  player_name:null,supplemental_verified:false,active:true},
 {dashboard_observation_id:102,kind:'goal',team:'home',counter_ordinal:2,minute:77,
  player_name:null,supplemental_verified:false,active:true},
 {dashboard_observation_id:103,kind:'card',team:'away',card_color:'yellow',counter_ordinal:1,minute:88,
  player_name:null,supplemental_verified:false,active:true}
],[
 {kind:'goal',team:'home',minute:30,seconds:12,playerName:'Scorer One'},
 {kind:'goal',team:'home',minute:75,seconds:5,playerName:'Scorer Two'},
 {kind:'card',team:'away',cardColor:'yellow',minute:80,seconds:31,playerName:'Booked Player'}
],{execute:async(sql,args)=>{
 actorWrites.push({sql,args});
 return {rowCount:1,rows:[]};
}});
assert.equal(actorResult.updated,3);
assert.deepEqual(actorWrites.filter(row=>row.sql.includes('update app_match_event_fact')).map(row=>({
 observationId:row.args[1],name:row.args[6],source:row.args[7]
})),[
 {observationId:101,name:'Scorer One',source:'bsd'},
 {observationId:102,name:'Scorer Two',source:'bsd'},
 {observationId:103,name:'Booked Player',source:'bsd'}
]);
const ambiguousActors=await enrichDashboardActors(8811,'bsd',[
 {dashboard_observation_id:111,kind:'goal',team:'home',counter_ordinal:1,active:true},
 {dashboard_observation_id:112,kind:'goal',team:'home',counter_ordinal:2,active:true}
],[
 {kind:'goal',team:'home',minute:60,playerName:'Unknown Order A'},
 {kind:'goal',team:'home',minute:60,playerName:'Unknown Order B'}
],{execute:async()=>{throw new Error('ambiguous actor order must not write');}});
assert.equal(ambiguousActors.updated,0);

// Existing primary names keep their ordinal in the complete event group. Only
// the missing second actor is written, never shifted into the first goal slot.
const partialWrites=[];
const partialActors=await enrichDashboardActors(8812,'bsd',[
 {dashboard_observation_id:121,kind:'goal',team:'home',counter_ordinal:1,
  player_name:'Primary Timeline Scorer',active:true},
 {dashboard_observation_id:122,kind:'goal',team:'home',counter_ordinal:2,
  player_name:null,active:true}
],[
 {kind:'goal',team:'home',minute:12,seconds:14,playerName:'Primary Timeline Scorer'},
 {kind:'goal',team:'home',minute:66,seconds:9,playerName:'Missing Secondary Scorer'}
],{execute:async(sql,args)=>{
 partialWrites.push({sql,args});
 return {rowCount:args[1]===122?1:0,rows:[]};
}});
assert.equal(partialActors.updated,1);
const partialFactWrites=partialWrites.filter(write=>write.sql.includes('update app_match_event_fact'));
const partialAuditWrites=partialWrites.filter(write=>write.sql.includes('update app_zizobet_dashboard_observation'));
assert.equal(partialFactWrites.length,1);
assert.equal(partialAuditWrites.length,1);
assert.equal(partialFactWrites[0].args[1],122);
assert.equal(partialFactWrites[0].args[6],'Missing Secondary Scorer');
console.log('PASS Dashboard actor enrichment: complete team/kind ordinals only, source provenance, ambiguous order rejected, primary actors preserved');

const awaitingPenaltyInfo=infoOf({match_id:8899,service:'LIVE'},
 {EventStatus:40,Score:'4:4'},
 {statuses:new Map([['1_40','Awaiting Penalty']])},{penaltyPhase:true});
assert.equal(awaitingPenaltyInfo.feedStatus,'Awaiting Penalty',
 'an unfinished penalty phase must not be relabelled as a completed match');
const carriedAwaitingInfo=infoOf({match_id:8899,service:'LIVE'},
 {EventStatus:40,Score:'4:4'},
 {statuses:new Map()},{penaltyPhase:true,awaitingPenaltyPhase:true});
assert.equal(carriedAwaitingInfo.feedStatus,'Awaiting Penalty',
 'the last known Awaiting Penalty state survives a temporarily missing status label');
const explicitShootoutInfo=infoOf({match_id:8899,service:'LIVE'},
 {EventStatus:40,Score:'8:7'},
 {statuses:new Map([['1_40','Penalty Shootout']])},
 {penaltyPhase:true,awaitingPenaltyPhase:false});
assert.equal(explicitShootoutInfo.feedStatus,'After Penalties',
 'an explicit completed shootout status overrides a previously awaiting state');
assert.equal(awaitingPenaltyInfo.homeScore,4);
assert.equal(awaitingPenaltyInfo.awayScore,4);
assert.equal(awaitingPenaltyInfo.penaltyShootoutScore,undefined);
assert.equal(isAwaitingZizobetPenalty(awaitingPenaltyInfo.feedStatus),true);
assert.equal(classifyZizobetPhase({phaseLabel:'Extra Time',clockMinute:117}),'extra_time',
 'Dashboard explicit Extra Time status is retained even at 117 minutes');
assert.equal(classifyZizobetPhase({phaseLabel:'1st Half of Extra Time',clockMinute:103}),'extra_time_1',
 'the explicit first extra-time half remains a separate phase');
assert.equal(classifyZizobetPhase({phaseLabel:'2nd Half of Extra Time',clockMinute:117}),'extra_time_2',
 'the explicit second extra-time half remains a separate phase');
assert.equal(classifyZizobetPhase({phaseLabel:'Awaiting Penalty',clockMinute:117}),'penalties',
 'Awaiting Penalty phase takes precedence over the frozen 117-minute match clock');
assert.equal(classifyZizobetPhase({phaseLabel:'Penalty Shootout',clockMinute:117}),'penalties',
 'Penalty Shootout is a separate phase from extra time');
assert.equal(classifyZizobetPhase({clockMinute:117}),'second',
 'Minute alone does not guess extra time or penalties when provider phase is absent');
assert.equal(classifyZizobetPhase({phaseLabel:'2nd Half of Extra Time',clockMinute:117,previousPhase:'second'}),'extra_time_2');
assert.equal(isFinalZizobetMatch({EventStatus:40},awaitingPenaltyInfo.feedStatus),false,
 'Awaiting Penalty is an active transition, not a completed match');
assert.equal(shouldProcessFinalHistoryDetail('ended',{EventStatus:40},awaitingPenaltyInfo.feedStatus),true,
 'Dashboard and Timeline refreshes continue while awaiting penalties');
const completedPenaltyInfo=infoOf({match_id:8899,service:'LIVE'},
 {EventStatus:40,Score:'8:7'},
 {statuses:new Map([['1_40','Penalty Shootout']])},{penaltyPhase:true});
assert.equal(completedPenaltyInfo.feedStatus,'After Penalties',
 'a completed shootout must publish a final status accepted by result archival');
assert.deepEqual(completedPenaltyInfo.penaltyShootoutScore,{home:8,away:7});
assert.equal(isFinalZizobetMatch({EventStatus:40},completedPenaltyInfo.feedStatus),true,
 'After Penalties is the terminal result state');
assert.equal(completedPenaltyInfo.homeScore,undefined,
 'shootout score must never overwrite the regular 90/120-minute result');
const penaltyBase={source:'ZIZOBET',home_team:'CE Europa',away_team:'Rayo Vallecano',home_score:4,away_score:4};
const penaltySnapshot={
 match_id:8899,observed_at:at(840),finished:true,phase:'penalties',
 payload:{finished:true,phase:'penalties',feedStatus:'After Penalties',homeTeam:'CE Europa',awayTeam:'Rayo Vallecano',score:{home:4,away:4},
  penaltyBaseScore:{home:4,away:4},penaltyScore:{home:4,away:3}}
};
const penaltyCandidate=dashboardPenaltyResultCandidate(penaltySnapshot,penaltyBase);
const awayByThreeLine={
 market_name:'Soccer Penalty shootout - Winning Margin',
 outcome_name:'Awayteam by 3+'
};
assert.equal(gradePenaltyShootoutWinningMargin(awayByThreeLine,{
 home_team:'CE Europa',away_team:'Rayo Vallecano',home_score:4,away_score:3
}),'LOST',
 'CE Europa 4–3 Rayo on penalties means Awayteam by 3+ loses; it must use the shootout score, not the 4–4 match score');
assert.deepEqual(penaltyCandidate,{
 homeTeam:'CE Europa',awayTeam:'Rayo Vallecano',homeScore:4,awayScore:3,
 baseHomeScore:4,baseAwayScore:4,source:'ZIZOBET',recovery:'explicit-penalty-phase',recordedAt:at(840)
});
assert.ok(dashboardPenaltyResultCandidate(penaltySnapshot,{
 ...penaltyBase,home_score:8,away_score:7
 }), 'an unverified stored 8-7 shootout scoreboard may be corrected to the 4-4 regular baseline');
assert.equal(dashboardPenaltyResultCandidate(penaltySnapshot,{
 ...penaltyBase,home_score:3,away_score:1
 }),null,'an unrelated stored match result must not be overwritten by shootout recovery');
assert.equal(dashboardPenaltyResultCandidate(penaltySnapshot,{...penaltyBase,home_score:3}),null,
 'a shootout snapshot must match the independently archived regular score');
assert.equal(dashboardPenaltyResultCandidate({...penaltySnapshot,finished:false},penaltyBase),null,
 'an in-progress shootout cannot be persisted as final');
assert.equal(dashboardPenaltyResultCandidate({...penaltySnapshot,
 payload:{...penaltySnapshot.payload,penaltyScore:{home:4,away:4}}},penaltyBase),null,
 'a tied shootout result is not decisive');
assert.equal(dashboardPenaltyResultCandidate({...penaltySnapshot,
 payload:{...penaltySnapshot.payload,feedStatus:'Awaiting Penalty',penaltyScore:{home:1,away:0}}},penaltyBase),null,
 'a non-tied interim shootout tally is not final while Zizobet still says Awaiting Penalty');
assert.equal(dashboardPenaltyResultCandidate(penaltySnapshot,null)?.homeTeam,'CE Europa',
 'Dashboard can archive the regular result from its explicit pre-shootout baseline when FT result capture was missed');
const persistedCalls=[];
let savedRegular=null,savedPenalty=null;
const penaltyDb={async query(sql,args=[]){
 persistedCalls.push({sql,args});
 if(sql.includes('select distinct on(s.match_id)')){
  return {rowCount:1,rows:[{match_id:8899,observed_at:at(840),finished:true,phase:'penalties',
   payload:penaltySnapshot.payload,home_team:null,away_team:null,home_score:null,away_score:null,
   result_source:null,finished_at:null,settled_at:null}]};
 }
 if(sql.startsWith('insert into app_match_result')){
  savedRegular={match_id:Number(args[0]),home_team:args[1],away_team:args[2],
   home_score:Number(args[3]),away_score:Number(args[4]),source:'ZIZOBET',finished_at:args[5],settled_at:null};
  return {rowCount:1,rows:[]};
 }
 if(sql.startsWith('select home_team,away_team,home_score,away_score,source,settled_at from app_match_result')){
  return {rowCount:savedRegular?1:0,rows:savedRegular?[savedRegular]:[]};
 }
 if(sql.startsWith('insert into app_match_penalty_result')){
  savedPenalty={match_id:Number(args[0]),home_team:args[1],away_team:args[2],
   home_score:Number(args[3]),away_score:Number(args[4]),source:'ZIZOBET',
   base_home_score:Number(args[7]),base_away_score:Number(args[8])};
  return {rowCount:1,rows:[{match_id:Number(args[0])}]};
 }
 throw new Error('Unexpected penalty persistence SQL: '+sql);
}};
const legacySnapshot={
 match_id:8899,observed_at:at(1200),finished:true,phase:'second',
 payload:{finished:true,phase:'second',score:{home:8,away:7},
  counters:{corner:{home:3,away:4},yellow:{home:4,away:5},red:{home:0,away:0},
   card:{home:4,away:5},foul:{home:0,away:0}}}
};
const placements=[{
 placed_at:at(700),home_team_name:'CE Europa',away_team_name:'Rayo Vallecano',
 placement_snapshot:{feedPhase:'Awaiting Penalty',scoreHome:4,scoreAway:4}
}];
const legacyObservations=[
 {observation_type:'aggregate_dashboard_correction',kind:'goal',team:'home',counter_ordinal:4,
  status:'manual-review',observed_at:at(650)},
 {observation_type:'aggregate_dashboard_correction',kind:'goal',team:'away',counter_ordinal:4,
  status:'manual-review',observed_at:at(650)},
 ...[
  ['home',5,710],['away',5,720],['away',6,730],['home',6,740],
  ['away',7,750],['home',7,760],['home',8,770]
 ].map(([team,counter_ordinal,time])=>({
  observation_type:'event',kind:'goal',team,counter_ordinal,
  status:'confirmed-by-stable-dashboard',observed_at:at(time),retracted_at:null
 }))
];
const legacyCandidate=dashboardPenaltyResultFromConfirmedObservations(
 legacySnapshot,placements,legacyObservations,null);
assert.deepEqual(legacyCandidate,{
 homeTeam:'CE Europa',awayTeam:'Rayo Vallecano',homeScore:4,awayScore:3,
 baseHomeScore:4,baseAwayScore:4,source:'ZIZOBET',
 recovery:'awaiting-penalty-plus-confirmed-dashboard-ordinals',recordedAt:at(1200)
},'legacy H2-labelled Dashboard counters can be recovered only from a frozen Awaiting Penalty baseline and every confirmed ordinal');
assert.equal(dashboardPenaltyResultFromConfirmedObservations(
 legacySnapshot,placements,legacyObservations.slice(0,-1),null),null,
 'one missing per-team ordinal must keep the old shootout pending');
assert.equal(dashboardPenaltyResultFromConfirmedObservations(
 legacySnapshot,placements,legacyObservations.map((row,index)=>index===4?{...row,status:'conflict'}:row),null),null,
 'one conflicted Dashboard event must keep the old shootout pending');
assert.equal(dashboardPenaltyResultFromConfirmedObservations(
 legacySnapshot,placements,legacyObservations,{...penaltyBase,home_score:2,away_score:1}),null,
 'a separate stored score that matches neither baseline nor shootout scoreboard must not be overwritten');
const penaltyPersisted=await reconcileZizobetDashboardPenaltyResults({database:penaltyDb});
assert.deepEqual(penaltyPersisted,{examined:1,stored:1,refused:0,regularResultsCreated:1,legacyRecovered:0});
assert.deepEqual([savedRegular.home_score,savedRegular.away_score],[4,4]);
assert.deepEqual([savedPenalty.home_score,savedPenalty.away_score],[4,3]);
assert.deepEqual([savedPenalty.base_home_score,savedPenalty.base_away_score],[4,4]);
assert.ok(persistedCalls.every(call=>!call.sql.includes('app_match_result set home_score')||call.sql.includes('source in')),
 'Dashboard may replace only unverified, unsettled final rows');

let legacyRegular=null,legacyPenalty=null;
const legacyPersistDb={async query(sql,args=[]){
 if(sql.includes('select distinct on(s.match_id)')){
  return {rowCount:1,rows:[{match_id:8899,observed_at:legacySnapshot.observed_at,finished:true,
   phase:'second',payload:legacySnapshot.payload,home_team:null,away_team:null,
   home_score:null,away_score:null,result_source:null,finished_at:null,settled_at:null}]};
 }
 if(sql.includes('select t.placed_at')){
  return {rowCount:1,rows:placements};
 }
 if(sql.includes('select observation_type,kind,team,counter_ordinal')){
  return {rowCount:legacyObservations.length,rows:legacyObservations};
 }
 if(sql.startsWith('insert into app_match_result')){
  legacyRegular={match_id:Number(args[0]),home_team:args[1],away_team:args[2],
   home_score:Number(args[3]),away_score:Number(args[4]),corners_home:args[5],
   corners_away:args[6],cards_home:args[7],cards_away:args[8],
   statistics:JSON.parse(args[9]),source:'ZIZOBET',finished_at:args[10],settled_at:null};
  return {rowCount:1,rows:[{match_id:Number(args[0])}]};
 }
 if(sql.startsWith('select home_team,away_team,home_score,away_score,source,settled_at from app_match_result')){
  return {rowCount:legacyRegular?1:0,rows:legacyRegular?[legacyRegular]:[]};
 }
 if(sql.startsWith('insert into app_match_penalty_result')){
  legacyPenalty={match_id:Number(args[0]),home_team:args[1],away_team:args[2],
   home_score:Number(args[3]),away_score:Number(args[4]),source:'ZIZOBET',
   base_home_score:Number(args[7]),base_away_score:Number(args[8])};
  return {rowCount:1,rows:[{match_id:Number(args[0])}]};
 }
 throw new Error('Unexpected legacy penalty persistence SQL: '+sql);
}};
const legacyPersisted=await reconcileZizobetDashboardPenaltyResults({database:legacyPersistDb});
assert.deepEqual(legacyPersisted,{examined:1,stored:1,refused:0,regularResultsCreated:1,legacyRecovered:1});
assert.deepEqual([legacyRegular.home_score,legacyRegular.away_score],[4,4],
 'normal match result is recovered from the frozen Awaiting Penalty snapshot, not the 8-7 shootout board');
assert.deepEqual([legacyRegular.corners_home,legacyRegular.corners_away],[3,4]);
assert.deepEqual([legacyRegular.cards_home,legacyRegular.cards_away],[4,5]);
assert.deepEqual([legacyRegular.statistics.yellow.home,legacyRegular.statistics.red.away],[4,0]);
assert.deepEqual([legacyPenalty.home_score,legacyPenalty.away_score],[4,3]);
assert.deepEqual([legacyPenalty.base_home_score,legacyPenalty.base_away_score],[4,4]);
const reclassCalls=[];
const reclassRows=[
 {match_id:8899,id:951,kind:'goal',team:'home',card_color:null,counter_ordinal:5,
  observation_type:'event',after_count:5,home_score:4,away_score:4,
  corners_home:3,corners_away:4,cards_home:4,cards_away:5,
  statistics:{yellow:{home:4,away:5},red:{home:0,away:0}},
  source:'ZIZOBET',penalty_source:'ZIZOBET',base_home_score:4,base_away_score:4,
  penalty_home_score:4,penalty_away_score:3,status:'confirmed-by-stable-dashboard'},
 {match_id:8899,id:950,kind:'goal',team:'home',card_color:null,counter_ordinal:4,
  observation_type:'aggregate_dashboard_correction',after_count:4,home_score:4,away_score:4,
  corners_home:3,corners_away:4,cards_home:4,cards_away:5,
  statistics:{yellow:{home:4,away:5},red:{home:0,away:0}},
  source:'ZIZOBET',penalty_source:'ZIZOBET',base_home_score:4,base_away_score:4,
  penalty_home_score:4,penalty_away_score:3,status:'manual-review'}
];
const reclassClient={async query(sql,args=[]){
 reclassCalls.push({sql,args});
 if(sql==='begin'||sql==='commit'||sql==='rollback')return {rows:[],rowCount:0};
 if(sql.includes('select o.match_id,o.id,o.kind,o.team,o.card_color,o.counter_ordinal,o.observation_type,o.after_count')){
  return {rows:reclassRows,rowCount:reclassRows.length};
 }
 if(sql.includes("set phase='penalties',status='confirmed-by-stable-dashboard'")){
  assert.deepEqual(args,[951]);
  return {rows:[],rowCount:1};
 }
 if(sql.startsWith('update app_match_event_fact set active=false')){
  assert.deepEqual(args,[951]);
  return {rows:[],rowCount:1};
 }
 if(sql.includes('update app_match_event_coverage set complete=false')){
  assert.deepEqual(args,[8899]);
  return {rows:[],rowCount:1};
 }
 if(sql.includes("set status='confirmed-by-final-result'")){
  assert.deepEqual(args,[950]);
  return {rows:[],rowCount:1};
 }
 if(sql.includes('select distinct on(s.match_id)')){
  return {rows:[{match_id:8899,home_score:4,away_score:4,corners_home:3,corners_away:4,
   cards_home:4,cards_away:5,statistics:{yellow:{home:4,away:5},red:{home:0,away:0}},
   source:'ZIZOBET',penalty_source:'ZIZOBET',base_home_score:4,base_away_score:4,
   penalty_home_score:4,penalty_away_score:3}],rowCount:1};
 }
 if(sql.startsWith('select * from app_zizobet_dashboard_snapshot')){
  return {rows:[{match_id:8899,phase:'second',finished:true,observed_at:at(1200),
   observed_clock_minute:118,payload:{score:{home:8,away:7}}}],rowCount:1};
 }
 if(sql.startsWith('select id,kind,team,card_color,observed_at,')&&
    sql.includes("observation_type='event'")){
  return {rows:[],rowCount:0};
 }
 if(sql.includes("from app_match_event_fact where match_id=$1 and provider='zizobet-dashboard'")){
  return {rows:[{home:0,away:0,yellow_home:0,yellow_away:0,red_home:0,red_away:0}],rowCount:1};
 }
 if(sql.startsWith('select count(*)')){
  return {rows:[{n:0}],rowCount:1};
 }
 if(sql.startsWith('insert into app_zizobet_dashboard_observation')){
  return {rows:[],rowCount:0};
 }
 if(sql.startsWith('insert into app_match_event_coverage')||
    sql.startsWith('insert into app_match_event_source_state')){
  return {rows:[],rowCount:1};
 }
 throw new Error('Unexpected penalty reclassification SQL: '+sql);
},release(){}};
const reclassDb={connect:async()=>reclassClient};
const reclassified=await reconcileZizobetDashboardFinalObservations({database:reclassDb});
assert.deepEqual(reclassified,{examined:2,confirmed:2,conflicts:0});
assert.ok(reclassCalls.some(call=>call.sql.includes("set phase='penalties'")),
 'confirmed shootout goals are explicitly separated from ordinary second-half goals');
assert.ok(reclassCalls.some(call=>call.sql.startsWith('update app_match_event_fact set active=false')),
 'shootout kicks are retired from ordinary Dashboard event facts');
assert.ok(!reclassCalls.some(call=>call.sql.startsWith('insert into app_match_event_fact')),
 'shootout kicks are never reinserted as ordinary goal facts');
console.log('PASS separate Dashboard penalty score: finished phase, exact regular-score baseline and decisive shootout result required');

const extraTimeArchive=await archiveZizobetDashboardObservation({
 matchId:8820,source:'zizobet-dashboard',observedAt:at(3000),
 observedClock:{minute:108,second:17},phase:'extra_time_1',finished:false,
 score:{home:2,away:2},counters:{corner:{home:4,away:3}}
},{database:db});
assert.equal(extraTimeArchive.snapshots,1);
assert.equal(db.snapshots.find(row=>row.match_id===8820)?.phase,'extra_time_1',
 'Dashboard snapshots retain the explicitly reported first extra-time phase');

const dashboardFinalParams=dashboardFinishedResultParameters({
 home:'Home FC',away:'Away FC'
},{
 match_id:8899,finished:true,observed_at:at(4000),phase:'second',
 payload:{finished:true,phase:'second',score:{home:2,away:1},counters:{
  corner:{home:5,away:3},yellow:{home:1,away:0},red:{home:0,away:1},foul:{home:8,away:11}
 }}
});
assert.ok(dashboardFinalParams,'a finished regular-time Zizobet Dashboard snapshot can be archived as a final result');
assert.deepEqual(dashboardFinalParams.slice(0,9),[8899,'Home FC','Away FC',2,1,5,3,1,1]);
assert.deepEqual(JSON.parse(dashboardFinalParams[9]),{
 corners:{home:5,away:3},yellow:{home:1,away:0},red:{home:0,away:1},
 cards:{home:1,away:1},fouls:{home:8,away:11}
});
const dashboardDbFlagOnly=dashboardFinishedResultParameters({
 home:'Home FC',away:'Away FC'
},{
 match_id:8897,finished:true,score_home:3,score_away:2,
 corners_home:6,corners_away:4,yellow_home:2,yellow_away:1,red_home:1,red_away:0,
 fouls_home:10,fouls_away:12,observed_at:at(3999),phase:'second',
 payload:{phase:'second'}
});
assert.ok(dashboardDbFlagOnly,
 'a persisted finished=true Dashboard snapshot must not be rejected because raw payload omitted finished');
assert.deepEqual(dashboardDbFlagOnly.slice(0,9),[8897,'Home FC','Away FC',3,2,6,4,3,1],
 'durable Dashboard score and card columns are retained when the raw payload omits score and counters');
assert.deepEqual(JSON.parse(dashboardDbFlagOnly[9]),{
 corners:{home:6,away:4},yellow:{home:2,away:1},red:{home:1,away:0},
 cards:{home:3,away:1},fouls:{home:10,away:12}
},'durable Dashboard counter columns backfill final corners, cards and fouls when payload counters are absent');

assert.equal(dashboardFinishedResultParameters({home:'Home FC',away:'Away FC'},{
 match_id:8900,finished:true,observed_at:at(4001),phase:'extra_time_1',
 payload:{finished:true,phase:'extra_time_1',score:{home:2,away:2}}
}),null,'extra-time scoreboard is not archived as a regular-time final result');
assert.equal(dashboardFinishedResultParameters({home:'Home FC',away:'Away FC'},{
 match_id:8901,finished:true,observed_at:at(4002),phase:'penalties',
 payload:{finished:true,phase:'penalties',score:{home:5,away:4}}
}),null,'shootout score is never archived as a regular-time final result');
assert.equal(dashboardFinishedResultParameters({home:'Home FC',away:'Away FC'},{
 match_id:8902,finished:false,observed_at:at(4003),phase:'second',
 payload:{finished:false,phase:'second',score:{home:1,away:0}}
}),null,'a live Dashboard snapshot cannot be archived as final');

console.log('PASS Zizobet Dashboard kickoff snapshots, safe deltas, Timeline reconciliation, VAR audit and FT confirmation');

// Dashboard counters may arrive in nested Statistics arrays rather than flat Team1/Team2 fields.
const dashboardCounterInfo=infoOf({match_id:8898,service:'LIVE'}, {
 EventStatus:20,MatchTime:39,Score:'1:0',Statistics:[
  {Name:'Corners',Team1:4,Team2:2},
  {Name:'Yellow Cards',Team1:1,Team2:0},
  {Name:'Red Cards',Team1:0,Team2:1},
 ]
},{statuses:new Map()});
assert.deepEqual({home:dashboardCounterInfo.stats.home.corners,away:dashboardCounterInfo.stats.away.corners},{home:4,away:2},
 'Zizobet Dashboard corner counters are normalized from nested Statistics');
assert.deepEqual({home:dashboardCounterInfo.stats.home.yellow,away:dashboardCounterInfo.stats.away.yellow},{home:1,away:0},
 'Zizobet Dashboard yellow cards retain their color-specific team counts');
assert.deepEqual({home:dashboardCounterInfo.stats.home.red,away:dashboardCounterInfo.stats.away.red},{home:0,away:1},
 'Zizobet Dashboard red cards retain their color-specific team counts');

// Partial full-detail responses must not erase counters already captured by
// a header response. The omitted clock is not copied as an invented event time.
await snapshot(8817,2000,5,{home:1,away:0},{
 corner:{home:2,away:1},yellow:{home:1,away:0},red:{home:0,away:0}
});
await archiveZizobetDashboardObservation({
 matchId:8817,source:'zizobet-dashboard',observedAt:at(2001),
 observedClock:{minute:null,second:null},phase:'second',finished:false
},{database:db});
const partialMerged=db.snapshots.filter(row=>row.match_id===8817).at(-1);
assert.deepEqual([partialMerged.score_home,partialMerged.score_away],[1,0],
 'A score omitted by the later detail snapshot inherits the latest persisted value');
assert.deepEqual([partialMerged.corners_home,partialMerged.corners_away],[2,1],
 'Missing corners in a partial snapshot do not become zero');
assert.deepEqual([partialMerged.yellow_home,partialMerged.yellow_away],[1,0]);
assert.equal(partialMerged.observed_clock_minute,null,
 'An omitted clock does not reuse an earlier minute as a new event time');
assert.deepEqual(partialMerged.payload.counters.corner,{home:2,away:1});

db.finals.set(8818,{
 home_score:3,away_score:0,corners_home:5,corners_away:4,
 cards_home:1,cards_away:0,source:'ZIZOBET',
 statistics:{yellow:{home:1,away:0},red:{home:0,away:0},fouls:{home:2,away:1}}
});
await snapshot(8818,2100,90,{home:2,away:0},{
 corner:{home:2,away:4},yellow:{home:1,away:0},red:{home:0,away:0}
},true);
const finalGoalCoverage=db.coverage.find(row=>row.match_id===8818&&row.kind==='goal');
const finalCornerCoverage=db.coverage.find(row=>row.match_id===8818&&row.kind==='corner');
const finalCardCoverage=db.coverage.find(row=>row.match_id===8818&&row.kind==='card');
assert.equal(finalGoalCoverage?.dashboard_count_complete,true);
assert.deepEqual([finalGoalCoverage.dashboard_count_home,finalGoalCoverage.dashboard_count_away],[3,0],
 'Official final goals confirm the count even when Dashboard recorded only 2-0');
assert.equal(finalGoalCoverage?.complete,false,
 'Final count confirmation does not claim that goal chronology is complete');
assert.equal(finalCornerCoverage?.dashboard_count_complete,true);
assert.deepEqual([finalCornerCoverage.dashboard_count_home,finalCornerCoverage.dashboard_count_away],[5,4],
 'Official final corners confirm 5-4 even when the latest Dashboard snapshot was 2-4');
assert.equal(finalCornerCoverage?.complete,false,
 'Missing corner event minutes remain an incomplete chronology');
assert.equal(finalCardCoverage?.dashboard_count_complete,true,
 'Card count proof is independent from goal and corner chronology');
assert.deepEqual([
 finalCardCoverage.dashboard_yellow_home,finalCardCoverage.dashboard_yellow_away,
 finalCardCoverage.dashboard_red_home,finalCardCoverage.dashboard_red_away
],[1,0,0,0]);
const finalGoalCorrection=db.observations.find(row=>
 row.match_id===8818&&row.kind==='goal'&&row.primary_source==='zizobet-final-stats'&&
 row.team==='home'&&row.before_count===2&&row.after_count===3);
assert.equal(finalGoalCorrection?.status,'confirmed-by-final-result');
assert.equal(finalGoalCorrection?.event_minute,null);
assert.equal(finalGoalCorrection?.event_seconds,null);
assert.equal(finalGoalCorrection?.payload.minuteKnown,false);
const finalCornerCorrection=db.observations.find(row=>
 row.match_id===8818&&row.kind==='corner'&&row.primary_source==='zizobet-final-stats'&&
 row.team==='home'&&row.before_count===2&&row.after_count===5);
assert.equal(finalCornerCorrection?.status,'confirmed-by-final-result');
assert.equal(finalCornerCorrection?.event_minute,null);
const correctionCountBefore=db.observations.filter(row=>
 row.match_id===8818&&row.primary_source==='zizobet-final-stats').length;
await reconcileZizobetDashboardFinalObservations({database:db});
const correctionCountAfter=db.observations.filter(row=>
 row.match_id===8818&&row.primary_source==='zizobet-final-stats').length;
assert.equal(correctionCountAfter,correctionCountBefore,
 'Reprocessing the same official final counters cannot duplicate aggregate corrections');
