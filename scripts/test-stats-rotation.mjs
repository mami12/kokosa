/** Isolated provider scheduling and quota regression; no real credentials or HTTP. */
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {createStatsService} from '../server/stats-providers/service.mjs';
import {displayGoalIntervals,displayTeamStatistics} from '../server/stats-providers/display-stats.mjs';
import {teamStatisticsFromRow} from '../server/match-statistics.mjs';

const database=new PGlite(),tenMinutes=600000,start=Date.parse('2026-11-04T18:00:00Z');
const totals={home:{shotsOnTarget:4,fouls:7,shots:10,corners:3,yellow:1,red:0,possession:60},away:{shotsOnTarget:2,fouls:11,shots:8,corners:1,yellow:0,red:0,possession:40}};
const names={shotsOnTarget:'Shots on target',fouls:'Fouls',shots:'Total Shots',corners:'Corner Kicks',yellow:'Yellow Cards',red:'Red Cards',possession:'Ball Possession'};
const json=(value,status=200,headers={})=>new Response(JSON.stringify(value),{status,headers});
const row=(id=101,extra={})=>({match_id:id,home:'Home '+id,away:'Away '+id,start_at:'2026-11-04T17:00:00Z',service:'LIVE',stats:{},raw:{homeTeam:{id:'h'+id},awayTeam:{id:'a'+id}},...extra});
let cases=0;
async function harness({env={},rows=[row()],stats=()=>totals,override=()=>null,events=()=>[],commentary=()=>({has_play_by_play:false,commentary:[]}),persistFacts=false}={}){
 await database.exec(`truncate app_ticket,app_ticket_line,app_match_result,app_match_snapshot,app_stats_cache,app_stats_usage,app_stat_review`);
 let at=start;const calls=[],unexpected=[],matches=new Map(rows.map(r=>[Number(r.match_id),r])),saved=[],persistedGoals=[],persistedTimed=[];
 const config={STATS_REALTIME_ENABLED:'false',WORLDCUP26_LEAGUES:'eng.1',...env};
 const loadedFinal=[];
 const request=async(value,options)=>{
  const url=new URL(value),path=url.pathname;
  const provider=url.host==='sports.bzzoiro.com'?'bsd':url.host==='worldcup26.ir'?'worldcup26':url.host==='sportapi.ai'?'sportapi':url.host==='api.goal-api.com'?'goalapi':'apifootball';
  const call={provider,path,url,at};calls.push(call);
  assert.ok(options.signal,'every HTTP request has a timeout');
  if(url.host==='sports.winbeast.com')return json({matches:[]});
  const custom=await override(call);if(custom)return custom;
  const all=[...matches.values()],id=Number(path.match(/(?:events|fixtures)\/(\d+)/)?.[1]??url.searchParams.get('fixture')??url.searchParams.get('id')),match=matches.get(id);
  const fixture=r=>({id:r.match_id,home_team:r.home,away_team:r.away,event_date:r.start_at,kickoff_utc:r.start_at,homeTeamName:r.home,awayTeamName:r.away,kickoffUtc:r.start_at,
   fixture:{id:r.match_id,date:r.start_at},teams:{home:{id:'h'+r.match_id,name:r.home},away:{id:'a'+r.match_id,name:r.away}}});
  if(provider==='bsd'){
   if(path==='/api/v2/events/')return json({results:all.map(fixture),next:null});
   if(path.endsWith('/stats/')&&match)return json({stats:stats(provider,match)});
   if(path.endsWith('/incidents/')&&match)return json({incidents:events(provider,match)});
   if(path.endsWith('/commentary/')&&match)return json(commentary(provider,match));
   if(path.endsWith('/availability/'))return json({available:{incidents:true}});
   if(path.endsWith('/lineups/'))return json({lineup_status:'confirmed',lineups:{}});
   if(match&&path==='/api/v2/events/'+id+'/')return json({status:match.feed_status==='FT'?'finished':'live',home_score:match.home_score??0,away_score:match.away_score??0});
  }
  if(provider==='worldcup26'){
   if(path.endsWith('/scoreboard'))return json({events:all.map(r=>({id:r.match_id,date:r.start_at,competitions:[{status:{type:{completed:r.feed_status==='FT'}},competitors:['home','away'].map(side=>({id:(side==='home'?'h':'a')+r.match_id,homeAway:side,team:{displayName:r[side]},statistics:Object.entries(stats(provider,r)[side]??{}).map(([key,value])=>({name:names[key],displayValue:value}))}))}]}))});
   if(path.endsWith('/plays'))return json({items:match?events(provider,match):[],pageCount:1});
  }
  if(provider==='sportapi'){
   if(match&&path.endsWith('/fixtures/'+id))return json({fixture:{status:match.feed_status==='FT'?'FT':'LIVE'}});
   if(path.includes('/fixtures/date/'))return json({success:true,data:all.map(fixture)});
   if(path.endsWith('/stats')&&match)return json({success:true,data:stats(provider,match)});
   if(path.endsWith('/events')&&match)return json({success:true,data:events(provider,match)});
  }
  if(provider==='goalapi'){
   if(match&&path.endsWith('/fixtures/'+id))return json({success:true,data:{id,matchStatus:match.feed_status==='FT'?'FINISHED':'LIVE'}});
   if(path.includes('/fixtures/date/'))return json({success:true,data:all.map(fixture),pagination:{hasMore:false}});
   if(path.endsWith('/statistics')&&match){const values=stats(provider,match);return json({success:true,data:{match:{fullTime:Object.keys(names).map(key=>({name:names[key],home:values.home?.[key],away:values.away?.[key]}))}}});}
   if(path.endsWith('/events')&&match)return json({success:true,data:events(provider,match)});
  }
  if(provider==='apifootball'){
   if(match&&url.searchParams.has('id'))return json({response:[{fixture:{id,status:{short:match.feed_status==='FT'?'FT':'LIVE'}}}]});
   if(url.searchParams.has('date')||url.searchParams.get('live')==='all')return json({response:all.map(fixture)});
   if(path.endsWith('/statistics')&&match)return json({response:['home','away'].map(side=>({team:{id:(side==='home'?'h':'a')+id},statistics:Object.entries(stats(provider,match)[side]??{}).map(([key,value])=>({type:names[key],value}))}))});
   if(path.endsWith('/events')&&match)return json({response:events(provider,match),paging:{pages:1}});
  }
  unexpected.push(value);throw Error('UNEXPECTED_TEST_ENDPOINT');
 };
 const create=()=>createStatsService({runQuery:(...args)=>database.query(...args),env:config,request,now:()=>at,loadMatch:async id=>{loadedFinal.push(Number(id));return matches.get(id);},loadSnapshots:async()=>[],
  getEventWatchIds:async()=>new Set((await database.query("select distinct match_id from app_ticket_line where status='PENDING' and market_name='Total goals in minutes 1-15'")).rows.map(r=>String(r.match_id))),saveEvidence:async(id,evidence)=>saved.push({id,evidence}),
  ...(persistFacts?{persistGoalFacts:async(id,evidence)=>{persistedGoals.push({id,evidence});return {stored:true};},
   persistTimedFacts:async(id,evidence)=>{persistedTimed.push({id,evidence});return {stored:true};}}:{})});
 const bet=async(id,ticket='ticket-'+id,status='PENDING',lineStatus='PENDING',liveContract=null)=>{
  await database.query('insert into app_ticket(id,status) values($1,$2) on conflict(id) do update set status=excluded.status',[ticket,status]);
  await database.query('insert into app_ticket_line(ticket_id,match_id,status,market_name,live_contract) values($1,$2,$3,$4,$5::jsonb)',[ticket,id,lineStatus,'1X2',liveContract?JSON.stringify(liveContract):null]);
 };
 return {service:create(),create,calls,matches,config,saved,persistedGoals,persistedTimed,loadedFinal,bet,advance:ms=>{at+=ms;},setTime:value=>{at=Date.parse(value);},stats:(service,r=rows[0])=>teamStatisticsFromRow({...r,stats:service.displayStatistics(r)}),verify:()=>{assert.deepEqual(unexpected,[]);cases++;}};
}

