import { useEffect, useMemo, useState } from 'react';
import { apiClient } from '../../api/client';
import {formatMatchMinute} from '../../utils/matchMinute.mjs';
import {
  AlertTriangle, RefreshCw, Calendar, Clock, User,
  CheckCircle2, XCircle, RotateCcw, ShieldCheck, Ticket,
  Search, History, Gauge, ChevronDown, ChevronUp
} from 'lucide-react';

type Pair = { home?: number | string | null; away?: number | string | null };
type PlacementSnapshot = {
  isLive?: boolean;
  capturedAt?: string;
  scoreHome?: number | string | null;
  scoreAway?: number | string | null;
  scoreObservedAt?: string | null;
  clockMilliseconds?: number | null;
  feedPhase?: string | null;
  counters?: Record<string, Pair | null>;
  statistics?: Record<string, Record<string, number | string | null> | null>;
};
type TimelineEvent = {
  id: string;
  provider?: string;
  kind: 'goal' | 'corner' | 'card' | 'foul' | string;
  team: 'home' | 'away' | string;
  minute: number;
  minuteLabel?: string | null;
  addedMinute?: number | null;
  seconds?: number | null;
  playerName?: string | null;
  cardColor?: string | null;
  ownGoal?: boolean | null;
  penalty?: boolean | null;
  phase?: string | null;
  verified?: boolean;
  displayOnly?: boolean;
  alsoReportedBy?: string[];
  sourceRefs?: { provider: string; eventId: string; displayOnly?: boolean }[];
};
type EventCoverage = {
  provider?: string;
  kind: string;
  throughMinute: number;
  complete: boolean;
  confirmed?: boolean;
  confirmedAt: string | null;
  countHome: number;
  countAway: number;
  cardColorsVerified?: boolean;
  dashboardCountHome?: number | null;
  dashboardCountAway?: number | null;
  dashboardYellowHome?: number | null;
  dashboardYellowAway?: number | null;
  dashboardRedHome?: number | null;
  dashboardRedAway?: number | null;
  dashboardCountComplete?: boolean;
  dashboardCountConfirmedAt?: string | null;
};
type DashboardObservation = {
  id: number;
  observationType?: 'event' | 'aggregate_dashboard_correction' | string;
  kind: 'goal' | 'corner' | 'card' | string;
  team: 'home' | 'away' | string;
  cardColor?: string | null;
  observedAt: string;
  observedClockMinute: number | null;
  observedClockSecond: number | null;
  beforeCount?: number;
  afterCount?: number;
  phase?: string | null;
  displayMinute?: number | null;
  minuteSource?: string | null;
  retractedAt?: string | null;
  retractionReason?: string | null;
  counterOrdinal: number;
  eventMinute: number | null;
  eventSeconds: number | null;
  providerEventId?: string | null;
  reason?: string | null;
  playerName?: string | null;
  supplementalPlayerName?: string | null;
  supplementalActorProvider?: string | null;
  supplementalVerified?: boolean;
  supplementalOwnGoal?: boolean | null;
  supplementalPenalty?: boolean | null;
  supplementalMethodProvider?: string | null;
  supplementalMethodVerified?: boolean;
  supplementalMethodConflict?: boolean;
  status: string;
  confirmationSource?: string | null;
  primarySource?: string | null;
  canonicalEventId?: string | null;
  finalConfirmation?: string | null;
  finalConfirmedAt?: string | null;
};
type PenaltyShootoutResult = {
  homeTeam: string;
  awayTeam: string;
  homeScore: number;
  awayScore: number;
  baseHomeScore?: number | null;
  baseAwayScore?: number | null;
  source: string;
  recordedAt?: string | null;
};
type ReviewItem = {
  penaltyShootoutResult?: PenaltyShootoutResult | null;
  finalCounters?: {
    corners?: Pair | null;
    cards?: Pair | null;
    statistics?: Record<string, Pair | null>;
    source?: string | null;
  } | null;
  lineId: string;
  ticketId: string;
  matchId: string;
  homeTeamName?: string | null;
  awayTeamName?: string | null;
  marketName: string;
  matchName: string;
  outcomeName: string;
  marketLine: string;
  lineStatus: string;
  ticketStatus: string;
  requiresReview: boolean;
  username: string | null;
  placedAt: string;
  stake: string | number;
  odds: string | number;
  potentialPayout?: string | number;
  notificationActive: boolean;
  noticeExpiresAt: string | null;
  finalScore: string | null;
  reason: string;
  conflicts?: Record<string, unknown> | null;
  placementSnapshot?: PlacementSnapshot | null;
  liveContract?: Record<string, any> | null;
  finalStatistics?: Record<string, any> | null;
  eventTimeline?: TimelineEvent[];
  eventCoverage?: EventCoverage[];
  dashboardObservations?: DashboardObservation[];
  eventTimelineSource?: string;
  canonicalMatchState?: Record<string, any> | null;
};
type Decision = { status: string; reason: string; source: string };

const labels: Record<string, string> = {
   YELLOW_RED_CARD_MANUAL_REVIEW: 'Karton i verdhë-kuq / karton i dytë i verdhë: kërkon kontroll manual',
  VOID_NEEDS_CONFIRMATION: 'E pavlefshme: kontrollo nëse anulimi ishte i justifikuar',
  CONFLICTING_API_STATISTICS: 'Mospërputhje mes burimeve të statistikave të ndeshjes',
  MISSING_EVENT_TIMELINE: 'Mungon kronologjia e ngjarjeve (gol, korner ose interval)',
  MISSING_GOAL_METHOD_EVIDENCE: 'Mungon prova e llojit të golit nga burimi kryesor (penallti, kokë ose këmbë)',
  NATIVE_CONTRACT_REVIEW: 'Tregu pranohet nga Zizobet, por kërkon rregull të verifikuar për shlyerje',
  MISSING_MARKET_STATISTICS: 'Mungojnë statistikat e nevojshme për mbylljen e tregut',
  UNRESOLVED_FINAL_SELECTION: 'Ndeshja ka përfunduar, por përzgjedhja ende nuk është zgjidhur automatikisht',
  MISSING_FINAL_RESULT: 'Mungon rezultati përfundimtar i konfirmuar nga burimi sportiv',
  AWAITING_RESULT: 'Në pritje të rezultatit ose provës së mjaftueshme nga burimi sportiv',
  FINAL_COUNTER_EVIDENCE_UNVERIFIED: 'Mungon konfirmimi i numëruesit final nga Dashboard dhe rezultati Zizobet',
  PERIOD_RESULT_OR_STATISTICS_UNVERIFIED: 'Mungojnë provat për rezultatin ose statistikat e periudhës përkatëse',
  PENALTY_SHOOTOUT_RESULT_UNVERIFIED: 'Mungon rezultati i veçantë i gjuajtjeve të penalltive',
  GOAL_ATTRIBUTION_UNVERIFIED: 'Mungon verifikimi i atributit të golit',
  EVENT_TIME_OR_PHASE_UNVERIFIED: 'Mungon minuta ose faza e verifikuar e ngjarjes',
  EVENT_ORDER_OR_COVERAGE_UNVERIFIED: 'Mungon rendi i plotë dhe i konfirmuar i ngjarjeve',
  EVENT_SECOND_OR_COVERAGE_UNVERIFIED: 'Mungon prova e ngjarjes së dytë ose mbulimi i intervalit',
  FIRST_HALF_EVENT_PHASE_OR_COVERAGE_UNVERIFIED: 'Mungon faza ose kronologjia e verifikuar e pjesës së parë',
  CARD_COLOR_OR_TIMELINE_UNVERIFIED: 'Mungon konfirmimi i ngjyrës së kartonit ose kronologjisë',
  PLAYER_IDENTITY_OR_PARTICIPATION_UNVERIFIED: 'Mungon verifikimi i lojtarit ose pjesëmarrjes së tij',
  NO_LIVE_CONTRACT: 'Marketit i mungon kontrata e strukturuar e shlyerjes',
  NO_SETTLEMENT_RULE: 'Marketit i mungon rregulli i shlyerjes',
};

