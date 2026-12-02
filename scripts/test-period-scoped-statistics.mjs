import assert from 'node:assert/strict';
import './fixtures/isolated-casino-env.mjs';
import {buildPeriodStatistics,projectSettlementResult,settlementPeriodScope} from '../server/ledger/period-statistics.mjs';
import {isStatisticMarket,statisticMarketContract,gradeStatisticLine} from '../server/ledger/statistic-markets.mjs';
import {isPeriodGoalTotal,parsePeriodGoalTotal,gradePeriodGoalTotal} from '../server/ledger/period-goal-totals.mjs';
import {cornerTotalContract} from '../server/ledger/corner-total-contract.mjs';
import {buildCanonicalMatchState} from '../server/ledger/canonical-match-state.mjs';
import {gradeLine,hasRequiredSettlementEvidence} from '../server/ledger/settler.mjs';

const facts=[];
let sequence=0;
const add=(kind,team,phase,cardColor=null,count=1)=>{
 for(let index=0;index<count;index++){
  sequence++;
  facts.push({
   id:sequence,provider_event_id:String(sequence),provider:'zizobet-dashboard',
   kind,team,phase,card_color:cardColor,active:true
  });
 }
};
add('goal','home','first_half');
add('goal','away','first_half');
add('goal','home','second_half');
add('goal','home','extra_time_1');
add('goal','away','extra_time_2');

add('corner','home','first_half',null,2);
add('corner','away','first_half');
add('corner','home','second_half',null,2);
add('corner','away','second_half');
add('corner','home','extra_time_1',null,3);
add('corner','away','extra_time_2',null,2);

add('card','home','first_half','yellow');
add('card','away','second_half','yellow');
add('card','home','extra_time_1','red');
add('card','away','extra_time_2','yellow');

add('foul','home','first_half',null,3);
add('foul','away','first_half',null,3);
add('foul','home','second_half',null,4);
add('foul','away','second_half',null,4);
add('foul','home','extra_time_1',null,3);
add('foul','away','extra_time_2',null,2);

const coverage=[
 {provider:'zizobet-dashboard',kind:'goal',count_home:3,count_away:2,complete:true,confirmed_at:'2026-12-02T09:00:00Z'},
 {provider:'zizobet-dashboard',kind:'corner',count_home:7,count_away:4,complete:true,confirmed_at:'2026-12-02T09:00:00Z'},
 {provider:'zizobet-dashboard',kind:'card',count_home:2,count_away:2,complete:true,confirmed_at:'2026-12-02T09:00:00Z',
  card_colors_verified:true,dashboard_count_complete:true,dashboard_count_confirmed_at:'2026-12-02T09:00:00Z',
  dashboard_yellow_home:1,dashboard_yellow_away:2,dashboard_red_home:1,dashboard_red_away:0},
 {provider:'zizobet-dashboard',kind:'foul',count_home:10,count_away:9,complete:true,confirmed_at:'2026-12-02T09:00:00Z'}
];
const result={
 source:'ZIZOBET',home_team:'Home',away_team:'Away',home_score:3,away_score:2,
 half_home_score:1,half_away_score:1,corners_home:7,corners_away:4,
 cards_home:2,cards_away:2
};
const penaltyResult={
 source:'ZIZOBET',home_score:4,away_score:3,
 base_home_score:3,base_away_score:2
};
facts[0].canonical_event_id='canonical-shared-goal';
const crossSourceDuplicate={
 ...facts[0],provider:'zizobet',provider_event_id:'timeline-shared-goal'
};
const grouped=buildPeriodStatistics({
 snapshots:[{phase:'extra_time_1',observed_clock_minute:105}],
 eventFacts:[...facts,crossSourceDuplicate],coverage,result,penaltyResult
});
assert.equal(grouped.extraTimeOccurred,true);
assert.equal(grouped.penaltiesOccurred,true);
assert.deepEqual(grouped.periods.regularTime.goals,{home:2,away:1});
assert.deepEqual(grouped.periods.extraTime.goals,{home:1,away:1});
assert.deepEqual(grouped.periods.penalties.goals,{home:4,away:3});
assert.deepEqual(grouped.periods.regularTime.corners,{home:4,away:2});
assert.deepEqual(grouped.periods.extraTime.corners,{home:3,away:2});
assert.deepEqual(grouped.periods.regularTime.cards,{home:1,away:1});
assert.deepEqual(grouped.periods.extraTime.cards,{home:1,away:1});
assert.deepEqual(grouped.periods.regularTime.fouls,{home:7,away:7});
assert.deepEqual(grouped.periods.extraTime.fouls,{home:3,away:2});