try{
 await database.exec(`create table app_ticket(id text primary key,status text);
  create table app_ticket_line(ticket_id text,match_id bigint,status text,market_name text,live_contract jsonb);
  create table app_match_result(match_id bigint primary key,home_score int,away_score int,source text not null default 'ZIZOBET');
  create table app_match_snapshot(match_id bigint primary key,snapshot jsonb not null);
  create table app_match_event_coverage(match_id bigint,provider text,kind text,count_home int,count_away int,complete boolean,confirmed_at timestamptz,card_colors_verified boolean,through_minute int,observed_at timestamptz);
  create table app_stats_cache(cache_key text primary key,payload jsonb not null,updated_at timestamptz not null default now());
  create table app_stats_usage(provider text,period text,calls int,primary key(provider,period));
  create table app_stat_review(match_id bigint primary key,payload jsonb not null,updated_at timestamptz default now());`);

 // BSD corner chronology is served by commentary, not /incidents/.
 {
  const notes=[
   {id:'bsd-corner-1',type:'corner',period:1,minute:14,added_time:null,second:8,team:'home'},
   {id:'bsd-yellow-1',type:'yellow_card',period:1,minute:23,added_time:null,second:11,team:'home',
    player:{id:21,name:'Booked Home'}},
   {id:'bsd-red-1',type:'red_card',period:2,minute:90,added_time:4,second:42,team:'away',
    player:{id:22,name:'Sent Off Away'}}
  ];
  const finalStats={
   home:{shotsOnTarget:4,fouls:7,shots:10,corners:1,yellow:1,red:0,possession:60},
   away:{shotsOnTarget:2,fouls:11,shots:8,corners:0,yellow:0,red:1,possession:40}
  };
  const h=await harness({
   env:{BSD_API_KEY:'test-key',WORLDCUP26_DAY_LIMIT:'0'},
   rows:[row(901,{feed_status:'FT',home_score:1,away_score:0})],
   stats:()=>finalStats,
   commentary:()=>({has_play_by_play:true,commentary:notes})
  });
  const recovered=await h.service.recoverHistoricalMatch(h.matches.get(901),{
   neededKinds:['corner','card'],expectedScore:{home:1,away:0}
  });
  assert.equal(recovered?.byKind?.corner?.source,'bsd',
   'BSD commentary corners reconcile against explicit BSD team counters');
  assert.equal(recovered?.byKind?.card?.source,'bsd',
   'BSD card chronology reconciles independently from the same provider');
  assert.deepEqual(recovered.byKind.corner.cornerEvents.map(event=>[
   event.providerEventId,event.team,event.minute,event.seconds
  ]),[['bsd-corner-1','home',14,8]]);
  assert.deepEqual(recovered.byKind.card.cardEvents.map(event=>[
   event.providerEventId,event.team,event.cardColor,event.minute,event.injury,event.seconds
  ]),[
   ['bsd-yellow-1','home','yellow',23,0,11],
   ['bsd-red-1','away','red',90,4,42]
  ],'BSD seconds remain within the displayed minute and added time stays separate');
  assert.ok(h.calls.some(call=>call.path.endsWith('/commentary/')),
   'Historical corner/card recovery requests the BSD commentary endpoint');
  h.verify();
 }
 // A VAR-rescinded card is excluded even when commentary and incident IDs differ.
 {
  const h=await harness({
   env:{BSD_API_KEY:'test-key',WORLDCUP26_DAY_LIMIT:'0'},
   rows:[row(903,{feed_status:'FT',home_score:0,away_score:0})],
   stats:()=>({
    home:{shotsOnTarget:4,fouls:7,shots:10,corners:0,yellow:0,red:0},
    away:{shotsOnTarget:2,fouls:11,shots:8,corners:0,yellow:0,red:0}
   }),
   events:()=>[{id:'incident-rescinded',type:'card',is_home:true,minute:23,
    player_id:21,player:{id:21,name:'Booked Home'},rescinded:true}],
   commentary:()=>({has_play_by_play:false,commentary:[
    {id:'commentary-rescinded',type:'yellow_card',period:1,minute:23,second:11,
     team:'home',player:{id:21,name:'Booked Home'}}
   ]})
  });
  const recovered=await h.service.recoverHistoricalMatch(h.matches.get(903),{
   neededKinds:['card'],expectedScore:{home:0,away:0}
  });
  assert.equal(recovered?.byKind?.card?.source,'bsd');
  assert.equal(recovered.byKind.card.cardEvents.length,0,
   'Overturned cards do not count even if endpoint event IDs differ');
  h.verify();
 }
 // Empty BSD payloads without an explicit incidents capability are not zero-card proof.
 {
  const h=await harness({
   env:{BSD_API_KEY:'test-key',WORLDCUP26_DAY_LIMIT:'0'},
   rows:[row(904,{feed_status:'FT',home_score:0,away_score:0})],
   stats:()=>({
    home:{shotsOnTarget:4,fouls:7,shots:10,corners:0,yellow:0,red:0},
    away:{shotsOnTarget:2,fouls:11,shots:8,corners:0,yellow:0,red:0}
   }),
   override:call=>call.path.endsWith('/availability/')?
    json({available:{incidents:false}}):
    call.path.endsWith('/commentary/')?json({error:'unavailable'},503):null
  });
  const recovered=await h.service.recoverHistoricalMatch(h.matches.get(904),{
   neededKinds:['card'],expectedScore:{home:0,away:0}
  });
  assert.equal(recovered?.byKind?.card,undefined,
   'Unavailable incident and commentary feeds cannot certify zero cards');
  h.verify();
 }
 // A commentary response without play-by-play must not certify corner markets,
 // even if a partial commentary list happens to contain a corner line.
 {
  const h=await harness({
   env:{BSD_API_KEY:'test-key',WORLDCUP26_DAY_LIMIT:'0'},
   rows:[row(902,{feed_status:'FT',home_score:1,away_score:0})],
   stats:()=>({
    home:{shotsOnTarget:4,fouls:7,shots:10,corners:1,yellow:1,red:0},
    away:{shotsOnTarget:2,fouls:11,shots:8,corners:0,yellow:0,red:1}
   }),
   commentary:()=>({has_play_by_play:false,commentary:[
    {id:'partial-corner',type:'corner',period:1,minute:14,second:8,team:'home'},
    {id:'partial-yellow',type:'yellow_card',period:1,minute:23,second:11,team:'home'},
    {id:'partial-red',type:'red_card',period:2,minute:88,second:42,team:'away'}
   ]})
  });
  const recovered=await h.service.recoverHistoricalMatch(h.matches.get(902),{
   neededKinds:['corner','card'],expectedScore:{home:1,away:0}
  });
  assert.equal(recovered?.byKind?.corner,undefined,
   'Partial commentary is never accepted as a complete corner timeline');
  assert.equal(recovered?.byKind?.card?.source,'bsd',
   'Cards remain available even when corner play-by-play is not covered');
  h.verify();
 }
 // Secondary API event information must never be written as primary
 // goal/corner/card facts even when a matching FT result is available.
 {
  const source=[{type:'corner',id:'c1',is_home:true,minute:12,player:{id:'p1',name:'Corner Taker'}},
    {type:'corner',id:'c2',is_home:true,minute:18},
    {type:'corner',id:'c3',is_home:true,minute:28},
    {type:'corner',id:'c4',is_home:false,minute:48}];
  const h=await harness({env:{BSD_API_KEY:'test-key',WORLDCUP26_DAY_LIMIT:'0'},
   rows:[row(101,{feed_status:'FT'})],events:()=>source,persistFacts:true});
  await h.bet(101);
  await database.query("update app_ticket_line set market_name='Total goals in minutes 1-15' where match_id=101");
  await database.query('insert into app_match_result(match_id,home_score,away_score) values(101,0,0)');
  await h.service.tick();
  assert.equal(h.persistedTimed.length,0,'External cards/corners cannot become primary facts');
  assert.equal(h.persistedGoals.length,0,'External goal incidents cannot become primary facts');
  assert.equal(h.saved.length,0,'External FT incidents cannot replace Zizobet event evidence');
  assert.equal(h.calls.some(call=>call.url.host.includes('zizobet')),false,
   'Supplementary incident collection must not fetch bookmaker odds');
  h.verify();
 }
 // Provider recovery is enabled by default for watched tickets; operators can still disable it explicitly.
 {const h=await harness({env:{STATS_PROVIDERS_ENABLED:'false',BSD_API_KEY:'test-key'}});await h.bet(101);await h.service.tick();assert.equal(h.calls.length,0,'Explicit false disables supplementary providers');h.verify();}
 // Opening a detail without an active ticket must not spend provider quota.
 {const h=await harness();h.service.warm(row());await h.service.warmStatistics(row());assert.equal(h.calls.length,0,'unbet detail views do not trigger supplemental APIs');h.advance(tenMinutes);h.service.warm(row());await h.service.warmStatistics(row());assert.equal(h.calls.length,0,'unbet detail views remain excluded');h.verify();}
 // An active ticket authorizes provider recovery; an unbet detail does not.
 {const h=await harness({env:{BSD_API_KEY:'test-key'}});await h.bet(101);await h.service.update(row(),true);assert.ok(h.calls.length>0,'an active ticket with a configured alternative provider enables recovery');h.verify();}
 // Unbet fixtures never fan out, even when several details are opened concurrently.
 {const rows=[row(),row(102),row(103)],h=await harness({rows});for(const r of rows)h.service.warm(r);await Promise.all(rows.map(r=>h.service.warmStatistics(r)));assert.equal(h.calls.length,0,'unbet detail views are not provider-watch subscriptions');h.verify();}
 {const r=row(101,{service:'PREMATCH'}),h=await harness({rows:[r]});h.service.warm(r);await h.service.warmStatistics(r);assert.equal(h.calls.length,0,'unbet prematch detail does not start enrichment');const count=h.calls.length;h.advance(12*60000+1);await h.service.tick();assert.equal(h.calls.length,count,'unbet prematch remains excluded');h.verify();}
 // A non-viewed detail, a prematch bet, a closed parent and a settled line spend nothing.
 {
  const h=await harness({env:{BSD_API_KEY:'test-key'},rows:[row(),row(102,{service:'PREMATCH'}),row(103),row(104)]});
  await h.service.warmStatistics(row());await h.service.update(row());
  await h.bet(102);await h.bet(103,'closed','WON');await h.bet(104,'settled-line','PENDING','WON');
  await h.service.tick();assert.equal(h.calls.length,0);h.verify();
 }
 {
  const h=await harness({env:{BSD_API_KEY:'test-key'},rows:[row(101,{feed_status:'FT'})]});await h.bet(101);
  await database.query("update app_ticket_line set market_name='Total Corners Over/Under' where match_id=101");
  await database.query('insert into app_match_result(match_id,home_score,away_score) values(101,0,0)');
  const oldFetch=globalThis.fetch;globalThis.fetch=async()=>new Response('{}',{status:503});
  try{await h.service.tick();}finally{globalThis.fetch=oldFetch;}
  assert.ok(h.calls.length>0,'a pending aggregate-stat market starts final verification even when the catalog lags');h.verify();
 }
 // Shared 10-minute schedule works without viewers, through restart and without duplicate tickets.
 {
  let count=4;
  const h=await harness({env:{BSD_API_KEY:'test-key'},stats:()=>({...totals,home:{...totals.home,shotsOnTarget:count}})});
  await h.bet(101);await h.bet(101,'another-bet');
  await Promise.all([h.service.tick(),h.service.warmStatistics(row()),h.service.warmStatistics(row())]);
  const statsCalls=()=>h.calls.filter(call=>call.path.endsWith('/stats/')).length;
  assert.equal(statsCalls(),1,'one scoreboard stats request is made for the active ticket');
  assert.equal(h.calls.filter(call=>call.path.endsWith('/plays')).length,0,'no auxiliary goal play-by-play is requested');
  assert.equal(h.stats(h.service).home.shotsOnTarget,4);
  h.advance(tenMinutes-1);await h.service.tick();assert.equal(statsCalls(),1);
  const restarted=h.create();await restarted.tick();assert.equal(statsCalls(),1,'restart keeps the next refresh');
  h.advance(1);count=7;await restarted.tick();assert.equal(h.stats(restarted).home.shotsOnTarget,7,'non-null totals actually refresh');
  assert.equal(statsCalls(),2,'mapped fixture refreshes statistics without another discovery');
  const callsBeforeClose=h.calls.length;
  await database.query("update app_ticket set status='CASHED_OUT'");h.advance(tenMinutes);await restarted.tick();await restarted.warmStatistics(row());
  assert.equal(h.calls.length,callsBeforeClose,'closing all tickets stops provider HTTP');
  h.verify();
 }
 // Independent event evidence is still verified after FT, bypassing the live ten-minute wait.
 {
  const h=await harness({env:{BSD_API_KEY:'test-key'}});await h.bet(101);
  await database.query("update app_ticket_line set market_name='Total goals in minutes 1-15'");
  await h.service.tick();assert.equal(h.saved.length,0);
  h.matches.get(101).feed_status='FT';await database.query('insert into app_match_result(match_id,home_score,away_score) values(101,0,0)');
  await h.service.tick();assert.equal(h.saved.length,0,
   'Final third-party events remain supplementary, not settlement evidence');h.verify();
 }
 // A new timeline is collected every cycle; cards and missed penalties are never goals.
 {
  const h=await harness({rows:[row(101,{home_score:1,away_score:0})],env:{BSD_API_KEY:'test-key'},events:provider=>provider==='worldcup26'?[{id:'g',scoringPlay:true,clock:{displayValue:"15'"},period:{number:1},team:{source_id:'h101'}}]:[]});await h.bet(101);
  await h.service.tick();assert.equal(h.service.displayGoalIntervalStats(row()),null,'Auxiliary event timelines cannot replace a missing confirmed Zizobet goal history');h.verify();
 }
 {
  let scored=false;
  const h=await harness({env:{BSD_API_KEY:'test-key'},events:()=>scored?[{id:'goal',type:'goal',is_home:true,minute:15},{id:'card',type:'card',is_home:true,minute:18}]:[]});await h.bet(101);
  await h.service.tick();assert.equal(h.service.displayGoalIntervalStats(row()),null,'Do not infer intervals from foreign event feeds without Zizobet confirmation');
  scored=true;h.advance(tenMinutes);await h.service.tick();h.advance(tenMinutes);await h.service.tick();
  assert.equal(h.service.displayGoalIntervalStats(row()),null,'Changing secondary play-by-play never replaces primary minutes');h.verify();
 }
 assert.equal(displayGoalIntervals('bsd',{incidents:[{id:'card',type:'card',minute:2,is_home:true},{id:'missed',type:'penalty_missed',minute:3,is_home:true}]},{}).reduce((sum,x)=>sum+x.home+x.away,0),0);
 assert.equal(displayGoalIntervals('sportapi',{data:[{id:'g',event_type:'goal',team_side:'home',minute:"55'"}]},{} )[3].home,1);
 assert.equal(displayTeamStatistics('bsd',{stats:{home:{total_shots:12,corner_kicks:0,ball_possession:55,yellow_cards:2},away:{}}},{}).corners.home,0);
 // Observed headers do not spend remote requests without a bet or detail viewer.
 {
  const rows=[row(101),row(102)];
  const h=await harness({rows,env:{STATS_REALTIME_ENABLED:'true',
   BSD_API_KEY:'test-key',WORLDCUP26_DAY_LIMIT:'0'}});
  h.service.observeMatch(rows[0]);h.service.observeMatch(rows[1]);
  await h.service.tick();
  assert.equal(h.calls.length,0,'Unbet, unopened LIVE matches must not call supplemental APIs');
  await h.bet(101);
  await h.service.warm(rows[0]);
  const initial=h.calls.length;
  assert.ok(initial>0,'Opening one match allows targeted supplemental statistics');
  assert.ok(h.calls.every(call=>!call.url.toString().includes('/events/102/')),
    'Other unopened fixtures do not start independent requests');
  h.advance(10000);await h.service.tick();
  assert.equal(h.calls.length,initial,'No new requests on mere 10-second clock advancement');
  h.advance(25000);await h.service.tick();
  assert.ok(h.calls.length>initial,'Refresh after 30 seconds, not ten minutes');
  const beforeEvent=h.calls.length;
  h.service.observeMatch({...rows[0],home_score:0,away_score:0,
   raw:{...rows[0].raw,eventTimeline:[{id:'corner-1',type:'corner',minute:18}]}});
  await h.service.tick();
  assert.ok(h.calls.length>beforeEvent,'Zizobet incident change bypasses cached secondary stats');
  h.verify();
 }

 // Final-statistics settlement recovery loads only a bounded rotating batch.
 // The durable cursor survives a service restart and wraps without starving IDs.
 {
  const rows=Array.from({length:10},(_,i)=>row(401+i,{feed_status:'FT'}));
  const h=await harness({rows,env:{STATS_PROVIDERS_ENABLED:'true',
   STATS_FINAL_BATCH_SIZE:'3',WORLDCUP26_DAY_LIMIT:'0',BSD_DAY_LIMIT:'0',
   SPORTAPI_DAY_LIMIT:'0',GOALAPI_DAY_LIMIT:'0',APIFOOTBALL_DAY_LIMIT:'0'}});
  for(const r of rows){
   await h.bet(r.match_id,'final-'+r.match_id);
   const source=r.match_id>=409?'FEED':'ZIZOBET';
   await database.query(
    'insert into app_match_result(match_id,home_score,away_score,source) values($1,0,0,$2)',
    [r.match_id,source]
   );
   if(r.match_id>=409){
    const provider=r.match_id===409?'ZIZOBET':'YBETS';
    await database.query(
     'insert into app_match_snapshot(match_id,snapshot) values($1,$2::jsonb)',
     [r.match_id,JSON.stringify({raw:{provider}})]
    );
   }
  }
  let result=await h.service.warmFinalPending();
  assert.equal(result.examined,3,'The final recovery pass is bounded by STATS_FINAL_BATCH_SIZE');
  assert.deepEqual(h.loadedFinal,[401,402,403]);
  h.loadedFinal.length=0;
  const restarted=h.create();
  result=await restarted.warmFinalPending();
  assert.equal(result.examined,3);
  assert.deepEqual(h.loadedFinal,[404,405,406],
   'The persisted cursor resumes after a service restart');
  h.loadedFinal.length=0;
  result=await restarted.warmFinalPending();
  assert.equal(result.examined,3);
  assert.deepEqual(h.loadedFinal,[407,408,409],
   'Ticket recovery proceeds independently of legacy bookmaker snapshot provenance');
  h.loadedFinal.length=0;
  result=await restarted.warmFinalPending();
  assert.equal(result.examined,1);
  assert.deepEqual(h.loadedFinal,[410],
   'Every pending ticket is eligible for Winbeast + FeedConstruct verification, regardless of legacy result origin');
  h.loadedFinal.length=0;
  result=await restarted.warmFinalPending();
  assert.equal(result.examined,3);
  assert.deepEqual(h.loadedFinal,[401,402,403],
   'When the cursor reaches the end it wraps to pending fixtures at the start');
  h.verify();
 }
 console.log(`PASS ${cases} provider scenarios: on-demand watched matches, ten-minute fallback, rotation/restart, verified statistics, HTTP quotas and final evidence`);
}finally{await database.close();}