const fresh: Decision = { status: 'PENDING', reason: '', source: '' };
const asNumber = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};
const money = (value: unknown) => Number(value || 0).toLocaleString('sq-AL', {
  minimumFractionDigits: 2, maximumFractionDigits: 2,
});
function formatDateTime(value?: string | null) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('sq-AL', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
}
function pairText(pair?: Pair | null) {
  const home = asNumber(pair?.home), away = asNumber(pair?.away);
  return home === null || away === null ? null : `${home} – ${away}`;
}
function eventPhaseLabel(phase?: string | null) {
  const labels: Record<string, string> = {
    first: 'Pjesa e parë', first_half: 'Pjesa e parë',
    second: 'Pjesa e dytë', second_half: 'Pjesa e dytë',
    extra_time: 'Koha shtesë', extra_time_1: 'Pjesa e parë e kohës shtesë',
    extra_time_2: 'Pjesa e dytë e kohës shtesë', penalties: 'Gjuajtjet e penalltive',
  };
  return phase ? labels[String(phase).toLowerCase()] ?? phase : null;
}
function eventTitle(event: TimelineEvent, ordinal?: number) {
  if (event.kind === 'goal' && String(event.phase ?? '').toLowerCase() === 'penalties')
    return ordinal ? `Gjuajtja e penalltive #${ordinal}` : 'Gjuajtje penalltish';
  if (event.kind === 'goal') return ordinal ? `Goli #${ordinal}` : event.ownGoal ? 'Autogol' : 'Gol';
  if (event.kind === 'corner') return ordinal ? `Korneri #${ordinal}` : 'Korner';
  if (event.kind === 'card') {
    const label = event.cardColor === 'red' ? 'Kartoni i kuq'
      : event.cardColor === 'yellow' ? 'Kartoni i verdhë' : 'Kartoni';
    return ordinal ? `${label} #${ordinal}` : label;
  }
  if (event.kind === 'foul') return ordinal ? `Faulli #${ordinal}` : 'Faull';
  return event.kind;
}
function eventRelation(event: TimelineEvent, snapshot?: PlacementSnapshot | null) {
  if (snapshot?.isLive === false) return 'Pas bastit';
  const clock = asNumber(snapshot?.clockMilliseconds);
  if (clock === null) return null;
  if (event.seconds != null && Number.isFinite(Number(event.seconds))) {
    const delta = Number(event.seconds) - clock / 1000;
    if (delta < -1) return 'Para bastit';
    if (delta > 1) return 'Pas bastit';
    return 'Rreth momentit të bastit';
  }
  const betMinute = Math.floor(clock / 60000);
  if (event.minute < betMinute) return 'Para bastit';
  if (event.minute > betMinute) return 'Pas bastit';
  return 'E njëjta minutë';
}
function eventMinuteLabel(event: TimelineEvent) {
  const saved = String(event.minuteLabel ?? '').trim();
  if (saved) return saved;
  return formatMatchMinute(event.minute, event.phase);
}
function eventTime(event: TimelineEvent) {
  const seconds = event.seconds != null
    ? ' · ' + Math.floor(Number(event.seconds) % 60).toString().padStart(2, '0') + 's' : '';
  return eventMinuteLabel(event) + "'" + seconds;
}
function statusText(status: string) {
  return ({
    WON: 'Fituese',
    LOST: 'Humbëse',
    VOID: 'E pavlefshme',
    PENDING: 'Në pritje',
    CANCELLED: 'Anuluar',
    REVERTED: 'Rikthyer',
    CASHED_OUT: 'Cash Out',
  } as Record<string, string>)[status] ?? status;
}

function PlacementEvidence({ item }: { item: ReviewItem }) {
  const snapshot = item.placementSnapshot ?? (item.liveContract?.acceptedLiveSnapshot as PlacementSnapshot | undefined) ?? null;
  const contract = item.liveContract as any;
  const baseline = contract?.entryBaseline as Pair | undefined;
  const scoreHome = asNumber(snapshot?.scoreHome) ?? asNumber(baseline?.home);
  const scoreAway = asNumber(snapshot?.scoreAway) ?? asNumber(baseline?.away);
  const score = scoreHome !== null && scoreAway !== null ? `${scoreHome} – ${scoreAway}`
    : snapshot?.isLive === false ? '0 – 0' : null;
  const minute = asNumber(snapshot?.clockMilliseconds);
  const counters = snapshot?.counters ?? {};
  const statistics = snapshot?.statistics ?? {};
  const home = (statistics.home ?? {}) as Record<string, number | string | null>;
  const away = (statistics.away ?? {}) as Record<string, number | string | null>;
  const totalCards = (side: Record<string, any>) => {
    const yellow = asNumber(side.yellow), red = asNumber(side.red);
    return yellow === null && red === null ? null : (yellow ?? 0) + (red ?? 0);
  };
  const goalBaseline = contract?.event === 'goal' ? pairText(contract?.entryBaseline) : null;
  const metricRows: { label: string; value: string | null }[] = [
    { label: 'Golat', value: score ?? (snapshot?.isLive === false ? pairText(counters.goal) : goalBaseline) },
    { label: 'Kornerat', value: pairText(counters.corner) ?? pairText({ home: home.corners, away: away.corners }) },
    { label: 'Kartona gjithsej', value: pairText(counters.card) ?? pairText({ home: totalCards(home), away: totalCards(away) }) },
    { label: 'Faulle', value: pairText(counters.foul) ?? pairText({ home: home.fouls, away: away.fouls }) },
  ];
  const extraStats = [
    ['Gjuajtje', 'shots'], ['Gjuajtje në kuadrat', 'shotsOnTarget'],
    ['Pozicion', 'possession'], ['Jashtë loje', 'offsides'],
    ['Kartona të verdhë', 'yellow'], ['Kartona të kuq', 'red'],
  ] as const;
  const finalStatistics = item.finalCounters?.statistics ?? item.finalStatistics ?? {};
  const finalRows = [
    { label: 'Kornera', value: pairText(item.finalCounters?.corners) },
    { label: 'Kartona', value: pairText(item.finalCounters?.cards) },
    { label: 'Gjuajtje', value: pairText(finalStatistics.shots) },
    { label: 'Gjuajtje në kuadrat', value: pairText(finalStatistics.shotsOnTarget) },
    { label: 'Faulle', value: pairText(finalStatistics.fouls) },
    { label: 'Jashtë loje', value: pairText(finalStatistics.offsides) },
  ].filter(row => row.value !== null);
  const otherRows = extraStats.map(([label, key]) => {
    const value = pairText({ home: home[key], away: away[key] });
    return { label, value: key === 'possession' && value ? value.replace(' – ', '% – ') + '%' : value };
  }).filter(row => row.value !== null);

  return (
    <section className="rounded-xl border border-tertiary bg-primary/60 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-bold text-white">
          <Gauge size={16} className="text-sky-400" />
          Gjendja në momentin e bastit
        </div>
        <span className="text-[11px] text-text-secondary">
          {snapshot?.capturedAt ? `Snapshot: ${formatDateTime(snapshot.capturedAt)}` : 'Snapshot historik'}
        </span>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-lg border border-tertiary bg-secondary/70 p-3">
          <div className="text-[10px] uppercase tracking-wider text-text-secondary">Rezultati në vendosje</div>
          <div className="mt-1 text-2xl font-black tabular-nums text-white">{score ?? 'Nuk ruhet'}</div>
        </div>
        <div className="rounded-lg border border-tertiary bg-secondary/70 p-3">
          <div className="text-[10px] uppercase tracking-wider text-text-secondary">Minuta në vendosje</div>
          <div className="mt-1 text-lg font-bold tabular-nums text-white">
            {minute === null ? 'Nuk ruhet' : `${Math.floor(minute / 60000)}′`}
          </div>
          <div className="text-[11px] text-text-secondary">{snapshot?.feedPhase ?? 'Faza nuk ruhet'}</div>
        </div>
        <div className="rounded-lg border border-tertiary bg-secondary/70 p-3">
          <div className="text-[10px] uppercase tracking-wider text-text-secondary">Rezultati final</div>
          <div className="mt-1 text-lg font-bold tabular-nums text-white">{item.finalScore ?? 'Ende pa rezultat'}</div>
        </div>
      </div>
      <div>
        <div className="mb-2 text-[10px] font-bold uppercase tracking-wider text-text-secondary">Numëruesit në vendosje</div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {metricRows.map(row => (
            <div key={row.label} className="rounded-lg border border-tertiary/80 bg-secondary/50 px-3 py-2">
              <div className="text-[10px] text-text-secondary">{row.label}</div>
              <div className="mt-0.5 text-sm font-bold tabular-nums text-white">{row.value ?? 'Pa të dhëna'}</div>
            </div>
          ))}
        </div>
      </div>
      {otherRows.length > 0 && (
        <div>
          <div className="mb-2 text-[10px] font-bold uppercase tracking-wider text-text-secondary">Statistika shtesë në vendosje</div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {otherRows.map(row => (
              <div key={row.label} className="flex items-center justify-between gap-2 rounded-lg border border-tertiary/80 bg-secondary/50 px-3 py-2">
                <span className="text-[11px] text-text-secondary">{row.label}</span>
                <span className="text-xs font-bold tabular-nums text-white">{row.value}</span>
              </div>
            ))}
          </div>
        </div>
      )}
      {finalRows.length > 0 && (
        <div>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="text-[10px] font-bold uppercase tracking-wider text-text-secondary">Statistika finale të arkivuara</div>
            <span className="text-[10px] text-text-secondary">Burimi: {item.finalCounters?.source ?? 'I panjohur'}</span>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {finalRows.map(row => (
              <div key={row.label} className="flex items-center justify-between gap-2 rounded-lg border border-tertiary/80 bg-secondary/50 px-3 py-2">
                <span className="text-[11px] text-text-secondary">{row.label}</span>
                <span className="text-xs font-bold tabular-nums text-white">{row.value}</span>
              </div>
            ))}
          </div>
        </div>
      )}
      {!snapshot && (
        <p className="rounded-lg border border-amber-500/25 bg-amber-500/5 px-3 py-2 text-xs text-amber-200">
          Për këtë biletë historike nuk është ruajtur snapshot-i i plotë në momentin e vendosjes. Vlerat që mungojnë nuk plotësohen me hamendësime.
        </p>
      )}
    </section>
  );
}

