import assert from 'node:assert/strict';
import * as store from '../server/match-store.mjs';
import { resolveDisplayClock } from '../server/live-clock-source.mjs';

const now = Date.parse('2026-12-05T17:50:00.000Z');
const oldAnchor = '2026-12-05T17:30:00.000Z';
const providerClockMs = 50 * 60_000 + 17_000;

const winbeastRow = {
  match_time_ms: providerClockMs,
  match_time_has_seconds: true,
  clock_at: oldAnchor,
  feed_status_source: 'winbeast-feedconstruct'
};
const winbeastClock = resolveDisplayClock(winbeastRow, now, 70);
assert.equal(winbeastClock.minute, 50,
  'Winbeast minute must remain the exact provider minute even when its anchor is old');
assert.equal(winbeastClock.second, 17,
  'Winbeast seconds must not be advanced by local elapsed time');
assert.equal(winbeastClock.minuteSource, 'winbeast');

const localFeedClock = resolveDisplayClock({
  match_time_ms: providerClockMs,
  match_time_has_seconds: true,
  clock_at: oldAnchor,
  feed_status_source: 'zizobet'
}, now, 70);
assert.equal(localFeedClock.minute, 70,
  'non-Winbeast feeds retain their existing elapsed-time compensation');

const missingWinbeastClock = resolveDisplayClock({
  match_time_ms: null,
  match_time_has_seconds: null,
  clock_at: null,
  feed_status_source: 'winbeast-feedconstruct'
}, now, 70);
assert.equal(missingWinbeastClock.minute, null,
  'a missing Winbeast clock must never fall back to kickoff-derived local time');
assert.equal(missingWinbeastClock.minuteSource, 'winbeast-missing');

store.clear();
store.upsert([{
  match_id: 881001, sport_id: 18, sport_tag: 'football', category_id: 1,
  category_slug: 'test', category_name: 'Test', tournament_id: 1,
  tournament_slug: 'test', tournament_name: 'Test', competition_rank: 1,
  home: 'Home FC', away: 'Away FC', service: 'LIVE',
  start_at: new Date('2026-12-05T16:30:00.000Z'), is_hot: false,
  is_real: true, live_minute: 70, phase: '2H', status: 'live', raw: {}
}]);

store.applyInfo({
  matchId: 881001,
  source: 'WINBEAST_FEEDCONSTRUCT',
  homeScore: 0, awayScore: 0,
  matchTimeMs: providerClockMs,
  matchTimeHasSeconds: true,
  providerClockAt: oldAnchor,
  feedStatus: 'LIVE',
  period: '2nd Half'
});
const acceptedWinbeast = store.getById(881001);
assert.equal(acceptedWinbeast.match_time_ms, providerClockMs);
assert.equal(acceptedWinbeast.feed_status_source, 'winbeast-feedconstruct');

// A later bookmaker frame with a locally advanced 67-minute clock must not
// overwrite the already verified Winbeast 50:17 clock or its phase/status.
store.applyInfo({
  matchId: 881001,
  matchTimeMs: 67 * 60_000 + 5_000,
  matchTimeHasSeconds: true,
  feedStatus: '2nd Half',
  period: '2nd Half'
});
const afterBookmakerFrame = store.getById(881001);
assert.equal(afterBookmakerFrame.match_time_ms, providerClockMs);
assert.equal(afterBookmakerFrame.clock_at.toISOString(), oldAnchor);
assert.equal(afterBookmakerFrame.feed_status, 'LIVE');
assert.equal(afterBookmakerFrame.feed_status_source, 'winbeast-feedconstruct');

// When Winbeast first takes ownership but has not supplied a clock, discard
// the previous local estimate instead of accidentally labelling it as theirs.
store.upsert([{
  match_id: 881002, sport_id: 18, sport_tag: 'football', category_id: 1,
  category_slug: 'test', category_name: 'Test', tournament_id: 1,
  tournament_slug: 'test', tournament_name: 'Test', competition_rank: 1,
  home: 'Alpha FC', away: 'Beta FC', service: 'LIVE',
  start_at: new Date('2026-12-05T16:30:00.000Z'), is_hot: false,
  is_real: true, live_minute: 68, phase: '2H', status: 'live', raw: {}
}]);
store.applyInfo({
  matchId: 881002,
  matchTimeMs: 68 * 60_000,
  matchTimeHasSeconds: false,
  feedStatus: '2nd Half'
});
assert.equal(store.getById(881002).match_time_ms, 68 * 60_000);
store.applyInfo({
  matchId: 881002,
  source: 'WINBEAST_FEEDCONSTRUCT',
  feedStatus: 'LIVE',
  period: '2nd Half'
});
assert.equal(store.getById(881002).match_time_ms, null);
assert.equal(store.getById(881002).clock_at, null);
assert.equal(resolveDisplayClock(store.getById(881002), now, 68).minute, null);

console.log('Winbeast clock authority tests passed');
