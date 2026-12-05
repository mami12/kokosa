/**
 * Ticket-scoped Winbeast + FeedConstruct chronology/evidence adapters.
 *
 * Zizobet supplies fixture discovery, markets and odds only. Winbeast and
 * FeedConstruct are the primary sporting-evidence pair for score, chronology
 * and statistics. Provider match IDs are never guessed: callers must supply
 * a verified cross-provider mapping.
 */
const WINBEAST = 'https://sports.winbeast.com/api/v2';
const FEEDCONSTRUCT = 'https://stats-web-api.feedconstruct.com/api/v1';

const asObject = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const parseJson = async (response, context = {}) => {
  if (!response.ok) {
    let providerMessage = null;
    try { providerMessage = String(await response.text()).replace(/\s+/g, ' ').slice(0, 240) || null; } catch {}
    const error = new Error(`SPORTING_SOURCE_HTTP_${response.status}`);
    Object.assign(error, {
      ...context,
      httpStatus: Number(response.status) || null,
      providerMessage
    });
    throw error;
  }
  let body;
  try {
    body = await response.json();
  } catch {
    const error = new Error('SPORTING_SOURCE_INVALID_JSON');
    Object.assign(error, context);
    throw error;
  }
  if (!body || typeof body !== 'object') {
    const error = new Error('SPORTING_SOURCE_INVALID_JSON');
    Object.assign(error, context);
    throw error;
  }
  return body;
};
const fetchJson = async (url, {
  request = fetch, signal, headers = {}, providerSource = 'SPORTING_SOURCE'
} = {}) => {
  const providerEndpoint = new URL(url).pathname;
  try {
    const response = await request(url, {
      method: 'GET',
      signal: signal ?? AbortSignal.timeout(12000),
      headers: { accept: 'application/json', ...headers }
    });
    return await parseJson(response, { providerSource, providerEndpoint });
  } catch (error) {
    if (error && typeof error === 'object') {
      error.providerSource ??= providerSource;
      error.providerEndpoint ??= providerEndpoint;
    }
    throw error;
  }
};

