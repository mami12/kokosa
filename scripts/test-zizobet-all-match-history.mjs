import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {LEDGER_SQL} from '../server/ledger/schema.mjs';
import {projectZizobetHistory,createZizobetHistoryArchive,createObservedZizobetTimelineArchive} from '../server/ledger/zizobet-match-history.mjs';
import {normalizeLiveFrame} from '../server/ledger/live-observation-store.mjs';
import {startZizoFeed,timelineCounterMismatches,liveTimelineRetryDelay} from '../server/zizobet-feed.mjs';
assert.equal(liveTimelineRetryDelay(1),10000,'first live Timeline retry is scheduled after 10 seconds');
assert.equal(liveTimelineRetryDelay(2),25000,'second live Timeline retry is scheduled after 25 seconds');
assert.equal(liveTimelineRetryDelay(3),60000,'later retries return to the configured history interval');
import {providerTimeline,mergeProviderTimeline} from '../server/live-event-timeline.mjs';

const game=(score,clock,events,extra={})=>({
 Match:{GameID:7,Score:score,MatchTimeExtended:clock,MatchStatusID:10,EventStatus:10,
  CornersTeam1:0,CornersTeam2:0,YellowCardsTeam1:0,YellowCardsTeam2:0,
  RedCardsTeam1:0,RedCardsTeam2:0,...extra},
 TimeLines:events, gmk:[{v:99.9,mid:602}], hprs:[{v:88.8}]
});
const g1={id:'goal-1',type:'score_change',gt:10,clk:'10:05',team:1,
 player_name:'First Scorer'};
const g2={id:'goal-2',type:'score_change',gt:22,clk:'22:44',team:2,
 pl:'Second Scorer'};
const fixture={home:'Home United',away:'Away United',start_at:'2026-11-12T12:00:00Z'};

const projected=projectZizobetHistory(8000000000007,game('1:0','11:00',[g1]),fixture);

const earlierTimeline=[
 {id:'goal-home-1',type:'goal',team:'home',minute:10,counterOrdinal:1},
 {id:'goal-home-2',type:'goal',team:'home',minute:20,counterOrdinal:2},
 {id:'corner-away-1',type:'corner',team:'away',minute:15,counterOrdinal:1}
];
const partialTimeline=mergeProviderTimeline(earlierTimeline,[
 {id:'goal-home-1',type:'goal',team:'home',minute:10,counterOrdinal:1}
],{verifiedKinds:[]});
assert.equal(partialTimeline.filter(event=>event.type==='goal').length,2,
 'An incomplete TimeLines response cannot erase a previously observed goal');
const correctedTimeline=mergeProviderTimeline(earlierTimeline,[
 {id:'goal-home-1-corrected',type:'goal',team:'home',minute:11,counterOrdinal:1}
],{verifiedKinds:['goal']});
assert.deepEqual(correctedTimeline.filter(event=>event.type==='goal').map(event=>event.minute),[11],
 'A reconciled goal category replaces its previous timeline, including corrections');
assert.ok(correctedTimeline.some(event=>event.type==='corner'&&event.id==='corner-away-1'),
 'A goal correction must not erase the unverified corner category');
assert.deepEqual(timelineCounterMismatches({
 Match:{Score:'2:0',MatchTimeExtended:'32:00',CornersTeam1:0,CornersTeam2:0},
 TimeLines:[{id:'one-goal',type:'score_change',team:1,gt:10}]
}),['goal'],'A scoreboard goal missing from TimeLines triggers a targeted refresh');
assert.deepEqual(timelineCounterMismatches({
 Match:{Score:'1:0',MatchTimeExtended:'32:00',CornersTeam1:0,CornersTeam2:0},
 TimeLines:[{id:'one-goal',type:'score_change',team:1,gt:10}]
}),[],'A reconciled goal list does not trigger another request');
assert.deepEqual(timelineCounterMismatches({
 Match:{Score:'1:0',MatchTimeExtended:'32:00',CornersTeam1:0,CornersTeam2:0}
}),['goal'],'A scoreboard with no TimeLines at all enters bounded goal recovery');
assert.deepEqual(timelineCounterMismatches({
 Match:{Score:'0:0',MatchTimeExtended:'32:00',CornersTeam1:0,CornersTeam2:0}
}),[],'No empty timeline retries endlessly when all provider counters are zero');
assert.equal(projected.events[0].playerName,'First Scorer',
 'The financial/parser path must recognize the same actor fields as the live UI');
