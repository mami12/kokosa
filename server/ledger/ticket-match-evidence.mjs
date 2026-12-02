import {buildCanonicalMatchState} from './canonical-match-state.mjs';

/**
 * Attach fixture-level evidence to ticket responses.
 *
 * A match can appear on many tickets and in many market lines. Provider
 * observations are keyed by match ID, never by ticket ID or by whichever
 * ticket happened to be serialized first.
 *
 * The matchEvidenceById map is the canonical shared representation. The
 * legacy line-level fields remain on the first line for each match within
 * each ticket, preserving the existing compact response shape.
 */
export function attachTicketMatchEvidence(tickets, {
  coverageByMatch = new Map(),
  timelineByMatch = new Map(),
  dashboardByMatch = new Map(),
} = {}) {
  for (const ticket of tickets ?? []) {
    const matchEvidenceById = {};
    const canonicalMatchStateById = {};
    const legacyAttached = new Set();

    for (const line of ticket.lines ?? []) {
      if (line?.matchId == null || line.matchId === '') continue;
      const matchId = String(line.matchId);
      const evidence = {
        eventCoverage: coverageByMatch.get(matchId) ?? [],
        eventTimeline: timelineByMatch.get(matchId) ?? [],
        dashboardObservations: dashboardByMatch.get(matchId) ?? [],
      };

      matchEvidenceById[matchId] = evidence;
      canonicalMatchStateById[matchId] = buildCanonicalMatchState(matchId,{
        eventCoverage:evidence.eventCoverage,
        eventTimeline:evidence.eventTimeline,
        dashboardObservations:evidence.dashboardObservations
      });
      line.matchEvidenceKey = matchId;
      // Coverage was already attached to every line; keep that public contract.
      line.eventCoverage = evidence.eventCoverage;

      // Keep legacy chronology fields once per fixture per ticket. Crucially,
      // this set is ticket-local, not global across the whole ticket response.
      if (!legacyAttached.has(matchId)) {
        line.eventTimeline = evidence.eventTimeline;
        line.dashboardObservations = evidence.dashboardObservations;
        legacyAttached.add(matchId);
      }
    }

    ticket.matchEvidenceById = matchEvidenceById;
    ticket.canonicalMatchStateById = canonicalMatchStateById;
  }

  return tickets;
}
