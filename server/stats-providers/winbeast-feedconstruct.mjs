/**
 * Ticket-scoped Winbeast + FeedConstruct chronology/evidence adapters.
 *
 * Zizobet remains the fixture/market/odds provider. These adapters are only for
 * event chronology, live/final score and statistics used by ticket evidence.
 * Provider match IDs are never guessed: callers must supply a verified mapping.
 */
const WINBEAST = 'https://sports.winbeast.com/api/v2';
const FEEDCONSTRUCT = 'https://stats-web-api.feedconstruct.com/api/v1';

const asObject = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const parseJson = async response => {
  if (!response.ok) throw new Error(`SPORTING_SOURCE_HTTP_${response.status}`);
  const body = await response.json();
  return asObject(body);
};
const fetchJson = async (url, { request = fetch, signal, headers = {} } = {}) =>
  parseJson(await request(url, { method: 'GET', signal, headers, headers: { accept: 'application/json', ...headers } }));

export function normalizeProviderEvent(raw, source) {
  const row = asObject(raw);
  const type = String(row.type ?? row.eventType ?? row.event_type ?? row.incidentType ?? '').toLowerCase();
  const minuteRaw = row.minute ?? row.time ?? row.eventMinute ?? row.matchTime ?? null;
  const minute = minuteRaw == null ? null : String(minuteRaw).trim();
  const team = row.team ?? row.teamName ?? row.participant ?? row.side ?? null;
  const event = /goal|score/.test(type) ? 'goal'
    : /corner/.test(type) ? 'corner'
    : /yellow.?red|second.?yellow|red.?card/.test(type) ? 'yellow_red'
    : /yellow.?card/.test(type) ? 'yellow'
    : null;
  return {
    source,
    providerEventId: row.id ?? row.eventId ?? row.event_id ?? null,
    event,
    team: typeof team === 'string' ? team : team?.name ?? null,
    minute,
    player: row.player?.name ?? row.playerName ?? row.player ?? null,
    raw: row
  };
}
const eventKey = event => [
  event.event,
  String(event.team ?? '').trim().toLowerCase(),
  String(event.minute ?? '').replace(/\s/g, '').toLowerCase(),
  String(event.player ?? '').trim().toLowerCase()
].join('|');
export function reconcileProviderTimelines(winbeastEvents = [], feedConstructEvents = []) {
  const a = winbeastEvents.map(row => normalizeProviderEvent(row, 'WINBEAST')).filter(row => row.event);
  const b = feedConstructEvents.map(row => normalizeProviderEvent(row, 'FEEDCONSTRUCT')).filter(row => row.event);
  const byKeyA = new Map(a.map(row => [eventKey(row), row]));
  const byKeyB = new Map(b.map(row => [eventKey(row), row]));
  const common = [...byKeyA.keys()].filter(key => byKeyB.has(key));
  const onlyWinbeast = a.filter(row => !byKeyB.has(eventKey(row)));
  const onlyFeedConstruct = b.filter(row => !byKeyA.has(eventKey(row)));
  return {
    status: onlyWinbeast.length || onlyFeedConstruct.length ? 'MISMATCH' : 'MATCH',
    matched: common.map(key => ({ winbeast: byKeyA.get(key), feedconstruct: byKeyB.get(key) })),
    onlyWinbeast,
    onlyFeedConstruct,
    // No provider-only event is silently injected into a synthetic timeline.
    canonicalTimeline: onlyWinbeast.length || onlyFeedConstruct.length ? null : a
  };
}

/** Fetch Winbeast match JSON only for a ticket-scoped, externally mapped fixture. */
export async function fetchWinbeastMatch(providerMatchId, options = {}) {
  const id = String(providerMatchId ?? '').trim();
  if (!/^\d+$/.test(id)) throw new Error('WINBEAST_MATCH_ID_REQUIRED');
  return fetchJson(`${WINBEAST}/matches/${encodeURIComponent(id)}`, options);
}

/** Fetch FeedConstruct match details, event chronology and stats by its mapped ID. */
export async function fetchFeedConstructEvidence(providerMatchId, options = {}) {
  const id = String(providerMatchId ?? '').trim();
  if (!/^\d+$/.test(id)) throw new Error('FEEDCONSTRUCT_MATCH_ID_REQUIRED');
  const suffix = `?languageId=1&TeamInclude=true&SportInclude=true&RegionInclude=true&PeriodInclude=true&CompetitionInclude=true&MatchMembersInclude=true&MatchResultsInclude=true&SportDictionaryInclude=true&MatchResultTypeInclude=true&SeasonTreeInclude=true&RefereeInclude=true&MatchRefereesInclude=true`;
  const [match, events, stats] = await Promise.all([
    fetchJson(`${FEEDCONSTRUCT}/matches/${id}${suffix}`, options),
    fetchJson(`${FEEDCONSTRUCT}/matches/${id}/events?languageId=1`, options),
    fetchJson(`${FEEDCONSTRUCT}/match/${id}/stats?languageId=1&matchCount=10`, options)
  ]);
  return { match, events, stats };
}

/**
 * Evidence gate: provider match mapping, final score and timeline agreement are
 * required. Aggregate final statistics may prove count markets, but never event
 * minute/order/period markets without a complete reconciled event list.
 */
export function buildDualSourceEvidence({ mappingVerified = false, winbeast, feedConstruct } = {}) {
  if (!mappingVerified) return { status: 'UNMAPPED_FIXTURE', settlementEligible: false };
  if (!winbeast || !feedConstruct) return { status: 'SOURCE_MISSING', settlementEligible: false };
  const scoreA = winbeast.score ?? winbeast.result ?? null;
  const scoreB = feedConstruct.score ?? feedConstruct.matchResult ?? null;
  if (!scoreA || !scoreB) return { status: 'FINAL_SCORE_UNAVAILABLE', settlementEligible: false };
  const scoreMatches = String(scoreA.home ?? scoreA.homeScore) === String(scoreB.home ?? scoreB.homeScore)
    && String(scoreA.away ?? scoreA.awayScore) === String(scoreB.away ?? scoreB.awayScore);
  if (!scoreMatches) return { status: 'FINAL_SCORE_MISMATCH', settlementEligible: false, scoreA, scoreB };
  const timeline = reconcileProviderTimelines(winbeast.events ?? [], feedConstruct.events ?? []);
  return {
    status: timeline.status,
    settlementEligible: timeline.status === 'MATCH',
    score: scoreA,
    timeline
  };
}
