import assert from 'node:assert/strict';
import { normalizeProviderEvent, reconcileProviderTimelines, buildDualSourceEvidence, providerEventRows, resolveProviderMapping, resolveFeedConstructMemberMap, feedConstructMatchStatistics, feedConstructScore } from '../server/stats-providers/winbeast-feedconstruct.mjs';

const goal = { type: 'goal', minute: '90+3', team: 'Home FC', playerName: 'Player A' };
const corner = { type: 'corner', minute: '90+5', team: 'Away FC' };
const card = { type: 'yellow_red_card', minute: '45+2', team: 'Away FC' };
assert.equal(normalizeProviderEvent(goal, 'WINBEAST').event, 'goal');
assert.equal(normalizeProviderEvent(goal, 'WINBEAST').minute, '90+3');
assert.equal(normalizeProviderEvent(card, 'FEEDCONSTRUCT').event, 'yellow_red');
assert.equal(normalizeProviderEvent(card, 'FEEDCONSTRUCT').minute, '45+2');
assert.equal(normalizeProviderEvent({ type: 'goal', time: "90:03", team: { name: 'Home FC' } }, 'WINBEAST').minute, '90+3');
assert.equal(normalizeProviderEvent({ type: 'corner', minute: 75, team: 'Away FC', status: 'overturned' }, 'FEEDCONSTRUCT').event, null);
assert.equal(providerEventRows({ data: { timeline: [goal, corner] } }).length, 2);
assert.equal(providerEventRows({ currentMatch: { matchEvents: [goal] } }).length, 1);
assert.equal(resolveProviderMapping({ verified: true, homeOrientationVerified: true, zizobetMatchId: 9, winbeastMatchId: 1, feedConstructMatchId: 2,
  zizobetHome: 'Home FC', winbeastHome: 'Home FC', feedConstructHome: 'Home',
  zizobetAway: 'Away FC', winbeastAway: 'away fc', feedConstructAway: 'Away FC' }, 9).verified, true);
assert.equal(resolveProviderMapping({ verified: false, zizobetMatchId: 9, winbeastMatchId: 1, feedConstructMatchId: 2 }, 9), null);
assert.equal(resolveProviderMapping({ verified: true, zizobetMatchId: 9, winbeastMatchId: 1, feedConstructMatchId: 2 }, 9), null);
assert.equal(reconcileProviderTimelines(
  [{ type: 'goal', minute: "90:03", team: 'Hôme FC' }],
  [{ type: 'goal', minute: '90+3', team: 'Home FC' }]
).status, 'MATCH');
assert.equal(reconcileProviderTimelines([goal, goal], [goal]).status, 'MISMATCH');
assert.equal(reconcileProviderTimelines([goal, corner], [goal, corner]).status, 'MATCH');
assert.equal(reconcileProviderTimelines([goal], [corner]).status, 'MISMATCH');

const winbeastMatch = {
  urn_id: 'bc:match:31688824',
  competitors: {
    home: { urn_id: 'bc:competitor:6690', name: 'Persijap Jepara' },
    away: { urn_id: 'bc:competitor:4947', name: 'Arema FC' }
  }
};
const feedConstructMatch = {
  id: 3653170,
  externalId: 'bc:match:31688824',
  competition: { matchMemberReversed: false },
  matchMembers: [
    { id: 7293737, side: 2, teamId: 325203, team: { id: 325203, externalId: '4947', name: 'Arema FC' } },
    { id: 7293738, side: 1, teamId: 326337, team: { id: 326337, externalId: '6690', name: 'Persijap Jepara' } }
  ],
  matchResults: [
    { value: 1, matchMemberId: 7293737, description: 'Football_Full_Time_Result' },
    { value: 2, matchMemberId: 7293738, description: 'Football_Full_Time_Result' }
  ]
};
const memberMap = resolveFeedConstructMemberMap({
  winbeastMatch, feedConstructMatch, commonMatchUrnId: 'bc:match:31688824'
});
assert.equal(memberMap.verified, true);
assert.equal(memberMap.home.matchMemberId, '7293738');
assert.equal(memberMap.home.name, 'Persijap Jepara');
assert.equal(memberMap.away.matchMemberId, '7293737');
assert.equal(memberMap.away.name, 'Arema FC');
assert.equal(resolveFeedConstructMemberMap({
  winbeastMatch,
  feedConstructMatch: { ...feedConstructMatch, externalId: '31688824' },
  commonMatchUrnId: 'bc:match:31688824'
}).verified, true);
assert.deepEqual(feedConstructScore(feedConstructMatch, memberMap), {
  home: 2, away: 1, source: 'FEEDCONSTRUCT_MATCH_RESULTS'
});
assert.equal(resolveFeedConstructMemberMap({
  winbeastMatch,
  feedConstructMatch: { ...feedConstructMatch, competition: { matchMemberReversed: true } },
  commonMatchUrnId: 'bc:match:31688824'
}).verified, false);
const fcGoalWithoutClock = {
  id: 348728321, time: '00:00:00', matchMemberId: 7293738,
  matchEventType: { name: 'Goal', description: 'Football Goal' }, value: 1
};
const normalizedFcGoal = normalizeProviderEvent(fcGoalWithoutClock, 'FEEDCONSTRUCT', { memberMap });
assert.equal(normalizedFcGoal.event, 'goal');
assert.equal(normalizedFcGoal.team, 'Persijap Jepara');
assert.equal(normalizedFcGoal.minute, null);

