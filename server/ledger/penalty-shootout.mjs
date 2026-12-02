const normalise = value => String(value ?? '').normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/\b(home|away)team\b/g, '$1 team')
  .replace(/[^a-z0-9+]+/g, ' ').replace(/\s+/g, ' ').trim();

const integer = value => value != null && value !== '' &&
  Number.isSafeInteger(Number(value)) && Number(value) >= 0 && Number(value) <= 30
  ? Number(value) : null;

/** Only a penalty-shootout Winning Margin contract may use the shootout score.
 * Ordinary Winning Margin must continue to use the football match result.
 */
export function isPenaltyShootoutWinningMarginMarket(line = {}) {
  const name = normalise(line.market_name ?? line.marketName);
  return /\bpenalt(?:y|ies)\s+shootout\b/.test(name) && /\bwinning\s+margins?\b/.test(name);
}

export function gradePenaltyShootoutWinningMargin(line, result) {
  if (!isPenaltyShootoutWinningMarginMarket(line)) return null;
  const home = integer(result?.home_score ?? result?.homeScore);
  const away = integer(result?.away_score ?? result?.awayScore);
  if (home === null || away === null || home === away) return null;

  const margin = Math.abs(home - away);
  const winner = home > away ? 'home' : 'away';
  let pick = normalise(line.outcome_name ?? line.outcome_key);
  const homeName = normalise(result?.home_team ?? result?.homeTeam);
  const awayName = normalise(result?.away_team ?? result?.awayTeam);
  if (homeName && pick.startsWith(homeName)) pick = 'home' + pick.slice(homeName.length);
  else if (awayName && pick.startsWith(awayName)) pick = 'away' + pick.slice(awayName.length);
  pick = pick.replace(/\bhome\s*team\b/g, 'home').replace(/\baway\s*team\b/g, 'away');

  if (/^(?:draw|tie|0)$/.test(pick)) return 'LOST';
  const side = pick.match(/^(home|away)(?:\s+by)?\s+(\d+)(\+)?$/) ??
    pick.match(/^(\d+)(\+)?\s+(home|away)$/);
  if (!side) return null;
  const selectedSide = side[1] === 'home' || side[1] === 'away' ? side[1] : side[3];
  const amount = Number(side[1] === 'home' || side[1] === 'away' ? side[2] : side[1]);
  const atLeast = side[1] === 'home' || side[1] === 'away' ? Boolean(side[3]) : Boolean(side[2]);
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > 30) return null;
  return winner === selectedSide && (atLeast ? margin >= amount : margin === amount)
    ? 'WON' : 'LOST';
}


/** A shootout total is its own score line and never includes the football score. */
export function isPenaltyShootoutTotalGoalsMarket(line = {}) {
  const name = normalise(line.market_name ?? line.marketName);
  return /\bpenalt(?:y|ies)\s+shootout\b/.test(name) &&
    /\b(?:total goals?|goals? total)\b/.test(name) &&
    !/\bwinning margins?\b/.test(name);
}

export function gradePenaltyShootoutTotalGoals(line, result) {
  if (!isPenaltyShootoutTotalGoalsMarket(line)) return null;
  const home = integer(result?.home_score ?? result?.homeScore);
  const away = integer(result?.away_score ?? result?.awayScore);
  if (home === null || away === null || home === away) return null;

  const selection = String(line.outcome_name ?? line.outcome_key ?? '')
    .trim().toLowerCase().replace(/,/g, '.').replace(/\\s+/g, ' ');
  const over = selection.match(/^(?:over|more than)(?:\\s*(\\d+(?:\\.\\d+)?))?$/);
  const under = selection.match(/^(?:under|less than)(?:\\s*(\\d+(?:\\.\\d+)?))?$/);
  const stated = over?.[1] != null || under?.[1] != null
    ? Number(over?.[1] ?? under?.[1]) : null;
  const rawLine = line.line ?? line.specifier;
  const quoted = rawLine == null || String(rawLine).trim() === '' ? null : Number(rawLine);
  const target = quoted !== null && Number.isFinite(quoted) ? quoted : stated;
  if ((!over && !under) || !Number.isFinite(target) || target < 0 ||
      !Number.isSafeInteger(target * 2) ||
      stated !== null && quoted !== null && Number.isFinite(quoted) && stated !== quoted) return null;

  const total = home + away;
  if (total === target && Number.isInteger(target)) return 'VOID';
  return (over ? total > target : total < target) ? 'WON' : 'LOST';
}
