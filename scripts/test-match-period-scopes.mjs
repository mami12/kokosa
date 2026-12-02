import assert from 'node:assert/strict';
import {buildMatchPeriodScopes,projectRegularTimeResult} from '../server/ledger/match-period-scopes.mjs';
import {parsePeriodGoalTotal,gradePeriodGoalTotal} from '../server/ledger/period-goal-totals.mjs';
import {statisticMarketContract,hasStatisticEvidence,gradeStatisticLine} from '../server/ledger/statistic-markets.mjs';
import {gradeLine,hasRequiredSettlementEvidence} from '../server/ledger/settler.mjs';

const snapshots=[
 {id:1,phase:'second_half',observedClockMinute:90,observedClockSecond:0,
  observedAt:'2026-12-02T10:00:00.000Z',finished:false,
  score:{home:2,away:1},corners:{home:5,away:4},
  yellow:{home:1,away:1},red:{home:0,away:0},fouls:{home:8,away:7}},
 {id:2,phase:'extra_time_1',observedClockMinute:105,observedClockSecond:0,
  observedAt:'2026-12-02T10:08:00.000Z',finished:false,
  score:{home:3,away:1},corners:{home:6,away:5},
  yellow:{home:2,away:1},red:{home:0,away:0},fouls:{home:10,away:8}},
 {id:3,phase:'extra_time_2',observedClockMinute:120,observedClockSecond:0,
  observedAt:'2026-12-02T10:16:00.000Z',finished:true,
  score:{home:3,away:2},corners:{home:7,away:6},
  yellow:{home:2,away:2},red:{home:0,away:0},fouls:{home:12,away:10}},
 // The penalty phase is deliberately a later snapshot. Its presence must not
 // move goals, corners, cards or fouls into the extra-time aggregate.
 {id:4,phase:'penalties',observedClockMinute:120,observedClockSecond:0,
  observedAt:'2026-12-02T10:20:00.000Z',finished:true,
  score:{home:3,away:2},corners:{home:7,away:6},
  yellow:{home:2,away:2},red:{home:0,away:0},fouls:{home:12,away:10}}
];
const scopes=buildMatchPeriodScopes({snapshots,events:[],observations:[]});
assert.equal(scopes.extraTimeDetected,true);
assert.equal(scopes.penaltiesDetected,true);
assert.equal(scopes.penaltySnapshot,4);
assert.equal(scopes.penaltyBoundaryVerified,true);
assert.deepEqual(scopes.penalties.cards,{home:0,away:0});
assert.deepEqual(scopes.penalties.corners,{home:0,away:0});
assert.deepEqual(scopes.afterExtraTime.score,{home:3,away:2});
assert.deepEqual(scopes.afterExtraTime.corners,{home:7,away:6});
assert.equal(scopes.regulationSnapshot,1);
assert.equal(scopes.extraTimeSnapshot,3);
assert.equal(scopes.boundariesVerified,true);
assert.deepEqual(scopes.regulation.score,{home:2,away:1});
assert.deepEqual(scopes.regulation.corners,{home:5,away:4});
assert.deepEqual(scopes.extraTime.score,{home:1,away:1});
assert.deepEqual(scopes.extraTime.corners,{home:2,away:2});
assert.deepEqual(scopes.extraTime.yellow,{home:1,away:1});

const rawResult={
 source:'ZIZOBET',home_team:'Home',away_team:'Away',
 home_score:3,away_score:2,corners_home:7,corners_away:6,
 cards_home:4,cards_away:4,fouls_home:12,fouls_away:10,
 statistics:{yellow:{home:2,away:2},red:{home:0,away:0},
  corners:{home:7,away:6},cards:{home:2,away:2},fouls:{home:12,away:10}}
};
const regular=projectRegularTimeResult(rawResult,scopes);
assert.deepEqual([regular.home_score,regular.away_score],[2,1],
 'default score is the 90-minute score, not 120-minute score');
assert.deepEqual([regular.corners_home,regular.corners_away],[5,4],
 'default corner totals exclude extra time');
assert.deepEqual([regular.cards_home,regular.cards_away],[1,1],
 'default card totals exclude extra time');
assert.deepEqual(regular.statistics.periods.extraTime.score,{home:1,away:1});
assert.deepEqual(regular.statistics.periods.extraTime.corners,{home:2,away:2});
assert.deepEqual(regular.statistics.periods.extraTime.cards,{home:1,away:1});
assert.deepEqual(regular.statistics.periods.afterExtraTime.score,{home:3,away:2});
assert.deepEqual(regular.statistics.periods.afterExtraTime.corners,{home:7,away:6});
assert.deepEqual(regular.statistics.periods.penalties.cards,{home:0,away:0});

