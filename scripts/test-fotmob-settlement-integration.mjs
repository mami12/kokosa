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
import {historicalCardCounters} from '../server/stats-providers/historical-card-counters.mjs';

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


 // Fulham-Bournemouth regression: FotMob has the complete 2-6 card timeline,
 // while the parser did not expose its separate card counter pair. Reuse the
 // independently archived Zizobet final counters to validate the whole list.
 // A single 80' card is NOT enough for Over 1.5 cards in 76-80; the 90' cards
 // are outside the interval. This must settle LOST, not remain PENDING.
 const cardCounts=historicalCardCounters({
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
  'FotMob card chronology is validated against the independent archived Zizobet 2-6 final pair');
 const intervalOver={id:'00000000-0000-4000-8000-000000000098',match_id:fulhamMatchId,
  live_contract:{version:1,event:'card',kind:'window-total',from:76,to:80,threshold:1.5,choice:'over'}};
 assert.equal(await gradeStoredEventContract(intervalOver,{
  source:'ZIZOBET',home_score:1,away_score:2,cards_home:2,cards_away:6
 },{execute:run}),'LOST',
 'Exactly one 76-80 card loses Over 1.5 once the full verified alternate timeline closes the interval');

 
const recoverySource=readFileSync(new URL('../server/stats-providers/match-recovery.mjs',import.meta.url),'utf8');
assert.ok(recoverySource.includes("['corner','cornerEvents','cornerTimelineAvailable','corners']"),
 'historical pending-ticket recovery persists verified FotMob corner chronology');
assert.ok(recoverySource.includes("['card','cardEvents','cardTimelineAvailable','cards']"),
 'historical pending-ticket recovery persists verified FotMob card chronology');

console.log('PASS FotMob integration: confirmed corner/card chronology settles; goal chronology remains excluded');
}finally{await db.close();}
