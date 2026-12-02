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
  resultByMatch = new Map(),
  penaltyByMatch = new Map(),
  halfTimeByMatch = new Map(),
  supplementalStatisticsByMatch = new Map(),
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
        supplementalStatistics: supplementalStatisticsByMatch.get(matchId) ?? [],
      };
      const penaltyRow=penaltyByMatch.get(matchId)??null;
      line.penaltyShootoutResult=penaltyRow?{
        homeTeam:penaltyRow.home_team??penaltyRow.homeTeam??null,
        awayTeam:penaltyRow.away_team??penaltyRow.awayTeam??null,
        homeScore:Number(penaltyRow.home_score??penaltyRow.homeScore),
        awayScore:Number(penaltyRow.away_score??penaltyRow.awayScore),
        baseHomeScore:penaltyRow.base_home_score==null&&penaltyRow.baseHomeScore==null?null:Number(penaltyRow.base_home_score??penaltyRow.baseHomeScore),
        baseAwayScore:penaltyRow.base_away_score==null&&penaltyRow.baseAwayScore==null?null:Number(penaltyRow.base_away_score??penaltyRow.baseAwayScore),
        source:String(penaltyRow.source??''),
        recordedAt:penaltyRow.recorded_at??penaltyRow.recordedAt??null,
      }:null;

      matchEvidenceById[matchId] = evidence;
      const canonicalState=buildCanonicalMatchState(matchId,{
        result:resultByMatch.get(matchId)??null,
        penalties:penaltyByMatch.get(matchId)??null,
        halfTime:halfTimeByMatch.get(matchId)??null,
        eventCoverage:evidence.eventCoverage,
        eventTimeline:evidence.eventTimeline,
        dashboardObservations:evidence.dashboardObservations,
        supplementalStatistics:evidence.supplementalStatistics
      });
      canonicalMatchStateById[matchId]=canonicalState;
      line.canonicalMatchState=canonicalState;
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
