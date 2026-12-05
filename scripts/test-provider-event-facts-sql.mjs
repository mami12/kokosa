import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {LEDGER_SQL} from '../server/ledger/schema.mjs';
import {normalizeLiveFrame} from '../server/ledger/live-observation-store.mjs';
import {MATCH_EVENT_FACT_SQL,gradeStoredEventContract,persistVerifiedEventFacts} from '../server/ledger/match-event-facts.mjs';
import {providerTimeline} from '../server/live-event-timeline.mjs';
import {parseHalfTotal} from '../server/ledger/live-contract-rules.mjs';
import {parseParityMarket} from '../server/ledger/parity-markets.mjs';
import {parseHalfExactMarket} from '../server/ledger/half-exact-markets.mjs';
import {parseCornerComparison} from '../server/ledger/corner-comparisons.mjs';
import {frozenLiveContract} from '../server/ledger/live-contract-context.mjs';

const frame=(corners,events)=>normalizeLiveFrame({
 Match:{Score:'0:0',MatchTimeExtended:'35:00',CornersTeam1:corners,
  CornersTeam2:0,YellowCardsTeam1:0,YellowCardsTeam2:0,
  RedCardsTeam1:0,RedCardsTeam2:0,EventStatus:6},
 TimeLines:events
});
// Zizobet may expose stoppage time as gt=90 plus a precise clk=94:06,
// or provide both minute=90 and gt=90+4. Both forms must survive Admin
// projection and become a 94th-minute second-half event in the fact store.
const lateCorner={id:'corner-90-plus-4',type:'corner_kick',team:1,
 gt:'90',minute:90,clk:'94:06',isTaken:true};
const lateProjection=providerTimeline(7199001,[lateCorner])[0];
assert.deepEqual(
 {minute:lateProjection.minute,addedMinute:lateProjection.addedMinute,minuteLabel:lateProjection.minuteLabel,providerMinuteLabel:lateProjection.providerMinuteLabel},
 {minute:94,addedMinute:4,minuteLabel:'94',providerMinuteLabel:'90+4'},
 'Admin chronology displays absolute minute 94 and preserves the provider stoppage label'
);
const lateNormalized=normalizeLiveFrame({
 Match:{Score:'3:1',MatchTimeExtended:'94:06',CornersTeam1:1,CornersTeam2:0,EventStatus:40},
 TimeLines:[lateCorner]
}).events[0];
assert.equal(lateNormalized.minute,94,'The event fact uses absolute minute 94');
assert.equal(lateNormalized.seconds,94*60+6,'The event fact retains exact 94:06 clock');
assert.equal(lateNormalized.phase,'2nd half','Stoppage event remains in normal second-half scope');
assert.equal(lateNormalized.minuteLabel,'94','Backend event payload exposes the absolute displayed minute');
assert.equal(lateNormalized.providerMinuteLabel,'90+4','Backend event payload keeps the provider original label separately');
const explicitLate=providerTimeline(7199001,[{...lateCorner,gt:'90+4'}])[0];
assert.equal(explicitLate.minute,94,'An explicit gt=90+4 is stored as absolute minute 94');
assert.equal(explicitLate.minuteLabel,'94','An explicit gt=90+4 displays minute 94');
assert.equal(explicitLate.providerMinuteLabel,'90+4','The original explicit provider label remains available');
const firstHalfLate=providerTimeline(7199001,[{id:'first-half-late',type:'goal',team:1,gt:'45+2'}])[0];
assert.equal(firstHalfLate.minute,47,'First-half added time is stored as absolute minute 47');
assert.equal(firstHalfLate.minuteLabel,'47','First-half added time displays minute 47');
assert.equal(firstHalfLate.phase,'1st half','First-half stoppage keeps first-half phase evidence');
const awarded={id:'awarded',type:'corner_kick',team:1,gt:12,clk:'12:05',status:'awarded'};
const notTaken={id:'never-taken',type:'corner_kick',team:1,gt:13,clk:'13:05',isTaken:false};
const taken={id:'taken',type:'corner_kick',team:1,gt:14,clk:'14:05',isTaken:true};
const valid=frame(1,[awarded,notTaken,taken]);
assert.equal(valid.events.filter(e=>e.type==='corner').length,1,
 'An awarded or explicitly unexecuted corner does not count');
assert.equal(valid.coverage.cornerThrough,35,'Only the taken corner reconciles with provider tally');
const conflicting=frame(3,[awarded,notTaken,taken]);
assert.equal(conflicting.coverage.cornerThrough,undefined,
 'Conflicting corner count is not proof of a correct timeline');