const regularGoals={market_name:'Total Goals',outcome_name:'Under 3.5',line:'3.5'};
const regularGoalContract=parsePeriodGoalTotal(regularGoals,regular);
assert.equal(regularGoalContract.half,0);
assert.equal(gradePeriodGoalTotal(regularGoalContract,regular),'WON',
 'ordinary full-time goal totals use only the 90-minute score');
const extraGoals={market_name:'Extra Time Total Goals',outcome_name:'Over 1.5',line:'1.5'};
const extraGoalContract=parsePeriodGoalTotal(extraGoals,regular);
assert.equal(extraGoalContract.half,3);
assert.equal(gradePeriodGoalTotal(extraGoalContract,regular),'WON',
 'explicit extra-time goal totals use only the ET delta');
const afterExtraGoals={market_name:'After Extra Time Total Goals',outcome_name:'Over 4.5',line:'4.5'};
const afterExtraGoalContract=parsePeriodGoalTotal(afterExtraGoals,regular);
assert.equal(afterExtraGoalContract.half,5,
 'After Extra Time is cumulative through 120 minutes, not the ET-only delta');
assert.equal(gradePeriodGoalTotal(afterExtraGoalContract,regular),'WON');
assert.equal(hasRequiredSettlementEvidence(afterExtraGoals,regular),true);
assert.equal(gradeLine(afterExtraGoals,regular),'WON',
 'the settlement engine uses the cumulative post-ET score for After Extra Time');

const normalCards={market_name:'Total Cards',outcome_name:'Under 2.5',line:'2.5'};
assert.equal(statisticMarketContract(normalCards).period,0);
assert.equal(hasStatisticEvidence(normalCards,regular),true);
assert.equal(gradeStatisticLine(normalCards,regular),'WON',
 'ordinary cards use the verified 90-minute count');
const extraCards={market_name:'Extra Time Total Cards',outcome_name:'Over 1.5',line:'1.5'};
assert.equal(statisticMarketContract(extraCards).period,3);
assert.equal(hasStatisticEvidence(extraCards,regular),true);
assert.equal(gradeStatisticLine(extraCards,regular),'WON',
 'extra-time cards use the extra-time delta only');
const extraCorners={market_name:'Extra Time Total Corners',outcome_name:'Over 3.5',line:'3.5'};
assert.equal(statisticMarketContract(extraCorners).stat,'corners');
assert.equal(statisticMarketContract(extraCorners).period,3);
assert.equal(hasStatisticEvidence(extraCorners,regular),true);
assert.equal(gradeStatisticLine(extraCorners,regular),'WON',
 'extra-time corners use the extra-time delta only');
const afterCards={market_name:'After Extra Time Total Cards',outcome_name:'Over 3.5',line:'3.5'};
assert.equal(statisticMarketContract(afterCards).period,5);
assert.equal(hasStatisticEvidence(afterCards,regular),true);
assert.equal(gradeStatisticLine(afterCards,regular),'WON');
assert.equal(hasRequiredSettlementEvidence(afterCards,regular),true);
assert.equal(gradeLine(afterCards,regular),'WON');
const penaltyCards={market_name:'Penalty Shootout Total Cards',outcome_name:'Under 0.5',line:'0.5'};
assert.equal(statisticMarketContract(penaltyCards).period,4);
assert.equal(hasStatisticEvidence(penaltyCards,regular),true);
assert.equal(gradeStatisticLine(penaltyCards,regular),'WON',
 'shootout cards use only the confirmed post-ET counter delta');
assert.equal(gradeLine(penaltyCards,regular),'WON');
const afterCorners={market_name:'After Extra Time Total Corners',outcome_name:'Over 12.5',line:'12.5'};
assert.equal(hasRequiredSettlementEvidence(afterCorners,regular),true);
assert.equal(gradeLine(afterCorners,regular),'WON',
 'cumulative after-ET corners use the final 120-minute Dashboard snapshot');
const penaltyCorners={market_name:'Penalty Shootout Total Corners',outcome_name:'Under 0.5',line:'0.5'};
assert.equal(statisticMarketContract(penaltyCorners).period,4);
assert.equal(gradeStatisticLine(penaltyCorners,regular),'WON');


const stoppedAfterSecondExtraHalf=buildMatchPeriodScopes({
 snapshots:[
  {...snapshots[0],id:20,observedAt:'2026-12-02T12:00:00.000Z'},
  {...snapshots[2],id:21,observedClockMinute:120,finished:false,
   observedAt:'2026-12-02T12:12:00.000Z'},
  {...snapshots[3],id:22,observedAt:'2026-12-02T12:14:00.000Z'}
 ],
 events:[],observations:[]
});
assert.equal(stoppedAfterSecondExtraHalf.extraTimeSnapshot,21,
 'the explicit transition to penalties closes the second extra-time period');
assert.deepEqual(stoppedAfterSecondExtraHalf.extraTime.score,{home:1,away:1});