assert.equal(projected.events[0].minute,10);
assert.equal(projected.events[0].minuteLabel,'10');
const lateCorners=normalizeLiveFrame({
 Match:{...game('0:0','90:00',[]).Match,MatchStatusID:40,EventStatus:40,
  MatchTimeExtended:'90:00',CornersTeam1:1,CornersTeam2:1},
 TimeLines:[
  {id:'late-corner-alias',type:'Corner',gt:'90+2',clk:'92:15',team:1},
  {id:'late-corner-native',type:'corner_kick',gt:'95',clk:'95:44',team:2}
 ]
});
assert.deepEqual(lateCorners.events.map(event=>[event.type,event.minute]),
 [['corner',92],['corner',95]],
 'Zizobet corner event types and 92/95-minute incidents enter primary event facts');
assert.deepEqual(lateCorners.events.map(event=>[event.minuteLabel,event.providerMinuteLabel]),
 [['92','90+2'],['95','95']],
 'Backend history exposes absolute minutes while retaining the provider notation');

assert.equal(lateCorners.coverage.cornerThrough,130,
 'A reconciled FT event list with final 1-1 corner counters covers stoppage time');

// Exact duplicate Zizobet rows can represent two provider-counted incidents.
// Keep both from normalization through the independent history archive.
const repeatedCorners=[
 {id:'inter-45-corner',type:'corner_kick',team:1,gt:'45',clk:'45:00',pl:'Dimarco'},
 {id:'inter-45-corner',type:'corner_kick',team:1,gt:'45',clk:'45:00',pl:'Dimarco'}
];
const repeatedData=game('0:0','47:00',repeatedCorners,{CornersTeam1:2});
const repeatedFrame=normalizeLiveFrame(repeatedData);
assert.equal(repeatedFrame.events.filter(event=>event.type==='corner').length,2,
 'Both same-ID, same-clock corner rows survive the canonical frame');
assert.deepEqual(repeatedFrame.events.filter(event=>event.type==='corner').map(event=>event.sequence),[1,2]);
const repeatedProjection=projectZizobetHistory(8000000000017,repeatedData,fixture);
assert.equal(repeatedProjection.events.filter(event=>event.kind==='corner').length,2,
 'Both same-ID, same-clock corners are projected into match history');
assert.deepEqual(repeatedProjection.events.filter(event=>event.kind==='corner').map(event=>event.sequence),[1,2]);

const withFoul=projectZizobetHistory(8000000000007,game('1:0','11:00',[g1,
 {id:'foul-1',type:'foul_committed',team:2,gt:11,player:'Defender'}]),fixture);
assert.equal(withFoul.events.find(e=>e.kind==='foul')?.playerName,'Defender');
assert.deepEqual(projected.verifiedKinds,['goal','corner','card']);
const withPeriods=projectZizobetHistory(8000000000007,{...game('1:0','11:00',[g1]),
 Match:{...game('1:0','11:00',[g1]).Match,SetScores:['1:0','0:1']}},fixture);
assert.deepEqual(withPeriods.details.periodScores,[{home:1,away:0},{home:0,away:1}]);
assert.doesNotMatch(JSON.stringify(projected),/99\.9|88\.8|gmk|hprs/,
 'Never archive coefficients, only sporting facts');
assert.match(LEDGER_SQL,/app_zizobet_match_incident/);

