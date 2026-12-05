import { inheritEventPlayers } from './live-event-timeline.mjs';
import { mergeTeamStats } from './match-statistics.mjs';

const isWinbeastDashboardFrame = value =>
  value?.source === 'WINBEAST_FEEDCONSTRUCT' ||
  String(value?.clockSource ?? '').toLowerCase() === 'winbeast-feedconstruct';

/**
 * Coalesce feed bursts without mixing two owners of the live dashboard.
 *
 * When Winbeast first takes ownership, discard retained Zizobet score, clock,
 * phase, event and statistic values. While Winbeast owns the dashboard, later
 * bookmaker frames may still refresh unrelated quote metadata, but cannot
 * overwrite those dashboard facts.
 */
export function mergeFeedInfo(previous, incoming) {
  if (!previous) return incoming;
  if (!incoming) return previous;

  const previousWinbeast = isWinbeastDashboardFrame(previous);
  const incomingWinbeast = isWinbeastDashboardFrame(incoming);
  const winbeastTakesOwnership = incomingWinbeast && !previousWinbeast;
  const previousWinbeastKeepsOwnership = previousWinbeast && !incomingWinbeast;
  const holdDashboard = previousWinbeastKeepsOwnership;

  const events = holdDashboard
    ? undefined
    : winbeastTakesOwnership
      ? (Array.isArray(incoming.events) ? incoming.events : [])
      : Array.isArray(incoming.events)
        ? inheritEventPlayers(incoming.events, previous.events)
        : previous.events;

  const stats = holdDashboard
    ? undefined
    : winbeastTakesOwnership
      ? (incoming.stats && Object.keys(incoming.stats).length
          ? mergeTeamStats({}, incoming.stats) : {})
      : incoming.stats
        ? mergeTeamStats(previous.stats, incoming.stats)
        : previous.stats;

  return {
    ...incoming,
    // Preserve the authoritative owner across later bookmaker-only deltas,
    // but do not replay retained score/clock values as fresh observations.
    ...(holdDashboard ? {
      source: previous.source,
      clockSource: previous.clockSource,
      matchTimeMs: undefined,
      homeScore: undefined,
      awayScore: undefined,
      periodsScore: undefined,
      feedStatus: undefined,
      period: undefined
    } : {}),
    matchTimeMs: holdDashboard ? undefined
      : winbeastTakesOwnership ? incoming.matchTimeMs
      : Number.isFinite(incoming.matchTimeMs) ? incoming.matchTimeMs : previous.matchTimeMs,
    homeScore: holdDashboard ? undefined
      : winbeastTakesOwnership ? incoming.homeScore
      : Number.isFinite(incoming.homeScore) ? incoming.homeScore : previous.homeScore,
    awayScore: holdDashboard ? undefined
      : winbeastTakesOwnership ? incoming.awayScore
      : Number.isFinite(incoming.awayScore) ? incoming.awayScore : previous.awayScore,
    periodsScore: holdDashboard ? undefined
      : winbeastTakesOwnership ? (incoming.periodsScore?.length ? incoming.periodsScore : null)
      : incoming.periodsScore?.length ? incoming.periodsScore : previous.periodsScore,
    events,
    stats,
    feedStatus: holdDashboard ? undefined : incoming.feedStatus ?? previous.feedStatus,
    period: holdDashboard ? undefined : incoming.period ?? previous.period,
    hasOpenOdds: incoming.hasOpenOdds ?? previous.hasOpenOdds,
    broadcastUrl: incoming.broadcastUrl ?? previous.broadcastUrl,
    enabledOddsCount: incoming.enabledOddsCount ?? previous.enabledOddsCount,
  };
}
