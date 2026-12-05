import assert from 'node:assert/strict';
import { normalizeProviderEvent, reconcileProviderTimelines, buildDualSourceEvidence, providerEventRows,
  resolveProviderMapping, resolveFeedConstructMemberMap, feedConstructMatchStatistics, feedConstructScore,
  fetchFeedConstructEvidence, summarizeFeedConstructTimeline, parseWinbeastClock,
  buildWinbeastDashboardSnapshot, winbeastMatchIsLive,
  feedConstructMatchIsLive, winbeastMatchIsFinished, feedConstructMatchIsFinished
} from '../server/stats-providers/winbeast-feedconstruct.mjs';
import {isVerifiedWinbeastFeedConstructEvidence} from '../server/ledger/event-evidence.mjs';
import {createStatsService} from '../server/stats-providers/service.mjs';
import {rotatingBatch} from '../server/stats-providers/realtime-policy.mjs';

const goal = { type: 'goal', minute: '90+3', team: 'Home FC', playerName: 'Player A' };
const corner = { type: 'corner', minute: '90+5', team: 'Away FC' };
const card = { type: 'yellow_red_card', minute: '45+2', team: 'Away FC' };
assert.equal(parseWinbeastClock('50:17').minutes,50+17/60);
// Winbeast live list is filtered by match_status=1. Verify score parsing
// when a higher-priority score field is present but empty.
const napoliLiveSnapshot=buildWinbeastDashboardSnapshot({
 status:'LIVE',stage:'1',
 score:{home:'',away:''},
 statistics:{
  clock:{match_time:'18:24',period:'1'},
  total_score:{home:0,away:1},
  home:{corners:2,yellowCards:0,redCards:0},
  away:{corners:1,yellowCards:1,redCards:0}
 }
});
assert.equal(napoliLiveSnapshot.matchStatus,'LIVE');
assert.deepEqual(napoliLiveSnapshot.score,{home:0,away:1});
assert.deepEqual(napoliLiveSnapshot.stats,{
 home:{corners:2,yellow:0,red:0},away:{corners:1,yellow:1,red:0}
});
assert.deepEqual(buildWinbeastDashboardSnapshot({
 status:'LIVE',stage:'1',score:'0-1'
}).score,{home:0,away:1});
const napoliDualSourceEvidence=buildDualSourceEvidence({
 mappingVerified:true,
 winbeast:{
  status:'LIVE',stage:'Half 1',
  score:{home:'',away:''},
  statistics:{
   clock:{match_time:'18:24',period:'1'},
   total_score:{home:0,away:1},
   home:{corners:2,yellowCards:0},away:{corners:1,yellowCards:1}
  }
 },
 feedConstruct:null
});
assert.deepEqual(napoliDualSourceEvidence.score,{home:0,away:1});
assert.deepEqual(napoliDualSourceEvidence.dashboard.score,{home:0,away:1});
assert.equal(napoliDualSourceEvidence.dashboard.matchStatus,'LIVE');
assert.equal(parseWinbeastClock('00:50:17').minutes,50+17/60);
assert.equal(parseWinbeastClock('01:32:05').minutes,92+5/60);
assert.equal(parseWinbeastClock('50').minutes,50);
assert.equal(parseWinbeastClock('50:17').hasSeconds,true);
assert.equal(parseWinbeastClock('50').hasSeconds,false);
assert.equal(parseWinbeastClock('not-a-clock'),null);

const wbDashboard = buildWinbeastDashboardSnapshot({
  stage: 'Half 2',
  statistics: {
    clock: { match_time: '00:58:07' },
    total_score: { home: 4, away: 2 },
    home: { fouls: 12, corners: 5, shotsOnTarget: 6, yellowCards: 1 },
    away: { fouls: 9, corners: 3, shotsOnTarget: 4, yellowCards: 2 }
  }
});
assert.equal(wbDashboard.matchStatus, 'LIVE');
assert.equal(wbDashboard.phase, 'second');
assert.equal(wbDashboard.clock, 58 + 7 / 60,
  'the dashboard clock is the exact Winbeast match clock, without a FeedConstruct offset');
