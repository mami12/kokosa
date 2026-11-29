import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {LEDGER_SQL} from '../server/ledger/schema.mjs';
import {parseFotMobPayload} from '../server/stats-providers/match-recovery.mjs';
import {fotMobTimedIncidents} from '../server/stats-providers/historical-incidents.mjs';
import {persistHistoricalGoalFacts} from '../server/ledger/historical-event-facts.mjs';
import {persistHistoricalTimedEvents} from '../server/ledger/historical-timed-events.mjs';
import {gradeStoredEventContract} from '../server/ledger/match-event-facts.mjs';
import {gradeStatisticLine} from '../server/ledger/statistic-markets.mjs';
import {gradeLine} from '../server/ledger/settler.mjs';
import {historicalTimedEventCounters} from '../server/stats-providers/historical-timed-event-counters.mjs';
import {mergeFotMobCornerTimelines,fotMobCornerTimelineMatches} from '../server/stats-providers/fotmob-corner-timeline-merge.mjs';

// FotMob supplies timed corner and card chronology for settlement after
// exact fixture, score and independent team-counter reconciliation. Goal rows
// remain display-only and never authorize goal-market payouts.
const matchId=92820261;
const summary={status:{scoreStr:'1 - 0',finished:true},home:{score:1},away:{score:0}};
const details={
 header:{status:{finished:true,reason:{short:'Full-time'},scoreStr:'1 - 0'}},
 content:{
  matchFacts:{events:{events:[
   {type:'Goal',eventId:'goal-1',isHome:true,time:'22',
    player:{id:100,name:'Home Scorer'},ownGoal:false},
   {type:'Corner',eventId:'corner-1',isHome:true,time:'10'},
   {type:'Corner',eventId:'corner-2',isHome:false,time:'45+3'},
   {type:'Corner',eventId:'corner-3',isHome:true,time:'90+4'},
   {type:'Card',eventId:'card-1',isHome:true,time:'20',card:'Yellow',
    player:{id:200,name:'Booked Home'}},
   {type:'Card',eventId:'card-2',isHome:false,time:'85',card:'Red',
    player:{id:201,name:'Sent Off Away'}}
  ]}},
  stats:{Periods:{All:{stats:[
   {title:'Corners',stats:['2','1']},
   {title:'Cards',stats:[
    {title:'Yellow Cards',stats:['1','0']},
    {title:'Red Cards',stats:['0','1']}
   ]},
   {title:'Shots',stats:[
    {title:'Total Shots',stats:['12','7']},
    {title:'Shots on Target',stats:['5','2']}
   ]},
   {title:'Fouls',stats:['9','13']},
   {title:'Possession',stats:['61%','39%']}
  ]}}}
 }
};
const parsed=parseFotMobPayload(summary,details);
assert.equal(parsed.finished,true);
assert.deepEqual([parsed.homeScore,parsed.awayScore],[1,0]);
assert.deepEqual([parsed.cornersHome,parsed.cornersAway],[2,1]);
assert.deepEqual([parsed.cardsHome,parsed.cardsAway],[1,1]);
assert.equal('goalEvents' in parsed,false,'FotMob does not expose goal chronology');
assert.equal(parsed.cornerTimelineAvailable,true);
assert.deepEqual(parsed.cornerEvents.map(event=>[event.team,event.minute,event.injury]),
 [['home',10,0],['away',45,3],['home',90,4]]);
assert.equal(parsed.cardTimelineAvailable,true);
const projectedFotMob=fotMobTimedIncidents(details.content.matchFacts.events.events,details);
assert.equal(projectedFotMob.cornerTimelineAvailable,true);
assert.equal(projectedFotMob.cornerEvents.length,3);
assert.equal(projectedFotMob.cardEvents.length,2,
 'FotMob keeps corner and card chronology as separate provider event types');