const incompleteExtraTimeBeforeShootout=buildMatchPeriodScopes({
 snapshots:[
  {...snapshots[0],id:25,observedAt:'2026-12-02T12:30:00.000Z'},
  {...snapshots[2],id:26,observedClockMinute:118,finished:false,
   observedAt:'2026-12-02T12:42:00.000Z'},
  {...snapshots[3],id:27,observedAt:'2026-12-02T12:44:00.000Z'}
 ],
 events:[],observations:[]
});
assert.equal(incompleteExtraTimeBeforeShootout.extraTimeSnapshot,null,
 'a move into penalties cannot complete an ET snapshot that stopped at 118 minutes');
assert.equal(incompleteExtraTimeBeforeShootout.extraTime,null,
 'a late ET snapshot without 120-minute clock or finished flag must remain ungradeable');

const stoppedAfterFirstExtraHalf=buildMatchPeriodScopes({
 snapshots:[
  {...snapshots[0],id:30,observedAt:'2026-12-02T13:00:00.000Z'},
  {...snapshots[1],id:31,observedAt:'2026-12-02T13:08:00.000Z'},
  {...snapshots[3],id:32,observedAt:'2026-12-02T13:20:00.000Z'}
 ],
 events:[],observations:[]
});
assert.equal(stoppedAfterFirstExtraHalf.extraTimeSnapshot,null,
 'a penalty transition cannot turn an incomplete first ET half into the final ET total');

const noBoundary=buildMatchPeriodScopes({
 snapshots:[
  {...snapshots[0],id:10,observedAt:'2026-12-02T11:00:00.000Z'},
  {...snapshots[0],id:11,observedClockMinute:119,observedAt:'2026-12-02T11:10:00.000Z'}
 ],
 events:[{phase:'extra_time_1',observedAt:'2026-12-02T11:05:00.000Z'}],
 observations:[]
});
assert.equal(noBoundary.extraTimeDetected,true);
assert.equal(noBoundary.regulationSnapshot,10,
 'a later stale normal-phase snapshot after the ET signal cannot become the 90-minute boundary');
assert.equal(noBoundary.extraTime,null,
 'missing ET-end evidence must not be invented');
const held=projectRegularTimeResult(rawResult,noBoundary);
assert.deepEqual([held.home_score,held.away_score],[2,1]);
assert.equal(held.statistics.periods.extraTime._evidence.confirmed,false);

const missing90=buildMatchPeriodScopes({
 snapshots:[snapshots[2]],
 events:[{phase:'extra_time_2',observedAt:'2026-12-02T10:16:00.000Z'}],
 observations:[]
});
const unsafe=projectRegularTimeResult(rawResult,missing90);
assert.equal(unsafe.home_score,null,
 'without a verified 90-minute boundary ordinary markets must remain pending');
assert.equal(unsafe.corners_home,null,
 'without a verified 90-minute boundary ordinary corners must remain pending');

console.log('PASS regulation, extra-time and missing-boundary statistic isolation');

const makeDashboardCornerEvents=(regHome,regAway,etHome,etAway)=>[
 ...Array.from({length:regHome},()=>({provider:'zizobet-dashboard',kind:'corner',team:'home',phase:'second_half',confirmed:true})),
 ...Array.from({length:regAway},()=>({provider:'zizobet-dashboard',kind:'corner',team:'away',phase:'second_half',confirmed:true})),
 ...Array.from({length:etHome},()=>({provider:'zizobet-dashboard',kind:'corner',team:'home',phase:'extra_time_1',confirmed:true})),
 ...Array.from({length:etAway},()=>({provider:'zizobet-dashboard',kind:'corner',team:'away',phase:'extra_time_2',confirmed:true}))
];
const dashboardCornerCoverage={'zizobet-dashboard:corner':{
 complete:true,confirmed:true,countHome:7,countAway:6
}};
const reconciledChronology=buildMatchPeriodScopes({
 snapshots,events:makeDashboardCornerEvents(5,4,2,2),observations:[],
 coverage:dashboardCornerCoverage
});
assert.equal(reconciledChronology.phaseChronology.corner.verified,true,
 'complete Dashboard chronology must reconcile to both overall and phase-specific counters');
const conflictingChronology=buildMatchPeriodScopes({
 snapshots,events:makeDashboardCornerEvents(6,5,1,1),observations:[],
 coverage:dashboardCornerCoverage
});
assert.equal(conflictingChronology.phaseChronology.corner.verified,false);
assert.deepEqual(conflictingChronology.regulation.corners,{home:null,away:null},
 'a complete but contradictory event chronology blocks unsafe 90-minute corner grading');
assert.deepEqual(conflictingChronology.extraTime.corners,{home:null,away:null},
 'a complete but contradictory event chronology blocks unsafe ET corner grading');
assert.deepEqual(conflictingChronology.afterExtraTime.corners,{home:7,away:6},
 'cumulative post-ET corners remain provable from the final 120-minute snapshot');