assert.deepEqual(wbDashboard.score, { home: 4, away: 2 });
assert.deepEqual(wbDashboard.stats, {
  home: { fouls: 12, corners: 5, shotsOnTarget: 6, yellow: 1 },
  away: { fouls: 9, corners: 3, shotsOnTarget: 4, yellow: 2 }
});

const winbeastOnlyEvidence = buildDualSourceEvidence({
  mappingVerified: true,
  winbeast: {
    id: 88001,
    urn_id: 'bc:match:998877',
    stage: 'Half 2',
    status: 1,
    competitors: {
      home: { urn_id: 'bc:competitor:101', name: 'Home FC' },
      away: { urn_id: 'bc:competitor:202', name: 'Away FC' }
    },
    statistics: {
      clock: { match_time: '00:58:07' },
      total_score: { home: 4, away: 2 },
      home: { fouls: 12, corners: 5 },
      away: { fouls: 9, corners: 3 }
    }
  },
  feedConstruct: null,
  feedConstructMemberMap: { verified: true, byMatchMemberId: {} }
});
assert.equal(winbeastOnlyEvidence.status, 'LIVE_MATCH');
assert.equal(winbeastOnlyEvidence.matchStatus, 'LIVE');
assert.equal(winbeastOnlyEvidence.winbeastScoreVerified, true);
assert.equal(winbeastOnlyEvidence.scoreVerified, false,
  'FeedConstruct absence blocks settlement verification, not the Winbeast dashboard');
assert.deepEqual(winbeastOnlyEvidence.score, { home: 4, away: 2 });
assert.equal(winbeastOnlyEvidence.clock, 58 + 7 / 60);
assert.equal(winbeastOnlyEvidence.settlementEligible, false);
assert.deepEqual(winbeastOnlyEvidence.events, []);

const duplicateFeedEvents = [
  { id: 7001, time: '00:42:37', matchMemberId: 7094324, periodId: 1, matchEventTypeId: 1 },
  { id: 7002, time: '00:42:37', matchMemberId: 7094324, periodId: 1, matchEventTypeId: 1 },
  { id: 7003, time: '00:42:38', matchMemberId: 7094324, periodId: 1, matchEventTypeId: 1 }
];
const dedupedFeedTimeline = summarizeFeedConstructTimeline(duplicateFeedEvents, {
  verified: true,
  byMatchMemberId: {
    '7094324': { side: 'home', name: 'Elche Ilicitano' }
  }
});
assert.equal(dedupedFeedTimeline.events.length, 2,
  'same-team same-type events at the exact same second are collapsed even when provider IDs differ');
assert.deepEqual(dedupedFeedTimeline.counts.goals, { home: 2, away: 0 });
const rotateFirst=rotatingBatch(Array.from({length:21},(_,i)=>({match_id:i+1})),0,8);
const rotateSecond=rotatingBatch(Array.from({length:21},(_,i)=>({match_id:i+1})),rotateFirst.nextCursor,8);
assert.deepEqual(rotateFirst.items.map(row=>row.match_id),[1,2,3,4,5,6,7,8]);
assert.deepEqual(rotateSecond.items.map(row=>row.match_id),[9,10,11,12,13,14,15,16]);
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

const sampleGoal = normalizeProviderEvent({
  id: 265444062,
  matchId: 3653170,
  time: '00:17:45',
  matchMemberId: 7293737,
  periodId: 1,
  matchEventTypeId: 1,
  matchEventType: { id: 1, description: 'Football Goal', name: 'Goal', abbreviation: 'G' }
}, 'FEEDCONSTRUCT', { memberMap });
assert.equal(sampleGoal.event, 'goal');
assert.equal(sampleGoal.eventTypeId, 1);
assert.equal(sampleGoal.team, 'Arema FC');
assert.equal(sampleGoal.minute, '17');
assert.equal(sampleGoal.seconds, 45);
assert.equal(sampleGoal.clock, '00:17:45');