const db=new PGlite();
const run=(sql,params=[])=>db.query(sql,params);
const database={connect:async()=>({query:run,release(){}})};
try{
 await db.exec(LEDGER_SQL);
 await run(`insert into app_match_result(match_id,home_team,away_team,home_score,away_score,
  corners_home,corners_away,cards_home,cards_away,source)
  values($1,'Home FC','Away FC',1,0,2,1,1,1,'ZIZOBET')`,[matchId]);

 const goalEvidence=await persistHistoricalGoalFacts(matchId,{
  source:'fotmob',final:true,complete:true,goalsAvailable:true,
  homeScore:parsed.homeScore,awayScore:parsed.awayScore,
  events:[{id:'not-eligible',type:'goal',team:'home',minute:22,own:false}]
 },{database});
 assert.equal(goalEvidence.stored,false,'FotMob goal facts are rejected at the persistence boundary');

 const cornerEvidence=await persistHistoricalTimedEvents(matchId,{
  source:'fotmob',kind:'corner',final:true,complete:true,timelineAvailable:true,
  homeCount:2,awayCount:1,homeScore:parsed.homeScore,awayScore:parsed.awayScore,
  events:[
   {id:'legacy-corner-1',type:'corner',team:'home',minute:10},
   {id:'legacy-corner-2',type:'corner',team:'away',minute:45,injury:3},
   {id:'legacy-corner-3',type:'corner',team:'home',minute:90,injury:4}
  ]
 },{database});
 assert.equal(cornerEvidence.stored,true,
  'A complete FotMob corner timeline matching its own counters and the primary FT score is persisted for settlement');

 const cardEvidence=await persistHistoricalTimedEvents(matchId,{
  source:'fotmob',kind:'card',final:true,complete:true,timelineAvailable:parsed.cardTimelineAvailable,
  homeCount:parsed.cardsHome,awayCount:parsed.cardsAway,
  homeScore:parsed.homeScore,awayScore:parsed.awayScore,events:parsed.cardEvents
 },{database});
 assert.equal(cardEvidence.stored,true,'complete FotMob card chronology reconciles to total cards and card colours');

 const id='00000000-0000-4000-8000-000000000099';
 const line=(event,kind,contract)=>({id,match_id:matchId,live_contract:{version:1,event,kind,...contract}});
 const grade=(event,kind,contract)=>gradeStoredEventContract(line(event,kind,contract),{
  source:'ZIZOBET',home_score:1,away_score:0,corners_home:2,corners_away:1,
  cards_home:1,cards_away:1
 },{execute:run});

 // FotMob goal chronology is deliberately ignored for goal-market settlement.
 assert.equal(await grade('goal','sequence',{target:1,side:'home'}),null);
 assert.equal(await grade('goal','window',{from:20,to:25,choice:true}),null);

 // First/next/race/90+ corners.
 assert.equal(await grade('corner','sequence',{target:1,side:'home'}),'WON');
 assert.equal(await grade('corner','sequence',{target:2,side:'away'}),'WON');
 assert.equal(await grade('corner','race',{target:2,side:'home'}),'WON');
 assert.equal(await grade('corner','window',{from:90,to:90,choice:true}),'WON',
  'A fully reconciled FotMob corner chronology grades sequence, race and timed-window markets');
 // Re-reading the same provider sample is idempotent, but a later valid
 // correction must replace the old active chronology instead of being
 // rejected forever as TIMELINE_CHANGED.
 const repeatedCornerEvidence=await persistHistoricalTimedEvents(matchId,{
  source:'fotmob',kind:'corner',final:true,complete:true,timelineAvailable:true,
  homeCount:2,awayCount:1,homeScore:parsed.homeScore,awayScore:parsed.awayScore,
  events:[
   {id:'legacy-corner-1',type:'corner',team:'home',minute:10},
   {id:'legacy-corner-2',type:'corner',team:'away',minute:45,injury:3},
   {id:'legacy-corner-3',type:'corner',team:'home',minute:90,injury:4}
  ]
 },{database});
 assert.equal(repeatedCornerEvidence.reason,'ALREADY_VERIFIED',
  'identical historical observations remain idempotent');
 const correctedCornerEvidence=await persistHistoricalTimedEvents(matchId,{
  source:'fotmob',kind:'corner',final:true,complete:true,timelineAvailable:true,
  homeCount:2,awayCount:1,homeScore:parsed.homeScore,awayScore:parsed.awayScore,
  events:[
   {id:'legacy-corner-1',type:'corner',team:'home',minute:10},
   {id:'legacy-corner-2',type:'corner',team:'away',minute:45,injury:3},
   {id:'legacy-corner-3-corrected',type:'corner',team:'home',minute:60}
  ]
 },{database});
 assert.equal(correctedCornerEvidence.stored,true,
  'a corrected complete chronology replaces the previously stored timeline');
 assert.equal(correctedCornerEvidence.updated,true);
 assert.equal(correctedCornerEvidence.reason,'TIMELINE_UPDATED');
 const correctedRows=(await run(`select provider_event_id,minute,active
  from app_match_event_fact where match_id=$1 and provider='fotmob' and kind='corner'
  order by provider_event_id`,[matchId])).rows;
 const activeCorrected=correctedRows.filter(row=>row.active);
 assert.deepEqual(activeCorrected.map(row=>[row.provider_event_id,Number(row.minute)]),[
  ['legacy-corner-1',10],['legacy-corner-2',48],['legacy-corner-3-corrected',60]
 ],'only the corrected event set remains active in the canonical provider chronology');
 assert.equal(correctedRows.find(row=>row.provider_event_id==='legacy-corner-3').active,false,
  'the superseded event is retained for audit but is no longer eligible for grading');
 assert.equal(await grade('corner','window',{from:90,to:90,choice:true}),'LOST',
  'settlement reads the corrected minute and no longer counts the superseded 90+4 corner');

 // Card sequence, exact color, and timed window.
 assert.equal(await grade('card','sequence',{target:2,side:'away'}),'WON');
 assert.equal(await grade('card','window',{from:19,to:21,choice:true,cardColor:'yellow'}),'WON');
 assert.equal(await grade('card','window',{from:84,to:86,choice:true,cardColor:'red'}),'WON');
 assert.equal(await grade('card','window',{from:84,to:86,choice:true,cardColor:'yellow'}),'LOST');

 // Ordinary aggregate totals use explicit final counters, never event-list guesses.
 const result={source:'ZIZOBET',home_score:1,away_score:0,
  corners_home:parsed.cornersHome,corners_away:parsed.cornersAway,
  cards_home:parsed.cardsHome,cards_away:parsed.cardsAway,
  statistics:{
   corners:{home:parsed.cornersHome,away:parsed.cornersAway},
   cards:{home:parsed.cardsHome,away:parsed.cardsAway},
   yellow:parsed.yellowCards,red:parsed.redCards,
   shots:parsed.statistics.shots,shotsOnTarget:parsed.statistics.shotsOnTarget,
   fouls:parsed.statistics.fouls,possession:parsed.statistics.possession
  }};
 assert.equal(gradeLine({market_name:'Total Corners',line:'2.5',outcome_name:'Over',outcome_key:'over'},result),'WON');
 assert.equal(gradeStatisticLine({market_name:'Total Cards',line:'1.5',outcome_name:'Over'},result),'WON');
 assert.equal(gradeStatisticLine({market_name:'Total Yellow Cards',line:'1.5',outcome_name:'Under'},result),'WON');
 assert.equal(gradeStatisticLine({market_name:'Total Red Cards',line:'0.5',outcome_name:'Over'},result),'WON');
 assert.equal(gradeStatisticLine({market_name:'Total Shots on Target',line:'6.5',outcome_name:'Over'},result),'WON');


 // Sassuolo-Napoli (29 Nov 2026): the official chronology lists 1 Sassuolo
 // corner and 10 Napoli corners at 6, 26, 37, 50, 54, 55, 68, 75, 78, 85, 91.
 // Reconstruct the same provider's list from two partial FotMob endpoints:
 // matchDetails omits 37', while LTC contains 6', 37' and 85'.
 const officialCornerEvents=[
  ['home',50],['away',6],['away',26],['away',37],['away',54],['away',55],
  ['away',68],['away',75],['away',78],['away',85],['away',91]
 ].map(([team,minute],index)=>({
  id:'seriea-corner-'+index,type:'corner',team,
  minute:minute===91?90:minute,injury:minute===91?1:0
 }));
 const detailCornerEvents=officialCornerEvents.filter(event=>event.minute!==37);
 const ltcCornerEvents=officialCornerEvents.filter(event=>[6,37,85].includes(event.minute));
 assert.equal(fotMobCornerTimelineMatches(detailCornerEvents,{home:1,away:10}),false,
  'a partial matchDetails corner list is not independently complete');
 assert.equal(fotMobCornerTimelineMatches(ltcCornerEvents,{home:1,away:10}),false,
  'a partial LTC corner list is not independently complete');
 const mergedNapoliCorners=mergeFotMobCornerTimelines(
  ltcCornerEvents,detailCornerEvents,{home:1,away:10}
 );
 assert.equal(mergedNapoliCorners.length,11,
  'FotMob detail and LTC endpoints are unioned after duplicate removal');
 assert.equal(fotMobCornerTimelineMatches(mergedNapoliCorners,{home:1,away:10}),true,
  'only the exact 1-10 merged chronology is eligible for settlement');

 // Two distinct corners for the same team in the same minute are both real
 // events. De-duplication applies across the two endpoints, not within one.
 const sameMinuteDetail=[
  {id:'detail-35a',type:'corner',team:'away',minute:35,injury:0},
  {id:'detail-35b',type:'corner',team:'away',minute:35,injury:0}
 ];
 const sameMinuteLtc=[
  {id:'ltc-35a',type:'corner',team:'away',minute:35,injury:0}
 ];
 const sameMinuteMerged=mergeFotMobCornerTimelines(sameMinuteLtc,sameMinuteDetail,{home:0,away:2});
 assert.equal(sameMinuteMerged.length,2,
  'same-minute incidents are not collapsed within a single FotMob endpoint');

 const stoppageDuplicate=mergeFotMobCornerTimelines(
  [{id:'ltc-91',type:'corner',team:'away',minute:90,injury:1}],
  [{id:'details-91',type:'corner',team:'away',minute:91,injury:0}],
  {home:0,away:1}
 );
 assert.equal(stoppageDuplicate.length,1,
  '90+1 and 91 are the same incident slot across the two FotMob endpoints');

 const napoliMatchId=92820263;
 await run(`insert into app_match_result(match_id,home_team,away_team,home_score,away_score,
  corners_home,corners_away,source)
  values($1,'Sassuolo','Napoli',0,0,1,10,'ZIZOBET')`,[napoliMatchId]);
 const napoliEvidence=await persistHistoricalTimedEvents(napoliMatchId,{
  source:'fotmob',kind:'corner',final:true,complete:true,timelineAvailable:true,
  homeCount:1,awayCount:10,homeScore:0,awayScore:0,throughMinute:91,
  events:mergedNapoliCorners
 },{database});
 assert.equal(napoliEvidence.stored,true,
  'the merged 11-event FotMob chronology is stored against the independent Zizobet 1-10 pair');
 const cornerWindowOver={id:'00000000-0000-4000-8000-000000000097',match_id:napoliMatchId,
  live_contract:{version:1,event:'corner',kind:'window-total',from:76,to:80,threshold:1.5,choice:'over'}};
 assert.equal(await gradeStoredEventContract(cornerWindowOver,{
  source:'ZIZOBET',home_score:0,away_score:0,corners_home:1,corners_away:10
 },{execute:run}),'LOST',
 'the verified 76-80 chronology contains only one corner, so Over 1.5 loses');

 // Do not promote a partial 4-event list to an 11-corner complete timeline.
 const incompleteNapoliMatchId=92820264;
 await run(`insert into app_match_result(match_id,home_team,away_team,home_score,away_score,
  corners_home,corners_away,source)
  values($1,'Sassuolo','Napoli',0,0,1,10,'ZIZOBET')`,[incompleteNapoliMatchId]);
 const partialCornerEvidence=await persistHistoricalTimedEvents(incompleteNapoliMatchId,{
  source:'fotmob',kind:'corner',final:true,complete:true,timelineAvailable:true,
  homeCount:1,awayCount:10,homeScore:0,awayScore:0,throughMinute:91,
  events:ltcCornerEvents
 },{database});
 assert.equal(partialCornerEvidence.stored,false,
  'an incomplete corner event list cannot become settlement evidence');

 // Fulham-Bournemouth regression: the FotMob card chronology is complete
 // (2-6), but its separate final card counters are absent. Use the archived
 // Zizobet final pair to validate it. Only the card at 80' is in 76-80.
 const cardCounts=historicalTimedEventCounters({
  providerHome:null,providerAway:null,primaryHome:2,primaryAway:6
 });
 assert.deepEqual(cardCounts,{home:2,away:6,source:'ZIZOBET_FINAL'});
 const fulhamMatchId=92820262;
 await run(`insert into app_match_result(match_id,home_team,away_team,home_score,away_score,
  cards_home,cards_away,source)
  values($1,'Fulham','Bournemouth',1,2,2,6,'ZIZOBET')`,[fulhamMatchId]);
 const fulhamCards=[
  ['fm-card-31','away',31,'yellow'],
  ['fm-card-38','home',38,'yellow'],
  ['fm-card-41','home',41,'yellow'],
  ['fm-card-52','away',52,'yellow'],
  ['fm-card-66','away',66,'yellow'],
  ['fm-card-80','away',80,'yellow'],
  ['fm-card-90-red','away',90,'red'],
  ['fm-card-90-yellow','away',90,'yellow']
 ].map(([id,team,minute,cardColor])=>({id,type:'card',team,minute,cardColor}));
 const fulhamEvidence=await persistHistoricalTimedEvents(fulhamMatchId,{
  source:'fotmob',kind:'card',final:true,complete:true,timelineAvailable:true,
  homeCount:cardCounts.home,awayCount:cardCounts.away,homeScore:1,awayScore:2,
  throughMinute:91,events:fulhamCards
 },{database});
 assert.equal(fulhamEvidence.stored,true,
  'FotMob card chronology is validated against the archived Zizobet 2-6 pair');
 const intervalOver={id:'00000000-0000-4000-8000-000000000098',match_id:fulhamMatchId,
  live_contract:{version:1,event:'card',kind:'window-total',from:76,to:80,threshold:1.5,choice:'over'}};
 assert.equal(await gradeStoredEventContract(intervalOver,{
  source:'ZIZOBET',home_score:1,away_score:2,cards_home:2,cards_away:6
 },{execute:run}),'LOST',
 'one card in 76-80 loses Over 1.5 once the alternative timeline verifies');


 
const recoverySource=readFileSync(new URL('../server/stats-providers/match-recovery.mjs',import.meta.url),'utf8');
assert.ok(recoverySource.includes("['corner','cornerEvents','cornerTimelineAvailable','corners']"),
 'historical pending-ticket recovery persists verified FotMob corner chronology');
const serviceSource=readFileSync(new URL('../server/stats-providers/service.mjs',import.meta.url),'utf8');
assert.ok(serviceSource.includes('mergeFotMobCornerTimelines'),
 'FotMob matchDetails and LTC corners are reconciled instead of selecting only one endpoint');
assert.ok(serviceSource.includes('historicalTimedEventCounters'),
 'FotMob timed incidents may be validated by archived primary final counters when provider totals are absent');
assert.ok(recoverySource.includes('historicalTimedEventCounters'),
 'pending-ticket recovery reuses independent archived final counters for historical event lists');
assert.ok(recoverySource.includes("['card','cardEvents','cardTimelineAvailable','cards']"),
 'historical pending-ticket recovery persists verified FotMob card chronology');

console.log('PASS FotMob integration: confirmed corner/card chronology settles; goal chronology remains excluded');
}finally{await db.close();}
