const safePair = value => {
  if (!value || value.home == null || value.home === '' ||
      value.away == null || value.away === '') return null;
  const home = Number(value.home);
  const away = Number(value.away);
  return Number.isSafeInteger(home) && home >= 0 &&
    Number.isSafeInteger(away) && away >= 0 ? { home, away } : null;
};

const difference = (current, baseline) => {
  if (!current || !baseline) return null;
  const home = current.home - baseline.home;
  const away = current.away - baseline.away;
  return home >= 0 && away >= 0 ? { home, away } : null;
};

const sumPair = (first, second) => first && second
  ? { home: first.home + second.home, away: first.away + second.away }
  : null;

const phaseOf = value => String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const isRegularPhase = value => ['firsthalf', 'secondhalf', 'first', 'second', 'h1', 'h2'].includes(phaseOf(value));
const isExtraTimePhase = value => [
  'extratime', 'aet', 'overtime', 'extratime1', 'et1',
  'extratime2', 'et2', 'firsthalfofextratime', 'secondhalfofextratime'
].includes(phaseOf(value));
const isPenaltyPhase = value => [
  'penalties', 'penalty', 'shootout', 'penaltyshootout',
  'penaltyshootoutphase', 'awaitingpenalty', 'awaitingpenalties'
].includes(phaseOf(value));

const ordered = rows => [...(rows ?? [])].sort((a, b) =>
  new Date(a.observedAt ?? 0).getTime() - new Date(b.observedAt ?? 0).getTime() ||
  Number(a.id ?? 0) - Number(b.id ?? 0)
);

function snapshotScope(snapshot) {
  if (!snapshot) return null;
  const score = safePair(snapshot.score);
  const corners = safePair(snapshot.corners);
  const yellow = safePair(snapshot.yellow);
  const red = safePair(snapshot.red);
  const cards = sumPair(yellow, red);
  const fouls = safePair(snapshot.fouls);
  return {
    score, goals: score, corners, yellow, red, cards, fouls,
    _evidence: {
      source: 'ZIZOBET_DASHBOARD',
      confirmed: true,
      snapshotId: snapshot.id ?? null,
      observedAt: snapshot.observedAt ?? null,
      phase: snapshot.phase ?? null,
      observedClockMinute: snapshot.observedClockMinute ?? null,
      observedClockSecond: snapshot.observedClockSecond ?? null
    }
  };
}

function subtractScope(finalSnapshot, regulationSnapshot) {
  if (!finalSnapshot || !regulationSnapshot) return null;
  const final = snapshotScope(finalSnapshot);
  const regulation = snapshotScope(regulationSnapshot);
  return {
    score: difference(final.score, regulation.score),
    goals: difference(final.score, regulation.score),
    corners: difference(final.corners, regulation.corners),
    yellow: difference(final.yellow, regulation.yellow),
    red: difference(final.red, regulation.red),
    cards: difference(final.cards, regulation.cards),
    fouls: difference(final.fouls, regulation.fouls),
    _evidence: {
      source: 'ZIZOBET_DASHBOARD_PERIOD_DELTA',
      confirmed: true,
      baselineSnapshotId: regulationSnapshot.id ?? null,
      finalSnapshotId: finalSnapshot.id ?? null,
      baselineObservedAt: regulationSnapshot.observedAt ?? null,
      finalObservedAt: finalSnapshot.observedAt ?? null,
      phase: finalSnapshot.phase ?? null
    }
  };
}

/**
 * Extra time is detected only from an explicit provider phase, never inferred
 * from a displayed minute. Its statistics are derived from the last verified
 * 90-minute Dashboard snapshot and the last verified extra-time snapshot.
 * If either boundary is missing, that period remains ungradeable.
 */