const pg=new PGlite();
try{
 await pg.exec(LEDGER_SQL);
 const database={connect:async()=>({query:(sql,args=[])=>pg.query(sql,args),release(){}})};
 let clock=Date.parse('2026-11-12T12:11:00Z');
 const save=createZizobetHistoryArchive({database,now:()=>new Date(clock)});
 const id=8000000000007;
 const read=sql=>pg.query(sql,[id]);

 const stoppageId=id+18;
 const stoppageData=game('0:0','94:00',[
  {id:'late-corner-90-plus-2',type:'corner_kick',gt:'90+2',clk:'92:15',team:1}
 ],{CornersTeam1:1});
 stoppageData.Match={...stoppageData.Match,MatchStatusID:40,EventStatus:40};
 await save(stoppageId,stoppageData,fixture);
 const persistedStoppage=(await pg.query(
  "select minute,detail from app_zizobet_match_incident where match_id=$1 and provider_event_id='late-corner-90-plus-2'",
  [stoppageId])).rows[0];
 assert.equal(persistedStoppage.minute,92,
  'Independent primary history storage keeps the actual 92nd minute');
 assert.equal(persistedStoppage.detail.minuteLabel,'92');
 assert.equal(persistedStoppage.detail.providerMinuteLabel,'90+2');
 const initial=await save(id,game('1:0','11:00',[g1]),fixture);
 assert.equal(initial.stored,true);
 assert.equal(initial.confirmedKinds.length,0,'One upstream sample cannot confirm financial evidence');
 clock+=6000;
 const repeated=await save(id,game('1:0','11:00',[g1]),fixture);
 assert.equal(repeated.stored,false,'Identical sports summaries are not repeatedly written');
 assert.equal(repeated.reason,'EVIDENCE_REOBSERVED');
 assert.ok(repeated.confirmedKinds.includes('goal'),
  'A second identical provider sample must confirm canonical evidence');

 // The Inter-like duplicate timeline must create two independently keyed
 // archive rows even though ID, minute, clock and player are all identical.
 const duplicateMatchId=id+17;
 const firstDuplicate=await save(duplicateMatchId,repeatedData,fixture);
 assert.equal(firstDuplicate.eventCount,2);
 clock+=6000;
 const secondDuplicate=await save(duplicateMatchId,repeatedData,fixture);
 assert.ok(secondDuplicate.confirmedKinds.includes('corner'));
 const duplicateRows=(await pg.query(
  'select provider_event_id,sequence,minute,detail from app_zizobet_match_incident where match_id=$1 and kind=\'corner\' and active=true order by sequence',
  [duplicateMatchId])).rows;
 assert.deepEqual(duplicateRows.map(r=>[r.provider_event_id,r.sequence,r.minute]),[
  ['inter-45-corner',1,45],['inter-45-corner#000002',2,45]
 ],'Historical archive persists both repeated-ID incidents and their sequence');
 assert.deepEqual(duplicateRows.map(r=>r.detail.playerName),['Dimarco','Dimarco']);
 let rows=(await read('select kind,minute,detail,active from app_zizobet_match_incident where match_id=$1')).rows;
 assert.equal(rows.length,1);
 assert.equal(rows[0].detail.playerName,'First Scorer');
 let summary=(await read('select details from app_zizobet_match_history where match_id=$1')).rows[0].details;
 assert.deepEqual(summary.goals,{home:1,away:0});
 assert.equal(summary.home,'Home United');
 assert.equal(summary.corners.home,0);
 assert.ok(!('odds' in summary) && !('gmk' in summary));

 clock+=60000;
 await save(id,game('1:1','23:00',[g1,g2]),fixture);
 rows=(await read('select kind,minute,detail,active from app_zizobet_match_incident where match_id=$1 order by minute')).rows;
 assert.equal(rows.length,2);
 assert.equal(rows[1].detail.playerName,'Second Scorer');
 // Missing TimeLines does not erase previously archived incidents.
 clock+=60000;
 const noTimeline=game('1:1','24:00',undefined);
 delete noTimeline.TimeLines;
 await save(id,noTimeline,fixture);
 assert.equal((await read('select count(*)::int as n from app_zizobet_match_incident where match_id=$1 and active')).rows[0].n,2);
 summary=(await read('select details from app_zizobet_match_history where match_id=$1')).rows[0].details;
 assert.equal(summary.clockMinute,24);

 // Explicitly corrected complete timeline can deactivate a rescinded goal.
 clock+=60000;
 await save(id,game('1:0','25:00',[g1]),fixture);
 rows=(await read('select provider_event_id,active from app_zizobet_match_incident where match_id=$1 order by provider_event_id')).rows;
 assert.deepEqual(rows.map(r=>[r.provider_event_id,r.active]),
  [['goal-1',true],['goal-2',false]]);
 // Incomplete provider counts cannot retire any previous event.
 clock+=60000;
 await save(id,game('2:0','26:00',[g1]),fixture);
 assert.equal((await read("select active from app_zizobet_match_incident where match_id=$1 and provider_event_id='goal-1'")).rows[0].active,true);
 // Other matches have no ticket at all, yet they are archived independently.
 clock+=60000;
 await save(id+1,game('0:0','12:00',[]),{...fixture,home:'Other'});
 assert.equal((await pg.query('select count(*)::int as n from app_zizobet_match_history')).rows[0].n,4,
  'Original, stoppage-minute regression, duplicate-corner regression and independent fixture are archived separately');
}finally{await pg.close();}