const sampleCorner = normalizeProviderEvent({
  id: 265444063, time: '00:20:10', matchMemberId: 7293738, periodId: 1,
  matchEventTypeId: 2, matchEventType: { id: 2, name: 'Corner', description: 'Football Corner' }
}, 'FEEDCONSTRUCT', { memberMap });
assert.equal(sampleCorner.event, 'corner');
assert.equal(sampleCorner.team, 'Persijap Jepara');
const sampleYellow = normalizeProviderEvent({
  id: 265480265, time: '00:04:58', matchMemberId: 7294324, periodId: 1,
  matchEventTypeId: 3, matchEventType: { id: 3, name: 'Yellow Card', description: 'Football Yellow Card' }
}, 'FEEDCONSTRUCT', {
  memberMap: {
    verified: true,
    byMatchMemberId: {
      '7294324': { name: 'Elche Ilicitano', side: 'home' },
      '7294333': { name: 'Real Murcia B', side: 'away' }
    }
  }
});
assert.equal(sampleYellow.event, 'card');
assert.equal(sampleYellow.cardColor, 'yellow');
assert.equal(sampleYellow.minute, '4');
assert.equal(sampleYellow.seconds, 58);
assert.equal(normalizeProviderEvent({
  time: '00:21:20', matchMemberId: 7293738, periodId: 1, matchEventTypeId: 14,
  matchEventType: { id: 14, name: 'Shots On Target', description: 'Football Shots On Target' }
}, 'FEEDCONSTRUCT', { memberMap }).event, null);
assert.equal(normalizeProviderEvent({
  time: '00:22:30', matchMemberId: 7293737, periodId: 1, matchEventTypeId: 19,
  matchEventType: { id: 19, name: 'Foul', description: 'Football Foul' }
}, 'FEEDCONSTRUCT', { memberMap }).event, null);

const idBasedStats = feedConstructMatchStatistics([
  { matchMemberId: 7293737, matchEventTypeId: 14, value: 4 },
  { matchMemberId: 7293737, matchEventTypeId: 19, value: 7 },
  { matchMemberId: 7293738, matchEventTypeId: 2, value: 3 },
  { matchMemberId: 7293738, matchEventTypeId: 1, value: 2 },
  { matchMemberId: 7293738, matchEventTypeId: 3, value: 1 },
  { matchMemberId: 7293737, matchEventTypeId: 4, value: 1 }
], memberMap);
assert.deepEqual(idBasedStats, {
  home: { corners: 3, goals: 2, yellowCards: 1 },
  away: { shotsOnTarget: 4, fouls: 7, redCards: 1 }
});

const nestedStats = feedConstructMatchStatistics({
  currentMatch: {
    matchEvents: [
      { matchMemberId: 7293738, matchEventTypeId: 2, value: 5 },
      { matchMemberId: 7293737, matchEventTypeId: 14, value: 6 }
    ]
  }
}, memberMap);
assert.deepEqual(nestedStats, {
  home: { corners: 5 },
  away: { shotsOnTarget: 6 }
});


const requestedUrls = [];
const fetchPayloads = [
  feedConstructMatch,
  [ { ...sampleGoal.raw, id: 265444062 } ],
  { currentMatch: { matchEvents: [ { matchMemberId: 7293738, matchEventTypeId: 14, value: 4 } ] } }
];
const fetchedEvidence = await fetchFeedConstructEvidence(3653170, {
  request: async url => {
    requestedUrls.push(String(url));
    const index = requestedUrls.length - 1;
    return { ok: true, status: 200, json: async () => fetchPayloads[index] };
  }
});
assert.equal(Array.isArray(fetchedEvidence.events), true);
assert.equal(fetchedEvidence.events.length, 1);

const reconciledSampleEvent = buildDualSourceEvidence({
  mappingVerified: true,
  winbeast: {
    ...winbeastMatch,
    statistics: { total_score: { home: 2, away: 1 } },
    events: [{ type: 'goal', minute: '17', team: 'Arema FC' }]
  },
  feedConstruct: {
    match: feedConstructMatch,
    events: fetchedEvidence.events,
    stats: fetchedEvidence.stats
  }
});
assert.equal(reconciledSampleEvent.status, 'FINAL_STATUS_UNCONFIRMED');
assert.equal(reconciledSampleEvent.matchStatus, 'UNKNOWN');
assert.equal(reconciledSampleEvent.settlementEligible, false);
assert.equal(reconciledSampleEvent.timeline.canonicalTimeline[0].minute, 17);
assert.equal(reconciledSampleEvent.timeline.canonicalTimeline[0].seconds, 45);
assert.equal(reconciledSampleEvent.timeline.canonicalTimeline[0].secondsSource, 'FEEDCONSTRUCT');

