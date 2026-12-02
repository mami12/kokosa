const norm = value => String(value ?? '')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const whole = value => value != null && value !== '' &&
  Number.isSafeInteger(Number(value)) && Number(value) >= 0
  ? Number(value) : null;

const pair = value => {
  if (!value || typeof value !== 'object') return null;
  const home = whole(value.home);
  const away = whole(value.away);
  return home === null || away === null ? null : { home, away };
};

const methodOf = value => {
  const name = norm(value);
  if (/^(?:regular time|regulation time|regular|regulation)$/.test(name)) return 'regular-time';
  if (/^(?:overtime|extra time|extra time period)$/.test(name)) return 'overtime';
  if (/^(?:penalties|penalty|penalty shootout|shootout)$/.test(name)) return 'penalties';
  return null;
};

const sideOf = (value, homeName, awayName) => {
  const side = norm(value);
  const home = norm(homeName);
  const away = norm(awayName);
  if (['home', 'home team', 'team 1', 'competitor 1', 'competitor1', '1'].includes(side) ||
      (home && side === home)) return 'home';
  if (['away', 'away team', 'team 2', 'competitor 2', 'competitor2', '2'].includes(side) ||
      (away && side === away)) return 'away';
  return null;
};

export function isWinningMethodMarket(name = '') {
  return /^winning\s+method$/i.test(String(name ?? '').trim());
}

export function parseWinningMethod(line = {}, teams = {}) {
  if (!isWinningMethodMarket(line.market_name ?? line.marketName)) return null;
  const outcome = String(line.outcome_name ?? line.outcome_key ?? '').trim();
  const match = outcome.match(/^(.*?)\s+(regular time|regulation time|overtime|extra time|penalties|penalty shootout)$/i);
  if (!match) return null;
  const home = teams.home ?? line.accepted_contract?.homeTeamName;
  const away = teams.away ?? line.accepted_contract?.awayTeamName;
  const side = sideOf(match[1], home, away);
  const method = methodOf(match[2]);
  return side && method ? { version: 1, kind: 'winning-method', side, method } : null;
}

/**
 * A verified explicit provider method takes precedence. Otherwise infer only
 * from the canonical, phase-isolated Zizobet evidence supplied by settleMatch:
 * regulation score, a completed Dashboard ET boundary, and (when needed) the
 * separately stored shootout result with its exact pre-shootout baseline.
 * Missing boundaries, mismatched cumulative scores, or an unverified shootout
 * are deliberately unresolved.
 */
function verifiedDecision(result) {
  if (String(result?.source ?? '').toUpperCase() !== 'ZIZOBET') return null;
  let statistics = result?.statistics;
  if (typeof statistics === 'string') {
    try { statistics = JSON.parse(statistics); } catch { statistics = null; }
  }
  const explicit = statistics?.winningMethod ?? statistics?.winning_method;
  if (explicit?.verified === true &&
      String(explicit.source ?? '').toUpperCase() === 'ZIZOBET') {
    const side = sideOf(explicit.winnerSide ?? explicit.tieWinner ?? explicit.winner,
      result?.home_team, result?.away_team);
    const method = methodOf(explicit.method);
    return side && method ? { side, method } : null;
  }

  if (String(result?.source ?? '').toUpperCase() !== 'ZIZOBET') return null;

  const scopes = result?._periodScopes;
  if (scopes?.extraTimeDetected !== true) {
    const home = whole(result?.home_score);
    const away = whole(result?.away_score);
    if (home === null || away === null || home === away) return null;
    return { side: home > away ? 'home' : 'away', method: 'regular-time' };
  }

  // A displayed 120-minute clock or a transition to penalties is not enough.
  // Both explicit period boundaries and their confirmed Dashboard provenance
  // must be present before ET may determine this market.
  if (scopes.boundariesVerified !== true) return null;
  const periods = statistics?.periods;
  const regulationProof = periods?.regulation?._evidence ?? periods?.fullTime?._evidence;
  const extraTimeProof = periods?.extraTime?._evidence;
  if (regulationProof?.confirmed !== true ||
      String(regulationProof.source ?? '').toUpperCase() !== 'ZIZOBET_DASHBOARD' ||
      extraTimeProof?.confirmed !== true ||
      String(extraTimeProof.source ?? '').toUpperCase() !== 'ZIZOBET_DASHBOARD_PERIOD_DELTA') {
    return null;
  }

  const regulation = { home: whole(result?.home_score), away: whole(result?.away_score) };
  const extraTime = pair(periods?.extraTime?.score ?? periods?.extraTime?.goals);
  if (regulation.home === null || regulation.away === null || !extraTime) return null;

  const postExtraTimeHome = regulation.home + extraTime.home;
  const postExtraTimeAway = regulation.away + extraTime.away;
  const postExtraTimeResult = result?._postExtraTimeResult;
  if (String(postExtraTimeResult?.source ?? '').toUpperCase() !== 'ZIZOBET' ||
      whole(postExtraTimeResult?.home_score) !== postExtraTimeHome ||
      whole(postExtraTimeResult?.away_score) !== postExtraTimeAway) {
    return null;
  }

  if (postExtraTimeHome !== postExtraTimeAway) {
    return {
      side: postExtraTimeHome > postExtraTimeAway ? 'home' : 'away',
      method: 'overtime'
    };
  }

  const shootout = result?._penaltyShootout;
  if (String(shootout?.source ?? '').toUpperCase() !== 'ZIZOBET') return null;
  const penaltyHome = whole(shootout.home_score);
  const penaltyAway = whole(shootout.away_score);
  if (penaltyHome === null || penaltyAway === null || penaltyHome === penaltyAway ||
      whole(shootout.base_home_score) !== postExtraTimeHome ||
      whole(shootout.base_away_score) !== postExtraTimeAway) {
    return null;
  }
  return { side: penaltyHome > penaltyAway ? 'home' : 'away', method: 'penalties' };
}

export function gradeWinningMethod(line, result) {
  const contract = parseWinningMethod(line, {
    home: result?.home_team,
    away: result?.away_team
  });
  if (!contract) return null;
  const decision = verifiedDecision(result);
  if (!decision) return null;
  return contract.side === decision.side && contract.method === decision.method ? 'WON' : 'LOST';
}
