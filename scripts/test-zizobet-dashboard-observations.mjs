import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {
 archiveZizobetDashboardObservation,
 confirmZizobetDashboardObservationsFromTimeline,
 reconcileZizobetDashboardFinalObservations,
 listZizobetDashboardObservations
} from '../server/ledger/zizobet-dashboard-observations.mjs';

function fakeDatabase(){
 const observations=[];
 const frames=[];
 const finals=new Map();
 const client={
  async query(sql,args=[]){
   if(['begin','commit','rollback'].includes(sql))return {rowCount:0,rows:[]};
   if(sql.startsWith('insert into app_zizobet_dashboard_observation')){
    const [matchId,key,kind,team,color,observedAt,clockMinute,clockSecond,beforeCount,afterCount,ordinal,payload]=args;
    if(observations.some(row=>row.observation_key===key))return {rowCount:0,rows:[]};
    observations.push({id:observations.length+1,match_id:Number(matchId),observation_key:key,
     kind,team,card_color:color,observed_at:observedAt,observed_clock_minute:clockMinute,
     observed_clock_second:clockSecond,before_count:beforeCount,after_count:afterCount,
     counter_ordinal:ordinal,event_minute:null,event_seconds:null,provider_event_id:null,
     player_name:null,status:'provisional',confirmation_source:null,payload});
    return {rowCount:1,rows:[{id:observations.length}]};
   }
   if(sql.startsWith('update app_zizobet_dashboard_observation')){
    if(sql.includes("confirmation_source='ZIZOBET_TIMELINE'")){
     const [matchId,kind,team,color,ordinal,minute,seconds,eventId,player,updatedAt]=args;
     const changed=observations.filter(row=>row.match_id===Number(matchId)&&row.kind===kind&&
      row.team===team&&(row.card_color??'')===(color??'')&&row.counter_ordinal===ordinal&&
      ['provisional','confirmed-by-final-result','reversed','conflict'].includes(row.status));
     for(const row of changed){
      row.status=['reversed','conflict'].includes(row.status)?'conflict':'timeline-confirmed';
      row.confirmation_source='ZIZOBET_TIMELINE';
      row.event_minute=minute;row.event_seconds=seconds;row.provider_event_id=eventId;
      row.player_name=player;row.updated_at=updatedAt;
     }
     return {rowCount:changed.length,rows:changed.map(row=>({status:row.status}))};
    }
    if(sql.includes("confirmation_source='ZIZOBET_DASHBOARD_CORRECTION'")){
     const [matchId,kind,team,color,correction,updatedAt,after]=args;
     const changed=observations.filter(row=>row.match_id===Number(matchId)&&row.kind===kind&&
      row.team===team&&(row.card_color??'')===(color??'')&&row.counter_ordinal>after&&
      ['provisional','timeline-confirmed','confirmed-by-final-result'].includes(row.status));
     for(const row of changed){
      row.status=row.status==='provisional'?'reversed':'conflict';
      row.confirmation_source='ZIZOBET_DASHBOARD_CORRECTION';
      row.correction=correction;row.updated_at=updatedAt;
     }
     return {rowCount:changed.length,rows:changed.map(row=>({id:row.id}))};
    }
    if(sql.includes("status='confirmed-by-final-result'")){
     const row=observations.find(item=>item.id===args[0]&&item.status==='provisional');
     if(row){row.status='confirmed-by-final-result';row.confirmation_source='RESULT_FT+ZIZOBET_FINAL_STATS';}
     return {rowCount:row?1:0,rows:[]};
    }
    if(sql.includes("status='conflict'")){
     const row=observations.find(item=>item.id===args[0]&&item.status==='provisional');
     if(row){row.status='conflict';row.confirmation_source='RESULT_FT_DASHBOARD_MISMATCH';}
     return {rowCount:row?1:0,rows:[]};
    }
    throw Error('Unexpected dashboard observation UPDATE: '+sql);
   }
   if(sql.replace(/\\s+/g,' ').trim().startsWith('select count(*)::int as revision from app_zizobet_dashboard_observation')){
    const revision=observations.filter(row=>row.match_id===Number(args[0])&&
     ['reversed','conflict'].includes(row.status)).length;
    return {rowCount:1,rows:[{revision}]};
   }
   if(sql.startsWith('select 1 from app_ticket_line'))return {rowCount:1,rows:[{}]};
   if(sql.startsWith('insert into app_live_event_frame')){
    frames.push({match_id:Number(args[0]),fingerprint:args[1],payload:JSON.parse(args[2]),observed_at:args[3]});
    return {rowCount:1,rows:[]};
   }
   if(sql.startsWith('insert into app_live_event_cursor'))return {rowCount:1,rows:[]};
   if(sql.includes('from app_zizobet_dashboard_observation o')&&sql.includes('join app_match_result r')){
    const rows=observations.filter(row=>row.status==='provisional').flatMap(row=>{
     const result=finals.get(row.match_id);
     return result?[{
      match_id:row.match_id,id:row.id,kind:row.kind,team:row.team,
      card_color:row.card_color,counter_ordinal:row.counter_ordinal,
      ...result
     }]:[];
    });
    return {rowCount:rows.length,rows};
   }
   if(sql.startsWith('select id,kind,team,card_color,observed_at')){
    const [matchId]=args;
    return {rowCount:observations.filter(row=>row.match_id===Number(matchId)).length,
     rows:observations.filter(row=>row.match_id===Number(matchId)).map(row=>({
      id:row.id,kind:row.kind,team:row.team,card_color:row.card_color,
      observed_at:row.observed_at,observed_clock_minute:row.observed_clock_minute,
      observed_clock_second:row.observed_clock_second,counter_ordinal:row.counter_ordinal,
      event_minute:row.event_minute,event_seconds:row.event_seconds,
      provider_event_id:row.provider_event_id,player_name:row.player_name,
      status:row.status,confirmation_source:row.confirmation_source
     }))};
   }
   throw Error('Unexpected dashboard SQL: '+sql.slice(0,160));
  },
  release(){}
 };
 return {
  observations,frames,finals,
  async connect(){return client;},
  async query(sql,args){return client.query(sql,args);}
 };
}

