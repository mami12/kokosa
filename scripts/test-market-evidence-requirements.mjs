import assert from 'node:assert/strict';
import {
 marketEvidenceRequirement,pendingEvidenceReason
} from '../server/ledger/market-evidence-requirements.mjs';

const fullTimeGoals=marketEvidenceRequirement({
 market_name:'Total Goals Over 2.5',
 live_contract:{kind:'over',event:'goal',target:2.5}
});
assert.equal(fullTimeGoals.type,'final-counter');
assert.equal(fullTimeGoals.scope,'full_time');
assert.ok(fullTimeGoals.acceptedSources.includes('ZIZOBET_DASHBOARD_FINAL_COUNTERS'));

const firstHalfGoals=marketEvidenceRequirement({
 market_name:'1st Half Total Goals Over 0.5',
 live_contract:{kind:'over',event:'goal',half:1,target:0.5}
});
assert.equal(firstHalfGoals.type,'period-counter');
assert.equal(firstHalfGoals.scope,'first_half');

const secondHalfCorners=marketEvidenceRequirement({
 market_name:'2nd Half Total Corners Over 3.5',
 live_contract:{kind:'half-total',event:'corner',half:2,target:3.5}
});
assert.equal(secondHalfCorners.type,'period-counter');
assert.equal(secondHalfCorners.scope,'second_half');

const firstHalfParity=marketEvidenceRequirement({
 market_name:'1st Half Odd/Even',
 live_contract:{kind:'period-goal-total',event:'goal',half:1,mode:'parity'}
});
assert.equal(firstHalfParity.type,'period-result');
const firstHalfOddEven=marketEvidenceRequirement({
 market_name:'1st Half - Odd/Even',
 live_contract:{kind:'half-parity',event:'goal',half:'1st Half',choice:'odd'}
});
assert.equal(firstHalfOddEven.type,'period-result',
 'Goal half-parity consumes the verified period score, not individual goal chronology');
assert.equal(firstHalfOddEven.scope,'first_half');
assert.ok(firstHalfOddEven.acceptedSources.includes('ZIZOBET_DASHBOARD_PHASE_COUNTERS'));
const goalParity=marketEvidenceRequirement({
 market_name:'1st Half - Odd/Even',
 live_contract:{kind:'period-goal-total',event:'goal',half:'1st Half',mode:'parity'}
});
assert.equal(goalParity.type,'period-result');

const secondHalfGoalCount=marketEvidenceRequirement({
 market_name:'2nd Half Total Goals Over 1.5',
 live_contract:{kind:'over',event:'goal',half:2,target:1.5}
});
assert.equal(secondHalfGoalCount.type,'period-counter');
assert.equal(secondHalfGoalCount.scope,'second_half');

const firstHalfCards=marketEvidenceRequirement({
 market_name:'1st Half Total Cards Over 1.5',
 live_contract:{kind:'half-total',event:'card',half:1,choice:'over',threshold:1.5}
});
assert.equal(firstHalfCards.type,'period-counter');

const halftimeCornerParity=marketEvidenceRequirement({
 market_name:'1st Half Corners Odd/Even',
 live_contract:{kind:'half-parity',event:'corner',half:1,choice:'odd'}
});
assert.equal(halftimeCornerParity.type,'period-counter');

const multiCorners=marketEvidenceRequirement({
 market_name:'Multi Corners',
 live_contract:{kind:'multi-corners',event:'corner',target:3}
});
assert.equal(multiCorners.type,'event-sequence');

const timedWindow=marketEvidenceRequirement({
 market_name:'Goal in 10 minutes',
 live_contract:{kind:'window',event:'goal',fromMinute:30,toMinute:40}
});
assert.equal(timedWindow.type,'event-window');

const fullTimeCornerComparison=marketEvidenceRequirement({
 market_name:'Most Corners',
 live_contract:{kind:'corner-comparison',event:'corner',mode:'full-result',side:'home'}
});
assert.equal(fullTimeCornerComparison.type,'final-counter');

const bothHalvesCornerComparison=marketEvidenceRequirement({
 market_name:'Wins Both Halves Corners',
 live_contract:{kind:'corner-comparison',event:'corner',mode:'wins-both',side:'home'}
});
assert.equal(bothHalvesCornerComparison.type,'period-counter');
assert.equal(bothHalvesCornerComparison.scope,'both_halves');

const halfCornerHandicap=marketEvidenceRequirement({
 market_name:'1st Half Corners Handicap',
 live_contract:{kind:'score-handicap',event:'corner',half:1,side:'home',line:-1.5}
});
assert.equal(halfCornerHandicap.type,'period-counter');

const fullScoreHandicap=marketEvidenceRequirement({
 market_name:'Full Time Asian Handicap',
 live_contract:{kind:'score-handicap',event:'goal',side:'home',line:-1.5}
});
assert.equal(fullScoreHandicap.type,'final-score');

const unknownContract=marketEvidenceRequirement({
 market_name:'Unmapped market',
 live_contract:{kind:'unknown-new-contract',event:'goal'}
});
assert.equal(unknownContract.type,'unmapped');
assert.equal(pendingEvidenceReason({market_name:'Unmapped market',
 live_contract:{kind:'unknown-new-contract',event:'goal'}},{source:'ZIZOBET'}),
 'NO_SETTLEMENT_RULE');
