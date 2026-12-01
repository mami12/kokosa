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