const observedAt='2026-11-30T18:55:42.000Z';
const db=fakeDatabase();
const stored=await archiveZizobetDashboardObservation({
 matchId:8801,source:'zizobet-dashboard',observedAt,
 observedClock:{minute:96,second:32},finished:false,
 score:{home:1,away:0},
 counters:{corner:{home:8,away:5},yellow:{home:2,away:1},red:{home:0,away:0},card:{home:2,away:1}},
 changes:[
  {kind:'goal',team:'home',beforeCount:0,afterCount:1},
  {kind:'corner',team:'away',beforeCount:4,afterCount:5},
  {kind:'card',team:'home',cardColor:'yellow',beforeCount:1,afterCount:2}
 ]
},{database:db});
assert.deepEqual(stored,{stored:3,frames:1});
assert.equal(db.observations.length,3);
const goal=db.observations.find(row=>row.kind==='goal');
assert.equal(goal.status,'provisional');
assert.equal(goal.observed_clock_minute,96);
assert.equal(goal.observed_clock_second,32);
assert.equal(goal.event_minute,null,'Dashboard clock is not invented as the actual event minute');
assert.equal(db.frames[0].payload.source,'zizobet-dashboard');
assert.deepEqual(db.frames[0].payload.teams.goal,{home:1,away:0});

// A missing clock does not discard a genuine scoreboard delta. Its clock
// stays unknown, and counter-only settlement will reject it for lack of time.
const noClock=await archiveZizobetDashboardObservation({
 matchId:8802,source:'zizobet-dashboard',observedAt,
 observedClock:{minute:null,second:null},finished:false,
 score:{home:0,away:1},counters:{},
 changes:[{kind:'goal',team:'away',beforeCount:0,afterCount:1}]
},{database:db});
assert.equal(noClock.stored,1);
const unknownClock=db.observations.find(row=>row.match_id===8802);
assert.equal(unknownClock.observed_clock_minute,null);
assert.equal(unknownClock.observed_clock_second,null);

// Reconcile with a fully confirmed Timeline: actual event minute/seconds,
// provider ID and scorer come from Timeline, not from the Dashboard clock.
const timeline=await confirmZizobetDashboardObservationsFromTimeline(8801,[{
 id:'provider-goal-94',type:'goal',team:'home',minute:94,seconds:18,player:'Player From Timeline'
}],{database:db,now:()=>new Date('2026-11-30T18:56:00.000Z')});
assert.equal(timeline.confirmed,1);
assert.equal(goal.status,'timeline-confirmed');
assert.equal(goal.event_minute,94);
assert.equal(goal.event_seconds,18);
assert.equal(goal.provider_event_id,'provider-goal-94');
assert.equal(goal.player_name,'Player From Timeline');