assert.equal(requestedUrls.some(url => url.endsWith('/matches/3653170/events?languageId=1')), true);

await assert.rejects(
  () => fetchFeedConstructEvidence(3653170, {
    request: async url => String(url).includes('/events?')
      ? { ok: false, status: 400, text: async () => '{"error":"bad request"}' }
      : { ok: true, status: 200, json: async () => ({}) }
  }),
  error => {
    assert.equal(error.message, 'SPORTING_SOURCE_HTTP_400');
    assert.equal(error.providerSource, 'FEEDCONSTRUCT_EVENTS');
    assert.equal(error.providerEndpoint, '/api/v1/matches/3653170/events');
    assert.equal(error.httpStatus, 400);
    assert.equal(error.providerMessage, '{"error":"bad request"}');
    return true;
  }
);

const normalizedFcGoal = normalizeProviderEvent(fcGoalWithoutClock, 'FEEDCONSTRUCT', { memberMap });
assert.equal(normalizedFcGoal.event, 'goal');
assert.equal(normalizedFcGoal.team, 'Persijap Jepara');
assert.equal(normalizedFcGoal.minute, null);
const feedConstructZeroClockRow=normalizeProviderEvent({
  id: 88001,time:'00:00:00',minute:0,periodId:2,
  matchMemberId:7293738,matchEventTypeId:2,
  matchEventType:{id:2,name:'Corner Kicks'}
},'FEEDCONSTRUCT',{memberMap});
assert.equal(feedConstructZeroClockRow.minute,null,
  '00:00:00 is an untimed FeedConstruct placeholder even if minute:0 is also present');
assert.equal(feedConstructZeroClockRow.seconds,null);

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
assert.equal(normalizeProviderEvent({ type: 'red_card', minute: 62, team: 'Away FC' }, 'FEEDCONSTRUCT').event, 'card');
assert.equal(normalizeProviderEvent({ type: 'red_card', minute: 62, team: 'Away FC' }, 'FEEDCONSTRUCT').cardColor, 'red');
assert.equal(normalizeProviderEvent({
  time: '00:21:00', matchMemberId: 7294333, periodId: 1, matchEventTypeId: 5,
  matchEventType: { id: 5, name: 'Penalty', description: 'Football Penalty' }
}, 'FEEDCONSTRUCT', { memberMap }).event, null);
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
assert.equal(rawPairEvidence.events[0].minute, null,
  'An unclocked FeedConstruct event stays unclocked; never convert null to minute zero');
assert.equal(rawPairEvidence.dashboard.stats,null,
  'An unclocked/incomplete FeedConstruct row cannot fabricate dashboard counter values');


assert.equal(buildDualSourceEvidence({ mappingVerified: false, winbeast: {}, feedConstruct: {} }).settlementEligible, false);

// Real Elche Ilicitano - Real Murcia B provider identity and live-state fixture.
const elcheWinbeast = {
  id: 50388054,
  urn_id: 'bc:match:31651316',
  status: 1,
  stage: 'Half 1',
  start_time: '2026-12-05T10:00:00Z',
  end_date: '0001-01-01T00:00:00Z',
  competitors: {
    home: { urn_id: 'bc:competitor:14723', name: 'Elche Ilicitano' },
    away: { urn_id: 'bc:competitor:35316', name: 'Real Murcia B' }
  },
  statistics: { clock: { match_time: '29:49' }, total_score: { home: 1, away: 1 } }
};
const elcheFeedConstruct = {
  id: 3553453,
  externalId: 31651316,
  state: 2,
  status: 1,
  betInfo: { matchId: 31651316, isLive: true },
  competition: { matchMemberReversed: false },
  matchMembers: [
    { id: 7094324, side: 1, team: { id: 328926, externalId: 14723, name: 'Elche Ilicitano' } },
    { id: 7094333, side: 2, team: { id: 404379, externalId: 35316, name: 'Real Murcia B' } }
  ],
  matchResults: [
    { value: '1', matchMemberId: 7094324, description: 'Football_First_Half_Result' },
    { value: '1', matchMemberId: 7094333, description: 'Football_First_Half_Result' },
    { value: '1', matchMemberId: 7094324, description: 'Football_Full_Time_Result' },
    { value: '1', matchMemberId: 7094333, description: 'Football_Full_Time_Result' }
  ]
};
const elcheMemberMap = resolveFeedConstructMemberMap({
  winbeastMatch: elcheWinbeast, feedConstructMatch: elcheFeedConstruct
});
assert.equal(elcheMemberMap.verified, true);
assert.equal(elcheMemberMap.home.matchMemberId, '7094324');
assert.equal(elcheMemberMap.away.matchMemberId, '7094333');
assert.equal(winbeastMatchIsLive(elcheWinbeast), true);
assert.equal(feedConstructMatchIsLive(elcheFeedConstruct), true);
assert.equal(winbeastMatchIsFinished(elcheWinbeast), false);
assert.equal(feedConstructMatchIsFinished(elcheFeedConstruct), false);
const breakWinbeast={...elcheWinbeast,stage:'Break Time'};
const breakFeedConstruct={...elcheFeedConstruct,stage:'Half Time',betInfo:{isLive:false}};
assert.equal(winbeastMatchIsLive(breakWinbeast),true);
assert.equal(feedConstructMatchIsLive(breakFeedConstruct),true);