function MatchTimeline({ item }: { item: Pick<ReviewItem, 'matchName' | 'homeTeamName' | 'awayTeamName' | 'eventTimeline' | 'eventCoverage' | 'dashboardObservations' | 'penaltyShootoutResult' | 'placementSnapshot' | 'liveContract' | 'canonicalMatchState'> }) {
  const canonicalEvidence = item.canonicalMatchState?.evidence;
  const events = item.canonicalMatchState?.events ?? canonicalEvidence?.timeline ?? item.eventTimeline ?? [];
  const snapshot = item.placementSnapshot ?? (item.liveContract?.acceptedLiveSnapshot as PlacementSnapshot | undefined) ?? null;
  const coverage = canonicalEvidence?.eventCoverage
    ? Object.values(canonicalEvidence.eventCoverage) as EventCoverage[]
    : item.eventCoverage ?? [];
  const canonicalDashboardObservations = canonicalEvidence?.dashboardObservations;
  const dashboardObservations = Array.isArray(canonicalDashboardObservations) && canonicalDashboardObservations.length > 0
    ? canonicalDashboardObservations : item.dashboardObservations ?? [];
  const supplementalStatistics = Array.isArray(canonicalEvidence?.supplementalStatistics)
    ? canonicalEvidence.supplementalStatistics : [];
  const coverageLabels: Record<string, string> = { goal: 'Gola', corner: 'Kornera', card: 'Kartona', foul: 'Faulle' };
  const providerLabels: Record<string, string> = {
    zizobet: 'ZIZOBET · burimi kryesor',
    'zizobet-dashboard': 'ZIZOBET DASHBOARD · numëruesi kryesor',
    livescore: 'LIVESCORE · verifikim alternativ',
    cloudbet: 'CLOUDBET · verifikim alternativ',
    worldcup26: 'WORLDCUP26 · arkiv alternativ'
  };
  const providers = [...new Set([
    ...coverage.map(entry => String(entry.provider ?? 'zizobet').toLowerCase()),
    ...events.map(event => String(event.provider ?? 'zizobet').toLowerCase()),
  ])].sort((a,b) => (a === 'zizobet' ? -1 : b === 'zizobet' ? 1 : a.localeCompare(b)));
  const eventOrdinals = new Map<string, number>();
  const scoreAfterGoal = new Map<string, string>();
  for (const provider of providers) {
    const sourceEvents = events.filter(event => String(event.provider ?? 'zizobet').toLowerCase() === provider);
    const sourceCoverage = coverage.filter(entry => String(entry.provider ?? 'zizobet').toLowerCase() === provider);
    for (const kind of ['goal', 'corner', 'card', 'foul']) {
      const proof = sourceCoverage.find(entry => entry.kind === kind);
      const kindEvents = sourceEvents.filter(event => event.kind === kind);
      if (proof?.confirmed && proof.complete &&
          proof.countHome + proof.countAway === kindEvents.length && kindEvents.length > 0) {
        kindEvents.forEach((event, index) => eventOrdinals.set(provider + ':' + event.id, index + 1));
        if (kind === 'goal' && !kindEvents.some(event => event.ownGoal === true)) {
          let homeGoals = 0, awayGoals = 0;
          for (const event of kindEvents) {
            if (event.team === 'home') homeGoals++;
            else if (event.team === 'away') awayGoals++;
            scoreAfterGoal.set(provider + ':' + event.id, `${homeGoals} – ${awayGoals}`);
          }
        }
      }
    }
  }

  return (
    <section className="rounded-xl border border-tertiary bg-primary/60 p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-bold text-white">
          <History size={16} className="text-sky-400" />
          Kronologjia e ndeshjes
        </div>
        <span className="text-[11px] text-text-secondary">{events.length} ngjarje të arkivuara</span>
      </div>
      {providers.length > 0 ? providers.map(provider => {
        const sourceEvents = events.filter(event => String(event.provider ?? 'zizobet').toLowerCase() === provider);
        const sourceCoverage = coverage.filter(entry => String(entry.provider ?? 'zizobet').toLowerCase() === provider);
        return (
          <div key={provider} className="space-y-3 rounded-lg border border-tertiary/70 bg-secondary/30 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold text-white">{providerLabels[provider] ?? provider.toUpperCase()}</span>
              <span className="text-[10px] text-text-secondary">{sourceEvents.length} ngjarje</span>
            </div>
            {sourceCoverage.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {sourceCoverage.map(entry => (
                  <span key={provider + ':' + entry.kind} className="inline-flex items-center gap-1.5 rounded-md border border-tertiary bg-primary/70 px-2 py-1 text-[10px] text-text-secondary">
                    <span className="font-semibold text-white">{coverageLabels[entry.kind] ?? entry.kind}</span>
                    <span>{provider === 'zizobet-dashboard' &&
                      entry.dashboardCountHome != null && entry.dashboardCountAway != null
                        ? entry.dashboardCountHome + '–' + entry.dashboardCountAway
                        : entry.countHome + '–' + entry.countAway}</span>
                    {entry.throughMinute != null && <span>deri në {entry.throughMinute}′</span>}
                    {provider === 'zizobet-dashboard' ? (
                      <span className={entry.dashboardCountComplete && entry.dashboardCountConfirmedAt
                        ? 'text-emerald-300' : 'text-amber-300'}>
                        {entry.dashboardCountComplete && entry.dashboardCountConfirmedAt
                          ? 'Numëruesi final i konfirmuar' : 'Numëruesi final i pakonfirmuar'}
                      </span>
                    ) : (
                      <>
                        <span className={entry.complete ? 'text-emerald-300' : 'text-amber-300'}>{entry.complete ? 'Kronologjia e plotë' : 'Kronologjia pjesore'}</span>
                        <span className={entry.confirmed ? 'text-emerald-300' : 'text-amber-300'}>{entry.confirmed ? 'Konfirmuar' : 'Pakonfirmuar'}</span>
                      </>
                    )}
                    {entry.cardColorsVerified !== undefined && (
                      <span className={entry.cardColorsVerified ? 'text-emerald-300' : 'text-amber-300'}>
                        {entry.cardColorsVerified ? 'Ngjyra të verifikuara' : 'Ngjyra të paverifikuara'}
                      </span>
                    )}
                  </span>
                ))}
              </div>
            )}
            {sourceEvents.length > 0 ? (
              <div className="relative space-y-2 before:absolute before:bottom-3 before:left-[17px] before:top-3 before:w-px before:bg-tertiary">
                {sourceEvents.map(event => {
                  const key = provider + ':' + event.id;
                  const relation = eventRelation(event, snapshot);
                  const isHome = event.team === 'home';
                  return (
                    <div key={key} className="relative flex items-start gap-3">
                      <span className="z-10 flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-tertiary bg-primary text-[10px] font-black tabular-nums text-white">
                        {eventMinuteLabel(event)}′
                      </span>
                      <div className="min-w-0 flex-1 rounded-lg border border-tertiary/80 bg-primary/70 px-3 py-2">
                        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                          <span className="text-xs font-bold text-white">{eventTitle(event, eventOrdinals.get(key))}</span>
                          <span className="text-[10px] text-text-secondary">{eventTime(event)}</span>
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-text-secondary">
                          <span>{isHome ? (item.homeTeamName || 'Vendasit') : (item.awayTeamName || 'Miqtë')}</span>
                          {scoreAfterGoal.has(key) && (
                            <span className="font-semibold text-white">Rezultati: {scoreAfterGoal.get(key)}</span>
                          )}
                          {event.playerName && <span className="font-medium text-white">{event.playerName}</span>}
                          {event.ownGoal === true && <span>Autogol</span>}
                          {event.penalty === true && <span>Penallti</span>}
                          {event.cardColor && <span>{event.cardColor === 'red' ? 'I kuq' : 'I verdhë'}</span>}
                          {event.phase && <span>· {eventPhaseLabel(event.phase)}</span>}
                          {relation && (
                            <span className={relation === 'Pas bastit' ? 'font-semibold text-emerald-300' : 'text-sky-300'}>
                              · {relation}
                            </span>
                          )}
                          <span className={event.verified ? 'text-emerald-300' : 'text-amber-300'}>
                            · {event.verified ? 'E konfirmuar nga burimi kryesor' : 'E arkivuar, pa konfirmim'}
                          </span>
                          {!!event.alsoReportedBy?.length && (
                            <span className="text-sky-300" title={(event.sourceRefs ?? []).map(ref => ref.provider + ':' + ref.eventId).join(' · ')}>
                              · Raportuar gjithashtu nga: {[...new Set(event.alsoReportedBy)].map(source =>
                                providerLabels[source] ?? source.toUpperCase()
                              ).join(', ')}
                            </span>
                          )}
                          {event.displayOnly === true && (
                            <span className="text-amber-300">· Vetëm referencë, jo provë shlyerjeje</span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="rounded-md border border-dashed border-tertiary px-3 py-2 text-[11px] text-text-secondary">
                Nuk ka ngjarje të ruajtura nga ky burim për këtë lloj kronologjie.
              </p>
            )}
          </div>
        );
      }) : (
        <div className="rounded-lg border border-amber-500/25 bg-amber-500/5 px-3 py-3">
          <div className="text-xs font-semibold text-amber-200">Nuk ka kronologji të arkivuara për këtë ndeshje.</div>
          <p className="mt-1 text-[11px] text-text-secondary">
            Kjo nuk provon se nuk pati ngjarje. Pa një kronologji të verifikuar, tregjet që varen nga renditja mbeten në pritje.
          </p>
        </div>
      )}
      {supplementalStatistics.length > 0 && (
        <section className="rounded-lg border border-sky-500/25 bg-sky-500/5 p-3 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-bold text-white">Statistikat e raportuara nga burimet alternative</div>
            <span className="text-[10px] text-amber-200">Nuk zëvendësojnë statistikat Zizobet dhe nuk shlyejnë bileta</span>
          </div>
          {supplementalStatistics.map((source: any) => {
            const labels: Record<string, string> = {
              corners: 'Kornera', yellow: 'Kartona të verdhë', red: 'Kartona të kuq',
              cards: 'Gjithsej kartona', fouls: 'Faulle', shots: 'Gjuajtje',
              shotsOnTarget: 'Gjuajtje në kuadrat', possession: 'Mbajtja e topit',
              goalKicks: 'Goditje nga porta',
            };
            const rows = Object.entries(source.statistics ?? {}).filter(([, value]: [string, any]) =>
              value && value.home != null && value.away != null
            );
            return (
              <div key={source.provider + ':' + source.fixtureId} className="rounded-md border border-tertiary bg-primary/70 p-2 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-bold text-white">{providerLabels[String(source.provider).toLowerCase()] ?? String(source.provider).toUpperCase()}</span>
                  <span className="text-[10px] text-text-secondary">
                    {source.observedAt ? 'Lexuar: ' + formatDateTime(source.observedAt) : ''}
                    {source.fixtureId ? ' · ID provider: ' + source.fixtureId : ''}
                  </span>
                </div>
                {source.score && source.score.home != null && source.score.away != null && (
                  <div className="text-[11px] text-text-secondary">
                    Rezultati i raportuar nga provider-i: <span className="font-semibold text-white">{source.score.home}–{source.score.away}</span>
                  </div>
                )}
                {rows.length > 0 ? (
                  <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
                    {rows.map(([key, value]: [string, any]) => (
                      <div key={key} className="rounded border border-tertiary/70 bg-secondary/40 px-2 py-1.5">
                        <div className="text-[10px] text-text-secondary">{labels[key] ?? key}</div>
                        <div className="text-xs font-bold tabular-nums text-white">{value.home}–{value.away}</div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-[10px] text-text-secondary">Ky provider nuk raportoi statistika aggregate të lexueshme për këtë ndeshje.</p>
                )}
                <p className="text-[10px] text-amber-200">Snapshot informues · Scope: ndeshja sipas provider-it · Jo burim autoritativ për settlement</p>
              </div>
            );
          })}
        </section>
      )}
      {item.penaltyShootoutResult && (
        <section className="rounded-lg border border-sky-500/30 bg-sky-500/5 p-3 space-y-2">
          <div className="text-xs font-bold text-white">Rezultati i serisë së penalltive</div>
          <div className="text-lg font-black tabular-nums text-white">
            {item.penaltyShootoutResult.homeTeam} {item.penaltyShootoutResult.homeScore} – {item.penaltyShootoutResult.awayScore} {item.penaltyShootoutResult.awayTeam}
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-text-secondary">
            {item.penaltyShootoutResult.baseHomeScore != null && item.penaltyShootoutResult.baseAwayScore != null && (
              <span>Rezultati para penalltive: {item.penaltyShootoutResult.baseHomeScore}–{item.penaltyShootoutResult.baseAwayScore}</span>
            )}
            <span>Burimi: {item.penaltyShootoutResult.source}</span>
            {item.penaltyShootoutResult.recordedAt && <span>Regjistruar: {formatDateTime(item.penaltyShootoutResult.recordedAt)}</span>}
          </div>
        </section>
      )}
      <section className="rounded-lg border border-tertiary bg-secondary/50 p-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-bold text-white">Vëzhgimet e Dashboard-it Zizobet</div>
          <span className="text-[10px] text-text-secondary">{dashboardObservations.length} regjistrime</span>
        </div>
        {dashboardObservations.length > 0 ? (
          <div className="space-y-2">
            <p className="text-[10px] text-text-secondary">
              Këto janë prova të lexuara nga Dashboard-i, jo evente të dyta në kronologjinë kanonike.
            </p>
            {dashboardObservations.map(observation => {
              const labels: Record<string, string> = {
                provisional: 'E përkohshme · në pritje të Timeline',
                'timeline-confirmed': 'Konfirmuar nga Timeline',
                'confirmed-by-stable-dashboard': 'Konfirmuar nga snapshot i qëndrueshëm i Dashboard-it',
                'confirmed-by-final-result': 'Konfirmuar nga RESULT_FT + statistikat finale',
                reversed: 'U korrigjua / u hoq nga Dashboard',
                conflict: 'Mospërputhje · kërkon kontroll manual',
                'manual-review': 'Kontroll manual',
              };
              const status = String(observation.status ?? 'provisional');
              const statusClass = status === 'timeline-confirmed' || status === 'confirmed-by-final-result' || status === 'confirmed-by-stable-dashboard'
                ? 'text-emerald-300'
                : status === 'conflict' || status === 'reversed' || status === 'manual-review'
                  ? 'text-rose-300' : 'text-amber-300';
              const kindLabel = observation.kind === 'goal' ? 'Gol'
                : observation.kind === 'corner' ? 'Korner'
                  : observation.kind === 'card'
                    ? (observation.cardColor === 'red' ? 'Kartoni i kuq'
                      : observation.cardColor === 'yellow' ? 'Kartoni i verdhë' : 'Karton')
                    : observation.kind;
              const aggregateCorrection = observation.observationType === 'aggregate_dashboard_correction';
              const timelineProof = coverage.find(entry => String(entry.provider ?? '').toLowerCase() === 'zizobet' && entry.kind === observation.kind);
              const dashboardProof = coverage.find(entry => String(entry.provider ?? '').toLowerCase() === 'zizobet-dashboard' && entry.kind === observation.kind);
              const timelineSideCount = timelineProof ? asNumber(observation.team === 'home' ? timelineProof.countHome : timelineProof.countAway) : null;
              const timelineExpectedCount = observation.kind === 'card'
                ? observation.cardColor ? null
                  : asNumber(observation.team === 'home' ? dashboardProof?.dashboardCountHome : dashboardProof?.dashboardCountAway)
                : asNumber(observation.afterCount);
              const timelineGap = aggregateCorrection && timelineSideCount !== null && timelineExpectedCount !== null
                ? timelineExpectedCount - timelineSideCount : null;
              const aggregateReasons: Record<string, string> = {
                first_dashboard_snapshot_has_no_zero_baseline: 'Monitorimi filloi pasi ndeshja ishte live; nuk ekzistonte një snapshot fillestar me zero.',
                dashboard_counter_baseline_missing: 'Snapshot-i paraardhës i Dashboard-it nuk kishte këtë numërues.',
                dashboard_counter_jump_missing_intermediate_snapshots: 'Numëruesi u rrit me disa njësi ndërmjet snapshot-eve; minutat individuale nuk mund të nxirren.',
                counter_decreased_without_matching_dashboard_event: 'Numëruesi u ul pa një ngjarje individuale përkatëse në arkiv.',
              };
              const shootoutBase = observation.team === 'home'
                ? item.penaltyShootoutResult?.baseHomeScore : item.penaltyShootoutResult?.baseAwayScore;
              const shootoutOrdinal = observation.phase === 'penalties' && shootoutBase != null
                ? observation.counterOrdinal - shootoutBase : null;
              const eventLabel = observation.kind === 'goal' && observation.phase === 'penalties'
                ? (shootoutOrdinal != null && shootoutOrdinal > 0
                  ? 'Penallti #' + shootoutOrdinal : 'Gjuajtje penalltish')
                : aggregateCorrection
                  ? 'Korrigjim agregat · ' + kindLabel
                  : kindLabel + ' #' + observation.counterOrdinal;
              const clockMinute = observation.observedClockMinute;
              const clockSecond = observation.observedClockSecond;
              const observedClock = clockMinute == null ? 'Ora nuk u ruajt'
                : formatMatchMinute(clockMinute, observation.phase) + "'" +
                  (clockSecond == null ? '' : ':' + String(clockSecond).padStart(2, '0'));
              const eventTime = observation.eventMinute == null ? null
                : formatMatchMinute(observation.eventMinute, observation.phase) + "'" +
                  (observation.eventSeconds == null ? '' : ':' + String(Math.floor(observation.eventSeconds) % 60).padStart(2, '0'));
              return (
                <div key={observation.id} className="rounded-md border border-tertiary bg-primary/70 px-3 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold text-white">
                      {eventLabel} · {observation.team === 'home'
                        ? item.homeTeamName || 'Vendasit' : item.awayTeamName || 'Miqtë'}
                    </span>
                    <span className="text-[10px] tabular-nums text-white">
                      Dashboard: {observedClock}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px]">
                    <span className={statusClass}>{labels[status] ?? status}</span>
                    <span className="text-text-secondary">Vërejtur: {formatDateTime(observation.observedAt)}</span>
                    {eventTime && <span className="text-emerald-200">Koha e ngjarjes: {eventTime}</span>}
                    {aggregateCorrection && (
                      <span className="text-amber-200">
                        Numëruesi: {observation.beforeCount ?? '—'} → {observation.afterCount ?? '—'}.
                        Ngjarjet individuale nuk u hamendësuan.
                      </span>
                    )}
                    {aggregateCorrection && observation.reason && (
                      <span className="text-text-secondary">Arsyeja: {aggregateReasons[observation.reason] ?? observation.reason}</span>
                    )}
                    {aggregateCorrection && timelineSideCount !== null && timelineExpectedCount !== null && (
                      <span className={timelineGap === 0 && timelineProof?.complete === true ? 'text-emerald-200' : 'text-amber-200'}>
                        Timeline: {timelineSideCount}/{timelineExpectedCount} {coverageLabels[observation.kind] ?? observation.kind}
                        {timelineGap > 0 ? ` · mungojnë ${timelineGap}` : timelineGap < 0 ? ` · ${Math.abs(timelineGap)} më shumë se Dashboard-i` : timelineProof?.complete !== true ? ' · totali përputhet, por kronologjia nuk është konfirmuar' : ' · përputhet'}.
                      </span>
                    )}
                    {aggregateCorrection && (timelineSideCount === null || timelineExpectedCount === null) && (
                      <span className="text-amber-200">Timeline: nuk ka ende numërues të krahasueshëm për këtë kategori.</span>
                    )}
                    {observation.phase && <span className="text-text-secondary">Faza: {eventPhaseLabel(observation.phase)}</span>}
                    {observation.retractionReason && (
                      <span className="text-rose-200">Korrigjimi: {observation.retractionReason}</span>
                    )}
                    {observation.retractedAt && (
                      <span className="text-text-secondary">U tërhoq: {formatDateTime(observation.retractedAt)}</span>
                    )}
                    {(observation.playerName || observation.supplementalPlayerName) && (
                      <span className="text-white">
                        {observation.playerName || observation.supplementalPlayerName}
                        {!observation.playerName && observation.supplementalPlayerName && (
                          <span className="ml-1 text-text-secondary">
                            ({observation.supplementalActorProvider?.toUpperCase() || 'API'} · emër ndihmës)
                          </span>
                        )}
                      </span>
                    )}
                    {observation.providerEventId && <span className="text-text-secondary">ID: {observation.providerEventId}</span>}
                    {observation.confirmationSource && <span className="text-text-secondary">Prova: {observation.confirmationSource}</span>}
                    {observation.primarySource && <span className="text-text-secondary">Burimi parësor: {observation.primarySource}</span>}
                    {observation.canonicalEventId && <span className="text-text-secondary">ID kanonike: {observation.canonicalEventId}</span>}
                    {observation.finalConfirmation && <span className="text-emerald-200">Konfirmim final: {observation.finalConfirmation}</span>}
                    {observation.finalConfirmedAt && <span className="text-text-secondary">Konfirmuar më: {formatDateTime(observation.finalConfirmedAt)}</span>}
                    {observation.supplementalMethodVerified && (
                      <span className={observation.supplementalMethodConflict ? 'text-rose-200' : 'text-sky-200'}>
                        Metoda nga {observation.supplementalMethodProvider?.toUpperCase() || 'API'}:
                        {observation.supplementalOwnGoal === true ? ' autogol'
                          : observation.supplementalPenalty === true ? ' gol nga penalltia'
                            : ' gol i zakonshëm'}
                        {observation.supplementalMethodConflict ? ' · mospërputhje me Zizobet' : ' · provë plotësuese'}
                      </span>
                    )}
                    {observation.eventMinute == null && (status === 'confirmed-by-final-result' || status === 'provisional') &&
                      <span className="text-text-secondary">Minuta reale e eventit nuk u dha nga Timeline.</span>}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="text-[11px] text-text-secondary">
            Nuk ka vëzhgime të ruajtura nga Dashboard-i për këtë ndeshje.
          </p>
        )}
      </section>
      <p className="text-[10px] leading-relaxed text-text-secondary">
        ZIZOBET mbetet burimi kryesor. LiveScore, Cloudbet, WorldCup26 dhe BSD shfaqen veçmas si burime ndihmëse; kronologjia e tyre përdoret për verifikim vetëm kur përputhet me ndeshjen dhe numëruesit ZIZOBET. Ngjarjet e burimeve të ndryshme nuk bashkohen në një kronologji të vetme.
      </p>
    </section>
  );
}

export default function ManualReviewQueue({ onlyLineId, onSaved }: { onlyLineId?: string; onSaved?: () => void } = {}) {
  const [approval, setApproval] = useState<{ item: ReviewItem; decision: Decision } | null>(null);
  const [items, setItems] = useState<ReviewItem[]>([]);
  const [decisions, setDecisions] = useState<Record<string, Decision>>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [hasMore, setHasMore] = useState(false);
  const [nextOffset, setNextOffset] = useState(0);
  const [expandedItems, setExpandedItems] = useState<Record<string, boolean>>({});
  const [allTickets, setAllTickets] = useState<any[]>([]);
  const [allTicketsError, setAllTicketsError] = useState('');
  const [allTicketsOffset,setAllTicketsOffset]=useState(0);
  const [allTicketsHasMore,setAllTicketsHasMore]=useState(false);
  const [allTicketsLoading,setAllTicketsLoading]=useState(false);
  const [expandedMatchId, setExpandedMatchId] = useState<string | null>(null);

  async function loadAllTickets(append=false) {
    if (onlyLineId || allTicketsLoading) return;
    const pageSize=30,offset=append?allTicketsOffset:0;
    setAllTicketsLoading(true);
    try {
      const response=await apiClient.get('/admin/tickets',{params:{limit:pageSize,offset}});
      const rows=Array.isArray(response.data)?response.data:[];
      setAllTickets(previous=>{
        if(!append)return rows;
        const seen=new Set(previous.map(ticket=>String(ticket.id)));
        return [...previous,...rows.filter(ticket=>!seen.has(String(ticket.id)))];
      });
      const next=offset+rows.length;
      setAllTicketsOffset(next);
      setAllTicketsHasMore(rows.length===pageSize);
      setAllTicketsError('');
    } catch (e: any) {
      setAllTicketsError(e.response?.data?.message ?? 'Biletat nuk u ngarkuan.');
    } finally {
      setAllTicketsLoading(false);
    }
  }

  async function load(append = false) {
    setRefreshing(true);
    const offset = append ? nextOffset : 0;
    try {
      const res = await apiClient.get('/admin/settlement-review-queue', { params: { limit: 50, offset } });
      const incoming: ReviewItem[] = Array.isArray(res.data?.items)
        ? res.data.items.filter((item: ReviewItem) => !onlyLineId || item.lineId === onlyLineId)
        : [];
      setItems(previous => {
        if (append) {
          const seen = new Set(previous.map(item => item.lineId));
          return [...previous, ...incoming.filter(item => !seen.has(item.lineId))];
        }
        return incoming;
      });
      setNextOffset(Number(res.data?.nextOffset ?? (offset + incoming.length)));
      setHasMore(res.data?.hasMore === true);
      setError('');
    } catch (e: any) {
      setError(e.response?.data?.message ?? 'Lista e verifikimeve nuk u ngarkua.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }

  useEffect(() => {
    void load();
    void loadAllTickets();
  }, [onlyLineId]);

  const visibleItems = useMemo(() => {
    const term = search.trim().toLowerCase();
    return items.filter(item => {
      if (statusFilter !== 'ALL' && item.lineStatus !== statusFilter) return false;
      if (!term) return true;
      return [
        item.matchName, item.marketName, item.outcomeName, item.username,
        item.ticketId, item.lineId, item.matchId, item.reason,
      ].some(value => String(value ?? '').toLowerCase().includes(term));
    });
  }, [items, search, statusFilter]);

  const matchTicketGroups = useMemo(() => {
    const term = search.trim().toLowerCase();
    const groups = new Map<string, { matchName: string; tickets: { ticket: any; lines: any[] }[]; timelineLine?: any }>();
    for (const ticket of allTickets) {
      const username = String(ticket.user?.username ?? 'guest');
      const ticketMetaMatches = !term || [ticket.id, ticket.bookingCode, username].some(value =>
        String(value ?? '').toLowerCase().includes(term));
      const byMatch = new Map<string, { matchName: string; lines: any[]; timelineLine?: any }>();
      for (const line of ticket.lines ?? []) {
        const matchId = String(line.matchId ?? '');
        const matchName = String(line.matchName ?? '').trim() || 'Ndeshje pa emër';
        const key = matchId || 'name:' + matchName.toLowerCase();
        const group = byMatch.get(key) ?? { matchName, lines: [] };
        if (!group.timelineLine && Array.isArray(line.eventTimeline)) group.timelineLine = line;
        const lineMatches = !term || ticketMetaMatches ||
          [matchName, line.marketName, line.marketLine, line.outcomeName].some(value =>
            String(value ?? '').toLowerCase().includes(term));
        if (lineMatches) group.lines.push(line);
        byMatch.set(key, group);
      }
      for (const [key, entry] of byMatch) {
        if (!entry.lines.length) continue;
        const group = groups.get(key) ?? { matchName: entry.matchName, tickets: [], timelineLine: entry.timelineLine };
        if (!group.timelineLine && entry.timelineLine) group.timelineLine = entry.timelineLine;
        group.tickets.push({ ticket, lines: entry.lines });
        groups.set(key, group);
      }
    }
    return [...groups.entries()].map(([key, group]) => ({ key, ...group }))
      .sort((a, b) => a.matchName.localeCompare(b.matchName));
  }, [allTickets, search]);

  const sharedMatchEvidenceByMatch = useMemo(() => {
    const result = new Map<string, { dashboardObservations: DashboardObservation[]; penaltyShootoutResult: PenaltyShootoutResult | null }>();
    for (const ticket of allTickets) {
      for (const line of ticket.lines ?? []) {
        const matchId = String(line.matchId ?? '');
        if (!matchId) continue;
        const direct = Array.isArray(line.dashboardObservations) ? line.dashboardObservations : [];
        const canonical = line.canonicalMatchState?.evidence?.dashboardObservations;
        const observations = direct.length > 0 ? direct : Array.isArray(canonical) ? canonical : [];
        const previous = result.get(matchId);
        if (!previous || (!previous.dashboardObservations.length && observations.length)) {
          result.set(matchId, {
            dashboardObservations: observations,
            penaltyShootoutResult: line.penaltyShootoutResult ?? previous?.penaltyShootoutResult ?? null,
          });
        } else if (!previous.penaltyShootoutResult && line.penaltyShootoutResult) {
          result.set(matchId, { ...previous, penaltyShootoutResult: line.penaltyShootoutResult });
        }
      }
    }
    return result;
  }, [allTickets]);

  const change = (id: string, key: keyof Decision, value: string) => setDecisions(prev => ({
    ...prev,
    [id]: { ...(prev[id] ?? fresh), [key]: value }
  }));

  async function decide(item: ReviewItem, entry: Decision) {
    setBusy(item.lineId);
    setError('');
    setNotice('');
    try {
      const res = await apiClient.post('/admin/manual-settlement', {
        lineId: item.lineId,
        status: entry.status,
        reason: entry.reason?.trim() || 'Ndryshim manual nga administratori',
        source: entry.source?.trim() || 'ADMIN',
      });
      setNotice('Vendimi u regjistrua me sukses për ' + (res.data.changed?.length ?? 0) + ' biletë/a.');
      setDecisions(prev => {
        const next = { ...prev };
        delete next[item.lineId];
        return next;
      });
      setApproval(null);
      onSaved?.();
      await load();
      await loadAllTickets();
    } catch (e: any) {
      setError(e.response?.data?.message ?? 'Vendimi manual dështoi.');
    } finally {
      setBusy(null);
    }
  }

  const activeNotices = items.filter(item=>item.notificationActive).length;
  const pendingCount = items.filter(item => item.lineStatus === 'PENDING').length;
  const voidCount = items.filter(item => item.lineStatus === 'VOID').length;

  return (
    <div className="mx-auto max-w-[1500px] space-y-4 p-3 sm:p-6">
      <div className="flex flex-col gap-4 rounded-2xl border border-tertiary bg-secondary/70 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
        <div>
          <div className="flex items-center gap-2 text-lg font-bold text-white sm:text-xl">
            <ShieldCheck size={21} className="text-sky-400" />
            Të gjitha biletat · të gjithë lojtarët
          </div>
          <p className="mt-1 max-w-3xl text-xs leading-relaxed text-text-secondary">
            Lista përfshin çdo biletë të të gjithë lojtarëve, pavarësisht statusit. Kliko një ndeshje për të parë të gjitha biletat dhe tregjet e saj; rastet që kërkojnë ndërhyrje manuale dallohen veçmas.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {void load();void loadAllTickets();}}
          disabled={refreshing||allTicketsLoading}
          className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg border border-tertiary bg-primary px-4 py-2.5 text-xs font-semibold text-white transition hover:border-sky-500/50 hover:bg-primary/80 disabled:opacity-50"
        >
          <RefreshCw size={14} className={refreshing ? 'animate-spin' : ''} />
          Rifresko listën
        </button>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-tertiary bg-secondary/60 p-3.5">
          <div className="text-[10px] font-bold uppercase tracking-wider text-text-secondary">Raste për kontroll</div>
          <div className="mt-1 text-2xl font-black tabular-nums text-white">{items.length.toLocaleString('sq-AL')}</div>
        </div>
        <div className="rounded-xl border border-tertiary bg-secondary/60 p-3.5">
          <div className="text-[10px] font-bold uppercase tracking-wider text-text-secondary">Njoftime aktive</div>
          <div className="mt-1 text-2xl font-black tabular-nums text-amber-300">{activeNotices.toLocaleString('sq-AL')}</div>
        </div>
        <div className="rounded-xl border border-tertiary bg-secondary/60 p-3.5">
          <div className="text-[10px] font-bold uppercase tracking-wider text-text-secondary">Në pritje / të pavlefshme</div>
          <div className="mt-1 text-2xl font-black tabular-nums text-white">{pendingCount} <span className="text-sm font-medium text-text-secondary">/</span> {voidCount}</div>
        </div>
      </div>

      <div className="flex flex-col gap-2 rounded-xl border border-tertiary bg-secondary/60 p-3 sm:flex-row sm:items-center">
        <div className="relative min-w-0 flex-1">
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-secondary" />
          <input
            value={search}
            onChange={event => setSearch(event.target.value)}
            placeholder="Kërko ndeshje, treg, lojtar ose ID bilete…"
            className="w-full rounded-lg border border-tertiary bg-primary py-2.5 pl-9 pr-3 text-xs text-white outline-none placeholder:text-text-secondary/70 focus:border-sky-500/60"
          />
        </div>
        <select
          value={statusFilter}
          onChange={event => setStatusFilter(event.target.value)}
          className="rounded-lg border border-tertiary bg-primary px-3 py-2.5 text-xs text-white outline-none focus:border-sky-500/60"
        >
          <option value="ALL">Të gjitha statuset</option>
          <option value="PENDING">Në pritje</option>
          <option value="VOID">Të pavlefshme</option>
        </select>
        <div className="px-1 text-[11px] tabular-nums text-text-secondary">{visibleItems.length} të shfaqura</div>
      </div>

      {!onlyLineId && (
        <section aria-label="Të gjitha biletat sipas ndeshjes" className="space-y-2 rounded-xl border border-tertiary bg-secondary/60 p-3 sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-white">Të gjitha biletat sipas ndeshjes</h3>
              <p className="mt-1 text-[11px] text-text-secondary">Përfshihen të gjithë përdoruesit. Brenda çdo ndeshjeje shfaqen vetëm tregjet e asaj ndeshjeje.</p>
            </div>
            <span className="text-[11px] text-text-secondary">{allTickets.length}{allTicketsHasMore?'+':''} bileta të ngarkuara</span>
          </div>
          {allTicketsError && <p role="alert" className="text-xs text-rose-300">{allTicketsError}</p>}
          {allTicketsLoading&&allTickets.length===0&&<p className="py-4 text-center text-xs text-text-secondary">Duke ngarkuar biletat…</p>}
          {!allTicketsLoading&&!allTicketsError && matchTicketGroups.length === 0 && (
            <p className="py-4 text-center text-xs text-text-secondary">Nuk ka bileta për këtë kërkim.</p>
          )}
          <div className="divide-y divide-tertiary/70">
            {matchTicketGroups.map(group => {
              const expanded = expandedMatchId === group.key;
              const lineCount = group.tickets.reduce((total, entry) => total + entry.lines.length, 0);
              const userCount = new Set(group.tickets.map(entry => entry.ticket.user?.username || 'guest')).size;
              const coverageRows = group.tickets.flatMap(({ lines }) =>
                lines.flatMap((line: any) => line.eventCoverage ?? []));
              const uniqueCoverage = [...new Map(coverageRows.map((entry: any) =>
                [String(entry.kind) + '|' + String(entry.provider), entry])).values()] as any[];
              const matchEvidence = [
                { kind: 'goal', label: 'Gola' },
                { kind: 'corner', label: 'Kornera' },
                { kind: 'card', label: 'Kartona' },
              ].map(({ kind, label }) => {
                const rows = uniqueCoverage.filter((entry: any) => entry.kind === kind);
                const dashboardCount = rows.find((entry: any) =>
                  entry.provider === 'zizobet-dashboard' &&
                  entry.dashboardCountComplete === true &&
                  Boolean(entry.dashboardCountConfirmedAt));
                const chronology = rows.find((entry: any) =>
                  entry.complete === true && entry.confirmed === true);
                const countHome = dashboardCount?.dashboardCountHome
                  ?? chronology?.countHome ?? null;
                const countAway = dashboardCount?.dashboardCountAway
                  ?? chronology?.countAway ?? null;
                const counts = countHome != null && countAway != null
                  ? String(countHome) + '–' + String(countAway) : null;
                const countStatus = dashboardCount
                  ? 'Numëruesi final: konfirmuar nga Dashboard + rezultati Zizobet'
                  : chronology
                    ? 'Numëruesi: konfirmuar nga kronologjia'
                    : rows.length > 0 ? 'Numëruesi: ende i pakonfirmuar' : 'Numëruesi: pa të dhëna';
                const chronologyStatus = chronology
                  ? 'Kronologjia: e plotë dhe e konfirmuar'
                  : rows.length > 0 ? 'Kronologjia: e paplotë' : 'Kronologjia: pa të dhëna';
                const preferred = dashboardCount ?? chronology ?? rows[0];
                return {
                  kind, label, counts,
                  throughMinute: preferred?.throughMinute ?? null,
                  countConfirmed: Boolean(dashboardCount || chronology),
                  countStatus,
                  chronologyStatus,
                };
              });
              return (
                <section key={group.key}>
                  <button type="button" aria-expanded={expanded}
                    onClick={() => setExpandedMatchId(expanded ? null : group.key)}
                    className="flex w-full items-center justify-between gap-3 py-3 text-left hover:bg-primary/20">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-bold text-white">{group.matchName}</span>
                      <span className="mt-1 flex flex-wrap gap-x-3 text-[11px] text-text-secondary">
                        <span>{group.tickets.length} bileta</span><span>{userCount} përdorues</span><span>{lineCount} tregje</span>
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1 rounded-lg bg-tertiary px-2.5 py-1.5 text-[11px] font-bold text-white">
                      {expanded ? 'Mbyll' : 'Hap'} {expanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                    </span>
                  </button>
                  {expanded && (
                    <div className="space-y-2 border-t border-tertiary/60 bg-primary/20 p-2 sm:p-3">
                      <section className="rounded-lg border border-tertiary bg-secondary/70 p-3">
                        <div className="mb-2 text-[10px] font-bold uppercase tracking-wider text-text-secondary">
                          Konfirmimi i ngjarjeve për këtë ndeshje
                        </div>
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                          {matchEvidence.map(entry => (
                            <div key={entry.kind} className="rounded-md border border-tertiary bg-primary/60 p-2">
                              <div className="text-[10px] text-text-secondary">{entry.label}</div>
                              <div className={entry.countConfirmed
                                ? 'mt-1 text-[11px] font-semibold text-emerald-300'
                                : 'mt-1 text-[11px] font-semibold text-amber-300'}>
                                {entry.countStatus}
                              </div>
                              <div className={entry.chronologyStatus.includes('e plotë')
                                ? 'mt-1 text-[10px] font-semibold text-emerald-300'
                                : 'mt-1 text-[10px] text-amber-200'}>
                                {entry.chronologyStatus}
                              </div>
                              {entry.counts && (
                                <div className="mt-1 text-[10px] text-text-secondary">
                                  {entry.counts}
                                  {entry.throughMinute != null ? ' · Deri në ' + entry.throughMinute + '′' : ''}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      </section>
                      {(() => {
                        const matchLine = group.timelineLine ?? group.tickets[0]?.lines?.[0];
                        return matchLine ? (
                          <MatchTimeline item={{
                            matchId: group.key,
                            matchName: group.matchName,
                            homeTeamName: matchLine.homeTeamName ?? null,
                            awayTeamName: matchLine.awayTeamName ?? null,
                            eventTimeline: matchLine.eventTimeline ?? [],
                            eventCoverage: matchLine.eventCoverage ?? [],
                            dashboardObservations: matchLine.dashboardObservations ?? [],
                            penaltyShootoutResult: matchLine.penaltyShootoutResult ?? null,
                            canonicalMatchState: matchLine.canonicalMatchState ?? null,
                          }} />
                        ) : null;
                      })()}
                      {group.tickets.map(({ ticket, lines }) => (
                        <article key={ticket.id} className="space-y-2 rounded-lg border border-tertiary bg-secondary p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0 text-xs font-bold text-white">
                              <span>#{String(ticket.id).slice(0, 8).toUpperCase()}</span>
                              <span className="ml-2 text-sky-200">{ticket.user?.username || 'Përdorues i panjohur'}</span>
                              <span className="ml-2 rounded border border-tertiary px-1.5 py-0.5 text-[10px] text-white">{statusText(String(ticket.status ?? 'PENDING'))}</span>
                              {ticket.bookingCode && <span className="ml-2 font-mono text-[10px] text-text-secondary">{ticket.bookingCode}</span>}
                            </div>
                            <span className="text-[10px] text-text-secondary">{ticket.placedAt ? formatDateTime(ticket.placedAt) : ''} · Bast: {money(ticket.stake)} Lek</span>
                          </div>
                          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                            {lines.map((line: any) => (
                              <div key={line.id} className="flex items-center justify-between gap-2 rounded-lg border border-tertiary bg-primary/70 p-2.5 text-xs">
                                <div className="min-w-0">
                                  <div className="truncate text-[10px] text-text-secondary">{line.matchName}</div>
                                  <div className="font-semibold text-white">{line.marketName}{line.marketLine ? ' ' + line.marketLine : ''}</div>
                                  <div className="font-bold text-emerald-300">{line.outcomeName}</div>
                                </div>
                                <div className="shrink-0 text-right">
                                  <div className="font-mono font-bold text-white">@{Number(line.settledOdds ?? line.oddsAtPlacement ?? line.odds ?? 0).toFixed(2)}</div>
                                  <div className="text-[10px] font-bold text-amber-300">{line.status ?? 'PENDING'}</div>
                                </div>
                              </div>
                            ))}
                          </div>
                        </article>
                      ))}
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        </section>
      )}

      {!onlyLineId&&allTicketsHasMore&&(
        <div className="flex justify-center rounded-lg border border-tertiary bg-secondary/60 px-3 py-3">
          <button type="button" onClick={()=>void loadAllTickets(true)} disabled={allTicketsLoading}
            className="rounded-lg border border-tertiary bg-primary px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">
            {allTicketsLoading?'Duke ngarkuar…':'Ngarko më shumë bileta'}
          </button>
        </div>
      )}
      {hasMore && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-tertiary bg-secondary/60 px-3 py-3">
          <span className="text-xs text-text-secondary">Ka bileta të tjera jashtë kësaj faqeje.</span>
          <button type="button" onClick={() => void load(true)} disabled={refreshing}
            className="rounded-lg border border-tertiary bg-primary px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">
            {refreshing ? 'Duke ngarkuar…' : 'Ngarko më shumë bileta'}
          </button>
        </div>
      )}
      {error && <p role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-sm font-semibold text-rose-200">{error}</p>}
      {notice && <p role="status" className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm font-semibold text-emerald-200">{notice}</p>}
      {loading && <p className="py-6 text-center text-sm text-text-secondary">Duke ngarkuar biletat…</p>}

      {!loading && !visibleItems.length && (
        <div className="rounded-2xl border border-tertiary bg-secondary/60 p-10 text-center">
          <ShieldCheck size={32} className="mx-auto mb-2 text-emerald-400" />
          <h3 className="text-sm font-bold text-white">{items.length ? 'Nuk u gjet asnjë rast për këtë kërkim' : 'Nuk ka bileta që kërkojnë verifikim manual'}</h3>
          <p className="mt-1 text-xs text-text-secondary">{items.length ? 'Ndrysho tekstin ose filtrin e statusit.' : 'Rastet e pazgjidhura do të shfaqen këtu.'}</p>
        </div>
      )}

      {approval && items.some(item => item.lineId === approval.item.lineId) && (
        <section aria-label="Miratimi i vendimit" className="rounded-xl border border-amber-400/40 bg-amber-950/30 p-4 sm:p-5 space-y-3">
          <p className="font-bold text-white">Konfirmo vendimin për këtë përzgjedhje</p>
          <p className="text-xs text-amber-100">
            {approval.item.matchName} · {approval.item.marketName} · <strong>{approval.item.outcomeName}</strong>
          </p>
          <p className="text-xs font-semibold text-white">Statusi i ri: {statusText(approval.decision.status)}</p>
          <div className="flex flex-wrap gap-2 pt-1">
            <button type="button" disabled={busy !== null} className="rounded-lg bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50" onClick={() => void decide(approval.item, approval.decision)}>
              Po, mirato
            </button>
            <button type="button" disabled={busy !== null} className="rounded-lg border border-tertiary px-4 py-2 text-xs font-semibold text-text-secondary hover:text-white" onClick={() => setApproval(null)}>
              Kthehu
            </button>
          </div>
        </section>
      )}

      <div className="space-y-4">
        {visibleItems.map(item => {
          const decision = decisions[item.lineId] ?? fresh;
          const stakeNum = Number(item.stake || 0);
          const oddsNum = Number(item.odds || 0);
          const potentialNum = item.potentialPayout ? Number(item.potentialPayout) : stakeNum * oddsNum;
          const evidenceExpanded = expandedItems[item.lineId] === true;

          return (
            <article key={item.lineId} className="overflow-hidden rounded-xl border border-tertiary bg-secondary/60 shadow-sm">
              <div className="flex flex-col gap-3 border-b border-tertiary bg-primary/50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-md border border-tertiary bg-secondary px-2.5 py-1 font-mono text-[11px] font-bold text-white">
                    <Ticket size={13} className="text-sky-400" />
                    #{item.ticketId.slice(0, 8).toUpperCase()}
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-[11px] text-text-secondary">
                    <Calendar size={13} />
                    {formatDateTime(item.placedAt)}
                  </span>
                  {item.username && (
                    <span className="inline-flex items-center gap-1.5 text-[11px] text-text-secondary">
                      <User size={13} />
                      <strong className="font-semibold text-white">{item.username}</strong>
                    </span>
                  )}
                </div>
                <span className={`w-fit rounded-md border px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider ${
                  item.lineStatus === 'VOID'
                    ? 'border-rose-500/40 bg-rose-500/10 text-rose-300'
                    : 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                }`}>
                  {statusText(item.lineStatus)}
                </span>
              </div>

              <div className="space-y-4 p-4 sm:p-5">
                <div className="grid grid-cols-1 gap-3 lg:grid-cols-[1.2fr_1fr_0.8fr]">
                  <div className="rounded-lg border border-tertiary bg-primary/50 p-3.5">
                    <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-text-secondary">Ndeshja</div>
                    <h3 className="text-sm font-bold leading-snug text-white">{item.matchName}</h3>
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-[10px] text-text-secondary">
                      <span>ID: {item.matchId}</span>
                      <span>·</span>
                      <span>Rezultati final: {item.finalScore ?? 'I padisponueshëm'}</span>
                    </div>
                  </div>
                  <div className="rounded-lg border border-tertiary bg-primary/50 p-3.5">
                    <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-text-secondary">Tregu dhe përzgjedhja</div>
                    <div className="text-xs font-semibold text-white">{item.marketName} {item.marketLine}</div>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                      <span className="rounded-md border border-sky-500/25 bg-sky-500/10 px-2.5 py-1 text-xs font-bold text-sky-100">{item.outcomeName}</span>
                      <span className="font-mono text-sm font-bold text-white">@{oddsNum.toFixed(2)}</span>
                    </div>
                  </div>
                  <div className="rounded-lg border border-tertiary bg-primary/50 p-3.5">
                    <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-text-secondary">Financat</div>
                    <div className="flex items-center justify-between gap-2 text-xs"><span className="text-text-secondary">Basti</span><strong className="font-mono text-white">{money(stakeNum)} Lek</strong></div>
                    <div className="mt-2 flex items-center justify-between gap-2 border-t border-tertiary pt-2 text-xs"><span className="text-text-secondary">Fitimi i mundshëm</span><strong className="font-mono text-amber-300">{money(potentialNum)} Lek</strong></div>
                  </div>
                </div>

                <div className="flex justify-end">
                  <button
                    type="button"
                    aria-expanded={evidenceExpanded}
                    onClick={() => setExpandedItems(prev => ({ ...prev, [item.lineId]: !evidenceExpanded }))}
                    className="inline-flex items-center gap-2 rounded-lg border border-tertiary bg-primary/60 px-3 py-2 text-[11px] font-semibold text-sky-200 transition hover:border-sky-500/50 hover:bg-primary"
                  >
                    <History size={14} />
                    {evidenceExpanded ? 'Mbyll provat dhe kronologjinë' : 'Shfaq snapshot-in dhe kronologjinë'}
                  </button>
                </div>
                {evidenceExpanded && (
                  <div className="space-y-3">
                    <PlacementEvidence item={item} />
                    <MatchTimeline item={{
                       ...item,
                       dashboardObservations: item.dashboardObservations?.length
                         ? item.dashboardObservations
                         : sharedMatchEvidenceByMatch.get(item.matchId)?.dashboardObservations ?? [],
                       penaltyShootoutResult: item.penaltyShootoutResult ??
                         sharedMatchEvidenceByMatch.get(item.matchId)?.penaltyShootoutResult ?? null,
                     }} />
                  </div>
                )}

                <div className={"rounded-lg p-3.5 " + (item.requiresReview ? 'border border-amber-500/25 bg-amber-500/5' : 'border border-tertiary bg-primary/40')}>
                  <div className="flex items-start gap-2.5">
                    {item.requiresReview ? <AlertTriangle size={17} className="mt-0.5 shrink-0 text-amber-400" /> : <Clock size={17} className="mt-0.5 shrink-0 text-text-secondary" />}
                    <div className="min-w-0">
                      <div className={"text-xs font-bold " + (item.requiresReview ? 'text-amber-100' : 'text-text-secondary')}>
                        {labels[item.reason] ?? item.reason}
                      </div>
                      {item.requiresReview && <div className="mt-1 text-[10px] text-text-secondary">
                        {item.notificationActive ? 'Njoftimi aktiv deri më ' + formatDateTime(item.noticeExpiresAt) : 'Njoftimi ka skaduar · Verifikimi mbetet i hapur'}
                      </div>}
                      {item.conflicts && Object.keys(item.conflicts).length > 0 && (
                        <div className="mt-1 text-[11px] font-semibold text-rose-300">Statistika kontradiktore: {Object.keys(item.conflicts).join(', ')}</div>
                      )}
                    </div>
                  </div>
                </div>

                {item.requiresReview && <div className="flex flex-col gap-3 border-t border-tertiary pt-3 lg:flex-row lg:items-center lg:justify-between">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="mr-1 text-xs font-semibold text-text-secondary">Vendimi:</span>
                    {[
                      { value: 'WON', label: 'Fituese', icon: CheckCircle2, activeClass: 'border-emerald-500 bg-emerald-500/15 text-emerald-200' },
                      { value: 'LOST', label: 'Humbëse', icon: XCircle, activeClass: 'border-rose-500 bg-rose-500/15 text-rose-200' },
                      { value: 'VOID', label: 'Anulo', icon: RotateCcw, activeClass: 'border-slate-400 bg-slate-500/15 text-slate-200' },
                      { value: 'PENDING', label: 'Në pritje', icon: Clock, activeClass: 'border-amber-400 bg-amber-500/15 text-amber-100' },
                    ].map(option => {
                      const selected = decision.status === option.value;
                      const Icon = option.icon;
                      return (
                        <button
                          key={option.value}
                          type="button"
                          onClick={() => change(item.lineId, 'status', option.value)}
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-[11px] font-semibold transition ${
                            selected ? option.activeClass : 'border-tertiary bg-primary/60 text-text-secondary hover:bg-primary hover:text-white'
                          }`}
                        >
                          <Icon size={13} />
                          {option.label}
                        </button>
                      );
                    })}
                  </div>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => onlyLineId ? setApproval({ item, decision: { ...decision } }) : void decide(item, decision)}
                    className="inline-flex items-center justify-center gap-2 rounded-lg bg-slate-100 px-4 py-2.5 text-xs font-bold text-slate-950 transition hover:bg-white disabled:opacity-40 lg:ml-auto"
                  >
                    <ShieldCheck size={14} />
                    {busy === item.lineId ? 'Duke ruajtur…' : 'Ruaj vendimin'}
                  </button>
                </div>}
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
