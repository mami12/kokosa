import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {createLiveSettlementPreviews} from '../server/ledger/live-shadow-settlement.mjs';
import {verifiedSecondLiveDecision} from '../server/ledger/verified-live-settlement.mjs';
import {gradeFromAcceptedCounters} from '../server/ledger/live-contract-rules.mjs';

const placedAt='2026-11-30T18:00:00.000Z';
const firstAt='2026-11-30T18:00:05.000Z';
const secondAt='2026-11-30T18:00:12.000Z';
const nowAt='2026-11-30T18:00:20.000Z';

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
 source:'zizobet-dashboard',dashboardObservation:true,
 cardColorsVerified:true,clock:76,phase:'first',
 observedClock:{minute:76,second:14},observedAt:firstAt,
 teams:{
  card:{home:3,away:0},yellowCard:{home:2,away:0},redCard:{home:1,away:0}
 },
 counts:{card:3},coverage:{},events:[],ended:false
};
assert.equal(gradeFromAcceptedCounters(raceContract,frame),'WON');
assert.equal(gradeFromAcceptedCounters(intervalContract,frame),'WON');

const rows=[
 {line_id:'line-race',ticket_id:'ticket-race',match_id:7001,
  live_contract:raceContract,placed_at:placedAt,provider_frame:frame,
  frame_at:firstAt,open_recovery_gaps:0},
 {line_id:'line-interval',ticket_id:'ticket-interval',match_id:7001,
  live_contract:intervalContract,placed_at:placedAt,provider_frame:frame,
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
  throw new Error('Unexpected SQL in Dashboard preview test: '+sql);
 }
});
assert.equal(result.proposed,2);
assert.equal(saved.size,2);

for(const [lineId,contract] of [['line-race',raceContract],['line-interval',intervalContract]]){
 const payload=saved.get(lineId);
 assert.equal(payload.frame.source,'zizobet-dashboard');
 assert.equal(payload.frame.dashboardObservation,true,
  'Preview must preserve the Dashboard marker required by second-poll verification');
 assert.equal(payload.frame.cardColorsVerified,true,
  'Preview must preserve the separately verified yellow/red counter flag');
 assert.equal(payload.frame.phase,'first',
  'Preview must preserve the half phase supplied by the Dashboard');
 assert.deepEqual(payload.frame.observedClock,{minute:76,second:14});
 const decision=verifiedSecondLiveDecision({
  open_recovery_gap:false,payload,live_contract:contract,
  provider_frame:{...frame,clock:76.5,observedAt:secondAt},
  placed_at:placedAt,preview_at:firstAt,frame_at:secondAt,
  second_seen_at:secondAt,proposed_status:'WON'
 },{now:Date.parse(nowAt)});
 assert.equal(decision,'WON',
  'A stable second Dashboard poll verifies the same yellow-card contract');
}

// The 45th minute is not automatically the second half. A 45+ first-half
// clock remains eligible while the provider continues to mark phase=first.
const firstHalfRace={
 version:1,kind:'half-race',event:'corner',half:1,target:2,
 side:'home',baseline:{home:0,away:0}
};
assert.equal(gradeFromAcceptedCounters(firstHalfRace,{
 source:'zizobet-dashboard',dashboardObservation:true,
 clock:45.7,phase:'first',teams:{corner:{home:2,away:1}},ended:false
 }),'WON');
const secondHalfRace={
 version:1,kind:'half-race',event:'corner',half:2,target:2,
 side:'home',baseline:{home:3,away:2}
};
const secondHalfCounts={
 source:'zizobet-dashboard',dashboardObservation:true,
 clock:45,phase:'second',teams:{corner:{home:5,away:3}},ended:false
};
assert.equal(gradeFromAcceptedCounters(secondHalfRace,secondHalfCounts),'WON',
 'An explicit 2H phase can start on the 45-minute boundary');
assert.equal(gradeFromAcceptedCounters(secondHalfRace,{
 ...secondHalfCounts,phase:'first'
 }),null,'45+ first-half stoppage must not count as second-half activity');

console.log('PASS Dashboard preview identity, yellow/red card intervals, Race to X and 45+ phase handling');