const elcheEvents = [
  { id: 265479424, time: '00:03:44', matchMemberId: 7094333, periodId: 1, matchEventTypeId: 1, matchEventType: { id: 1, name: 'Goal' } },
  { id: 265480265, time: '00:04:58', matchMemberId: 7094324, periodId: 1, matchEventTypeId: 3, matchEventType: { id: 3, name: 'Yellow Card' } },
  { id: 265481247, time: '00:06:27', matchMemberId: 7094324, periodId: 1, matchEventTypeId: 1, matchEventType: { id: 1, name: 'Goal' } },
  { id: 265481946, time: '00:07:33', matchMemberId: 7094333, periodId: 1, matchEventTypeId: 2, matchEventType: { id: 2, name: 'Corner Kicks' } },
  { id: 265484586, time: '00:11:24', matchMemberId: 7094324, periodId: 1, matchEventTypeId: 2, matchEventType: { id: 2, name: 'Corner Kicks' } },
  { id: 265489054, time: '00:17:38', matchMemberId: 7094324, periodId: 1, matchEventTypeId: 3, matchEventType: { id: 3, name: 'Yellow Card' } },
  { id: 265490572, time: '00:20:03', matchMemberId: 7094333, periodId: 1, matchEventTypeId: 3, matchEventType: { id: 3, name: 'Yellow Card' } },
  { id: 265480261, time: '00:04:54', matchMemberId: 7094333, periodId: 1, matchEventTypeId: 14, matchEventType: { id: 14, name: 'Shots On Target' } },
  { id: 265479500, time: '00:02:40', matchMemberId: 7094333, periodId: 1, matchEventTypeId: 5, matchEventType: { id: 5, name: 'Penalty' } }
];
const elcheTimeline = summarizeFeedConstructTimeline(elcheEvents, elcheMemberMap);
assert.deepEqual(elcheTimeline.counts, {
  goals: { home: 1, away: 1 },
  corners: { home: 1, away: 1 },
  cards: { home: 2, away: 1 },
  yellowCards: { home: 2, away: 1 },
  redCards: { home: 0, away: 0 }
});
assert.deepEqual(elcheTimeline.events.filter(event => event.event === 'goal').map(event => event.clock), [
  '00:03:44', '00:06:27'
]);
const elcheLiveEvidence = buildDualSourceEvidence({
  mappingVerified: true,
  winbeast: elcheWinbeast,
  feedConstruct: { match: elcheFeedConstruct, events: elcheEvents }
});
assert.equal(elcheLiveEvidence.status, 'LIVE_MATCH');
assert.equal(elcheLiveEvidence.settlementEligible, false);
assert.equal(elcheLiveEvidence.events.length, 7); // FeedConstruct remains the live timeline even without a Winbeast event array.
assert.equal(elcheLiveEvidence.timelineSource, 'FEEDCONSTRUCT');
// A bad/unavailable FeedConstruct team mapping must block event evidence,
 // never the independently verified Winbeast dashboard.
