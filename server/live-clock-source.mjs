/**
 * Resolve the live-board clock without inventing time for the Winbeast source.
 *
 * Winbeast publishes elapsed match time as a provider snapshot. For that source
 * the board must display the received minute/second verbatim: never advance it
 * with the machine clock, and never replace a missing provider clock with a
 * kickoff-derived estimate. Other feeds retain their existing local drift
 * compensation.
 */
export function resolveDisplayClock(row, now = Date.now(), fallbackMinute = null) {
  const isWinbeast = String(row?.feed_status_source ?? '').toLowerCase() === 'winbeast-feedconstruct';
  const raw = row?.match_time_ms;
  const hasClock = raw !== null && raw !== undefined && Number.isFinite(Number(raw));
  const rawMs = hasClock ? Number(raw) : null;
  const clockValue = row?.clock_at;
  const clockAt = clockValue instanceof Date ? clockValue.getTime()
    : clockValue == null || clockValue === '' ? null : Date.parse(clockValue);
  const elapsedMs = hasClock && !isWinbeast && Number.isFinite(clockAt)
    ? Math.max(0, Number(now) - clockAt) : 0;
  const displayMs = hasClock ? rawMs + elapsedMs : null;

  return {
    isWinbeast,
    hasClock,
    minute: isWinbeast
      ? (hasClock ? Math.floor(rawMs / 60000) : null)
      : (hasClock ? Math.floor(displayMs / 60000) : fallbackMinute),
    second: hasClock && row?.match_time_has_seconds === true
      ? Math.floor((displayMs % 60000) / 1000)
      : null,
    minuteSource: isWinbeast
      ? (hasClock ? 'winbeast' : 'winbeast-missing')
      : (hasClock ? 'feed' : 'derived')
  };
}
