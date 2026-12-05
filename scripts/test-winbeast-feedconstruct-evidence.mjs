import assert from 'node:assert/strict';
import { normalizeProviderEvent, reconcileProviderTimelines, buildDualSourceEvidence } from '../server/stats-providers/winbeast-feedconstruct.mjs';

const goal = { type: 'goal', minute: '90+3', team: 'Home FC', playerName: 'Player A' };
const corner = { type: 'corner', minute: '90+5', team: 'Away FC' };
assert.equal(normalizeProviderEvent(goal, 'WINBEAST').event, 'goal');
assert.equal(normalizeProviderEvent(goal, 'WINBEAST').minute, '90+3');
assert.equal(reconcileProviderTimelines([goal, corner], [goal, corner]).status, 'MATCH');
assert.equal(reconcileProviderTimelines([goal], [corner]).status, 'MISMATCH');
assert.equal(buildDualSourceEvidence({ mappingVerified: false, winbeast: {}, feedConstruct: {} }).settlementEligible, false);
const result = buildDualSourceEvidence({
  mappingVerified: true,
  winbeast: { score: { home: 1, away: 0 }, events: [goal] },
  feedConstruct: { score: { home: 1, away: 0 }, events: [goal] }
});
assert.equal(result.status, 'MATCH');
assert.equal(result.settlementEligible, true);
console.log('Winbeast + FeedConstruct evidence adapter tests passed');