const unverifiedFeedConstructEvidence=buildDualSourceEvidence({
  mappingVerified:true,
  winbeast:{
    ...elcheWinbeast,
    statistics:{
      clock:{match_time:'29:49'},
      total_score:{home:1,away:1},
      home:{corners:4},
      away:{corners:2}
    }
  },
  feedConstruct:{match:elcheFeedConstruct,events:elcheEvents},
  feedConstructMemberMap:{verified:false,byMatchMemberId:{}}
});
assert.equal(unverifiedFeedConstructEvidence.matchStatus,'LIVE');
assert.equal(unverifiedFeedConstructEvidence.winbeastScoreVerified,true);
assert.equal(unverifiedFeedConstructEvidence.scoreVerified,false);
assert.equal(unverifiedFeedConstructEvidence.dashboard.score.home,1);
assert.deepEqual(unverifiedFeedConstructEvidence.dashboard.stats,{
  home:{corners:4},away:{corners:2}
});
assert.deepEqual(unverifiedFeedConstructEvidence.events,[]);
assert.equal(unverifiedFeedConstructEvidence.settlementEligible,false);
assert.equal(elcheLiveEvidence.scoreVerificationSource, 'WINBEAST+FEEDCONSTRUCT');
assert.deepEqual(elcheLiveEvidence.counts, {
  goals: { home: 1, away: 1 },
  corner: { home: 1, away: 1 },
  card: { home: 2, away: 1 },
  yellow: { home: 2, away: 1 },
  red: { home: 0, away: 0 }
});
assert.equal(elcheLiveEvidence.dashboard.stats,null,
 'FeedConstruct chronology must never be converted into Winbeast dashboard statistics');
assert.equal(elcheLiveEvidence.dashboard.statsSource,null);

// A final decision requires explicit FT from BOTH providers and matching, clocked timelines.
const finishedWinbeast = {
  ...winbeastMatch,
  stage: 'Finished',
  end_date: '2026-12-05T11:35:00Z',
  statistics: { total_score: { home: 0, away: 1 } },
  events: [{ id: 'wb-goal-1', type: 'goal', minute: 17, seconds: 45, team: 'Arema FC', phase: 'first-half' }]
};
const finishedFeedConstructMatch = {
  ...feedConstructMatch,
  statusName: 'Finished',
  actualEndDate: '2026-12-05T11:35:00Z',
  betInfo: { isLive: false },
  matchResults: [
    { value: '0', matchMemberId: 7293738, description: 'Football_Full_Time_Result' },
    { value: '1', matchMemberId: 7293737, description: 'Football_Full_Time_Result' }
  ]
};
const finishedEvidence = buildDualSourceEvidence({
  mappingVerified: true,
  winbeast: finishedWinbeast,
  feedConstruct: {
    match: finishedFeedConstructMatch,
    events: [{
      id: 265444062, time: '00:17:45', matchMemberId: 7293737, periodId: 1,
      matchEventTypeId: 1, matchEventType: { id: 1, name: 'Goal' }
    }]
  }
});
assert.equal(finishedEvidence.status, 'MATCH');
assert.equal(finishedEvidence.matchStatus, 'FINISHED');
assert.equal(finishedEvidence.settlementEligible, true);
assert.equal(finishedEvidence.events[0].team, 'away');
assert.equal(finishedEvidence.events[0].seconds, 45);
assert.equal(finishedEvidence.events[0].id, '265444062');

const finishedFeedOnlyEvidence = buildDualSourceEvidence({
  mappingVerified: true,
  winbeast: {
    ...elcheWinbeast,
    stage: 'Finished',
    end_date: '2026-12-05T11:35:00Z',
    statistics: { total_score: { home: 1, away: 1 } }
  },
  feedConstruct: {
    match: {
      ...elcheFeedConstruct,
      betInfo: { isLive: false },
      statusName: 'Finished',
      actualEndDate: '2026-12-05T11:35:00Z'
    },
    events: elcheEvents.filter(event => [1,2,3].includes(event.matchEventTypeId)),
    stats: [
      { matchMemberId: 7094324, matchEventTypeId: 14, value: 3 },
      { matchMemberId: 7094333, matchEventTypeId: 19, value: 8 }
    ]
  }
});
assert.equal(finishedFeedOnlyEvidence.statistics.home.shotsOnTarget, 3);
assert.equal(finishedFeedOnlyEvidence.statistics.away.fouls, 8);
assert.equal(finishedFeedOnlyEvidence.status, 'MATCH');
assert.equal(finishedFeedOnlyEvidence.settlementEligible, true);
assert.equal(finishedFeedOnlyEvidence.timelineSource, 'FEEDCONSTRUCT');
assert.equal(finishedFeedOnlyEvidence.scoreVerificationSource, 'WINBEAST+FEEDCONSTRUCT');
assert.equal(finishedFeedOnlyEvidence.reconciliation.status, 'MATCH');
assert.equal(finishedFeedOnlyEvidence.reconciliation.mode, 'FEEDCONSTRUCT_TIMELINE_WINBEAST_SCORE');

