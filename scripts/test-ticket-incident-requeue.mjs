import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {createStatsService} from '../server/stats-providers/service.mjs';

const database=new PGlite();
await database.exec('create table app_ticket(id text primary key,status text); create table app_ticket_line(ticket_id text,match_id bigint,status text);');
await database.query("insert into app_ticket(id,status) values('ticket-9001','PENDING')");
await database.query("insert into app_ticket_line(ticket_id,match_id,status) values('ticket-9001',9001,'PENDING')");

let firstListResolve,firstListStartedResolve;
const firstListStarted=new Promise(resolve=>{firstListStartedResolve=resolve;});
const firstListPayload=new Promise(resolve=>{firstListResolve=resolve;});
let listCalls=0,scoreboardCalls=0,incidentCalls=0,statisticsCalls=0,cloudbetListCalls=0,cloudbetDetailCalls=0;
const requestHosts=new Set();
const fixture={
 Eid:'ls-9001',
 T1:[{ID:1,Nm:'FC Inter'}],
 T2:[{ID:2,Nm:'AC Milan'}],
 Esd:'20261202180000',
 CompN:'Serie A',Cnm:'Italy',
 Tr1:'1',Tr2:'0',Eps:"12'"
};
const json=value=>new Response(JSON.stringify(value),{
 status:200,headers:{'content-type':'application/json'}
});
const cloudbetFixture={
 id:'cb-9001',home:'Inter Milan',away:'Milan',
 start:'2026-12-02T18:00:00.000Z',competition:'Serie A',country:'Italy'
};
const request=async url=>{
 const parsed=new URL(url);requestHosts.add(parsed.hostname);
 if(parsed.hostname==='www.cloudbet.com'){
  if(parsed.pathname.endsWith('/events')){
   cloudbetListCalls++;return json({events:[cloudbetFixture]});
  }
  if(parsed.pathname.includes('/events/cb-9001')){
   cloudbetDetailCalls++;return json({...cloudbetFixture,events:[]});
  }
 }
 if(parsed.pathname==='/api/v2/live/soccer/1'){
  listCalls++;
  if(listCalls===1){firstListStartedResolve();return firstListPayload;}
  return json({Stages:[{CompN:'Serie A',Cnm:'Italy',Events:[fixture]}]});
 }
 if(parsed.pathname.includes('/scoreboard/soccer/')){
  scoreboardCalls++;return json({Event:fixture});
 }
 if(parsed.pathname.includes('/incidents/soccer/')){
  incidentCalls++;return json({Incs:{
   '1':[{IT:'G',Min:12,Aid:101,Pn:'Inter Scorer',Sor:1}],
   '2':[]
  }});
 }
 if(parsed.pathname.includes('/statistics/soccer/')){
  statisticsCalls++;return json({statistics:[]});
 }
 throw new Error('Unexpected request: '+url);
};

const scheduled=[];
const service=createStatsService({
 runQuery:(...args)=>database.query(...args),
 env:{
  STATS_PROVIDERS_ENABLED:'true',
  STATS_REALTIME_ENABLED:'true',
  STATS_INCIDENT_DEBOUNCE_MS:'10000',
  WORLDCUP26_DAY_LIMIT:'0'
 },
 request,
 loadMatch:async id=>({
  match_id:id,home:'Inter Milan',away:'Milan',
  start_at:'2026-12-02T18:00:00.000Z',
  tournament_name:'Serie A',category_name:'Italy',service:'LIVE'
 }),
 loadSnapshots:async()=>[],
 now:()=>Date.parse('2026-12-02T18:01:00.000Z'),
 setTimeoutFn:(fn,delay)=>{
  const timer={fn,delay,unref(){},fired:false};
  scheduled.push(timer);return timer;
 },
 clearTimeoutFn:timer=>{timer.cleared=true;}
});
const delta=(beforeCount,afterCount,kind='goal')=>({
 matchId:9001,source:'zizobet-dashboard',
 observedAt:'2026-12-02T18:01:00.000Z',
 changes:[{kind,team:'home',beforeCount,afterCount,delta:afterCount-beforeCount}]
});
assert.equal((await service.observeDashboardIncident(delta(0,1))).scheduled,true);
assert.equal(scheduled.length,1);
scheduled[0].fired=true;
scheduled[0].fn();
await firstListStarted;

