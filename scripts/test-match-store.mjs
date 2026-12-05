/**
 * Offline test for the in-memory match store (server/match-store.mjs).
 *
 * Checks the contract the board relies on: poll upserts that must NOT clobber score/clock
 * data written by match-info frames, the filters/order of getMatches, league and count
 * aggregation, subscription ids, expiry, and feed-freshness tracking.
 *
 * Run: node scripts/test-match-store.mjs
 */
import * as store from '../server/match-store.mjs';
import * as clockStore from '../server/match-store.mjs?clock-regression';
import * as timelineStore from '../server/match-store.mjs?timeline-regression';

let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '   ' + detail : ''}`);
  if (!ok) failures++;
};

const minutesAgo = (n) => new Date(Date.now() - n * 60000);

const mkRow = (over = {}) => ({
  match_id: 1,
  sport_id: 18,
  sport_tag: 'football',
  category_id: 10,
  category_slug: 'premier-league',
  category_name: 'Premier League',
  tournament_id: 100,
  tournament_slug: 'epl',
  tournament_name: 'Premier League',
  competition_rank: 50,
  home: 'Home FC',
  away: 'Away FC',
  service: 'LIVE',
  start_at: minutesAgo(30),
  is_hot: false,
  is_real: true,
  live_minute: 30,
  phase: '2H',
  status: 'live',
  raw: { homeTeam: { id: 111 }, awayTeam: { id: 222 } },
  ...over,
});

store.clear();

// --- poll upsert -----------------------------------------------------------------
store.upsert([
  mkRow({ match_id: 1 }),
  mkRow({ match_id: 2, service: 'PREMATCH', status: 'scheduled', start_at: minutesAgo(-120), home: 'Alpha', away: 'Beta' }),
  mkRow({ match_id: 3, home: 'Gamma', away: 'Delta', status: 'ended', start_at: minutesAgo(200) }),
]);
check('three matches stored', store.stats().matches === 3, JSON.stringify(store.stats()));

// match-info writes score/clock, then the next poll must not wipe them
store.applyInfo({ matchId: 1, homeScore: 2, awayScore: 1, matchTimeMs: 2820000, matchTimeHasSeconds: true, feedStatus: '2nd Half', stats: { 111: { corners: 3 } } });
store.upsert([mkRow({ match_id: 1 })]); // fresh poll cycle, regenerated metadata only
const afterPoll = store.getById(1);
check('poll upsert keeps the score', afterPoll.home_score === 2 && afterPoll.away_score === 1, `${afterPoll.home_score}-${afterPoll.away_score}`);
check('poll upsert keeps the clock + anchor', afterPoll.match_time_ms === 2820000 && afterPoll.clock_at instanceof Date);
check('poll upsert keeps exact clock-seconds precision', afterPoll.match_time_has_seconds === true);
// Run clock-specific regressions in an isolated module instance so these
// clock mutations cannot alter the later stats-only baseline assertions.
clockStore.clear();
clockStore.upsert([mkRow({match_id:505})]);
clockStore.applyInfo({matchId:505,matchTimeMs:2820000,matchTimeHasSeconds:true,feedStatus:'2nd Half'});
const lastExactClockAt=clockStore.getById(505).clock_at;
clockStore.applyInfo({matchId:505,matchTimeMs:2880000,matchTimeHasSeconds:false});
const nextMinuteFrame=clockStore.getById(505);
check('a minute-only snapshot advances when the provider minute changes',nextMinuteFrame.match_time_ms===2880000&&nextMinuteFrame.clock_at!==lastExactClockAt);
check('seconds are marked unavailable after advancing without precise seconds',nextMinuteFrame.match_time_has_seconds===false);
clockStore.applyInfo({matchId:505,matchTimeMs:2885000,matchTimeHasSeconds:true,feedStatus:'2nd Half'});
const exactSameMinute=clockStore.getById(505);
const exactSameMinuteAt=exactSameMinute.clock_at;
clockStore.applyInfo({matchId:505,matchTimeMs:2880000,matchTimeHasSeconds:false,feedStatus:'2nd Half'});
const retainedSameMinute=clockStore.getById(505);
check('minute-only partial frames preserve exact seconds only within the same minute',retainedSameMinute.match_time_ms===2885000&&retainedSameMinute.clock_at===exactSameMinuteAt&&retainedSameMinute.match_time_has_seconds===true);
clockStore.applyInfo({matchId:505,matchTimeMs:2700000,matchTimeHasSeconds:false,feedStatus:'Half-time'});
const halfTimeFrame=clockStore.getById(505);
check('half-time phase changes reset a stale precise clock',halfTimeFrame.match_time_ms===2700000&&halfTimeFrame.match_time_has_seconds===false);
check('poll upsert keeps stats', afterPoll.stats?.[111]?.corners === 3);
check('poll upsert keeps score_at', afterPoll.score_at instanceof Date);

const wbfcEvents=[{id:'wbfc-corner-1',type:'corner',team:'home',minute:88,injury:2,
 seconds:5405,phase:'second-half',source:'winbeast-feedconstruct'}];
timelineStore.clear();
timelineStore.upsert([mkRow({match_id:507,service:'PREMATCH',status:'scheduled'})]);
timelineStore.applyInfo({matchId:507,source:'WINBEAST_FEEDCONSTRUCT',events:wbfcEvents});
check('verified WBFC event chronology is stored for match-detail serialization',
 timelineStore.getById(507).raw.eventTimeline?.[0]?.id==='wbfc-corner-1'&&
 timelineStore.getById(507).raw.eventTimeline?.[0]?.source==='winbeast-feedconstruct');
timelineStore.upsert([mkRow({match_id:507,service:'PREMATCH',status:'scheduled',raw:{provider:'zizobet'}})]);
check('bookmaker refresh cannot erase verified WBFC event chronology',
 timelineStore.getById(507).raw.eventTimeline?.[0]?.id==='wbfc-corner-1'&&
 timelineStore.getById(507).raw.eventTimelineSource==='winbeast-feedconstruct');

// A confirmed sporting-provider LIVE/FT state overrides a stale bookmaker
// PREMATCH listing and survives subsequent fixture/odds refreshes.
clockStore.clear();
clockStore.upsert([mkRow({match_id:506,service:'PREMATCH',status:'scheduled'})]);
clockStore.applyInfo({matchId:506,homeScore:1,awayScore:0,matchTimeMs:600000,
 matchTimeHasSeconds:true,feedStatus:'LIVE',period:'Half Time',source:'WINBEAST_FEEDCONSTRUCT'});
check('Winbeast + FeedConstruct promotes a stale PREMATCH row to LIVE',
 clockStore.getById(506).service==='LIVE'&&clockStore.getById(506).status==='live');
check('Winbeast halftime label is stored as the sporting phase',clockStore.getById(506).phase==='Half Time');
clockStore.upsert([mkRow({match_id:506,service:'PREMATCH',status:'scheduled'})]);
check('bookmaker PREMATCH refresh cannot downgrade verified sporting LIVE status',
 clockStore.getById(506).service==='LIVE'&&clockStore.getById(506).status==='live');
check('bookmaker refresh cannot overwrite Winbeast phase',clockStore.getById(506).phase==='Half Time');
clockStore.applyInfo({matchId:506,feedStatus:'FT',source:'WINBEAST_FEEDCONSTRUCT'});
clockStore.upsert([mkRow({match_id:506,service:'PREMATCH',status:'scheduled'})]);
check('verified sporting FT cannot be reopened by a bookmaker PREMATCH refresh',
 clockStore.getById(506).service==='LIVE'&&clockStore.getById(506).status==='ended');


// --- applyInfo semantics ---------------------------------------------------------
store.applyInfo({ matchId: 1, stats: { 111: { corners: 4 } } }); // stats-only frame: no clock/score
const statsOnly = store.getById(1);
check('stats-only frame leaves the score alone', statsOnly.home_score === 2 && statsOnly.away_score === 1);
check('stats-only frame does not move the clock anchor', statsOnly.match_time_ms === 2820000);
check('stats-only frame merges stats', statsOnly.stats[111].corners === 4, JSON.stringify(statsOnly.stats[111]));
check('unknown match id is ignored', store.applyInfo({ matchId: 999, homeScore: 1, awayScore: 1 }) === null);
check('frames without a matchId are ignored', store.applyInfo({ homeScore: 1 }) === null);

// --- reads -----------------------------------------------------------------------
check('service filter', store.getMatches({ service: 'live' }).length === 1 && store.getMatches({ service: 'live' }).every((m) => m.service === 'LIVE'));
check('prematch filter', store.getMatches({ service: 'PREMATCH' }).length === 1);
check('ended matches are hidden by default', !store.getMatches({}).some((m) => m.status === 'ended'));
check('includeEnded shows them', store.getMatches({ includeEnded: true }).length === 3);
check(
  'search matches home/away/league',
  store.getMatches({ includeEnded: true, q: 'gamma' }).length === 1 &&
    store.getMatches({ includeEnded: true, q: 'zzz' }).length === 0,
);
check('league filter', store.getMatches({ league: 'premier-league' }).length === 2);
check('live sorts before prematch', store.getMatches({})[0].service === 'LIVE');
store.upsert([mkRow({ match_id: 4, tournament_name: 'League Two', competition_rank: null })]);
check('unlisted real football competitions enter match results', store.getMatches({ includeEnded: true }).some(match => match.match_id === 4));
check('unlisted real football competitions enter league counts', store.getLeagues().length === 1 && store.getLeagues()[0].slug === 'premier-league');
check('unlisted real football competitions enter feed subscriptions', store.getSubscriptionIds({ liveLimit: 20 }).live.includes(4));
check(
  'limit/offset',
  store.getMatches({ limit: 1 }).length === 1 &&
    store.getMatches({ limit: 1, offset: 1 }).length === 1 &&
    store.getMatches({ offset: 5 }).length === 0,
);
check('getById', store.getById(2)?.home === 'Alpha' && store.getById(9999) === null);
check('knownIds', [...store.knownIds([1, 999, 3])].join() === '1,3');
const syntheticId=99001;
store.upsert([mkRow({match_id:syntheticId,tournament_name:'Virtual Football League'})]);
check('virtual fixtures are rejected at memory-store ingress',store.getById(syntheticId)===null&&
 !store.getMatches({includeEnded:true}).some(row=>row.match_id===syntheticId));
store.upsert([mkRow({match_id:99002})]);
store.upsert([mkRow({match_id:99002,tournament_name:'ePremier League'})]);
check('a synthetic reappearance removes a previously cached real fixture identity',store.getById(99002)===null);


const leagues = store.getLeagues();
check('leagues aggregate by slug', leagues.length === 1 && leagues[0].live === 3 && leagues[0].prematch === 1, JSON.stringify(leagues[0]));

const counts = store.getCounts();
check('counts: live/prematch/finished', counts.live === 2 && counts.prematch === 1 && counts.finished === 1, JSON.stringify(counts));

const subs = store.getSubscriptionIds({ liveLimit: 1, prematchLimit: 5 });
check('subscription ids respect limits', subs.live.length === 1 && subs.prematch.length === 1, JSON.stringify(subs));

// --- freshness -------------------------------------------------------------------
const fresh = store.getFeedFreshness(90);
check('freshness: all active LIVE feeds counted, including unlisted competitions', fresh.live === 3 && fresh.staleClock === 2 && fresh.staleScore === 2, JSON.stringify(fresh));

// --- expiry ----------------------------------------------------------------------
const expired = store.expireStale(0, Date.now() + 60 * 60 * 1000); // everything is "old" an hour from now
check('missing listings suspend unresolved matches instead of inventing FT', expired.length === 1 && store.getMatches({ includeEnded: true }).length === 3);
check('unconfirmed live match retains its phase and is suspended', store.getById(1).status === 'live' && store.getById(1).listing_stale === true);
check('reappearing match becomes active again', store.upsert([mkRow({ match_id: 1 })]) === 1 && store.getById(1).active === true);
// --- subscription tiers (what the pusher subscribes, and how often) --------------
store.clear();
store.upsert([
  mkRow({ match_id: 11, service: 'PREMATCH', status: 'scheduled', start_at: minutesAgo(-10) }), // in 10 min
  mkRow({ match_id: 12, service: 'PREMATCH', status: 'scheduled', start_at: minutesAgo(-120) }), // in 2h
  mkRow({ match_id: 13, service: 'PREMATCH', status: 'scheduled', start_at: minutesAgo(5) }), // already started
]);
const tiers = store.getSubscriptionIds({ prematchLimit: 10 });
check('prematch tiering: soon = within 30 min (started or starting)', tiers.prematchSoon.join() === '13,11', tiers.prematchSoon.join());
check('prematch tiering: later = the fixtures hours away', tiers.prematchLater.join() === '12', tiers.prematchLater.join());
check(
  'prematch still lists everything (it decides how many fixtures are visible at all)',
  tiers.prematch.join() === '13,11,12',
  tiers.prematch.join(),
);
check(
  'soonMs=0 (the kill switch) puts every fixture in the cheap tier',
  store.getSubscriptionIds({ prematchLimit: 10, soonMs: 0 }).prematchSoon.length === 0,
);
check(
  'the two tiers never overlap',
  tiers.prematchSoon.every((id) => !tiers.prematchLater.includes(id)) &&
    tiers.prematchSoon.length + tiers.prematchLater.length === tiers.prematch.length,
);



console.log(`\nstats: ${JSON.stringify(store.stats())}`);
console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
process.exit(failures ? 1 : 0);