const mismatchedGoalScore=buildPeriodStatistics({
 snapshots:[{phase:'extra_time_1',observed_clock_minute:105}],
 eventFacts:[...facts,crossSourceDuplicate],coverage,
 result:{...result,home_score:4},penaltyResult
});
assert.equal(mismatchedGoalScore.evidence.goalPhasesReconciled,false);
assert.equal(mismatchedGoalScore.periods.regularTime.goals,undefined);
assert.equal(mismatchedGoalScore.periods.extraTime.goals,undefined);
assert.deepEqual(mismatchedGoalScore.periods.regularTime.corners,{home:4,away:2},
 'a goal mismatch must not erase independently reconciled corner counters');

const enriched={
 ...result,
 statistics:{periods:grouped.periods},
 _periodScope:{extraTimeOccurred:grouped.extraTimeOccurred,penaltiesOccurred:grouped.penaltiesOccurred}
};
const regular=projectSettlementResult({market_name:'Total Goals'},enriched);
assert.equal(regular.home_score,2);
assert.equal(regular.away_score,1);
assert.deepEqual(regular.corners_home,4);
assert.deepEqual(regular.corners_away,2);

const extra=projectSettlementResult({market_name:'Extra Time - Total Goals'},enriched);
assert.equal(extra.home_score,1);
assert.equal(extra.away_score,1);
assert.equal(extra.corners_home,3);
assert.equal(extra.corners_away,2);

const penalties=projectSettlementResult({market_name:'Penalty Shootout - Total Goals'},enriched);
assert.equal(penalties.home_score,4);
assert.equal(penalties.away_score,3);
assert.equal(settlementPeriodScope({market_name:'Penalty Shootout - Total Goals'}),'penalties');
assert.equal(settlementPeriodScope({period:3}),'extra_time');
assert.equal(settlementPeriodScope({period:4}),'penalties');


const state=buildCanonicalMatchState('phase-test',{
 result:enriched,
 eventFacts:facts,
 coverage,
 dashboardSnapshots:[{phase:'extra_time_1',observed_clock_minute:105}],
 penalties:penaltyResult
});
assert.equal(state.score.regular_home,2);
assert.equal(state.score.regular_away,1);
assert.equal(state.score.extra_time_home,1);
assert.equal(state.score.extra_time_away,1);
assert.equal(state.score.penalty_home,4);
assert.equal(state.score.penalty_away,3);
assert.equal(state.counters.goals_home_2h,1);
assert.equal(state.counters.goals_away_2h,0);
assert.equal(state.counters.corners_home_regular,4);
assert.equal(state.counters.corners_home_extra_time,3);
assert.equal(state.counters.cards_home_regular,1);
assert.equal(state.counters.cards_home_extra_time,1);
assert.equal(state.per_market_readiness.regularTimeScore,true);
assert.equal(state.per_market_readiness.extraTimeScore,true);

const afterExtra=projectSettlementResult({market_name:'After Extra Time - Total Goals'},enriched);
assert.equal(afterExtra.home_score,3);
assert.equal(afterExtra.away_score,2);

const goalLine=(market,selection,line)=>({market_name:market,outcome_name:selection,line});
const regularGoal=goalLine('Total Goals','Over',2.5);
assert.equal(isPeriodGoalTotal(regularGoal),true);
assert.equal(gradePeriodGoalTotal(parsePeriodGoalTotal(regularGoal),regular),'WON');

const extraGoal=goalLine('Extra Time - Total Goals','Under',2.5);
assert.equal(isPeriodGoalTotal(extraGoal),true);
assert.equal(parsePeriodGoalTotal(extraGoal).half,3);
assert.equal(gradePeriodGoalTotal(parsePeriodGoalTotal(extraGoal),extra),'WON');

const shootoutGoal=goalLine('Penalty Shootout - Total Goals','Over',6.5);
assert.equal(isPeriodGoalTotal(shootoutGoal),true);
assert.equal(parsePeriodGoalTotal(shootoutGoal).half,4);
assert.equal(gradePeriodGoalTotal(parsePeriodGoalTotal(shootoutGoal),penalties),'WON');

assert.equal(gradeLine(regularGoal,enriched),'WON');
assert.equal(gradeLine(extraGoal,enriched),'WON');
assert.equal(gradeLine(shootoutGoal,enriched),'WON');
const heldNative=(market,period,hold='NATIVE_PERIOD_GOAL_UNMAPPED',line='0.5',selection='Over')=>({
 market_name:market,outcome_name:selection,
 market_key:'held-'+period+'-'+market,outcome_key:selection,line,period,
 accepted_contract:{
  sourceProviderId:'ZIZOBET',settlementHold:hold,
  providerMarketName:market,providerOutcomeName:selection,
  providerMarketKey:'held-'+period+'-'+market,providerOutcomeKey:selection,
  providerPeriod:period,line
 }
});
assert.equal(gradeLine(heldNative('Extra Time - Total Goals',3),enriched),'WON');
assert.equal(gradeLine(heldNative('Penalty Shootout - Total Goals',4),enriched),'WON');
assert.equal(gradeLine(heldNative('Extra Time - Total Cards',3,'NATIVE_STATISTIC_UNMAPPED'),enriched),'WON');
assert.equal(gradeLine(heldNative('Penalty Shootout - Total Cards',4,'NATIVE_STATISTIC_UNMAPPED','0.5','Under'),enriched),'WON');
assert.equal(gradeLine(heldNative('Extra Time - Total Corners',3,'NATIVE_STATISTIC_UNMAPPED','4.5'),enriched),'WON');
assert.equal(gradeLine(heldNative('Penalty Shootout - Total Corners',4,'NATIVE_STATISTIC_UNMAPPED','0.5','Under'),enriched),'WON',
 'shootout has zero corners so Under wins');
