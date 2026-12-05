import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {createLiveSettlementPreviews} from '../server/ledger/live-shadow-settlement.mjs';
import {verifiedSecondLiveDecision} from '../server/ledger/verified-live-settlement.mjs';
import {gradeFromAcceptedCounters} from '../server/ledger/live-contract-rules.mjs';

const placedAt='2026-11-30T18:00:00.000Z';
const firstAt='2026-11-30T18:00:05.000Z';
const secondAt='2026-11-30T18:05:12.000Z';
const nowAt='2026-11-30T18:05:20.000Z';

const raceContract={
 version:1,kind:'race',event:'card',cardColor:'yellow',
 target:2,side:'home',baseline:{home:1,away:0}
};
const intervalContract={
 version:1,kind:'window-total',event:'card',cardColor:'yellow',
 from:70,to:80,entryClockMinute:75,entryBaseline:{home:1,away:0},
 threshold:0.5,choice:'over'
};
const frame={
 source:'winbeast-feedconstruct',mappingVerified:true,scoreVerified:true,timelineComplete:true,correctionRevision:0,
 cardColorsVerified:true,clock:76,phase:'second',
 observedClock:{minute:76,second:14},observedAt:firstAt,
 events:[
  {id:'yellow-before-window',type:'card',team:'home',minute:65,seconds:3905,phase:'second',cardColor:'yellow'},
  {id:'red-in-window',type:'card',team:'home',minute:75,seconds:4510,phase:'second',cardColor:'red'},
  {id:'yellow-in-window',type:'card',team:'home',minute:76,seconds:4574,phase:'second',cardColor:'yellow'}
 ],hasYellowRed:false,yellowRedCardManualReview:false,
 teams:{
  card:{home:3,away:0},yellowCard:{home:2,away:0},redCard:{home:1,away:0}
 },
 counts:{card:3},coverage:{},events:[],ended:false
};
assert.equal(gradeFromAcceptedCounters(raceContract,frame),'WON');
assert.equal(gradeFromAcceptedCounters(intervalContract,frame),'WON');

// A market-wide Over is irreversibly WON when the current sporting-provider counter
// crosses the line; an Under is irreversibly LOST. Neither waits for FT.
const matchOver={version:1,kind:'over',event:'goal',threshold:2.5};
const matchUnder={version:1,kind:'under',event:'goal',threshold:2.5};
const scoreFrame={source:'winbeast-feedconstruct',mappingVerified:true,scoreVerified:true,timelineComplete:true,correctionRevision:0,clock:72,phase:'second',
 teams:{goal:{home:2,away:1}},counts:{goal:3},events:[
  {id:'goal-home-1',type:'goal',team:'home',minute:20,seconds:1205,phase:'first'},
  {id:'goal-home-2',type:'goal',team:'home',minute:50,seconds:3005,phase:'second'},
  {id:'goal-away-1',type:'goal',team:'away',minute:72,seconds:4325,phase:'second'}
 ],ended:false};
assert.equal(gradeFromAcceptedCounters(matchOver,scoreFrame),'WON');
assert.equal(gradeFromAcceptedCounters(matchUnder,scoreFrame),'LOST');

// For a window total, an Over/Under may be decided while the window is open
// once its threshold is crossed. At closure, a count at/below the line gives
// the safe Under/Over result; a post-window increase is not misattributed.
const intervalUnder={version:1,kind:'window-total',event:'corner',from:60,to:70,
 entryClockMinute:65,entryBaseline:{home:1,away:0},threshold:0.5,choice:'under'};
const intervalOver={...intervalUnder,choice:'over'};
const unchangedWindow={source:'winbeast-feedconstruct',mappingVerified:true,scoreVerified:true,timelineComplete:true,correctionRevision:0,
 clock:66,teams:{corner:{home:1,away:0}},events:[{id:'corner-baseline',type:'corner',team:'home',minute:65,seconds:3905,phase:'second'}],ended:false};
assert.equal(gradeFromAcceptedCounters(intervalUnder,unchangedWindow),null,
 'An Under is not called a winner before its interval closes');
assert.equal(gradeFromAcceptedCounters(intervalUnder,{...unchangedWindow,clock:71}),'WON',
 'Under is won after the time window closes with no new events');
assert.equal(gradeFromAcceptedCounters(intervalOver,{...unchangedWindow,clock:71}),'LOST',
 'Over loses after the time window closes with no new events');
assert.equal(gradeFromAcceptedCounters(intervalOver,{
 ...unchangedWindow,clock:71,teams:{corner:{home:2,away:0}}
 }),null,'A count first observed after the interval is not assigned to that interval');
const intervalOverHit=gradeFromAcceptedCounters(intervalOver,{
 ...unchangedWindow,clock:66,teams:{corner:{home:2,away:0}}
});
assert.equal(intervalOverHit,'WON',
 'An Over that crosses its threshold while the interval is live is irreversible');

// A no-event Yes/No interval can only be decided after its close.
const noEventWindow={version:1,kind:'window',event:'goal',from:60,to:70,
 entryClockMinute:65,entryBaseline:{home:1,away:0},choice:false};
