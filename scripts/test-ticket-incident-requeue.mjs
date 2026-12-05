import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {createStatsService} from '../server/stats-providers/service.mjs';

let requests=0,queries=0,loads=0;
const timers=[];
const service=createStatsService({
 env:{
  STATS_PROVIDERS_ENABLED:'true',
  STATS_REALTIME_ENABLED:'true',
  STATS_INCIDENT_DEBOUNCE_MS:'10000'
 },
 getWatchIds:async()=>new Set(['9001']),
 runQuery:async()=>{queries++;throw new Error('Zizobet Dashboard archive must not be queried');},
 request:async()=>{requests++;throw new Error('Dashboard incidents must not call auxiliary providers');},
 loadMatch:async id=>{loads++;return {match_id:id,home:'Inter',away:'Milan',service:'LIVE'};},
 loadSnapshots:async()=>[],
 setTimeoutFn:(fn,delay)=>{const timer={fn,delay};timers.push(timer);return timer;},
 clearTimeoutFn:()=>{},
 now:()=>Date.parse('2026-12-02T18:01:00Z')
});
const delta=(matchId,kind,beforeCount,afterCount)=>({
 matchId,source:'zizobet-dashboard',observedAt:'2026-12-02T18:01:00.000Z',
 changes:[{kind,team:'home',beforeCount,afterCount,delta:afterCount-beforeCount}]
});
for(const [kind,before,after] of [
 ['goal',0,1],['goal',1,2],['corner',0,1],['card',0,1]
]){
 const result=await service.observeDashboardIncident(delta(9001,kind,before,after));
 assert.deepEqual(result,{scheduled:false,reason:'ZIZOBET_NOT_A_SPORTING_EVIDENCE_SOURCE'},
  'Zizobet '+kind+' delta cannot start or requeue incident collection');
}
assert.equal(requests,0,'No LiveScore/Cloudbet requests are made from bookmaker Dashboard observations');
assert.equal(queries,0,'No Dashboard baseline or archive is queried');
assert.equal(loads,0,'Dashboard changes do not load ticket fixtures');
assert.equal(timers.length,0,'Dashboard deltas do not create or requeue debounce timers');
console.log('PASS incident source boundary: Zizobet Dashboard deltas never trigger auxiliary provider calls, archival or requeue');