const db=new PGlite();
try{
 await db.exec(LEDGER_SQL);
 await db.exec(MATCH_EVENT_FACT_SQL);
 const run=(sql,params=[])=>db.query(sql,params);

 // The primary DB fact ledger must persist the absolute event minute, not
 // collapse a 90+4 incident back to 90. The original provider label is retained
 // separately in the normalized archive payload for debugging/display provenance.
 const persistedStoppageMatch=7199976;
 const persistedStoppageFrame=normalizeLiveFrame({
  Match:{Score:'3:1',MatchTimeExtended:'90:00',EventStatus:40,MatchStatusID:40,
   CornersTeam1:1,CornersTeam2:0,YellowCardsTeam1:0,YellowCardsTeam2:0,
   RedCardsTeam1:0,RedCardsTeam2:0},
  TimeLines:[lateCorner]
 });
 assert.equal(await persistVerifiedEventFacts(persistedStoppageMatch,persistedStoppageFrame,run,
  new Date('2026-11-25T10:59:00.000Z')),1);
 const persistedStoppage=(await run(`select minute,seconds,phase from app_match_event_fact
  where match_id=$1 and provider='zizobet' and provider_event_id='corner-90-plus-4'`,
  [persistedStoppageMatch])).rows[0];
 assert.equal(Number(persistedStoppage.minute),94,
  'Backend event facts keep the absolute 94th minute');
 assert.equal(Number(persistedStoppage.seconds),94*60+6,
  'Backend event facts retain the precise 94:06 clock');
 assert.equal(persistedStoppage.phase,'2nd half',
  'Backend event facts retain second-half phase evidence');

 // If the canonical Zizobet timeline exists but is unreconciled, a
 // secondary provider must not replace it and settle a goal sequence.
 const blockedMatch=7199966;
 await run(`insert into app_match_event_source_state
  (match_id,provider,timeline_available,timeline_complete,timeline_truncated,reconciled_kinds,observed_at)
  values($1,'zizobet',true,true,false,'{}',now())`,[blockedMatch]);
 let historicalFallbackQueries=0;
 const guardedRun=async(sql,params=[])=>{
  if(String(sql).includes('select provider from app_match_event_coverage'))
   historicalFallbackQueries++;
  return run(sql,params);
 };
 const blockedSettlement=await gradeStoredEventContract({
  id:'00000000-0000-4000-8000-000000000062',match_id:blockedMatch,
  market_name:'Goal sequence',outcome_name:'Home',
  live_contract:{version:1,kind:'sequence',event:'goal',side:'home',target:1}
 },{home_score:1,away_score:0,source:'ZIZOBET'},{execute:guardedRun});
 assert.equal(blockedSettlement,null,
  'An available but unreconciled Zizobet chronology leaves the market pending');
 assert.equal(historicalFallbackQueries,0,
  'Secondary event timelines cannot override a present primary chronology');

 // Zizobet Dashboard counters and observations are never settlement proof.
 const dashboardOnlyMatch=blockedMatch+1;
 await run(`insert into app_match_event_fact
  (match_id,provider,provider_event_id,kind,team,minute,seconds,phase,active,
   dashboard_observation_id,counter_ordinal,minute_source,source_clock_minute,source_clock_second)
  values($1,'zizobet-dashboard','dashboard-corner-1','corner','home',82,4937,'2nd half',true,
   9001,1,'zizobet_dashboard',82,17)`,[dashboardOnlyMatch]);
 await run(`insert into app_match_event_coverage
  (match_id,provider,kind,through_minute,count_home,count_away,complete,observed_at,
   confirmed_at,card_colors_verified)
  values($1,'zizobet-dashboard','corner',91,1,0,true,now(),now(),false)`,
  [dashboardOnlyMatch]);
 const dashboardOnlyQueries=[];
 const dashboardOnlyResult=await gradeStoredEventContract({
  id:'00000000-0000-4000-8000-000000000071',match_id:dashboardOnlyMatch,
  market_name:'Total Corners',outcome_name:'Over',
  live_contract:{version:1,kind:'over',event:'corner',side:null,threshold:0.5}
 },{home_score:0,away_score:0,corners_home:1,corners_away:0,source:'ZIZOBET'},{
  execute:async(sql,params)=>{dashboardOnlyQueries.push(sql);return run(sql,params);}
 });
 assert.equal(dashboardOnlyResult,null,
  'Zizobet Dashboard counters cannot settle full-time aggregate markets');
 assert.equal(dashboardOnlyQueries.length,0,
  'Zizobet result sources are rejected before event-evidence SQL is queried');

 // A complete, reconciled Winbeast + FeedConstruct timeline is the sporting
 // source for aggregate, timed and ordinal markets. Seconds and phase survive.
 const sportingMatch=dashboardOnlyMatch+1;
 const sportingAt=new Date('2026-11-25T11:45:00.000Z');
 await run(`insert into app_match_event_fact
  (match_id,provider,provider_event_id,kind,team,minute,seconds,phase,card_color,active)
  values
   ($1,'winbeast-feedconstruct','fc-corner-1','corner','home',82,4937,'second-half',null,true),
   ($1,'winbeast-feedconstruct','fc-corner-2','corner','home',84,5050,'second-half',null,true),
   ($1,'winbeast-feedconstruct','fc-yellow-1','card','home',25,1500,'first-half','yellow',true),
   ($1,'winbeast-feedconstruct','fc-red-1','card','home',88,5280,'second-half','red',true),
   ($1,'winbeast-feedconstruct','fc-red-2','card','away',90,5400,'second-half','red',true)`,
  [sportingMatch]);
 await run(`insert into app_match_event_coverage
  (match_id,provider,kind,through_minute,count_home,count_away,complete,observed_at,
   confirmed_at,card_colors_verified)
  values
   ($1,'winbeast-feedconstruct','corner',91,2,0,true,$2,$2,false),
   ($1,'winbeast-feedconstruct','card',91,2,1,true,$2,$2,true)`,
  [sportingMatch,sportingAt]);
 const sportingResult={
  home_score:1,away_score:0,corners_home:2,corners_away:0,
  cards_home:2,cards_away:1,
  statistics:{yellow:{home:1,away:0},red:{home:1,away:1},cards:{home:2,away:1}},
  source:'WINBEAST_FEEDCONSTRUCT'
 };
 const sportingTotal=await gradeStoredEventContract({
  id:'00000000-0000-4000-8000-000000000072',match_id:sportingMatch,
  market_name:'Total Corners',outcome_name:'Over',
  live_contract:{version:1,kind:'over',event:'corner',side:null,threshold:0.5}
 },sportingResult,{execute:run});
 assert.equal(sportingTotal,'WON',
  'A complete Winbeast + FeedConstruct final chronology can settle full-time aggregate totals');
 const sportingWindow=await gradeStoredEventContract({
  id:'00000000-0000-4000-8000-000000000073',match_id:sportingMatch,
  market_name:'Corners 80-90',outcome_name:'Over',
  live_contract:{version:1,kind:'window-total',event:'corner',from:80,to:90,choice:'over',threshold:0.5}
 },sportingResult,{execute:run});
 assert.equal(sportingWindow,'WON',
  'FeedConstruct event time and phase place corners inside the quoted 80-90 interval');
 const sportingRace=await gradeStoredEventContract({
  id:'00000000-0000-4000-8000-000000000074',match_id:sportingMatch,
  market_name:'Race to 2 Corners',outcome_name:'Home',
  live_contract:{version:1,kind:'race',event:'corner',target:2,side:'home'}
 },sportingResult,{execute:run});
 assert.equal(sportingRace,'WON',
  'Distinct FeedConstruct event IDs and seconds prove the home team reached two corners first');
 const sportingRedCards=await gradeStoredEventContract({
  id:'00000000-0000-4000-8000-000000000075',match_id:sportingMatch,
  market_name:'Red Cards Exact',outcome_name:'2',
  live_contract:{version:1,kind:'exact',event:'card',cardColor:'red',side:null,target:2}
 },sportingResult,{execute:run});
 assert.equal(sportingRedCards,'WON',
  'Explicitly reconciled yellow/red event rows support colour-specific card markets');
 const bookmakerCardResult=await gradeStoredEventContract({
  id:'00000000-0000-4000-8000-000000000076',match_id:sportingMatch,
  market_name:'Yellow Cards Exact',outcome_name:'1',
  live_contract:{version:1,kind:'exact',event:'card',cardColor:'yellow',side:null,target:1}
 },{...sportingResult,source:'ZIZOBET'},{execute:run});
 assert.equal(bookmakerCardResult,null,
  'A bookmaker result cannot settle colour-specific cards even when a sporting chronology exists');
 const noTimelineMatch=sportingMatch+1;
 await run(`insert into app_match_event_coverage
  (match_id,provider,kind,through_minute,count_home,count_away,complete,observed_at,
   confirmed_at,card_colors_verified)
  values($1,'winbeast-feedconstruct','corner',91,2,0,false,$2,null,false)`,
  [noTimelineMatch,sportingAt]);
 const incompleteSporting=await gradeStoredEventContract({
  id:'00000000-0000-4000-8000-000000000077',match_id:noTimelineMatch,
  market_name:'Total Corners',outcome_name:'Over',
  live_contract:{version:1,kind:'over',event:'corner',side:null,threshold:0.5}
 },sportingResult,{execute:run});
 assert.equal(incompleteSporting,null,
  'Incomplete Winbeast + FeedConstruct coverage remains pending; Dashboard counts cannot fill the gap');

 // Repeated provider IDs at the same clock are distinct ordered incidents.
 const sequenceMatch=7199977;
 const sequenceFrame=normalizeLiveFrame({
  Match:{Score:'0:0',MatchTimeExtended:'47:00',EventStatus:40,MatchStatusID:40,
   CornersTeam1:2,CornersTeam2:0,YellowCardsTeam1:0,YellowCardsTeam2:0,
   RedCardsTeam1:0,RedCardsTeam2:0},
  TimeLines:[
   {id:'same-clock-corner',type:'corner_kick',team:1,gt:'46',clk:'46:12'},
   {id:'same-clock-corner',type:'corner_kick',team:1,gt:'46',clk:'46:12'}
  ]
 });
 assert.deepEqual(sequenceFrame.events.filter(event=>event.type==='corner').map(event=>event.sequence),[1,2]);
 await persistVerifiedEventFacts(sequenceMatch,sequenceFrame,run,new Date('2026-11-25T11:00:00.000Z'));
 const persistedSequence=(await run(`select provider_event_id,sequence
  from app_match_event_fact where match_id=$1 and kind='corner' and active=true
  order by sequence`,[sequenceMatch])).rows;
 assert.deepEqual(persistedSequence,[
  {provider_event_id:'same-clock-corner',sequence:1},
  {provider_event_id:'same-clock-corner#000002',sequence:2}
 ],'Database stores both repeated-ID incidents and their provider chronology');

 const matchId=7199981,now=new Date();
 const finalImmediateId=matchId+50,finalObservedAt=new Date('2026-11-25T12:00:00.000Z');
 const finalFrame=normalizeLiveFrame({
  Match:{Score:'0:0',MatchTimeExtended:'90:00',EventStatus:40,MatchStatusID:40,
   CornersTeam1:1,CornersTeam2:0,YellowCardsTeam1:0,YellowCardsTeam2:0,
   RedCardsTeam1:0,RedCardsTeam2:0},
  TimeLines:[{id:'ft-corner-1',type:'corner_kick',team:1,gt:70,clk:'70:05',isTaken:true}]
 });
 await persistVerifiedEventFacts(finalImmediateId,finalFrame,run,finalObservedAt);
 const firstFinalProof=(await run("select complete,confirmed_at from app_match_event_coverage where match_id=$1 and provider='zizobet' and kind='corner'",[finalImmediateId])).rows[0];
 assert.equal(firstFinalProof.complete,true);
 assert.ok(firstFinalProof.confirmed_at,
  'One complete FT Zizobet timeline reconciled to its own final counters is confirmed on the first poll');
 for(const [id,team,minute,seconds] of [
  ['kick-1','home',10,605],['kick-2','away',15,905],
  ['kick-3','home',23,1405]
 ]){
  await run(`insert into app_match_event_fact
    (match_id,provider,provider_event_id,kind,team,minute,seconds,active)
    values($1,'winbeast-feedconstruct',$2,'corner',$3,$4,$5,true)`,
   [matchId,id,team,minute,seconds]);
 }
 await run(`insert into app_match_event_coverage
  (match_id,provider,kind,through_minute,count_home,count_away,complete,observed_at,confirmed_at)
  values($1,'winbeast-feedconstruct','corner',91,2,1,true,$2,$2)`,
  [matchId,now]);
 const result={
  source:'WINBEAST_FEEDCONSTRUCT',home_score:0,away_score:0,
  corners_home:2,corners_away:1
 };
 const contract=(kind,rest)=>({
  id:'00000000-0000-4000-8000-000000000001',
  match_id:matchId,live_contract:{version:1,kind,event:'corner',...rest}
 });
 const judge=(kind,rest,final=result)=>gradeStoredEventContract(
  contract(kind,rest),final,{execute:run});

 const officialCorners={
  source:'WINBEAST_FEEDCONSTRUCT',home_score:1,away_score:0,corners_home:10,corners_away:3,
  statistics:{
   corners:{home:10,away:3},
   periods:{
    firstHalf:{
     corners:{home:4,away:2},
     _evidence:{source:'WINBEAST_FEEDCONSTRUCT',confirmed:true}
    },
    secondHalf:{
     corners:{home:6,away:1},
     _evidence:{source:'WINBEAST_FT_MINUS_VERIFIED_HT',confirmed:true}
    }
   }
  }
 };
 const noTimeline=async()=>{throw new Error('Official HT/FT corners should not require a reconstructed timeline');};
 const gradeOfficial=live_contract=>gradeStoredEventContract({
  id:'00000000-0000-4000-8000-000000000004',match_id:matchId,
  market_name:'Official period corner test',outcome_name:'test',live_contract
 },officialCorners,{execute:noTimeline});
 const firstHalfOver=parseHalfTotal({
  market_name:'1st half - Total corners',outcome_name:'Over',line:'5.5'
 });
 const firstHalfUnder=parseHalfTotal({
  market_name:'1st half - Total corners',outcome_name:'Under',line:'5.5'
 });
 const secondHalfOver=parseHalfTotal({
  market_name:'2nd half - Total corners',outcome_name:'Over',line:'6.5'
 });
 const secondHalfAway=parseHalfTotal({
  market_name:'2nd half - Away team total corners',outcome_name:'Over',line:'0.5'
 });
 assert.equal(await gradeOfficial(firstHalfOver),'WON',
  'Verified WB + FC HT 4-2 proves six first-half corners, Over 5.5');
 assert.equal(await gradeOfficial(firstHalfUnder),'LOST');
 assert.equal(await gradeOfficial(secondHalfOver),'WON',
  'Verified WB + FC FT 10-3 minus HT 4-2 proves seven second-half corners');
 assert.equal(await gradeOfficial(secondHalfAway),'WON',
  'Second-half away corners are exactly 3-2=1, not the full-time total');
 const exactSix=parseHalfExactMarket({
  market_name:'1st half - Exact corners',outcome_name:'6'
 });
 const exactFive=parseHalfExactMarket({
  market_name:'1st half - Exact corners',outcome_name:'5'
 });
 assert.equal(await gradeOfficial(exactSix),'WON');
 assert.equal(await gradeOfficial(exactFive),'LOST');
 const halfOdd=parseParityMarket({
  market_name:'2nd half - Corners odd/even',outcome_name:'Odd'
 });
 assert.equal(halfOdd?.kind,'half-parity');
 assert.equal(await gradeOfficial(halfOdd),'WON',
  'Seven second-half corners makes the second-half parity Odd');
 const halfResult=parseCornerComparison({
  market_name:'1st half corners result',outcome_name:'1'
 });
 assert.equal(await gradeOfficial(halfResult),'WON');
 const mostHalf=parseCornerComparison({
  market_name:'Half with most corners',outcome_name:'2'
 });
 assert.equal(await gradeOfficial(mostHalf),'WON',
  'Second half total 7 exceeds first half total 6');
 const winsBoth=parseCornerComparison({
  market_name:'Most corners in both halves',outcome_name:'1'
 });
 assert.equal(await gradeOfficial(winsBoth),'WON',
  'Chelsea won the corner count in both halves');
 const halfHandicap={version:1,kind:'score-handicap',event:'corner',half:2,
  side:'home',handicap:-4.5,threeWay:false,rest:false};
 assert.equal(await gradeOfficial(halfHandicap),'WON',
  '2H corner handicap uses the verified 6-1 interval totals');
 const inconsistent={...officialCorners,statistics:{
  corners:{home:10,away:3},
  periods:{
   firstHalf:{corners:{home:4,away:2},
    _evidence:{source:'WINBEAST_FEEDCONSTRUCT',confirmed:true}},
   secondHalf:{corners:{home:5,away:1},
    _evidence:{source:'WINBEAST_FT_MINUS_VERIFIED_HT',confirmed:true}}
  }
 }};
  assert.equal(await gradeStoredEventContract({
   match_id:matchId,live_contract:firstHalfOver
  },inconsistent,{execute:noTimeline}),null,
   'A conflicting Winbeast + FeedConstruct HT/2H breakdown stays pending');
  const wrongSource={...officialCorners,source:'ZIZOBET'};
  assert.equal(await gradeStoredEventContract({
   match_id:matchId,live_contract:firstHalfOver
  },wrongSource,{execute:noTimeline}),null,
   'Zizobet final statistics cannot authorize halftime corner settlement');

 console.log('PASS real PostgreSQL engine: taken-corner evidence, primary event races/windows/interval totals, stoppage-time and extra-time phase safeguards');
}finally{await db.close();}
