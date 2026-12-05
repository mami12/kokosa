import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {createStatsService} from '../server/stats-providers/service.mjs';

const watched=new Set();
const scheduled=[];
let timerId=0,loads=0,requests=0;
const service=createStatsService({
 env:{
  STATS_PROVIDERS_ENABLED:'true',
  STATS_REALTIME_ENABLED:'true',
  STATS_INCIDENT_DEBOUNCE_MS:'10000'
 },
 getWatchIds:async()=>new Set(watched),
 request:async()=>{requests++;throw new Error('unexpected secondary request');},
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

const delta=(matchId,kind)=>({
 matchId,source:'zizobet-dashboard',observedAt:'2026-12-02T18:01:00.000Z',
 changes:[{kind,team:'home',beforeCount:0,afterCount:1,delta:1}]
});
assert.deepEqual(await service.observeDashboardIncident(delta(111,'goal')),
 {scheduled:false,reason:'NO_ACTIVE_TICKET'},
 'no active pending-ticket match means no external request and no debounce timer');

watched.add('9001');
const reversal=await service.observeDashboardIncident({
 matchId:9001,source:'zizobet-dashboard',observedAt:'2026-12-02T18:01:00.000Z',
 changes:[{kind:'goal',team:'home',beforeCount:1,afterCount:0,delta:-1}]
});
assert.equal(reversal.scheduled,false,'a Dashboard correction/reversal does not create a new incident fetch');
assert.equal(scheduled.length,0,'a negative correction does not schedule secondary sources');
const first=await service.observeDashboardIncident(delta(9001,'goal'));
assert.equal(first.scheduled,true);
assert.equal(first.delayMs,10000);
assert.equal(scheduled.length,1,'one timer is created for the first match delta');

const second=await service.observeDashboardIncident(delta(9001,'corner'));
assert.equal(second.scheduled,true);
assert.equal(scheduled.length,1,'a second incident inside the debounce window is coalesced');

watched.clear();
scheduled[0].fn();
await new Promise(resolve=>setTimeout(resolve,0));
assert.equal(loads,0,'ticket status is rechecked after the delay, before loading/fetching the fixture');
assert.equal(requests,0,'no LiveScore, Cloudbet or worldcup26 call occurs after the ticket closes');
assert.equal(scheduled[0].cleared,false);

const restartTimers=[];
let restartQueries=0;
const restartService=createStatsService({
 env:{STATS_PROVIDERS_ENABLED:'true',STATS_REALTIME_ENABLED:'true'},
 getWatchIds:async()=>new Set(['9002']),
 runQuery:async(sql)=>{
  restartQueries++;
  assert.match(sql,/from app_zizobet_dashboard_snapshot/,
   'restart fallback reads only the archived Dashboard baseline');
  return {rows:[{
   observed_at:'2026-12-02T18:00:59.000Z',
   score_home:0,score_away:0,corners_home:1,corners_away:0,
   yellow_home:0,yellow_away:0,red_home:0,red_away:0
  }]};
 },
 request:async()=>{throw new Error('provider requests must wait for the debounce timer');},
 setTimeoutFn:(fn,delay)=>{const timer={fn,delay};restartTimers.push(timer);return timer;},
 clearTimeoutFn:()=>{}
});
const restartResult=await restartService.observeDashboardIncident({
 matchId:9002,source:'zizobet-dashboard',baselineMissing:true,
 observedAt:'2026-12-02T18:01:00.000Z',
 changes:[],score:{home:1,away:0},
 counters:{
  corner:{home:2,away:0},yellow:{home:1,away:0},red:{home:0,away:0}
 }
});
assert.equal(restartResult.scheduled,true,
 'the first Dashboard frame after restart recovers increments from the persisted baseline');
assert.deepEqual(restartResult.kinds,['goal','corner','card']);
assert.equal(restartQueries,1);
assert.equal(restartTimers.length,1);

console.log('PASS incident trigger: active-ticket gating, debounce/coalescing, reversals, and restart recovery for goals/corners/cards');