export function buildMatchPeriodScopes({ snapshots = [], events = [], observations = [] } = {}) {
  const orderedSnapshots = ordered(snapshots);
  const phaseRows = [...orderedSnapshots.map(row => row.phase),
    ...(events ?? []).map(row => row.phase), ...(observations ?? []).map(row => row.phase)];
  const extraTimeDetected = phaseRows.some(isExtraTimePhase);
  const penaltiesDetected = phaseRows.some(isPenaltyPhase);
  if (!extraTimeDetected && !penaltiesDetected) return {
    extraTimeDetected: false, penaltiesDetected: false, regulation: null,
    extraTime: null, penalties: null, regulationSnapshot: null,
    extraTimeSnapshot: null, penaltySnapshot: null, boundariesVerified: false
  };
  const extraMarkers = [...orderedSnapshots.filter(row => isExtraTimePhase(row.phase)),
    ...(events ?? []).filter(row => isExtraTimePhase(row.phase)),
    ...(observations ?? []).filter(row => isExtraTimePhase(row.phase))];
  const penaltyMarkers = [...orderedSnapshots.filter(row => isPenaltyPhase(row.phase)),
    ...(events ?? []).filter(row => isPenaltyPhase(row.phase)),
    ...(observations ?? []).filter(row => isPenaltyPhase(row.phase))];
  const markerTimes = [...extraMarkers, ...penaltyMarkers]
    .map(row => new Date(row.observedAt ?? 0).getTime())
    .filter(value => Number.isFinite(value) && value > 0);
  const firstLaterPhaseObservedAt = markerTimes.length ? Math.min(...markerTimes) : null;
  const regulationSnapshot = [...orderedSnapshots].reverse().find(row => {
    if (!isRegularPhase(row.phase) || row.observedClockMinute == null ||
        Number(row.observedClockMinute) < 90) return false;
    if (firstLaterPhaseObservedAt == null || row.observedAt == null) return true;
    return new Date(row.observedAt).getTime() <= firstLaterPhaseObservedAt;
  }) ?? null;
  // A transition into penalties is not proof that extra time reached its final whistle.
  const extraTimeSnapshot = extraTimeDetected
    ? [...orderedSnapshots].reverse().find(row => isExtraTimePhase(row.phase) &&
        (row.finished === true || row.observedClockMinute != null &&
         Number(row.observedClockMinute) >= 120)) ?? null
    : null;
  // The shootout delta needs a finished penalty-phase frame and a verified
  // baseline: the final ET frame, or the 90-minute frame in direct shootouts.
  const penaltySnapshot = penaltiesDetected
    ? [...orderedSnapshots].reverse().find(row => isPenaltyPhase(row.phase) && row.finished === true) ?? null
    : null;
  const regulation = snapshotScope(regulationSnapshot);
  const extraTime = extraTimeDetected ? subtractScope(extraTimeSnapshot, regulationSnapshot) : null;
  const penaltyBaselineSnapshot = extraTimeDetected ? extraTimeSnapshot : regulationSnapshot;
  const penalties = penaltySnapshot && penaltyBaselineSnapshot
    ? subtractScope(penaltySnapshot, penaltyBaselineSnapshot) : null;
  return {
    extraTimeDetected, penaltiesDetected, regulation, extraTime, penalties,
    regulationSnapshot: regulationSnapshot?.id ?? null,
    extraTimeSnapshot: extraTimeSnapshot?.id ?? null,
    penaltySnapshot: penaltySnapshot?.id ?? null,
    boundariesVerified: Boolean(!extraTimeDetected || regulationSnapshot && extraTimeSnapshot),
    penaltyBoundaryVerified: Boolean(penaltySnapshot && penaltyBaselineSnapshot)
  };
}

/**
 * For matches explicitly entering extra time, ordinary football markets are
 * evaluated against the verified 90-minute boundary. Missing 90-minute proof
 * deliberately clears the aggregate fields instead of leaking 120-minute
 * totals into regular-time bets.
 */