// An explicitly returned empty FeedConstruct list is a valid complete
// chronology for a 0-0 match with no corners/cards. Missing event data is not.
const emptyFinishedEvidence=buildDualSourceEvidence({
  mappingVerified:true,
  winbeast:{
    ...elcheWinbeast,stage:'Finished',status:'FINISHED',
    end_date:'2026-12-05T11:35:00Z',
    statistics:{total_score:{home:0,away:0}}
  },
  feedConstruct:{
    match:{
      ...elcheFeedConstruct,statusName:'Finished',
      actualEndDate:'2026-12-05T11:35:00Z',betInfo:{isLive:false},
      matchResults:[
        {value:'0',matchMemberId:7094324,description:'Football_Full_Time_Result'},
        {value:'0',matchMemberId:7094333,description:'Football_Full_Time_Result'}
      ]
    },
    events:[]
  }
});
assert.equal(emptyFinishedEvidence.status,'MATCH');
assert.equal(emptyFinishedEvidence.settlementEligible,true);
assert.equal(emptyFinishedEvidence.timelineComplete,true);
assert.deepEqual(emptyFinishedEvidence.events,[]);
assert.equal(emptyFinishedEvidence.dashboard.stats,null,
 'An empty but valid timeline must not fabricate dashboard statistic fields when Winbeast supplied none');
assert.equal(isVerifiedWinbeastFeedConstructEvidence(emptyFinishedEvidence),true,
 'A verified empty final timeline is not the same as an unavailable timeline');

// The primary dashboard poller must still discover live fixtures when
// supplementary providers are disabled and there are no pending tickets.
let boardDiscoveryCalls=0;
const dashboardOnlyService=createStatsService({
  runQuery:async()=>({rows:[]}),
  env:{STATS_PROVIDERS_ENABLED:'false'},
  getLiveMatchRows:async()=>{boardDiscoveryCalls++;return [];}
});
await dashboardOnlyService.tick();
assert.equal(boardDiscoveryCalls,1,
 'Winbeast + FeedConstruct live dashboard discovery is not ticket-scoped and is not disabled with supplemental stats');
assert.equal(dashboardOnlyService.health().sportingEvidenceEnabled,true);

