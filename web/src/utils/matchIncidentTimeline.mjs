/**
 * Shared helpers for merging the primary match Timeline with Dashboard evidence.
 * Identity is based on canonical/provider event IDs, never on event minute alone.
 */
export function hasExactPrimaryIncidentMatch(primaryEvents = [], observation = {}) {
  return (Array.isArray(primaryEvents) ? primaryEvents : []).some(event =>
    event.kind === observation.kind &&
    event.team === observation.team &&
    (observation.kind !== 'card' ||
      (event.cardColor ?? null) === (observation.cardColor ?? null)) &&
    ((observation.canonicalEventId != null &&
      event.canonicalEventId === observation.canonicalEventId) ||
     (observation.providerEventId != null &&
      String(event.providerEventId) === String(observation.providerEventId)))
  );
}

/**
 * primarySource identifies who supplied/owns the incident; minuteSource
 * identifies who supplied its clock. A Dashboard-timed event later confirmed
 * by Timeline therefore has two sources and should be labeled accordingly.
 */
export function dashboardIncidentSourceLabel(observation = {}, lang = 'sq') {
  const primarySource = String(observation.primarySource ?? '').toLowerCase();
  const status = String(observation.status ?? '').toLowerCase();
  const minuteSource = String(observation.minuteSource ?? '').toLowerCase();
  const fromTimeline = primarySource === 'zizobet-timeline' ||
    status === 'timeline-confirmed';

  if (!fromTimeline) {
    return lang === 'en' ? 'Dashboard observation' : 'Vëzhgim nga Dashboard';
  }
  return minuteSource === 'zizobet_dashboard'
    ? 'Dashboard → Timeline'
    : 'ZIZOBET Timeline';
}
