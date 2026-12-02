const phaseKey = value => String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

const FIRST_HALF = new Set(['first', '1', '1h', 'h1', '1sthalf', 'firsthalf', 'half1', 'firstperiod', '1stperiod', 'period1']);
const SECOND_HALF = new Set(['second', '2', '2h', 'h2', '2ndhalf', 'secondhalf', 'half2', 'secondperiod', '2ndperiod', 'period2']);
const EXTRA_TIME_FIRST = new Set(['extra_time_1', 'et1', '1sthalfofextratime', 'firsthalfofextratime']);
const EXTRA_TIME_SECOND = new Set(['extra_time_2', 'et2', '2ndhalfofextratime', 'secondhalfofextratime']);

/** Format stoppage time only when the match phase makes it unambiguous. */
export function formatMatchMinute(minute, phase = null) {
  if (minute === null || minute === undefined || minute === '') return '';
  const value = Number(minute);
  if (!Number.isSafeInteger(value) || value < 0 || value > 130) return String(minute);
  const normalized = phaseKey(phase);
  if (FIRST_HALF.has(normalized) && value > 45 && value <= 75) return '45+' + (value - 45);
  if (SECOND_HALF.has(normalized) && value > 90 && value <= 130) return '90+' + (value - 90);
  if (EXTRA_TIME_FIRST.has(normalized) && value > 105 && value <= 120) return '105+' + (value - 105);
  if (EXTRA_TIME_SECOND.has(normalized) && value > 120 && value <= 130) return '120+' + (value - 120);
  return String(value);
}