assert.equal((await service.observeDashboardIncident(delta(1,2))).scheduled,true,
 'a new Dashboard delta during an active source request is queued independently');
assert.equal(scheduled.length,2);
scheduled[1].fired=true;
scheduled[1].fn();
// The fired timer must be replaced while the first request is still in flight.
assert.equal(scheduled.length,3,
 'an in-flight match receives a real retry timer rather than a stale fired handle');
assert.equal(scheduled[2].delay,10000);

firstListResolve(json({Stages:[{CompN:'Serie A',Cnm:'Italy',Events:[fixture]}]}));
const until=Date.now()+5000;
while(scoreboardCalls<1&&Date.now()<until)await new Promise(resolve=>setTimeout(resolve,10));
assert.equal(scoreboardCalls,1,'the first coalesced request was completed');
assert.equal(incidentCalls,1);
assert.equal(statisticsCalls,1);
assert.deepEqual([...requestHosts].sort(),[
 'prod-cdn-mev-api.lsmedia1.com','prod-cdn-public-api.lsmedia1.com','www.cloudbet.com'
 ],
 'each Dashboard incident must call LiveScore and Cloudbet using their configured endpoints');
const persistedUntil=Date.now()+5000;
let persisted=0;
while(persisted<1&&Date.now()<persistedUntil){
 persisted=Number((await database.query(
  'select count(*)::int as count from app_supplemental_match_snapshot where match_id=9001'
 )).rows[0]?.count??0);
 if(persisted<1)await new Promise(resolve=>setTimeout(resolve,10));
}
assert.equal(persisted,2,'LiveScore and Cloudbet snapshots were stored before the queued recheck');
await new Promise(resolve=>setTimeout(resolve,0));

scheduled[2].fired=true;
scheduled[2].fn();
const secondUntil=Date.now()+5000;
while(scoreboardCalls<2&&Date.now()<secondUntil)await new Promise(resolve=>setTimeout(resolve,10));
assert.equal(scoreboardCalls,2,
 'the delta received during the first request is fetched after the retry window');
assert.equal(incidentCalls,2);
assert.equal(statisticsCalls,2);

const rows=(await database.query(
 "select provider,kind,team,minute,player_name from app_supplemental_match_incident where match_id=9001 and active=true"
)).rows;
assert.deepEqual(rows.map(row=>[row.provider,row.kind,row.team,row.minute,row.player_name]),
 [['livescore','goal','home',12,'Inter Scorer']],
 'repeat verification upserts one source event instead of duplicating chronology rows');
assert.equal(cloudbetListCalls,1,'Cloudbet fixture discovery runs for the initial goal trigger');
assert.equal(cloudbetDetailCalls,2,'Cloudbet incident details are refreshed for both Dashboard goal triggers');

const triggerAndVerifyBothSources=async kind=>{
 const beforeLivescore=scoreboardCalls,beforeCloudbet=cloudbetDetailCalls;
 const result=await service.observeDashboardIncident(delta(2,3,kind));
 assert.equal(result.scheduled,true,kind+' Dashboard delta is scheduled');
 const timer=scheduled.at(-1);timer.fired=true;timer.fn();
 const end=Date.now()+5000;
 while((scoreboardCalls<beforeLivescore+1||cloudbetDetailCalls<beforeCloudbet+1)&&Date.now()<end)
  await new Promise(resolve=>setTimeout(resolve,10));
 assert.equal(scoreboardCalls,beforeLivescore+1,'LiveScore is activated for '+kind);
 assert.equal(cloudbetDetailCalls,beforeCloudbet+1,'Cloudbet is activated for '+kind);
};
await triggerAndVerifyBothSources('corner');
await triggerAndVerifyBothSources('card');
const providerHealth=service.health().providers;
assert.deepEqual(providerHealth.livescore.lastTicketIncidentTriggerKinds,['card']);
assert.deepEqual(providerHealth.cloudbet.lastTicketIncidentTriggerKinds,['card']);

console.log('PASS ticket incident requeue: LiveScore and Cloudbet are activated for goals, corners and cards; in-flight deltas are retried after cooldown');
