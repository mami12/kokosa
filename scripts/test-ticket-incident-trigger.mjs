import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {createStatsService} from '../server/stats-providers/service.mjs';

const watched=new Set(['9001']);
const scheduled=[];
let timerId=0,loads=0,requests=0,queries=0;
const service=createStatsService({
 env:{
  STATS_PROVIDERS_ENABLED:'true',
  STATS_REALTIME_ENABLED:'true',
  STATS_INCIDENT_DEBOUNCE_MS:'10000'
 },
 getWatchIds:async()=>new Set(watched),
 runQuery:async()=>{queries++;throw new Error('Zizobet Dashboard must never be queried as a sporting baseline');},
 request:async()=>{requests++;throw new Error('Zizobet Dashboard must never trigger supplemental provider requests');},
 loadMatch:async id=>{loads++;return {
  match_id:id,home:'FC Inter',away:'AC Milan',start_at:'2026-12-02T18:00:00Z',
  tournament_name:'Serie A',category_name:'Italy',service:'LIVE'
 };},
 loadSnapshots:async()=>[],
 now:()=>Date.parse('2026-12-02T18:01:00Z'),
 setTimeoutFn:(fn,delay)=>{
  const timer={id:++timerId,fn,delay,cleared:false};scheduled.push(timer);return timer;
 },
 clearTimeoutFn:timer=>{timer.cleared=true;}
});
const dashboard=(matchId,extra={})=>({
 matchId,source:'zizobet-dashboard',observedAt:'2026-12-02T18:01:00.000Z',
 changes:[{kind:'goal',team:'home',beforeCount:0,afterCount:1,delta:1}],
 ...extra
});
for(const payload of [
 dashboard(111),
 dashboard(9001),
 dashboard(9001,{changes:[{kind:'corner',team:'home',beforeCount:1,afterCount:2,delta:1}]}),
 dashboard(9001,{baselineMissing:true,changes:[],score:{home:1,away:0},
  counters:{corner:{home:2,away:0},yellow:{home:1,away:0},red:{home:0,away:0}}})
]){
 assert.deepEqual(await service.observeDashboardIncident(payload),
  {scheduled:false,reason:'ZIZOBET_NOT_A_SPORTING_EVIDENCE_SOURCE'},
  'Zizobet Dashboard observations are rejected before ticket checks, archive reads, debounce or external requests');
}
assert.equal(queries,0,'Zizobet Dashboard restart archives are never queried');
assert.equal(loads,0,'Zizobet Dashboard observations never load fixtures');
assert.equal(requests,0,'Zizobet Dashboard observations never trigger auxiliary provider requests');
assert.equal(scheduled.length,0,'Zizobet Dashboard observations never create debounce timers');

console.log('PASS source boundary: Zizobet Dashboard incidents, deltas and restart archives never trigger sporting evidence or provider work');