export function projectRegularTimeResult(result, scopes) {
  if (!result) return result;
  const extraTimeDetected = scopes?.extraTimeDetected === true;
  const penaltiesDetected = scopes?.penaltiesDetected === true;
  if (!extraTimeDetected && !penaltiesDetected) return result;
  const stats = (() => {
    const value = result.statistics;
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
    if (typeof value === 'string') { try { const parsed = JSON.parse(value); return parsed && typeof parsed === 'object' ? parsed : {}; } catch { return {}; } }
    return {};
  })();
  const nullPair = { home: null, away: null };
  const regular = {
    score: scopes.regulation?.score ?? nullPair, goals: scopes.regulation?.goals ?? nullPair,
    corners: scopes.regulation?.corners ?? nullPair, yellow: scopes.regulation?.yellow ?? nullPair,
    red: scopes.regulation?.red ?? nullPair, cards: scopes.regulation?.cards ?? nullPair,
    fouls: scopes.regulation?.fouls ?? nullPair,
    _evidence: scopes.regulation?._evidence ?? {source:'ZIZOBET_DASHBOARD',confirmed:false,reason:'MISSING_VERIFIED_90_MINUTE_SNAPSHOT'}
  };
  const extraTime = scopes.extraTime ?? {
    score:nullPair,goals:nullPair,corners:nullPair,yellow:nullPair,red:nullPair,cards:nullPair,fouls:nullPair,
    _evidence:{source:'ZIZOBET_DASHBOARD_PERIOD_DELTA',confirmed:false,reason:'MISSING_VERIFIED_EXTRA_TIME_BOUNDARY'}
  };
  const pairSum = (a,b) => !a || !b || a.home == null || a.away == null || b.home == null || b.away == null
    ? nullPair : {home:Number(a.home)+Number(b.home),away:Number(a.away)+Number(b.away)};
  const afterExtraTime = {
    score:pairSum(regular.score,extraTime.score),goals:pairSum(regular.goals,extraTime.goals),
    corners:pairSum(regular.corners,extraTime.corners),yellow:pairSum(regular.yellow,extraTime.yellow),
    red:pairSum(regular.red,extraTime.red),cards:pairSum(regular.cards,extraTime.cards),
    fouls:pairSum(regular.fouls,extraTime.fouls),
    _evidence:{
      source:'ZIZOBET_DASHBOARD_CUMULATIVE_AFTER_EXTRA_TIME',
      confirmed:Boolean(scopes.regulation?._evidence?.confirmed===true && scopes.extraTime?._evidence?.confirmed===true),
      regulationSnapshotId:scopes.regulationSnapshot??null,extraTimeSnapshotId:scopes.extraTimeSnapshot??null,
      reason:scopes.regulation?._evidence?.confirmed===true && scopes.extraTime?._evidence?.confirmed===true
        ?null:'MISSING_VERIFIED_90_OR_120_MINUTE_BOUNDARY'
    }
  };
  const penalties = scopes.penalties ?? {
    score:nullPair,goals:nullPair,corners:nullPair,yellow:nullPair,red:nullPair,cards:nullPair,fouls:nullPair,
    _evidence:{source:'ZIZOBET_DASHBOARD_PERIOD_DELTA',confirmed:false,reason:'MISSING_VERIFIED_PENALTY_PHASE_BOUNDARY'}
  };
  let projected=result;
  const periods={...(stats.periods??{})};
  if(extraTimeDetected){
    periods.regulation=regular;periods.fullTime=regular;periods.extraTime=extraTime;periods.afterExtraTime=afterExtraTime;
    projected={...projected,home_score:regular.score.home,away_score:regular.score.away,
      corners_home:regular.corners.home,corners_away:regular.corners.away,
      cards_home:regular.cards.home,cards_away:regular.cards.away,
      fouls_home:regular.fouls.home,fouls_away:regular.fouls.away};
  }
  if(penaltiesDetected)periods.penalties=penalties;
  return {...projected,statistics:{...stats,...(extraTimeDetected?{
    corners:regular.corners,yellow:regular.yellow,red:regular.red,cards:regular.cards,fouls:regular.fouls
  }:{}),periods},_periodScopes:scopes,
    ...(extraTimeDetected?{_regularTimeScopeReady:Boolean(scopes.regulationSnapshot)}:{})};
}