assert.equal(hasRequiredSettlementEvidence(regularGoal,enriched),true);
assert.equal(hasRequiredSettlementEvidence(extraGoal,enriched),true);
assert.equal(hasRequiredSettlementEvidence(shootoutGoal,enriched),true);

const regularCorners={market_name:'Total Corners',outcome_name:'Over',outcome_key:'over',line:5.5};
const extraCorners={market_name:'Extra Time - Total Corners',outcome_name:'Over',outcome_key:'over',line:4.5};
const shootoutCorners={market_name:'Penalty Shootout - Total Corners',outcome_name:'Under',outcome_key:'under',line:0.5};
assert.equal(gradeLine(regularCorners,enriched),'WON');
assert.equal(gradeLine(extraCorners,enriched),'WON');
assert.equal(gradeLine(shootoutCorners,enriched),'WON');

const afterGoal=goalLine('After Extra Time - Total Goals','Over',4.5);
assert.equal(parsePeriodGoalTotal(afterGoal).half,0);
assert.equal(gradePeriodGoalTotal(parsePeriodGoalTotal(afterGoal),afterExtra),'WON');
assert.equal(gradeLine(afterGoal,enriched),'WON','After Extra Time remains cumulative through 120 minutes');

const totalCards= {market_name:'Total Cards',outcome_name:'Over',line:1.5};
const extraCards={market_name:'Extra Time - Total Cards',outcome_name:'Over',line:1.5};
const penaltyCards={market_name:'Penalty Shootout - Total Cards',outcome_name:'Under',line:0.5};
for(const line of [totalCards,extraCards,penaltyCards])assert.equal(isStatisticMarket(line),true);
assert.equal(statisticMarketContract(totalCards).period,0);
assert.equal(statisticMarketContract(extraCards).period,3);
assert.equal(statisticMarketContract(penaltyCards).period,4);
assert.equal(gradeStatisticLine(totalCards,regular),'WON');
assert.equal(gradeStatisticLine(extraCards,extra),'WON');
assert.equal(gradeStatisticLine(penaltyCards,penalties),'WON');

assert.deepEqual(cornerTotalContract({market_name:'Total Corners'}),{scope:'total',line:null,period:0});
assert.deepEqual(cornerTotalContract({market_name:'Total Corners awayteam',line:'3.5',period:0}),
 {scope:'away',line:null,period:0});
const awayCorners={market_name:'Total Corners awayteam',outcome_name:'Under',outcome_key:'Under',line:'3.5',period:0};
assert.equal(gradeLine(awayCorners,{source:'ZIZOBET',home_score:3,away_score:3,corners_home:7,corners_away:4}),'LOST');

assert.equal(cornerTotalContract({market_name:'Extra Time - Total Corners'}).period,3);
assert.equal(cornerTotalContract({market_name:'Penalty Shootout - Total Corners'}).period,4);
assert.equal(cornerTotalContract({market_name:'After Extra Time - Total Corners'}).period,0);

// A late minute alone never promotes the match into extra time.
const noEt=buildPeriodStatistics({
 snapshots:[{phase:'second_half',observed_clock_minute:117}],
 eventFacts:[],coverage:[],result
});
assert.equal(noEt.extraTimeOccurred,false);
assert.equal(projectSettlementResult({market_name:'Total Goals'},{...result,_periodScope:{extraTimeOccurred:noEt.extraTimeOccurred}}).home_score,3);

// Missing/mismatched phase evidence is unavailable, never a fabricated zero.
const incomplete=buildPeriodStatistics({
 snapshots:[{phase:'extra_time_1',observed_clock_minute:105}],
 eventFacts:facts.slice(0,2),coverage,result,penaltyResult
});
const held=projectSettlementResult({market_name:'Total Goals'},{
 ...result,statistics:{periods:incomplete.periods},
 _periodScope:{extraTimeOccurred:true}
});
assert.equal(held.home_score,null);
assert.equal(held.away_score,null);
assert.equal(gradePeriodGoalTotal(parsePeriodGoalTotal(regularGoal),held),null);

console.log('Period-scoped match statistics and settlement assertions passed');