// A Timeline row without a provider ID still confirms the matching incident,
// but its internal anonymous fingerprint must never be stored as provider ID.
await archiveZizobetDashboardObservation({
 matchId:8805,source:'zizobet-dashboard',observedAt,
 observedClock:{minute:89,second:12},finished:false,score:{home:1,away:0},counters:{},
 changes:[{kind:'goal',team:'home',beforeCount:0,afterCount:1}]
},{database:db});
const anonymousTimeline=await confirmZizobetDashboardObservationsFromTimeline(8805,[{
 id:'anonymous:internal-fingerprint',type:'goal',team:'home',minute:88,
 seconds:5285,player:'Timeline Actor'
}],{database:db,now:()=>new Date('2026-11-30T18:56:01.000Z')});
assert.equal(anonymousTimeline.confirmed,1);
const noProviderId=db.observations.find(row=>row.match_id===8805);
assert.equal(noProviderId.status,'timeline-confirmed');
assert.equal(noProviderId.provider_event_id,null,
 'A generated anonymous fingerprint is not exposed as a Zizobet provider event ID');
assert.equal(noProviderId.event_minute,88);
assert.equal(noProviderId.event_seconds,5285);
assert.equal(noProviderId.player_name,'Timeline Actor');

// A later Dashboard decrease is preserved as a VAR/correction audit row,
// not silently deleted or left as a valid provisional goal.
const reversed=await archiveZizobetDashboardObservation({
 matchId:8801,source:'zizobet-dashboard',observedAt:'2026-11-30T18:56:05.000Z',
 observedClock:{minute:96,second:55},finished:false,score:{home:0,away:0},counters:{},
 changes:[{kind:'goal',team:'home',beforeCount:1,afterCount:0}]
},{database:db});
assert.equal(reversed.stored,1);
assert.equal(goal.status,'conflict','A Timeline-confirmed event contradicted by Dashboard reversal must be reviewed');
const afterCorrectionTimeline=await confirmZizobetDashboardObservationsFromTimeline(8801,[{
 id:'provider-goal-94',type:'goal',team:'home',minute:94,seconds:18,player:'Player From Timeline'
}],{database:db,now:()=>new Date('2026-11-30T18:56:06.000Z')});
assert.equal(afterCorrectionTimeline.conflicts,1);
assert.equal(goal.status,'conflict',
 'A later Timeline refresh must not erase the historical Dashboard/VAR conflict');
assert.equal(db.frames.at(-1)?.payload.correctionRevision,1,
 'A Dashboard correction increments the persistent correction revision used by settlement verification');

// A separate late event without Timeline can be corroborated by FT counters.
// The final result does not invent its actual event time or provider ID.
await archiveZizobetDashboardObservation({
 matchId:8803,source:'zizobet-dashboard',observedAt,
 observedClock:{minute:97,second:4},finished:true,score:{home:0,away:1},counters:{},
 changes:[{kind:'goal',team:'away',beforeCount:0,afterCount:1}]
},{database:db});
db.finals.set(8803,{
 home_score:0,away_score:1,corners_home:null,corners_away:null,
 cards_home:null,cards_away:null,statistics:{},source:'ZIZOBET'
});
const final=await reconcileZizobetDashboardFinalObservations({database:db});
assert.equal(final.confirmed,1);
const finalGoal=db.observations.find(row=>row.match_id===8803);
assert.equal(finalGoal.status,'confirmed-by-final-result');
assert.equal(finalGoal.event_minute,null);
assert.equal(finalGoal.event_seconds,null);
assert.equal(finalGoal.provider_event_id,null);
assert.equal((await listZizobetDashboardObservations(8801,{database:db})).length,3,
 'Audit listing retains conflicted, provisional and corrected Dashboard observations.');

db.finals.set(8804,{
 home_score:0,away_score:0,corners_home:0,corners_away:0,
 cards_home:0,cards_away:0,statistics:{},source:'ZIZOBET'
});
await archiveZizobetDashboardObservation({
 matchId:8804,source:'zizobet-dashboard',observedAt,
 observedClock:{minute:98,second:1},finished:true,score:{home:0,away:1},counters:{},
 changes:[{kind:'goal',team:'away',beforeCount:0,afterCount:1}]
},{database:db});
const conflict=await reconcileZizobetDashboardFinalObservations({database:db});
assert.ok(conflict.conflicts>=1);
assert.equal(db.observations.find(row=>row.match_id===8804).status,'conflict');
console.log('PASS Zizobet Dashboard observations, Timeline correlation, VAR corrections and FT confirmation');