const firstHalfStoppage = normalizeProviderEvent({
  type: 'goal', time: '00:47:12', periodId: 1, matchMemberId: 7293738,
  matchEventType: { name: 'Goal' }
}, 'FEEDCONSTRUCT', { memberMap });
assert.equal(firstHalfStoppage.minute, '45+2');
assert.equal(firstHalfStoppage.seconds, 12);
const secondHalfStoppage = normalizeProviderEvent({
  type: 'corner', time: '00:93:08', periodId: 2, matchMemberId: 7293737,
  matchEventType: { name: 'Corner' }
}, 'FEEDCONSTRUCT', { memberMap });
assert.equal(secondHalfStoppage.minute, '90+3');
assert.equal(secondHalfStoppage.seconds, 8);


assert.equal(normalizedFcGoal.seconds, null);
assert.equal(normalizeProviderEvent({ type: 'red_card', minute: 62, team: 'Away FC' }, 'FEEDCONSTRUCT').event, 'red');
assert.equal(normalizeProviderEvent({ type: 'yellow_red_card', minute: 62, team: 'Away FC' }, 'FEEDCONSTRUCT').event, 'yellow_red');

const feedStats = feedConstructMatchStatistics([
  { matchMemberId: 7293738, matchEventType: { name: 'Shots On Target' }, value: 4 },
  { matchMemberId: 7293737, matchEventType: { name: 'Foul' }, value: 7 },
  { matchMemberId: 7293738, matchEventType: { name: 'Corners' }, value: 3 },
  { matchMemberId: 7293737, matchEventType: { name: 'Foul' }, value: 1 }
], memberMap);
assert.deepEqual(feedStats, {
  home: { shotsOnTarget: 4, corners: 3 },
  away: { fouls: 8 }
});
assert.equal(reconcileProviderTimelines(
  [goal], [fcGoalWithoutClock], { feedConstructMemberMap: memberMap }
).status, 'MISMATCH');

const rawPairEvidence = buildDualSourceEvidence({
  mappingVerified: true,
  winbeast: {
    ...winbeastMatch,
    statistics: { total_score: { home: 2, away: 1 } },
    events: [ { type: 'goal', minute: '45+2', team: 'Persijap Jepara' } ]
  },
  feedConstruct: { match: feedConstructMatch, events: [fcGoalWithoutClock], stats: [] }
});
assert.deepEqual(rawPairEvidence.score, { home: 2, away: 1 });
assert.equal(rawPairEvidence.feedConstructMemberMap.verified, true);
assert.equal(rawPairEvidence.settlementEligible, false);


assert.equal(buildDualSourceEvidence({ mappingVerified: false, winbeast: {}, feedConstruct: {} }).settlementEligible, false);
assert.equal(buildDualSourceEvidence({
  mappingVerified: true,
  winbeast: { score: { home: 1, away: 0 }, events: [goal] },
  feedConstruct: { score: { home: 1, away: 0 }, events: [corner] }
}).settlementEligible, false);
const result = buildDualSourceEvidence({
  mappingVerified: true,
  winbeast: { score: { home: 1, away: 0 }, events: [goal] },
  feedConstruct: { score: { home: 1, away: 0 }, events: [goal] }
});
assert.equal(result.status, 'MATCH');
assert.equal(result.settlementEligible, true);
console.log('Winbeast + FeedConstruct evidence adapter tests passed');