// Full poll regression: the fixture is found directly in Winbeast even
// when no FeedConstruct mapping exists. Dashboard publication is Winbeast-only.
const winbeastBoardFixture={
 id:50388054,
 urn_id:'bc:match:31651316',
 status:1,
 stage:'1',
 start_time:'2026-12-05T10:00:00Z',
 competitors:{
  home:{name:'Home FC',urn_id:'bc:team:1001'},
  away:{name:'Away FC',urn_id:'bc:team:1002'}
 },
 statistics:{
  clock:{match_time:'29:49',period:'Half 1'},
  total_score:{home:1,away:0},
  home:{corners:4,yellowCards:1,redCards:0},
  away:{corners:2,yellowCards:2,redCards:0}
 }
};
const publicBoardRequests=[];
const publishedWinbeastFrames=[];
const storedStatsCache=new Map();
let releaseFeedConstructRequest;
let markFeedConstructRequestStarted;
let markDashboardPublished;
const feedConstructRequestGate=new Promise(resolve=>{releaseFeedConstructRequest=resolve;});
const feedConstructRequestStarted=new Promise(resolve=>{markFeedConstructRequestStarted=resolve;});
const dashboardPublishedSignal=new Promise(resolve=>{markDashboardPublished=resolve;});
const serviceOnlyWinbeast=createStatsService({
 runQuery:async(sql,params=[])=>{
  if(/^select payload from app_stats_cache/.test(sql))
   return {rows:storedStatsCache.has(params[0])?[{payload:storedStatsCache.get(params[0])}]:[]};
  if(/^insert into app_stats_cache/.test(sql)){
   storedStatsCache.set(params[0],JSON.parse(params[1]));
   return {rows:[]};
  }
  if(/select mapping,verified,verified_at,winbeast_match_id,feedconstruct_match_id from app_sporting_provider_mapping/.test(sql))
   return {rows:[]};
  return {rows:[]};
 },
 env:{STATS_PROVIDERS_ENABLED:'false'},
 request:async(url)=>{
  publicBoardRequests.push(String(url));
  if(String(url).startsWith('https://sports.winbeast.com/api/v2/matches?'))
   return new Response(JSON.stringify({matches:[winbeastBoardFixture]}),{
    status:200,headers:{'content-type':'application/json'}
   });
  markFeedConstructRequestStarted(String(url));
  await feedConstructRequestGate;
  throw new Error('Simulated FeedConstruct outage after Winbeast dashboard publish');
 },
 getLiveMatchRows:async()=>[{
  match_id:990001,home:'Home FC',away:'Away FC',
  service:'LIVE',start_at:'2026-12-05T10:00:00Z'
 }]
});
serviceOnlyWinbeast.setSportingEvidencePublisher(async(row,evidence)=>{
 publishedWinbeastFrames.push({row,evidence});
 markDashboardPublished();
});
const dashboardTick=serviceOnlyWinbeast.tick();
await feedConstructRequestStarted;
await dashboardPublishedSignal;
assert.equal(publishedWinbeastFrames.length,1,
 'Winbeast score, clock and statistics publish before a slow FeedConstruct timeline request finishes');
releaseFeedConstructRequest();
await dashboardTick;
assert.equal(publicBoardRequests.filter(url=>url.startsWith('https://sports.winbeast.com/api/v2/matches?')).length,1,
 'Winbeast is requested even with no ticket and no FeedConstruct mapping');
assert.equal(publishedWinbeastFrames.length,1,'a Winbeast dashboard snapshot is published independently of FeedConstruct');
assert.equal(publishedWinbeastFrames[0].evidence.dashboard.source,'WINBEAST');
assert.equal(publishedWinbeastFrames[0].evidence.dashboard.matchStatus,'LIVE');
assert.deepEqual(publishedWinbeastFrames[0].evidence.dashboard.score,{home:1,away:0});
assert.deepEqual(publishedWinbeastFrames[0].evidence.dashboard.stats,{
 home:{corners:4,yellow:1,red:0},away:{corners:2,yellow:2,red:0}
});
assert.equal(publishedWinbeastFrames[0].evidence.feedConstructAvailable,false);
assert.equal(publishedWinbeastFrames[0].evidence.providerMatchIds.feedConstruct,null);
assert.equal(publishedWinbeastFrames[0].evidence.providerMatchIds.winbeast,'50388054');
assert.equal(publishedWinbeastFrames[0].evidence.mappingConfigured,false);
assert.equal(publishedWinbeastFrames[0].evidence.mappingVerified,false);
assert.deepEqual(publishedWinbeastFrames[0].evidence.events,[],
 'FeedConstruct is unavailable, so no FeedConstruct timeline events are fabricated');

// Winbeast-only dashboard snapshots remain available when the
// FeedConstruct mapping does not exist. No FeedConstruct values are required.
const winbeastOnlyNoMapping=buildDualSourceEvidence({
 mappingVerified:true,
 winbeast:{
  ...elcheWinbeast,
  statistics:{clock:{match_time:'29:49'},total_score:{home:1,away:1},
   home:{corners:3,yellowCards:1},away:{corners:2,yellowCards:2}}
 },
 feedConstruct:null
});
assert.equal(winbeastOnlyNoMapping.dashboard.matchStatus,'LIVE');
assert.equal(winbeastOnlyNoMapping.dashboard.score.home,1);
assert.deepEqual(winbeastOnlyNoMapping.dashboard.stats,{
 home:{corners:3,yellow:1},away:{corners:2,yellow:2}
});
assert.equal(winbeastOnlyNoMapping.mappingVerified,false);
assert.equal(winbeastOnlyNoMapping.settlementEligible,false);

console.log('Winbeast + FeedConstruct evidence adapter tests passed');