assert.equal(pendingEvidenceReason({market_name:'No contract'},{source:'ZIZOBET'}),
 'NO_SETTLEMENT_RULE');

const race=marketEvidenceRequirement({
 market_name:'Race to 5 Corners',
 live_contract:{kind:'race',event:'corner',target:5}
});
assert.equal(race.type,'event-sequence');
assert.equal(race.scope,'full_time');

const nextGoal=marketEvidenceRequirement({
 market_name:'Next Goal',
 live_contract:{kind:'sequence',event:'goal',next:true}
});
assert.equal(nextGoal.type,'event-sequence');

const interval=marketEvidenceRequirement({
 market_name:'Goal in 76:00–90:00',
 live_contract:{kind:'interval-result',event:'goal',fromMinute:76,toMinute:90}
});
assert.equal(interval.type,'event-window');

const player=marketEvidenceRequirement({
 market_name:'Anytime Goalscorer',
 live_contract:{kind:'player-goal',event:'goal'}
});
assert.equal(player.type,'player-event');

const attribution=marketEvidenceRequirement({
 market_name:'Own Goal',
 live_contract:{kind:'sequence',event:'goal',ownGoal:true}
});
assert.equal(attribution.type,'goal-attribution');

const penalties=marketEvidenceRequirement({
 market_name:'Soccer Penalty Shootout - Winning Margin'
});
assert.equal(penalties.type,'penalty-result');
assert.equal(penalties.scope,'penalties');

assert.equal(pendingEvidenceReason({live_contract:{kind:'over',event:'goal'}},{source:'ZIZOBET'}),
 'FINAL_COUNTER_EVIDENCE_UNVERIFIED');
assert.equal(pendingEvidenceReason({live_contract:{kind:'half-first-event',event:'goal'}},{source:'ZIZOBET'}),
 'FIRST_HALF_EVENT_PHASE_OR_COVERAGE_UNVERIFIED');
assert.equal(pendingEvidenceReason({market_name:'Penalty Shootout - Winning Margin'},{source:'ZIZOBET'}),
 'PENALTY_SHOOTOUT_RESULT_UNVERIFIED');
assert.equal(pendingEvidenceReason({live_contract:{kind:'player-goal'}},{source:'ZIZOBET'}),
 'PLAYER_IDENTITY_OR_PARTICIPATION_UNVERIFIED');
assert.equal(pendingEvidenceReason({live_contract:{kind:'interval-result'}},{source:'ZIZOBET'}),
 'EVENT_TIME_OR_PHASE_UNVERIFIED');
assert.equal(pendingEvidenceReason({live_contract:{kind:'period-goal-total',half:1}},{source:'ZIZOBET'}),
 'PERIOD_RESULT_OR_STATISTICS_UNVERIFIED');
assert.equal(pendingEvidenceReason({live_contract:{kind:'over',event:'goal'}},null),
 'FINAL_RESULT_OR_LIVE_FACTS_UNVERIFIED');

console.log('PASS central evidence requirements: FT counters, half counters, periods, chronology, intervals, attribution and penalty results');


const etGoalTotals=marketEvidenceRequirement({
 market_name:'Extra Time Total Goals Over 0.5',
 live_contract:{kind:'over',event:'goal',period:3,target:0.5}
});
assert.equal(etGoalTotals.type,'period-counter');
assert.equal(etGoalTotals.scope,'extra_time');
const afterEtGoals=marketEvidenceRequirement({
 market_name:'After Extra Time Total Goals Over 2.5',
 live_contract:{kind:'over',event:'goal',period:5,target:2.5}
});
assert.equal(afterEtGoals.type,'period-counter');
assert.equal(afterEtGoals.scope,'after_extra_time');
const penaltyCards=marketEvidenceRequirement({
 market_name:'Penalty Shootout Total Cards Over 0.5',
 live_contract:{kind:'over',event:'card',period:4,target:0.5}
});
assert.equal(penaltyCards.type,'period-counter',
 'penalty-shootout card statistics consume their own phase counters, not the shootout score');
assert.equal(penaltyCards.scope,'penalties');
const penaltyCorners=marketEvidenceRequirement({
 market_name:'Penalty Shootout Total Corners Under 0.5',
 live_contract:{kind:'under',event:'corner',period:4,target:0.5}
});
assert.equal(penaltyCorners.type,'period-counter');
assert.equal(penaltyCorners.scope,'penalties');
const penaltyGoalTotal=marketEvidenceRequirement({
 market_name:'Penalty Shootout Total Goals Over 4.5',
 live_contract:{kind:'over',event:'goal',period:4,target:4.5}
});
assert.equal(penaltyGoalTotal.type,'penalty-result',
 'penalty shootout goals consume the separately verified penalty score');
const penaltyCardHoldReason=pendingEvidenceReason({
 market_name:'Penalty Shootout Total Cards Over 0.5',
 live_contract:{kind:'over',event:'card',period:4,target:0.5}
},{source:'ZIZOBET'});
assert.equal(penaltyCardHoldReason,'PERIOD_RESULT_OR_STATISTICS_UNVERIFIED');