assert.equal(gradeFromAcceptedCounters(noEventWindow,{
 ...unchangedWindow,clock:66,teams:{goal:{home:1,away:0}}
 }),null);
assert.equal(gradeFromAcceptedCounters(noEventWindow,{
 ...unchangedWindow,clock:71,teams:{goal:{home:1,away:0}}
 }),'WON');


const rows=[
 {line_id:'line-race',ticket_id:'ticket-race',match_id:7001,
  live_contract:raceContract,placed_at:placedAt,provider_frame:frame,
  frame_at:firstAt,open_recovery_gaps:0},
 {line_id:'line-interval',ticket_id:'ticket-interval',match_id:7001,
  live_contract:intervalContract,placed_at:placedAt,provider_frame:frame,
  frame_at:firstAt,open_recovery_gaps:0},
 {line_id:'line-over',ticket_id:'ticket-over',match_id:7001,
  live_contract:matchOver,placed_at:placedAt,provider_frame:scoreFrame,
  frame_at:firstAt,open_recovery_gaps:0},
 {line_id:'line-under',ticket_id:'ticket-under',match_id:7001,
  live_contract:matchUnder,placed_at:placedAt,provider_frame:scoreFrame,
  frame_at:firstAt,open_recovery_gaps:0}
];
const saved=new Map();
const result=await createLiveSettlementPreviews({
 matchId:7001,now:()=>Date.parse(firstAt),
 runQuery:async(sql,args)=>{
  if(sql.includes('select l.id as line_id'))return {rows};
  if(sql.includes('insert into app_live_settlement_preview')){
   saved.set(args[0],JSON.parse(args[3]));
   return {rowCount:1};
  }
  throw new Error('Unexpected SQL in sporting preview test: '+sql);
 }
});
assert.equal(result.proposed,4);
assert.equal(saved.size,4);

for(const [lineId,contract] of [
 ['line-race',raceContract],['line-interval',intervalContract],
 ['line-over',matchOver],['line-under',matchUnder]
]){
 const payload=saved.get(lineId);
 assert.equal(payload.frame.source,'winbeast-feedconstruct');
 assert.equal(payload.frame.mappingVerified,true);
 assert.equal(payload.frame.scoreVerified,true);
 assert.equal(payload.frame.timelineComplete,true,
  'Preview requires the verified Winbeast + FeedConstruct sporting frame');
 const isTotal=lineId==='line-over'||lineId==='line-under';
 if(!isTotal){
  assert.equal(payload.frame.cardColorsVerified,true,
   'Preview must preserve the separately verified yellow/red counter flag');
  assert.equal(payload.frame.phase,'second',
   'Preview must preserve the second-half phase supplied by the sporting provider');
  assert.deepEqual(payload.frame.observedClock,{minute:76,second:14});
 }
 const currentFrame=isTotal?{...scoreFrame,clock:72.5,observedAt:secondAt}:
  {...frame,clock:76.5,observedAt:secondAt};
 const decision=verifiedSecondLiveDecision({
  open_recovery_gap:false,payload,live_contract:contract,
  provider_frame:currentFrame,
  placed_at:placedAt,preview_at:firstAt,frame_at:secondAt,
  second_seen_at:secondAt,proposed_status:lineId==='line-under'?'LOST':'WON'
 },{now:Date.parse(nowAt)});
 assert.equal(decision,lineId==='line-under'?'LOST':'WON',
  'A stable second Winbeast + FeedConstruct poll verifies Race, interval and match-total contracts');
}

// The 45th minute is not automatically the second half. A 45+ first-half
// clock remains eligible while the provider continues to mark phase=first.
const firstHalfRace={
 version:1,kind:'half-race',event:'corner',half:1,target:2,
 side:'home',baseline:{home:0,away:0}
};
assert.equal(gradeFromAcceptedCounters(firstHalfRace,{
 source:'winbeast-feedconstruct',mappingVerified:true,scoreVerified:true,timelineComplete:true,correctionRevision:0,
 clock:45.7,phase:'first',teams:{corner:{home:2,away:1}},ended:false
 }),'WON');
const secondHalfRace={
 version:1,kind:'half-race',event:'corner',half:2,target:2,
 side:'home',baseline:{home:3,away:2}
};
const secondHalfCounts={
 source:'winbeast-feedconstruct',mappingVerified:true,scoreVerified:true,timelineComplete:true,correctionRevision:0,
 clock:45,phase:'second',teams:{corner:{home:5,away:3}},ended:false
};
assert.equal(gradeFromAcceptedCounters(secondHalfRace,secondHalfCounts),'WON',
 'An explicit 2H phase can start on the 45-minute boundary');
assert.equal(gradeFromAcceptedCounters(secondHalfRace,{
 ...secondHalfCounts,phase:'first'
 }),null,'45+ first-half stoppage must not count as second-half activity');

console.log('PASS Winbeast + FeedConstruct preview identity, yellow/red card intervals, Race to X and 45+ phase handling');