// Zizobet is restricted to fixture discovery, market catalogues and odds.
// Even an old caller passing historyEnabled=true cannot enable Dashboard/Timeline
// reads, all-match polling, event archive writes or chronology callbacks.
{
 const teams=[{ID:1,Name:'Home United',Sport:1},{ID:2,Name:'Away United',Sport:1}];
 const regions=[{ID:1,Name:'England'}],champs=[{ID:1,Name:'Premier League'}];
 let score='0:0',corners=0,status=10,now=Date.parse('2026-11-12T12:15:00Z');
 const games=Array.from({length:5},(_,i)=>({
  ID:i+1,Sport:1,Team1:1,Team2:2,Region:1,Champ:1,
  MatchStatusID:status,EventStatus:status,Score:score,CornersTeam1:corners,
  CornersTeam2:0,MatchTime:status===40?90:15,StartTime:'2026-11-12T12:00:00Z'
 }));
 const requests=[],archiveCalls=[],dashboardCalls=[],historyCallbacks=[];
 const request=async url=>{
  requests.push(url);
  if(url.includes('getheader/teams'))return teams;
  if(url.includes('getlivemarkets'))return {StatusNames:[{it:'1_10',nm:'1st half'}],PositionNames:[],MarketNames:[]};
  if(url.includes('getprematchmarketsbysport'))return [Object.fromEntries(Array.from({length:11},(_,i)=>[i+1,{ID:i+1,Name:'Result'}]))];
  if(url.includes('headerformobilenew'))return {Games:games.map(g=>({...g})),Teams:teams,Regions:regions,Championats:champs};
  if(url.includes('sport/getheader/en'))return {EN:{Sports:{1:{Regions:{}}}}};
  if(/live\/gamenew\/\d+/.test(url))throw Error('Zizobet Timeline must not be fetched for chronology');
  throw Error('Unexpected provider request '+url);
 };
 const feed=startZizoFeed({
  autoStart:false,historyEnabled:true,now:()=>now,request,
  archiveHistory:async(id,raw)=>{archiveCalls.push({id,raw});},
  connectMqtt:()=>({setLiveIds(){},stop(){},pause(){},resume(){}}),
  getWatchedIds:()=>[],onMatch(){},onInfo(){},onOdds(){},
  onDashboardObservation:payload=>dashboardCalls.push(payload),
  onHistoryConfirmed:payload=>historyCallbacks.push(payload)
 });
 try{
  await feed.tick();
  assert.equal(requests.filter(url=>/live\/gamenew\//.test(url)).length,0,
   'No background details or Timeline requests are made for unbet fixtures');
  assert.equal(archiveCalls.length,0,'Zizobet history is never written to the chronology archive');
  assert.equal(dashboardCalls.length,0,'Zizobet Dashboard snapshots are never emitted');
  assert.equal(historyCallbacks.length,0,'Zizobet history cannot confirm sporting evidence');

  // Score, corner and FT changes in the bookmaker header must not wake its
  // legacy Timeline endpoint or become incidents.
  score='1:0';corners=1;now+=60000;
  for(const game of games){game.Score=score;game.CornersTeam1=corners;}
  await feed.tick();
  status=40;now+=60000;
  for(const game of games){game.MatchStatusID=status;game.EventStatus=status;}
  await feed.tick();
  assert.equal(requests.filter(url=>/live\/gamenew\//.test(url)).length,0,
   'Bookmaker score/counter/FT changes do not trigger Timeline polling');
  assert.equal(archiveCalls.length,0);
  assert.equal(dashboardCalls.length,0);
  assert.equal(historyCallbacks.length,0);
  assert.ok(requests.some(url=>url.includes('headerformobilenew')),
   'Fixture discovery and the match board continue to work');
 }finally{feed.stop();await feed.drain();}
}

console.log('PASS Zizobet runtime boundary: fixture/market/odds only; no Timeline, Dashboard or sporting chronology ingestion');