const normalizeText = value => String(value ?? '').normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const normalizeMinute = value => {
  if (value == null || value === '') return null;
  const label = String(value).trim().replace(/[’']/g, '+').replace(/\s+/g, '');
  const match = label.match(/^(\d{1,3})(?:[+:](\d{1,2}))?$/);
  if (!match) return null;
  return match[2] ? `${Number(match[1])}+${Number(match[2])}` : String(Number(match[1]));
};
const teamKey = value => normalizeText(typeof value === 'object'
  ? value?.name ?? value?.teamName ?? value?.participantName ?? value?.id : value);
const isCancelled = row => row.cancelled === true || row.canceled === true ||
  row.isCancelled === true || row.isCanceled === true || row.isOverturned === true ||
  row.isDisallowed === true || row.disallowed === true ||
  /cancel|overturn|disallow|void|ruled.?out/i.test(String(row.status ?? row.resultStatus ?? ''));
export function hasProviderEventList(payload) {
  if (Array.isArray(payload)) return true;
  for (const key of ['events','incidents','timeline','matchEvents','currentMatch','match','data','results','items']) {
    const value = payload?.[key];
    if (Array.isArray(value)) return true;
    if (value && typeof value === 'object' &&
        ['events','incidents','timeline','matchEvents','items','results'].some(nested => Array.isArray(value[nested])))
      return true;
  }
  return false;
}
export function providerMatchRows(payload) {
  if (Array.isArray(payload)) return payload;
  const keys = ['matches','data','results','items','response','fixtures','events'];
  for (const key of keys) {
    const value = payload?.[key];
    if (Array.isArray(value)) return value;
    if (value && typeof value === 'object') {
      for (const nested of keys) if (Array.isArray(value[nested])) return value[nested];
    }
  }
  return [];
}

export function providerEventRows(payload) {
  if (Array.isArray(payload)) return payload;
  for (const key of ['events','incidents','timeline','matchEvents','currentMatch','match','data','results','items']) {
    const value = payload?.[key];
    if (Array.isArray(value)) return value;
    if (value && typeof value === 'object') {
      for (const nested of ['events','incidents','timeline','matchEvents','items','results'])
        if (Array.isArray(value[nested])) return value[nested];
    }
  }
  return [];
}

// FeedConstruct's live match payload links event/stat rows to a match member,
// while each member's team.externalId maps to the numeric suffix of Winbeast's
// bc:competitor URN. Side 1 is home and side 2 is away when
// competition.matchMemberReversed is explicitly false.
const competitorUrnId = value => {
  const match = String(value ?? '').match(/^bc:competitor:(\d+)$/);
  return match?.[1] ?? null;
};
const matchUrn = value => String(value ?? '').trim();
const matchUrnId = value => {
  const match = String(value ?? '').trim().match(/^(?:bc:match:)?(\d+)$/);
  return match?.[1] ?? null;
};

const validProviderDate = value => {
  if (value == null || value === '') return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.getUTCFullYear() > 2000;
};
const finishedStatus = value => /^(?:ft|full.?time|finished|ended|completed|after match)$/i
  .test(String(value ?? '').trim());
/**
 * Parse Winbeast elapsed time. The API can expose MM:SS or HH:MM:SS.
 * A rejected HH:MM:SS string previously fell back to kickoff-derived minutes.
 */
export function parseWinbeastClock(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'object') {
    value = value.match_time ?? value.matchTime ?? value.time ?? value.elapsed ?? value.value;
    if (value == null || value === '') return null;
  }
  const raw = String(value).trim().replace(/[’']/g, '').replace(/\s+/g, '');
  let match = raw.match(/^(\d{1,3}):([0-5]\d):([0-5]\d)(?:\.\d+)?$/);
  if (match) {
    const hours = Number(match[1]), minutes = Number(match[2]), seconds = Number(match[3]);
    const elapsed = hours * 60 + minutes + seconds / 60;
    return elapsed <= 180 ? { minutes: elapsed, hasSeconds: true, raw } : null;
  }
  match = raw.match(/^(\d{1,3}):([0-5]\d)(?:\.(\d+))?$/);
  if (match) {
    const fraction = match[3] ? Number('0.' + match[3]) : 0;
    return { minutes: Number(match[1]) + (Number(match[2]) + fraction) / 60, hasSeconds: true, raw };
  }
  match = raw.match(/^(\d{1,3})(?:\.(\d+))?$/);
  if (match) {
    const numeric = Number(raw);
    return Number.isFinite(numeric) && numeric >= 0 && numeric <= 180
      ? { minutes: numeric, hasSeconds: Boolean(match[2]), raw }
      : null;
  }
  return null;
}

export function winbeastMatchIsLive(match) {
  const stage = String(match?.stage ?? match?.statusName ?? match?.matchStatus ?? '').trim();
  return /^(?:half\s*[12]|1st half|2nd half|half[\s-]*time|halftime|interval|break(?:\s*time)?|live|in.?play|in progress)$/i.test(stage) ||
    match?.status === 'LIVE' || match?.status === 'IN_PLAY';
}
export function feedConstructMatchIsLive(match) {
  const stage = String(match?.stage ?? match?.period?.name ?? match?.statusName ?? '').trim();
  return match?.betInfo?.isLive === true ||
    /^(?:half\s*[12]|1st half|2nd half|half[\s-]*time|halftime|interval|break(?:\s*time)?|live|in.?play|in progress)$/i.test(stage) ||
    match?.status === 'LIVE' || match?.status === 'IN_PLAY';
}
export function winbeastMatchIsFinished(match) {
  if (!match || winbeastMatchIsLive(match)) return false;
  const statuses = [match.status, match.statusName, match.matchStatus, match.stage,
    match.statistics?.status, match.statistics?.clock?.status];
  if (statuses.some(finishedStatus)) return true;
  return validProviderDate(match.end_date ?? match.endDate ?? match.actualEndDate ?? match.endedAt);
}
export function feedConstructMatchIsFinished(match) {
  if (!match || feedConstructMatchIsLive(match)) return false;
  const statuses = [match.status, match.statusName, match.statusDescription,
    match.stateName, match.matchStatus, match.stage];
  if (statuses.some(finishedStatus) || match.isFinished === true ||
      match.isCompleted === true || match.completed === true) return true;
  return validProviderDate(match.actualEndDate ?? match.endDate ?? match.endedAt ?? match.finishedAt);
}

export function resolveFeedConstructMemberMap({ winbeastMatch, feedConstructMatch, commonMatchUrnId } = {}) {
  const winbeastUrn = matchUrn(winbeastMatch?.urn_id ?? winbeastMatch?.urnId);
  const feedConstructUrn = matchUrn(feedConstructMatch?.externalId ?? feedConstructMatch?.urn_id ?? feedConstructMatch?.urnId);
  const expectedUrn = matchUrn(commonMatchUrnId);
  const knownUrns = [winbeastUrn, feedConstructUrn].filter(Boolean);
  const knownIds = knownUrns.map(matchUrnId);
  const expectedId = expectedUrn ? matchUrnId(expectedUrn) : null;
  if (!winbeastMatch || !feedConstructMatch || knownUrns.length !== 2 ||
      knownIds.some(value => !value) || knownIds[0] !== knownIds[1] ||
      (expectedUrn && (!expectedId || knownIds.some(value => value !== expectedId)))) {
    return { verified: false, reason: 'COMMON_MATCH_URN_MISMATCH' };
  }
  if (feedConstructMatch?.competition?.matchMemberReversed !== false) {
    return { verified: false, reason: 'FEEDCONSTRUCT_HOME_AWAY_ORIENTATION_UNVERIFIED' };
  }
  const homeCompetitorId = competitorUrnId(winbeastMatch?.competitors?.home?.urn_id);
  const awayCompetitorId = competitorUrnId(winbeastMatch?.competitors?.away?.urn_id);
  const members = Array.isArray(feedConstructMatch?.matchMembers) ? feedConstructMatch.matchMembers : [];
  const homeMembers = members.filter(member => Number(member.side) === 1);
  const awayMembers = members.filter(member => Number(member.side) === 2);
  if (!homeCompetitorId || !awayCompetitorId || homeMembers.length !== 1 || awayMembers.length !== 1) {
    return { verified: false, reason: 'FEEDCONSTRUCT_MEMBERS_INCOMPLETE' };
  }
  const home = homeMembers[0], away = awayMembers[0];
  if (String(home.team?.externalId ?? '') !== homeCompetitorId ||
      String(away.team?.externalId ?? '') !== awayCompetitorId) {
    return { verified: false, reason: 'FEEDCONSTRUCT_TEAM_ORIENTATION_MISMATCH' };
  }
  const member = row => ({
    matchMemberId: String(row.id),
    teamId: String(row.teamId ?? row.team?.id ?? ''),
    externalTeamId: String(row.team?.externalId ?? ''),
    name: String(row.team?.name ?? row.team?.fullName ?? ''),
    side: Number(row.side) === 1 ? 'home' : 'away'
  });
  const homeEntry = member(home), awayEntry = member(away);
  if (!homeEntry.matchMemberId || !awayEntry.matchMemberId || !homeEntry.name || !awayEntry.name) {
    return { verified: false, reason: 'FEEDCONSTRUCT_MEMBER_ID_OR_NAME_MISSING' };
  }
  return {
    verified: true,
    commonMatchUrnId: expectedUrn || winbeastUrn,
    home: homeEntry,
    away: awayEntry,
    byMatchMemberId: {
      [homeEntry.matchMemberId]: homeEntry,
      [awayEntry.matchMemberId]: awayEntry
    }
  };
}

const feedConstructClock = value => {
  if (value == null || value === '') return { minute: null, seconds: null, clock: null };
  const raw = String(value).trim();
  if (/^00:00:00(?:\.0+)?$/.test(raw)) return { minute: null, seconds: null, clock: raw };
  // FeedConstruct serializes its elapsed event clock as HH:MM:SS. Preserve
  // the original clock; only expose a minute when it can be read unambiguously
  // from a zero-hour value. Do not invent a minute from periodId.
  const match = raw.match(/^(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?$/);
  if (!match) return { minute: normalizeMinute(raw), seconds: null, clock: raw };
  const hours = Number(match[1]), minutes = Number(match[2]), seconds = Number(match[3]);
  if (hours !== 0 || minutes > 120 || seconds > 59 || (minutes === 0 && seconds === 0)) {
    return { minute: null, seconds: null, clock: raw };
  }
  return { minute: String(minutes), seconds, clock: raw };
};

export function feedConstructScore(match, memberMap) {
  const rows = Array.isArray(match?.matchResults) ? match.matchResults : [];
  const fullTime = rows.filter(row => {
    const label = String(row?.description ?? row?.matchResultType?.name ?? row?.matchResultType?.description ?? '');
    return /full.?time.?result/i.test(label);
  });
  if (!fullTime.length || !memberMap?.verified) return null;
  const score = {};
  for (const row of fullTime) {
    const member = memberMap.byMatchMemberId?.[String(row?.matchMemberId ?? '')];
    const value = Number(row?.value);
    if (!member || !Number.isFinite(value)) continue;
    score[member.side] = value;
  }
  if (!Number.isFinite(score.home) || !Number.isFinite(score.away)) return null;
  return { home: score.home, away: score.away, source: 'FEEDCONSTRUCT_MATCH_RESULTS' };
}

export function feedConstructMatchStatistics(payload, memberMap) {
  if (memberMap?.verified !== true) return { home: {}, away: {} };
  const rows = providerEventRows(payload);
  const stats = { home: {}, away: {} };
  const aliases = [
    ['goals', 'goal'],
    ['corners', 'corner'],
    ['shotsOnTarget', 'shots on target'],
    ['fouls', 'foul'],
    ['yellowCards', 'yellow card'],
    ['redCards', 'red card']
  ];
  const byTypeId = new Map([
    [1, 'goals'],
    [2, 'corners'],
    [3, 'yellowCards'],
    [4, 'redCards'],
    [14, 'shotsOnTarget'],
    [19, 'fouls']
  ]);
  for (const row of rows) {
    const member = memberMap.byMatchMemberId?.[String(row?.matchMemberId ?? '')];
    if (!member) continue;
    const label = String(row?.matchEventType?.name ?? row?.matchEventType?.description ?? '');
    const alias = aliases.find(([, token]) => label.toLowerCase().includes(token));
    const field = byTypeId.get(Number(row?.matchEventTypeId)) ?? alias?.[0] ?? null;
    const value = Number(row?.value);
    if (!field || !Number.isFinite(value) || row?.value == null) continue;
    stats[member.side][field] = (stats[member.side][field] ?? 0) + value;
  }
  return stats;
}

export function resolveProviderMapping(mapping, zizobetMatchId) {
  if (!mapping || mapping.verified !== true || mapping.homeOrientationVerified !== true ||
      String(mapping.zizobetMatchId ?? '') !== String(zizobetMatchId) ||
      !/^\d+$/.test(String(mapping.winbeastMatchId ?? '')) ||
      !/^\d+$/.test(String(mapping.feedConstructMatchId ?? ''))) return null;
  const names = [mapping.zizobetHome, mapping.winbeastHome, mapping.feedConstructHome,
    mapping.zizobetAway, mapping.winbeastAway, mapping.feedConstructAway];
  // Provider labels may legitimately differ (e.g. "Inter Milan" / "Inter").
  // The explicit, audited mapping and home/away orientation confirmation are
  // the identity proof; normalized-name equality would reject valid aliases.
  if (names.some(name => !String(name ?? '').trim())) return null;
  return {
    winbeastMatchId: String(mapping.winbeastMatchId),
    feedConstructMatchId: String(mapping.feedConstructMatchId),
    home: { zizobet: String(mapping.zizobetHome), winbeast: String(mapping.winbeastHome),
      feedConstruct: String(mapping.feedConstructHome) },
    away: { zizobet: String(mapping.zizobetAway), winbeast: String(mapping.winbeastAway),
      feedConstruct: String(mapping.feedConstructAway) },
    verified: true
  };
}

export function normalizeProviderEvent(raw, source, options = {}) {
  const row = asObject(raw);
  const eventTypeId = Number(row.matchEventTypeId ?? row.matchEventType?.id);
  const type = String(row.type ?? row.eventType ?? row.event_type ?? row.incidentType ??
    row.eventName ?? row.name ?? row.matchEventType?.name ?? row.matchEventType?.description ??
    (eventTypeId === 1 ? 'goal' : eventTypeId === 2 ? 'corner' :
      eventTypeId === 3 ? 'yellow card' : eventTypeId === 4 ? 'red card' : '')).toLowerCase();
  const fcClock = source === 'FEEDCONSTRUCT' ? feedConstructClock(row.time) : null;
  let feedConstructMinute = fcClock?.minute ?? null;
  if (feedConstructMinute != null) {
    const elapsed = Number(feedConstructMinute), periodId = Number(row.periodId);
    if (periodId === 1 && elapsed > 45) feedConstructMinute = `45+${elapsed - 45}`;
    else if (periodId === 2 && elapsed > 90) feedConstructMinute = `90+${elapsed - 90}`;
    else if (periodId === 2 && elapsed < 45) feedConstructMinute = String(45 + elapsed);
  }
  const zeroClockFeedConstructRow = source === 'FEEDCONSTRUCT' &&
    /^00:00:00(?:\.0+)?$/.test(String(row.time ?? '').trim());
  const minuteRaw = zeroClockFeedConstructRow ? null
    : source === 'FEEDCONSTRUCT' && feedConstructMinute != null
      ? feedConstructMinute
      : row.minute ?? row.eventMinute ?? row.matchTime ??
        row.matchMinute ?? row.clock ?? row.periodTime ?? row.time ?? null;
  const minute = normalizeMinute(minuteRaw);
  const member = options.memberMap?.byMatchMemberId?.[String(row.matchMemberId ?? '')] ?? null;
  const team = row.team ?? row.teamName ?? row.participant ??
    (source === 'FEEDCONSTRUCT' && member ? { name: member.name } : row.side ?? null);
  const explicitCardColor = /yellow.?red|second.?yellow/.test(type) ? null
    : /red.?card/.test(type) || (source === 'FEEDCONSTRUCT' && eventTypeId === 4) ? 'red'
    : /yellow.?card/.test(type) || (source === 'FEEDCONSTRUCT' && eventTypeId === 3) ? 'yellow'
    : null;
  const event = /yellow.?red|second.?yellow/.test(type) ? 'yellow_red'
    : explicitCardColor ? 'card'
    : source === 'FEEDCONSTRUCT' && eventTypeId === 1 ? 'goal'
    : source === 'FEEDCONSTRUCT' && eventTypeId === 2 ? 'corner'
    : /corner/.test(type) ? 'corner'
    : /goal|score/.test(type) ? 'goal'
    : null;
  const teamSide = source === 'FEEDCONSTRUCT' && member ? member.side
    : (() => {
      const name = teamKey(team);
      const home = teamKey(options.teamNames?.home);
      const away = teamKey(options.teamNames?.away);
      return name && home && name === home ? 'home'
        : name && away && name === away ? 'away' : null;
    })();
  const secondsValue = row.seconds ?? row.second ?? fcClock?.seconds;
  const seconds = secondsValue == null || secondsValue === '' ? null :
    (Number.isFinite(Number(secondsValue)) ? Number(secondsValue) : null);
  return {
    source,
    providerEventId: row.id ?? row.eventId ?? row.event_id ?? null,
    eventTypeId: Number.isFinite(eventTypeId) ? eventTypeId : null,
    event: isCancelled(row) ? null : event,
    cardColor: isCancelled(row) ? null : explicitCardColor,
    manualReviewReason: event === 'yellow_red' ? 'YELLOW_RED_CARD_MANUAL_REVIEW' : null,
    team: typeof team === 'string' ? team : team?.name ?? team?.teamName ?? null,
    teamKey: teamKey(team),
    teamSide,
    matchMemberId: row.matchMemberId == null ? null : String(row.matchMemberId),
    minute,
    seconds,
    clock: fcClock?.clock ?? row.time ?? null,
    phase: row.period ?? row.phase ?? row.periodName ?? row.half ??
      (source === 'FEEDCONSTRUCT' ? (Number(row.periodId) === 1 ? 'first-half' : Number(row.periodId) === 2 ? 'second-half' : null) : null),
    cancelled: isCancelled(row),
    player: row.player?.name ?? row.playerName ?? row.player ?? null,
    raw: row
  };
}
export function summarizeFeedConstructTimeline(payload, memberMap) {
  const normalized = providerEventRows(payload).map(row =>
    normalizeProviderEvent(row, 'FEEDCONSTRUCT', { memberMap })
  ).filter(event => event.event && event.minute != null);
  const events = dedupeFeedConstructEvents(normalized).events;
  const count = (kind, side, color = null) => events.filter(event =>
    event.event === kind && event.teamSide === side &&
    (color == null || event.cardColor === color)).length;
  return {
    events,
    counts: {
      goals: { home: count('goal', 'home'), away: count('goal', 'away') },
      corners: { home: count('corner', 'home'), away: count('corner', 'away') },
      cards: { home: count('card', 'home'), away: count('card', 'away') },
      yellowCards: { home: count('card', 'home', 'yellow'), away: count('card', 'away', 'yellow') },
      redCards: { home: count('card', 'home', 'red'), away: count('card', 'away', 'red') }
    },
    yellowRedCardManualReview: events.some(event => event.event === 'yellow_red')
  };
}
const eventKey = event => [
  event.event,
  event.teamSide || event.teamKey || teamKey(event.team),
  normalizeMinute(event.minute) ?? '',
  normalizeText(event.player)
].join('|');

const eventRichness = event =>
  Number(Boolean(event.player)) + Number(Boolean(event.cardColor)) +
  Number(event.seconds != null) + Number(event.providerEventId != null);

function dedupeFeedConstructEvents(events = []) {
  const byId = new Map();
  let conflictingIds = false;
  for (const event of events) {
    const id = String(event.providerEventId ?? '').trim();
    if (!id) {
      byId.set('missing:' + byId.size, event);
      continue;
    }
    const previous = byId.get(id);
    if (!previous) {
      byId.set(id, event);
      continue;
    }
    const sameFact = eventKey(previous) === eventKey(event) &&
      String(previous.clock ?? '') === String(event.clock ?? '');
    if (!sameFact) conflictingIds = true;
    if (eventRichness(event) >= eventRichness(previous)) byId.set(id, event);
  }

  const byClock = new Map();
  const output = [];
  let semanticDuplicates = 0;
  for (const event of byId.values()) {
    // A provider may expose the same incident under more than one row ID.
    // Only collapse exact second-level duplicates. Minute-only events remain
    // separate because two corners can legitimately occur in the same minute.
    const semanticKey = event.seconds == null ? null : JSON.stringify([
      event.event, event.teamSide, normalizeMinute(event.minute),
      Number(event.seconds), event.cardColor ?? null
    ]);
    if (!semanticKey) {
      output.push(event);
      continue;
    }
    const previous = byClock.get(semanticKey);
    if (!previous) {
      byClock.set(semanticKey, event);
      output.push(event);
      continue;
    }
    semanticDuplicates++;
    if (eventRichness(event) > eventRichness(previous)) {
      const index = output.indexOf(previous);
      if (index >= 0) output[index] = event;
      byClock.set(semanticKey, event);
    }
  }
  output.sort((a, b) =>
    (Number(normalizeMinute(a.minute)?.match(/^\d+/)?.[0] ?? 0) -
      Number(normalizeMinute(b.minute)?.match(/^\d+/)?.[0] ?? 0)) ||
    Number(a.seconds ?? 0) - Number(b.seconds ?? 0) ||
    String(a.providerEventId ?? '').localeCompare(String(b.providerEventId ?? ''))
  );
  return { events: output, conflictingIds, semanticDuplicates };
}
export function reconcileProviderTimelines(winbeastEvents = [], feedConstructEvents = [], options = {}) {
  const allA = winbeastEvents.map(row => normalizeProviderEvent(row, 'WINBEAST', {
    teamNames: options.teamNames
  })).filter(row => row.event);
  const allB = feedConstructEvents.map(row => normalizeProviderEvent(row, 'FEEDCONSTRUCT', {
    memberMap: options.feedConstructMemberMap
  })).filter(row => row.event);
  // FeedConstruct may return statistic/score rows with time=00:00:00. Those
  // can contribute to aggregate statistics, but they are not timed incidents.
  const unclockedWinbeast = allA.filter(row => row.minute == null);
  const unclockedFeedConstruct = allB.filter(row => row.minute == null);
  const a = allA.filter(row => row.minute != null);
  const b = allB.filter(row => row.minute != null);
  const duplicateKeys = rows => {
    const keys = rows.map(eventKey);
    return keys.filter((key, index) => keys.indexOf(key) !== index);
  };
  const duplicatesA = duplicateKeys(a), duplicatesB = duplicateKeys(b);
  const byKeyA = new Map(a.map(row => [eventKey(row), row]));
  const byKeyB = new Map(b.map(row => [eventKey(row), row]));
  const common = [...byKeyA.keys()].filter(key => byKeyB.has(key));
  const onlyWinbeast = a.filter(row => !byKeyB.has(eventKey(row)));
  const onlyFeedConstruct = b.filter(row => !byKeyA.has(eventKey(row)));
  const mismatch = onlyWinbeast.length || onlyFeedConstruct.length || duplicatesA.length || duplicatesB.length;
  const incomplete = !a.length || !b.length || unclockedWinbeast.length || unclockedFeedConstruct.length;
  const status = mismatch ? 'MISMATCH' : incomplete ? 'INCOMPLETE' : 'MATCH';
  return {
    status,
    duplicateWinbeast: duplicatesA,
    duplicateFeedConstruct: duplicatesB,
    unclockedWinbeast,
    unclockedFeedConstruct,
    matched: common.map(key => ({ winbeast: byKeyA.get(key), feedconstruct: byKeyB.get(key) })),
    onlyWinbeast,
    onlyFeedConstruct,
    // Only events independently present in both sources enter the canonical
    // timeline. FeedConstruct may enrich seconds when the primary row lacks them;
    // no provider-only event is silently injected.
    canonicalTimeline: status === 'MATCH' ? common.map(key => {
      const primary = byKeyA.get(key), secondary = byKeyB.get(key);
      const secondsSource = primary.seconds != null ? primary.source
        : secondary.seconds != null ? secondary.source : null;
      return {
        ...primary,
        seconds: primary.seconds ?? secondary.seconds ?? null,
        secondsSource,
        providerEventIds: {
          winbeast: primary.providerEventId,
          feedConstruct: secondary.providerEventId
        }
      };
    }) : null
  };
}

/** Fetch Winbeast match JSON for an externally mapped live or ticketed fixture. */
export async function fetchWinbeastMatchList(options = {}) {
  // Public frontend endpoint: scope discovery to live, bettable football fixtures.
  // An unfiltered /matches request is rejected by the provider.
  const query = new URLSearchParams({
    bettable: 'true',
    limit: '500',
    match_status: '1',
    sport_key: 'soccer',
    type: 'match'
  });
  return fetchJson(WINBEAST + '/matches?' + query.toString(), {
    ...options,
    providerSource: 'WINBEAST_MATCH_LIST'
  });
}

export async function fetchWinbeastMatch(providerMatchId, options = {}) {
  const id = String(providerMatchId ?? '').trim();
  if (!/^\d+$/.test(id)) throw new Error('WINBEAST_MATCH_ID_REQUIRED');
  return fetchJson(`${WINBEAST}/matches/${encodeURIComponent(id)}`, { ...options, providerSource: 'WINBEAST_MATCH' });
}

const feedConstructMatchIncludes = 'languageId=1&teamInclude=true&sportInclude=true&regionInclude=true&periodInclude=true&competitionInclude=true&matchMembersInclude=true&matchResultsInclude=true&sportDictionaryInclude=true&matchResultTypeInclude=true&seasonTreeInclude=true&refereeInclude=true&matchRefereesInclude=true';
export async function fetchFeedConstructMatchList(externalMatchId, options = {}) {
  const id = String(externalMatchId ?? '').trim();
  if (!/^\d+$/.test(id)) throw new Error('FEEDCONSTRUCT_MATCH_LIST_EXTERNAL_ID_REQUIRED');
  const query = new URLSearchParams(feedConstructMatchIncludes);
  query.set('externalIds', id);
  return fetchJson(`${FEEDCONSTRUCT}/matches?${query.toString()}`, {
    ...options,
    providerSource: 'FEEDCONSTRUCT_MATCH_LIST'
  });
}
export async function fetchFeedConstructMatch(providerMatchId, options = {}) {
  const id = String(providerMatchId ?? '').trim();
  if (!/^\d+$/.test(id)) throw new Error('FEEDCONSTRUCT_MATCH_ID_REQUIRED');
  return fetchJson(`${FEEDCONSTRUCT}/matches/${id}?${feedConstructMatchIncludes}`, { ...options, providerSource: 'FEEDCONSTRUCT_MATCH' });
}

/** Fetch FeedConstruct match details, event chronology and stats by its mapped ID. */
export async function fetchFeedConstructEvidence(providerMatchId, options = {}) {
  const id = String(providerMatchId ?? '').trim();
  if (!/^\d+$/.test(id)) throw new Error('FEEDCONSTRUCT_MATCH_ID_REQUIRED');
  const [match, events, stats] = await Promise.all([
    fetchFeedConstructMatch(id, options),
    fetchJson(`${FEEDCONSTRUCT}/matches/${id}/events?languageId=1`, { ...options, providerSource: 'FEEDCONSTRUCT_EVENTS' }),
    fetchJson(`${FEEDCONSTRUCT}/match/${id}/stats?languageId=1&matchCount=10`, { ...options, providerSource: 'FEEDCONSTRUCT_STATS' })
  ]);
  return { match, events, stats };
}

/**
 * Evidence gate: provider match mapping, final score and timeline agreement are
 * required. Aggregate final statistics may prove count markets, but never event
 * minute/order/period markets without a complete reconciled event list.
 */
const winbeastStatAliases = new Map(Object.entries({
 corners:'corners',corner:'corners',cornerkicks:'corners',
 yellow:'yellow',yellowcard:'yellow',yellowcards:'yellow',
 red:'red',redcard:'red',redcards:'red',
 fouls:'fouls',foul:'fouls',
 shots:'shots',totalshots:'shots',
 shotsontarget:'shotsOnTarget',ontarget:'shotsOnTarget',
 possession:'possession',ballpossession:'possession',possessionpercent:'possession',
 goalkicks:'goalKicks',goalkick:'goalKicks',offsides:'offsides',offside:'offsides'
}));
const winbeastStatKey = value =>
 winbeastStatAliases.get(String(value??'').toLowerCase().replace(/[^a-z0-9]/g,''))??null;
const winbeastStatNumber = (value,key) => {
 if(value&&typeof value==='object')value=value.value??value.count??value.total??value.displayValue??value.display_value;
 if(value==null||typeof value==='boolean'||String(value).trim()==='')return null;
 const n=Number(String(value).replace('%','').trim());
 return Number.isFinite(n)&&n>=0&&(key==='possession'?n<=100:Number.isInteger(n))?n:null;
};
const winbeastSideStats = value => {
 const raw=value?.statistics??value?.stats??value?.values??value;
 const result={};
 const rows=Array.isArray(raw)?raw:Object.entries(asObject(raw)).map(([name,item])=>({name,value:item}));
 for(const row of rows){
  if(!row||typeof row!=='object')continue;
  const key=winbeastStatKey(row.name??row.key??row.type??row.abbreviation??row.statName??row.stat_name);
  if(!key)continue;
  const number=winbeastStatNumber(row.value??row.total??row.count??row.displayValue??row.display_value,key);
  if(number!=null)result[key]=number;
 }
 return result;
};
export function winbeastDashboardStatistics(match) {
 const output={home:{},away:{}};
 const containers=[
  match?.statistics,match?.stats,match?.matchStatistics,match?.match_statistics,
  match?.teamStatistics,match?.team_statistics
 ].filter(value=>value!=null);
 const sideKeys={
  home:['home','homeTeam','home_team','team1','team_1','competitor1','competitor_1'],
  away:['away','awayTeam','away_team','team2','team_2','competitor2','competitor_2']
 };
 for(const container of containers){
  if(Array.isArray(container)){
   for(const row of container){
    const key=winbeastStatKey(row?.name??row?.key??row?.type??row?.abbreviation??row?.statName);
    if(!key)continue;
    const home=winbeastStatNumber(row?.home??row?.homeValue??row?.home_value??row?.team1??row?.team_1,key);
    const away=winbeastStatNumber(row?.away??row?.awayValue??row?.away_value??row?.team2??row?.team_2,key);
    if(home!=null)output.home[key]=home;
    if(away!=null)output.away[key]=away;
   }
   continue;
  }
  const object=asObject(container);
  for(const side of ['home','away']){
   const sideValue=sideKeys[side].map(key=>object[key]).find(value=>value!=null);
   if(sideValue!=null)Object.assign(output[side],winbeastSideStats(sideValue));
  }
  for(const [name,value] of Object.entries(object)){
   const key=winbeastStatKey(name);
   if(!key||!value||typeof value!=='object')continue;
   const home=winbeastStatNumber(value.home??value.homeValue??value.team1??value.team_1,key);
   const away=winbeastStatNumber(value.away??value.awayValue??value.team2??value.team_2,key);
   if(home!=null)output.home[key]=home;
   if(away!=null)output.away[key]=away;
  }
 }
 return Object.keys(output.home).length||Object.keys(output.away).length?output:null;
}
const scoreValue=value=>{
 if(value==null||typeof value==='boolean'||value==='')return null;
 if(typeof value==='object'){
  for(const key of ['value','score','total','goals','count','displayValue','display_value']){
   if(value[key]!=null){const parsed=scoreValue(value[key]);if(parsed!=null)return parsed;}
  }
  return null;
 }
 const text=String(value).trim();
 if(!/^\d+$/.test(text))return null;
 const n=Number(text);
 return Number.isSafeInteger(n)&&n>=0?n:null;
};
const scorePairFrom=value=>{
 if(Array.isArray(value)&&value.length>=2){
  const home=scoreValue(value[0]),away=scoreValue(value[1]);
  return home==null||away==null?null:{home,away};
 }
 if(typeof value==='string'){
  const pair=value.trim().match(/^(\d+)\s*(?::|[-–—/|])\s*(\d+)$/);
  return pair?{home:Number(pair[1]),away:Number(pair[2])}:null;
 }
 const source=asObject(value);
 const side=names=>{for(const name of names){const parsed=scoreValue(source[name]);if(parsed!=null)return parsed;}return null;};
 const home=side(['home','homeScore','home_score','team1','team_1','local','localScore','homeTeam','home_team','1']);
 const away=side(['away','awayScore','away_score','team2','team_2','visitor','awayTeam','away_team','2']);
 return home==null||away==null?null:{home,away};
};
const winbeastScorePair = match => {
 const stats=asObject(match?.statistics),result=asObject(match?.result),score=asObject(match?.score);
 const candidates=[
  // The live Winbeast statistics snapshot is the first authority for the
  // current score. Some list rows retain a default/pre-match 0-0 in `score`
// even after total_score has registered a live goal.
  stats.total_score,stats.totalScore,stats.score,stats.result,
  match?.total_score,match?.totalScore,match?.scores,stats.scores,
  match?.score,match?.result,
  {home:match?.homeScore??match?.home_score,away:match?.awayScore??match?.away_score},
  {home:stats.home_score??stats.homeScore,away:stats.away_score??stats.awayScore},
  {home:result.home??result.homeScore??result.home_score,away:result.away??result.awayScore??result.away_score},
  {home:score.home??score.homeScore,away:score.away??score.awayScore}
 ];
 for(const candidate of candidates){
  const pair=scorePairFrom(candidate);
  if(pair)return pair;
 }
 return null;
};
export function buildWinbeastDashboardSnapshot(input) {
 const match=input?.match??input??{};
 const clockCandidates=[
  match.statistics?.clock?.match_time,match.statistics?.clock?.matchTime,
  match.statistics?.clock?.time,match.clock?.match_time,match.clock?.matchTime,
  match.currentTime,match.current_time,match.match_time,match.matchTime
 ];
 const parsedClock=clockCandidates.map(parseWinbeastClock).find(Boolean)??null;
 const phaseCandidates=[match.stage,match.statusName,match.status?.name,match.status?.description,
  match.statistics?.clock?.period,match.statistics?.clock?.stage]
  .filter(Boolean).map(value=>String(value).trim().toLowerCase());
 const isHalfTime=phaseCandidates.some(value=>/half[\s-]*time|halftime|interval|break[\s-]*time/.test(value));
 const phase=phaseCandidates.some(value=>/half\s*1|1st half|first half/.test(value))?'first':
  phaseCandidates.some(value=>/half\s*2|2nd half|second half/.test(value))?'second':null;
 const phaseLabel=isHalfTime?'Half Time':phase==='first'?'1st Half':phase==='second'?'2nd Half':null;
 const matchStatus=winbeastMatchIsLive(match)?'LIVE':winbeastMatchIsFinished(match)?'FINISHED':'UNKNOWN';
 return {
  matchStatus,score:winbeastScorePair(match),clock:parsedClock?.minutes??null,
  clockHasSeconds:parsedClock?.hasSeconds===true,phase,phaseLabel,
  stats:winbeastDashboardStatistics(match)
 };
}

export function buildDualSourceEvidence({ mappingVerified = false, winbeast, feedConstruct = null, feedConstructMemberMap } = {}) {
  if (!mappingVerified) return { status: 'UNMAPPED_FIXTURE', settlementEligible: false };
  if (!winbeast) return { status: 'WINBEAST_SOURCE_MISSING', settlementEligible: false };
  const winbeastMatch = winbeast.match ?? winbeast;
  const feedConstructMatch = feedConstruct?.match ?? feedConstruct ?? {};
  const memberMap = feedConstructMemberMap ?? (feedConstruct
    ? resolveFeedConstructMemberMap({ winbeastMatch, feedConstructMatch, commonMatchUrnId: winbeastMatch?.urn_id })
    : { verified: false, byMatchMemberId: {} });
  const feedConstructIdentityVerified = memberMap?.verified === true;
  const feedConstructUsable = Boolean(feedConstruct) && feedConstructIdentityVerified;
  const dashboard = buildWinbeastDashboardSnapshot(winbeastMatch);
  const scoreA = dashboard.score ?? winbeastScorePair(winbeast) ?? null;
  const scoreB = feedConstructUsable
    ? feedConstruct?.score ?? feedConstruct?.matchResult ?? feedConstructScore(feedConstructMatch, memberMap)
    : null;
  const winbeastScoreVerified = Boolean(scoreA &&
    Number.isFinite(Number(scoreA.home ?? scoreA.homeScore)) &&
    Number.isFinite(Number(scoreA.away ?? scoreA.awayScore)));
  const scoreMatches = Boolean(scoreA && scoreB) &&
    String(scoreA.home ?? scoreA.homeScore) === String(scoreB.home ?? scoreB.homeScore) &&
    String(scoreA.away ?? scoreA.awayScore) === String(scoreB.away ?? scoreB.awayScore);
  // FeedConstruct lag/mismatch blocks settlement, never the Winbeast dashboard.
  const winbeastEvents = providerEventRows(winbeast.events ?? winbeast.timeline ?? winbeastMatch?.matchEvents ?? []);
  const feedConstructEventListAvailable = feedConstructUsable && hasProviderEventList(
    feedConstruct.events ?? feedConstruct.timeline ?? feedConstructMatch?.matchEvents
  );
  const feedConstructEvents = feedConstructUsable
    ? providerEventRows(feedConstruct.events ?? feedConstruct.timeline ?? feedConstructMatch?.matchEvents ?? [])
    : [];
  // An unverified FeedConstruct member map invalidates only its chronology and
  // settlement evidence. It must not discard an independently valid Winbeast
  // live score, clock, phase or dashboard statistics.
  const winbeastLive = winbeastMatchIsLive(winbeastMatch);
  const feedConstructLive = feedConstruct ? feedConstructMatchIsLive(feedConstructMatch) : false;
  const providersFinal = feedConstructUsable && winbeastMatchIsFinished(winbeastMatch) &&
    feedConstructMatchIsFinished(feedConstructMatch);
  const teamNames = {
    home: winbeastMatch?.competitors?.home?.name,
    away: winbeastMatch?.competitors?.away?.name
  };

  // FeedConstruct is the primary event chronology. Winbeast independently
  // verifies fixture identity, score and match state. If a Winbeast event array
  // is actually supplied in the future, compare it as an additional check;
  // absence of that array must not erase the FeedConstruct live timeline.
  const normalizedFeedRows = feedConstructEvents.map(row =>
    normalizeProviderEvent(row, 'FEEDCONSTRUCT', { memberMap })
  ).filter(event => event.event);
  const feedDedupe = dedupeFeedConstructEvents(normalizedFeedRows);
  const feedRows = feedDedupe.events;
  // Keep FeedConstruct's team statistics alongside the event list so the same
  // primary source can power live match statistics without a second provider fan-out.
  const statistics = feedConstructUsable
    ? feedConstructMatchStatistics(feedConstruct.stats ?? feedConstruct.statistics ?? [], memberMap)
    : { home: {}, away: {} };
  const winbeastHasTimeline = winbeastEvents.length > 0;
  const comparison = winbeastHasTimeline && feedConstructUsable
    ? reconcileProviderTimelines(winbeastEvents, feedConstructEvents, {
        feedConstructMemberMap: memberMap, teamNames
      })
    : null;
  const feedEventIds = feedRows.map(event => String(event.providerEventId ?? '').trim());
  const hasDuplicateFeedIds = feedDedupe.conflictingIds || feedEventIds.some(id => !id);
  const unclockedFeedEvents = feedRows.filter(event => event.minute == null);
  const canonicalSourceRows = winbeastHasTimeline && comparison?.status === 'MATCH'
    ? comparison.canonicalTimeline
    : feedRows;
  const canonicalTimeline = canonicalSourceRows?.map((event, index) => {
    const added = String(event.minute ?? '').match(/^(\d{1,3})\+(\d{1,2})$/);
    const minute = event.minute == null ? null : added ? Number(added[1]) : Number(event.minute);
    const side = event.teamSide ?? (event.team === 'home' || event.team === 'away' ? event.team : null);
    const providerIds = event.providerEventIds ?? {
      winbeast: null, feedConstruct: event.providerEventId
    };
    return {
      ...event,
      type: event.event ?? event.type,
      minute,
      injury: added ? Number(added[2]) : 0,
      seconds: event.seconds ?? null,
      cardColor: event.cardColor ?? null,
      yellowRedCard: event.event === 'yellow_red',
      manualReviewReason: event.manualReviewReason ?? null,
      team: side,
      id: String(providerIds.feedConstruct ?? event.providerEventId ?? providerIds.winbeast ??
        `feedconstruct:${event.event ?? event.type}:${side ?? 'unknown'}:${event.minute ?? 'unclocked'}:${event.seconds ?? 'na'}:${index}`),
      player: event.player ?? null
    };
  }) ?? [];
  const timelineRowsVerified = feedConstructEventListAvailable &&
    !hasDuplicateFeedIds && unclockedFeedEvents.length === 0 &&
    canonicalTimeline.every(event => event.id && ['home','away'].includes(event.team) &&
      Number.isSafeInteger(event.minute) && event.minute >= 0 &&
      (event.seconds == null || Number.isFinite(event.seconds) &&
        event.seconds >= 0 && event.seconds < 60));
  const countFor = (kind, side, color = null) => canonicalTimeline.filter(event =>
    event.type === kind && event.team === side &&
    (color == null || event.cardColor === color)).length;
  const counts = {
    goals: { home: countFor('goal', 'home'), away: countFor('goal', 'away') },
    corner: { home: countFor('corner', 'home'), away: countFor('corner', 'away') },
    card: { home: countFor('card', 'home'), away: countFor('card', 'away') },
    yellow: { home: countFor('card', 'home', 'yellow'), away: countFor('card', 'away', 'yellow') },
    red: { home: countFor('card', 'home', 'red'), away: countFor('card', 'away', 'red') }
  };
  const goalCountsMatch = timelineRowsVerified && winbeastScoreVerified &&
    ['home','away'].every(side =>
      counts.goals[side] === Number(side === 'home'
        ? scoreA.home ?? scoreA.homeScore : scoreA.away ?? scoreA.awayScore));
  // The dashboard contract is Winbeast-only. FeedConstruct events are
  // exposed separately as chronology and must never be converted into counters.
  // These two flags describe chronology evidence for settlement review only.
  const hasYellowRed=canonicalTimeline.some(event=>event.type==='yellow_red');
  const cardEvents=canonicalTimeline.filter(event=>event.type==='card');
  const cardColorsVerified=!hasYellowRed&&cardEvents.every(event=>
    ['yellow','red'].includes(String(event.cardColor??'')));
  const hasDashboardStats=['home','away'].some(side=>
    Object.keys(dashboard.stats?.[side]??{}).length>0);
  const comparisonMatches = !winbeastHasTimeline || comparison?.status === 'MATCH';
  // Winbeast supplies the public elapsed clock. FeedConstruct remains the event timeline.
  // Dashboard clock and phase are exclusively read from Winbeast.
  // FeedConstruct timestamps belong to individual events and never adjust the board clock.
  const liveClock = dashboard.clock;
  const clockHasSeconds = dashboard.clockHasSeconds;
  const phase = dashboard.phase;
  const phaseLabel = dashboard.phaseLabel;
  const timelineComplete = timelineRowsVerified && goalCountsMatch && comparisonMatches;
  const scoreVerified = scoreMatches && memberMap.verified === true;
  const status = winbeastLive ? 'LIVE_MATCH'
    : !providersFinal ? 'FINAL_STATUS_UNCONFIRMED'
    : !scoreA || !scoreB ? 'FINAL_SCORE_UNAVAILABLE'
    : !scoreMatches ? 'FINAL_SCORE_MISMATCH'
    : !comparisonMatches ? comparison?.status ?? 'TIMELINE_MISMATCH'
    : !timelineRowsVerified ? 'TIMELINE_INCOMPLETE'
    : !goalCountsMatch ? 'TIMELINE_SCORE_MISMATCH' : 'MATCH';
  const verified = status === 'MATCH' && scoreMatches &&
    memberMap.verified === true && timelineRowsVerified && goalCountsMatch &&
    comparisonMatches;
  return {
    source: 'winbeast-feedconstruct',
    status,
    matchStatus: winbeastLive ? 'LIVE' : providersFinal ? 'FINISHED' : 'UNKNOWN',
    settlementEligible: verified,
    complete: verified,
    dualSourceVerified: verified,
    mappingVerified: feedConstructIdentityVerified,
    fixtureIdentityVerified: feedConstructIdentityVerified,
    scoreVerified,
    winbeastScoreVerified,
    timelineComplete,
    dashboard: {
      source: 'WINBEAST',
      matchStatus: dashboard.matchStatus,
      score: dashboard.score,
      clock: dashboard.clock,
      clockHasSeconds: dashboard.clockHasSeconds,
      phase: dashboard.phase,
      phaseLabel: dashboard.phaseLabel,
      stats: hasDashboardStats ? dashboard.stats : null,
      statsSource: hasDashboardStats ? 'WINBEAST' : null
    },
    clock: liveClock,
    clockHasSeconds,
    phase,
    phaseLabel,
    timelineSource: 'FEEDCONSTRUCT',
    feedConstructAvailable: feedConstructEventListAvailable,
    scoreVerificationSource: 'WINBEAST+FEEDCONSTRUCT',
    timelineConfirmed: timelineRowsVerified && !winbeastLive && !feedConstructLive,
    score: scoreA ? {
      home: Number(scoreA.home ?? scoreA.homeScore),
      away: Number(scoreA.away ?? scoreA.awayScore)
    } : null,
    counts,
    statistics,
    coverage: verified ? { cornersThrough: 91, cardsThrough: 91, goalsThrough: 91 } : {},
    hasYellowRed,
    cardColorsVerified,
    feedConstructEventListAvailable,
    timeline: { ...(comparison ?? { status: timelineRowsVerified ? 'FEEDCONSTRUCT_PRIMARY' : 'INCOMPLETE' }),
      canonicalTimeline },
    reconciliation: comparison ?? {
      status: verified ? 'MATCH' : timelineRowsVerified ? 'FEEDCONSTRUCT_PRIMARY' : 'INCOMPLETE',
      mode: 'FEEDCONSTRUCT_TIMELINE_WINBEAST_SCORE',
      timelineSource: 'FEEDCONSTRUCT',
      scoreVerificationSource: 'WINBEAST+FEEDCONSTRUCT',
      fixtureIdentityVerified: memberMap.verified === true,
      scoreMatches,
      providersFinal
    },
    events: canonicalTimeline,
    feedConstructMemberMap: memberMap,
    feedConstructIdentityVerified
  };
}
