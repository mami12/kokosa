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
 'First-half goal parity depends on the half score, not a generic statistical counter');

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
