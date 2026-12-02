/**
 * Final results.
 *
 * The board keeps matches in memory, so when a match is seen finished its result is copied
 * here immediately. Settlement then never depends on the live feed: it works after a
 * restart, and later (admin "settle") for matches that have long left the board.
 */
import { query } from '../db.mjs';
import {loadEventEvidence} from './event-evidence.mjs';
import { getMatches, getMatchById } from '../matches.mjs';
import {matchSnapshots} from './match-snapshots.mjs';
import {eventMarketRequirement} from './event-market-policy.mjs';
import {teamStatisticsFromRow,verifiedFinalStatistics} from '../match-statistics.mjs';
import {isStatisticMarket,hasStatisticEvidence} from './statistic-markets.mjs';
import {resolveSettlementStatistics,statisticsNeedReview,settlementStatisticFields} from './settlement-review.mjs';
import {buildPeriodStatistics} from './period-statistics.mjs';

/**
 * Do not settle bets from a made-up 0-0 or a kickoff timer. A final score
 * requires a genuine score observed from the provider (score_at) and a
 * definitive final feed phase. The catalogue's service can lag behind play.
 * The absence of evidence deliberately leaves the ticket pending for review.
 */
export const isFinished = (row) => {
  if (!row) return false;
  if(String(row.raw?.provider??'').toUpperCase()!=='ZIZOBET')return false;
  if (!row.score_at || row.home_score == null || row.away_score == null) return false;
  const score = [Number(row.home_score), Number(row.away_score)];
  if (!score.every(n => Number.isInteger(n) && n >= 0)) return false;
  // Apply the same verification to live rows AND durable restart recovery.
  // A new FT-only flag must never turn an old partial score into a final result.
  // A penalty-shootout scoreboard is not necessarily the 90-minute result.
  // Without an independently identified regulation result, do not settle 1X2,
  // totals or correct-score wagers from it.
  // A scoreboard captured after the shootout may contain the penalty tally,
  // not the regulation/extra-time result. Never treat that feed phase itself
  // as an ordinary final score. The Dashboard penalty reconciler stores the
  // preserved pre-shootout baseline in app_match_result when it is verified.
  const feed = String(row.feed_status ?? '').trim().toLowerCase();
  if(/\bawait(?:ing)?\s+penalt(?:y|ies)\b|\bpenalt(?:y|ies)\b|\bshootout\b|\bextra\s*time\b/i.test(feed))
   return false;
  // Collector expiry and kickoff extrapolation also set status='ended'!
  // Only a provider-delivered regulation/extra-time FT signal proves the score.
  return /^(?:ft|full.?time|finished|ended)(?:\b|$)/.test(feed);
};

const statNum = (v) => (v !== null && v !== undefined && Number.isFinite(Number(v)) ? Number(v) : null);

/** Safely take first-period scores only from a complete two-half breakdown.
 * With a single unlabeled period we cannot know whether it is a first-half score.
 */
export function verifiedFirstHalf(periodsScore) {
  let periods = periodsScore;
  if (typeof periods === 'string') {
    try { periods = JSON.parse(periods); } catch { return null; }
  }
  if (!Array.isArray(periods) || periods.length < 2) return null;
  const first = periods[0];
  const home = first?.t1, away = first?.t2;
  if (home === null || home === undefined || away === null || away === undefined) return null;
  if (!/^[0-9]+$/.test(String(home)) || !/^[0-9]+$/.test(String(away))) return null;
  return { home: Number(home), away: Number(away) };
}

/**
 * Each stored column has a matching parameter. The old nine-placeholder statement
 * accidentally received eleven parameters once half-time scores were added;
 * PostgreSQL refused every automatic result capture, leaving tickets PENDING.
 *
 * Preserve previously confirmed half scores when the next frame omits them.
 */
export const FINISHED_RESULT_INSERT = `
  insert into app_match_result
    (match_id, home_team, away_team, home_score, away_score,
     corners_home, corners_away, cards_home, cards_away,
     half_home_score, half_away_score, statistics, source)
  values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,'ZIZOBET')
  on conflict (match_id) do update set
    home_score = excluded.home_score,
    away_score = excluded.away_score,
    corners_home = coalesce(excluded.corners_home, app_match_result.corners_home),
    corners_away = coalesce(excluded.corners_away, app_match_result.corners_away),
    cards_home = coalesce(excluded.cards_home, app_match_result.cards_home),
    cards_away = coalesce(excluded.cards_away, app_match_result.cards_away),
    half_home_score = coalesce(excluded.half_home_score, app_match_result.half_home_score),
    half_away_score = coalesce(excluded.half_away_score, app_match_result.half_away_score),
    statistics = coalesce(app_match_result.statistics,'{}'::jsonb) || jsonb_build_object(
      'shots',coalesce(app_match_result.statistics->'shots','{}'::jsonb)||coalesce(excluded.statistics->'shots','{}'::jsonb),
      'shotsOnTarget',coalesce(app_match_result.statistics->'shotsOnTarget','{}'::jsonb)||coalesce(excluded.statistics->'shotsOnTarget','{}'::jsonb),
      'fouls',coalesce(app_match_result.statistics->'fouls','{}'::jsonb)||coalesce(excluded.statistics->'fouls','{}'::jsonb),
      'offsides',coalesce(app_match_result.statistics->'offsides','{}'::jsonb)||coalesce(excluded.statistics->'offsides','{}'::jsonb),
      'corners',coalesce(app_match_result.statistics->'corners','{}'::jsonb)||coalesce(excluded.statistics->'corners','{}'::jsonb),
      'yellow',coalesce(app_match_result.statistics->'yellow','{}'::jsonb)||coalesce(excluded.statistics->'yellow','{}'::jsonb),
      'red',coalesce(app_match_result.statistics->'red','{}'::jsonb)||coalesce(excluded.statistics->'red','{}'::jsonb),
      'cards',coalesce(app_match_result.statistics->'cards','{}'::jsonb)||coalesce(excluded.statistics->'cards','{}'::jsonb),
      'cornerPeriods',coalesce(excluded.statistics->'cornerPeriods',app_match_result.statistics->'cornerPeriods')),
    source = 'ZIZOBET'
  -- A verified admin correction or already-settled result must not be
  -- overwritten by a later stale or conflicting provider frame.
  where app_match_result.source in ('FEED','ZIZOBET','RECOVERY','UNVERIFIED_LEGACY') and app_match_result.settled_at is null
  returning (xmax = 0) as inserted
`;

export function finishedResultParameters(row) {
  const {home:homeTeam,away:awayTeam}=teamStatisticsFromRow(row);
  const statistics=verifiedFinalStatistics(row);
  const home=statNum(statistics.corners?.home),away=statNum(statistics.corners?.away);
  const cards=(side)=>{
    const yellow=statNum(statistics.yellow?.[side]),red=statNum(statistics.red?.[side]);
    return yellow===null||red===null?null:yellow+red;
  };
  if(statistics.yellow&&statistics.red&&['home','away'].every(side=>statistics.yellow[side]!=null&&statistics.red[side]!=null))
    statistics.cards={home:Number(statistics.yellow.home)+Number(statistics.red.home),away:Number(statistics.yellow.away)+Number(statistics.red.away)};
  const half=verifiedFirstHalf(row.periods_score);
  const cornerHalfHT={home:statNum(homeTeam?.cornersHT),away:statNum(awayTeam?.cornersHT)};
  const cornerHalf2H={home:statNum(homeTeam?.corners2H),away:statNum(awayTeam?.corners2H)};
  const cornerFull={home,away};
  const validPair=pair=>pair!=null&&Number.isSafeInteger(pair.home)&&pair.home>=0&&
    Number.isSafeInteger(pair.away)&&pair.away>=0;
  let cornerFirst=validPair(cornerHalfHT)?cornerHalfHT:null;
  let cornerSecond=validPair(cornerHalf2H)?cornerHalf2H:null;
  if(validPair(cornerFull)){
    if(!cornerFirst&&cornerSecond&&cornerFull.home>=cornerSecond.home&&cornerFull.away>=cornerSecond.away)
      cornerFirst={home:cornerFull.home-cornerSecond.home,away:cornerFull.away-cornerSecond.away};
    if(!cornerSecond&&cornerFirst&&cornerFull.home>=cornerFirst.home&&cornerFull.away>=cornerFirst.away)
      cornerSecond={home:cornerFull.home-cornerFirst.home,away:cornerFull.away-cornerFirst.away};
  }
  const cornerPeriods=validPair(cornerFull)&&validPair(cornerFirst)&&validPair(cornerSecond)&&
    cornerFirst.home+cornerSecond.home===cornerFull.home&&
    cornerFirst.away+cornerSecond.away===cornerFull.away
    ?{firstHalf:cornerFirst,secondHalf:cornerSecond,fullTime:cornerFull,source:'ZIZOBET'}:null;
  if(cornerPeriods)statistics.cornerPeriods=cornerPeriods;
  return [row.match_id,row.home,row.away,Number(row.home_score),Number(row.away_score),
    home,away,cards('home'),cards('away'),half?.home??null,half?.away??null,JSON.stringify(statistics)];
}

/**
 * Persist the verified FT snapshot immediately, before the volatile LIVE match
 * map is discarded or the server restarts. The regular settlement pass can
 * later grade tickets against this durable score without relying on the feed.
 * Returns {recorded, inserted}, including no-op for unconfirmed scores.
 */
export async function archiveFinishedMatch(row) {
  if (!isFinished(row)) return { recorded: false, inserted: false };
  const result = await query(FINISHED_RESULT_INSERT, finishedResultParameters(row));
  const inserted = result.rows[0]?.inserted === true;
  return { recorded: result.rowCount > 0, inserted };
}

/** Use the newest confirmed provider FT observation. A stale recovery
 * snapshot must never overwrite a more recent in-memory correction.
 */
export function preferVerifiedFinal(current,snapshot){
 if(!isFinished(snapshot))return current??null;
 if(!isFinished(current))return snapshot;
 const observed=row=>Math.max(
  ...[row.score_at,row.feed_status_at].map(v=>{
   const at=v==null?NaN:new Date(v).getTime();
   return Number.isFinite(at)?at:-Infinity;
  }));
 if(observed(snapshot)>observed(current))return snapshot;
 if(observed(snapshot)<observed(current))return current;
 const sameScore=Number(snapshot.home_score)===Number(current.home_score)&&
   Number(snapshot.away_score)===Number(current.away_score);
 if(sameScore&&!verifiedFirstHalf(current.periods_score)&&
    verifiedFirstHalf(snapshot.periods_score))return snapshot;
 return current;
}
/** copies every verified FT result into the durable result table (idempotent) */
export async function captureFinishedMatches() {
  const rows = await getMatches({ includeEnded: true, limit: 2000 });

  // Specifically check matches from any currently pending ticket lines
  const pendingLines = await query(`select distinct l.match_id from app_ticket_line l
    join app_ticket t on t.id=l.ticket_id
    where l.status='PENDING' and t.status='PENDING' order by l.match_id`);
  const pendingMatchIds = new Set(pendingLines.rows.map((r) => Number(r.match_id)));

  const candidateMatches = new Map(rows.map(row => [Number(row.match_id), row]));
  for(const persisted of await matchSnapshots.load([...pendingMatchIds])){
    const id=Number(persisted.match_id);
    if(isFinished(persisted))
      candidateMatches.set(id,preferVerifiedFinal(candidateMatches.get(id),persisted));
  }
  for (const matchId of pendingMatchIds) {
    if (!candidateMatches.has(matchId)) {
      const match = await getMatchById(matchId);
      if (match) candidateMatches.set(matchId, match);
    }
  }

  const finished = [...candidateMatches.values()].filter(
    (r) => isFinished(r) && r.home_score !== null && r.away_score !== null,
  );
  let stored = 0;
  for (const row of finished) {
    try {
      const result = await archiveFinishedMatch(row);
      if (result.inserted) stored++;
    } catch (e) {
      // A single malformed feed record may not block settlement of hundreds
      // of unrelated football fixtures already saved to the ledger.
      console.error('[settle] result archive failed for match', row.match_id, e.message);
    }
  }

  // No secondary provider may manufacture a financial final result.
  return stored;
}

let evidenceWarningAt=0;
/** Derive 2H aggregate counters only from the same verified Zizobet source
 * that supplied the confirmed HT snapshot. A secondary FT value minus a
 * primary HT value is not a valid period statistic.
 */
export function deriveVerifiedSecondHalfStatistics(result,resolved,firstHalf){
 const secondHalf={};
 if(String(result?.source??'').toUpperCase()!=='ZIZOBET')return secondHalf;
 for(const field of ['shots','shotsOnTarget','fouls','offsides','corners','yellow','red','cards']){
  const sources=resolved?._settlementSources?.[field];
  const sameSource=Array.isArray(sources)&&sources.length===1&&
   String(sources[0]).toUpperCase()==='ZIZOBET';
  const full=sameSource?resolved.statistics?.[field]:null,half=firstHalf?.[field];
  if(full&&half&&['home','away'].every(side=>
    Number.isSafeInteger(Number(full[side]))&&Number.isSafeInteger(Number(half[side]))&&
    Number(full[side])>=Number(half[side]))){
   secondHalf[field]={home:Number(full.home)-Number(half.home),
    away:Number(full.away)-Number(half.away)};
  }
 }
 return secondHalf;
}

export async function getResult(matchId,{execute=query,readEvidence=loadEventEvidence,onEvidenceError}={}) {
  const res = await execute('select * from app_match_result where match_id = $1', [Number(matchId)]);
  const result=res.rows[0];if(!result)return null;
  const source=String(result.source??'FEED').toUpperCase();
  if(source==='RECOVERY')return null;
  if(source==='FEED'){
    const current=await getMatchById(Number(matchId));
    const snapshot=current?.raw?.provider?current:
      (await matchSnapshots.load([Number(matchId)]))[0]??null;
    if(String(snapshot?.raw?.provider??'').toUpperCase()!=='ZIZOBET')return null;
    // FEED is a legacy DB label. Once its live snapshot proves Zizobet identity,
    // expose the canonical source to the settlement engine and audit trail.
    result.source='ZIZOBET';
    result._zizobetVerified=true;
  }else if(source!=='ZIZOBET'&&source!=='ADMIN')return null;
  const review=(await execute('select payload from app_stat_review where match_id=$1',[Number(matchId)])).rows[0]?.payload;
  result.statistics_review=review??null;
  result.statistics_review_pending=process.env.STATS_PROVIDERS_ENABLED!=='false'&&!review;
  // The resolver uses secondary consensus only when the corresponding
  // Zizobet statistic is absent; Zizobet values and the final score stay primary.
  // Optional timeline storage must not stop ordinary result/statistics tickets.
  try{result.event_evidence=await readEvidence(matchId);}catch(error){
    result.event_evidence=null;
    if(onEvidenceError)onEvidenceError(error);
    else if(Date.now()-evidenceWarningAt>60000){evidenceWarningAt=Date.now();console.warn('[settle] optional event evidence unavailable; event selections remain pending');}
  }
  const resolved=resolveSettlementStatistics(result);
  // HT aggregate counters are archived separately from the final scoreboard.
  // Derive second-half counts only when both independently recorded periods
  // are available and the final cumulative counter is not below the HT count.
  let firstHalf={},halfEvidence=null;
  try{
    halfEvidence=(await execute(
      "select half_home_score,half_away_score,statistics,source,first_seen_at,confirmed_at,evidence "+
      "from app_match_half_result where match_id=$1 and source in ('ZIZOBET','ZIZOBET_DASHBOARD') "+
      "and confirmed_at is not null order by case when source='ZIZOBET' then 0 else 1 end limit 1",
      [Number(matchId)]
    )).rows[0]??null;
    const value=halfEvidence?.statistics;
    firstHalf=typeof value==='string'?JSON.parse(value||'{}'):(value??{});
  }catch{}
  const whole=value=>value!=null&&Number.isSafeInteger(Number(value))&&Number(value)>=0?Number(value):null;
  const htHome=whole(halfEvidence?.half_home_score),htAway=whole(halfEvidence?.half_away_score);
  const ftHome=whole(result.home_score),ftAway=whole(result.away_score);
  const validHalfScore=halfEvidence?.confirmed_at!=null&&htHome!==null&&htAway!==null&&
    ftHome!==null&&ftAway!==null&&htHome<=ftHome&&htAway<=ftAway;
  if(validHalfScore){
    firstHalf={...firstHalf,goals:{home:htHome,away:htAway},
      _evidence:{
        source:String(halfEvidence.source??'').toUpperCase(),
        confirmed:true,confirmedAt:halfEvidence.confirmed_at,
        firstSeenAt:halfEvidence.first_seen_at??null,
        proof:typeof halfEvidence.evidence==='string'
          ?(()=>{try{return JSON.parse(halfEvidence.evidence);}catch{return {};}})()
          :(halfEvidence.evidence??{})
      }};
    resolved.half_home_score=htHome;
    resolved.half_away_score=htAway;
  }
  const secondHalf=validHalfScore
    ?deriveVerifiedSecondHalfStatistics(result,resolved,firstHalf):{};
  const secondGoals=validHalfScore
    ?{home:ftHome-htHome,away:ftAway-htAway}:null;
  const periods={...(resolved.statistics?.periods??{})};
  if(validHalfScore){
    periods.firstHalf=firstHalf;
    if(secondGoals||Object.keys(secondHalf).length){
      periods.secondHalf={
        ...secondHalf,
        ...(secondGoals?{goals:secondGoals}:{}),
        _evidence:{
          source:'ZIZOBET_FT_MINUS_VERIFIED_HT',
          confirmed:true,confirmedAt:halfEvidence.confirmed_at,
          firstSeenAt:halfEvidence.first_seen_at??null,
          derivation:'same_match_ft_minus_confirmed_ht',
          halfSource:String(halfEvidence.source??'').toUpperCase()
        }
      };
    }
  }
  if(Object.keys(periods).length)resolved.statistics={...resolved.statistics,periods};

  // Capture the Dashboard's explicit event phases separately from cumulative
  // result counters. A regular-time ticket must never inherit extra-time facts.
  const [phaseFactRows,phaseCoverageRows,phaseSnapshotRows,penaltyPhaseResult]=await Promise.all([
    execute("select provider,provider_event_id,kind,team,minute,seconds,card_color,phase,active,canonical_event_id from app_match_event_fact where match_id=$1 and active=true",[Number(matchId)])
      .then(value=>value.rows??[]).catch(()=>[]),
    execute("select provider,kind,count_home,count_away,complete,confirmed_at,card_colors_verified,dashboard_yellow_home,dashboard_yellow_away,dashboard_red_home,dashboard_red_away,dashboard_count_complete,dashboard_count_confirmed_at from app_match_event_coverage where match_id=$1",[Number(matchId)])
      .then(value=>value.rows??[]).catch(()=>[]),
    execute("select id,observed_at,phase,finished,observed_clock_minute,observed_clock_second,score_home,score_away,corners_home,corners_away,yellow_home,yellow_away,red_home,red_away,fouls_home,fouls_away from app_zizobet_dashboard_snapshot where match_id=$1 order by observed_at,id",[Number(matchId)])
      .then(value=>value.rows??[]).catch(()=>[]),
    execute("select home_score,away_score,base_home_score,base_away_score,source,recorded_at from app_match_penalty_result where match_id=$1",[Number(matchId)])
      .then(value=>value.rows?.[0]??null).catch(()=>null)
  ]);
  const groupedPeriods=buildPeriodStatistics({
    eventFacts:phaseFactRows,coverage:phaseCoverageRows,
    snapshots:phaseSnapshotRows,result,penaltyResult:penaltyPhaseResult
  });
  const groupedMap={...(resolved.statistics?.periods??{})};
  for(const [period,values] of Object.entries(groupedPeriods.periods)){
    if(values&&Object.keys(values).length)
      groupedMap[period]={...(groupedMap[period]??{}),...values};
  }
  if(groupedPeriods.extraTimeOccurred){
    // FT-minus-HT means 2H only in a 90-minute match. Once ET is confirmed,
    // discard every derived 2H count that could contain extra-time incidents.
    const secondHalfFacts=groupedPeriods.periods.secondHalf??{};
    const safeSecondHalf={};
    for(const field of ['goals','corners','cards','yellow','red','fouls']){
      if(secondHalfFacts[field])safeSecondHalf[field]=secondHalfFacts[field];
    }
    if(Object.keys(safeSecondHalf).length)groupedMap.secondHalf=safeSecondHalf;
    else delete groupedMap.secondHalf;
  }
  if(Object.keys(groupedMap).length)resolved.statistics={...resolved.statistics,periods:groupedMap};
  resolved._periodScope={
    extraTimeOccurred:groupedPeriods.extraTimeOccurred,
    penaltiesOccurred:groupedPeriods.penaltiesOccurred,
    evidence:groupedPeriods.evidence
  };
  return resolved;
}

/** manual result (admin "settle" button): stores the score the admin entered */
export async function storeResult(matchId, homeScore, awayScore, { homeTeam = null, awayTeam = null } = {}) {
  await query(
    `insert into app_match_result (match_id, home_team, away_team, home_score, away_score, source)
     values ($1, $2, $3, $4, $5, 'ADMIN')
     on conflict (match_id) do update set
       home_score = excluded.home_score,
       away_score = excluded.away_score,
       source = 'ADMIN',
       home_team  = coalesce(excluded.home_team, app_match_result.home_team),
       away_team  = coalesce(excluded.away_team, app_match_result.away_team)`,
    [Number(matchId), homeTeam, awayTeam, Number(homeScore), Number(awayScore)],
  );
  return getResult(matchId);
}

/** Store a separately verified penalty-shootout result. Never write it into
 * app_match_result: ordinary 1X2/goals markets must not consume shootout kicks.
 */
export async function storePenaltyShootoutResult(matchId,homeScore,awayScore,{
 homeTeam=null,awayTeam=null,actorId,reason,execute=query
}={}){
 const id=Number(matchId),home=Number(homeScore),away=Number(awayScore);
 if(!Number.isSafeInteger(id)||id<=0)throw Object.assign(new Error('ID e ndeshjes nuk është i vlefshëm.'),{status:400});
 if(!Number.isSafeInteger(home)||!Number.isSafeInteger(away)||home<0||away<0||home>30||away>30||home===away)
  throw Object.assign(new Error('Rezultati i penalltive duhet të ketë dy numra të plotë të ndryshëm nga 0 deri në 30.'),{status:400});
 if(!actorId)throw Object.assign(new Error('Mungon administratori përgjegjës.'),{status:400});
 const h=String(homeTeam??'').trim(),a=String(awayTeam??'').trim(),note=String(reason??'').trim();
 if(!h||!a||h===a)throw Object.assign(new Error('Emrat e të dy ekipeve duhen konfirmuar.'),{status:400});
 if(note.length<8||note.length>500)throw Object.assign(new Error('Arsyeja duhet të ketë 8 deri në 500 karaktere.'),{status:400});
 const res=await execute(
  `insert into app_match_penalty_result
    (match_id,home_team,away_team,home_score,away_score,source,actor_id,reason,recorded_at)
   values($1,$2,$3,$4,$5,'ADMIN',$6,$7,now())
   on conflict(match_id) do update set
    home_team=excluded.home_team,away_team=excluded.away_team,
    home_score=excluded.home_score,away_score=excluded.away_score,
    source='ADMIN',actor_id=excluded.actor_id,reason=excluded.reason,recorded_at=now()
   returning match_id,home_team,away_team,home_score,away_score,source,actor_id,reason,recorded_at`,
  [id,h,a,home,away,actorId,note]
 );
 return res.rows[0]??null;
}

export async function getPenaltyShootoutResult(matchId,{execute=query}={}){
 const res=await execute(
  'select match_id,home_team,away_team,home_score,away_score,base_home_score,base_away_score,source,actor_id,reason,recorded_at from app_match_penalty_result where match_id=$1',
  [Number(matchId)]
 );
 return res.rows[0]??null;
}

/** results for a set of matches (used by the settler to find work) */
export async function resultsFor(matchIds = []) {
  if (!matchIds.length) return new Map();
  const res = await query('select * from app_match_result where match_id = any($1::bigint[])', [matchIds]);
  return new Map(res.rows.map((r) => [String(r.match_id), r]));
}

export async function recentResults(limit = 50) {
  const res = await query(
    `select r.*, (select count(*)::int from app_ticket_line l where l.match_id = r.match_id) as lines
       from app_match_result r order by r.finished_at desc limit $1`,
    [Math.min(Number(limit) || 50, 200)],
  );
  return res.rows;
}

/**
 * Administrator-only review queue: why tickets cannot yet be graded.
 * The short ticket codes users see are prefixes of UUIDs; we join on the
 * stored provider match IDs, not on fuzzy team names or user-supplied scores.
 */
export async function pendingSettlementReview(limit = 100) {
  const max = Math.min(300, Math.max(1, Math.trunc(Number(limit) || 100)));
  const { rows } = await query(
    `select l.match_id,
            min(l.match_name) as match_name,
            count(*)::int as pending_lines,
            count(distinct l.ticket_id)::int as pending_tickets,
            min(t.placed_at) as oldest_ticket_at,
            array_agg(distinct l.market_name) as market_names
       from app_ticket_line l
       join app_ticket t on t.id = l.ticket_id
      where t.status = 'PENDING' and l.status = 'PENDING'
      group by l.match_id
      order by min(t.placed_at) asc
      limit $1`,
    [max],
  );
  if (!rows.length) return [];

  const matchIds=rows.map(r=>Number(r.match_id));
  const recorded = await resultsFor(matchIds);
  const reviewRows=matchIds.length?(await query('select match_id,payload from app_stat_review where match_id=any($1::bigint[])',[matchIds])).rows:[];
  const reviews=new Map(reviewRows.map(item=>[String(item.match_id),item.payload]));
  const overrideRows=matchIds.length?(await query('select l.match_id,l.id as line_id,l.market_name,l.outcome_name,o.status,o.actor_id,u.username as actor_name,o.reason,o.source,o.updated_at from app_settlement_override o join app_ticket_line l on l.id=o.line_id left join app_user u on u.id=o.actor_id where l.match_id=any($1::bigint[]) order by l.match_id,l.id',[matchIds])).rows:[];
  const manualByMatch=new Map();for(const item of overrideRows){const key=String(item.match_id);if(!manualByMatch.has(key))manualByMatch.set(key,[]);manualByMatch.get(key).push(item);}
  return Promise.all(rows.map(async row => {
    const storedBase=recorded.get(String(row.match_id));
    const review=reviews.get(String(row.match_id))??null;
    const stored=storedBase?resolveSettlementStatistics({...storedBase,statistics_review:review,
      statistics_review_pending:process.env.STATS_PROVIDERS_ENABLED!=='false'&&!review}):null;
    const current = await getMatchById(Number(row.match_id));
    const kickoff = current?.start_at ? new Date(current.start_at).toISOString() : null;
    const timestamp = new Date(row.oldest_ticket_at).getTime();
    const ageHours = Number.isFinite(timestamp) ? Math.max(0, Math.round((Date.now() - timestamp) / 3600000)) : null;
    const finalScore = stored ? `${stored.home_score}-${stored.away_score}` : null;
    const marketNames = row.market_names ?? [];
    const incompleteStats = !!stored && marketNames.some(name =>
      eventMarketRequirement({name}) ||
      (/\b(?:first|1st)\s*half\b/i.test(name) &&
        (stored.half_home_score == null || stored.half_away_score == null)) ||
      (isStatisticMarket({market_name:name}) && ((String(stored.source??'').toUpperCase()!=='ZIZOBET'&&statisticsNeedReview({market_name:name},stored))||!hasStatisticEvidence({market_name:name},stored))) ||
      (/\bcorners?\b/i.test(name) && (stored.corners_home == null || stored.corners_away == null)) ||
      (/\bcards?\b|booking/i.test(name) && (stored.cards_home == null || stored.cards_away == null)) ||
      /early\s*payout/i.test(name));
    const reason = stored
      ? (incompleteStats ? 'MISSING_MARKET_STATS' : 'RESULT_STORED')
      : current && isFinished(current) ? 'FINAL_FRAME_NOT_ARCHIVED'
      : current?.active && isStillCurrentFixture(current) ? 'NO_FINAL_FEED_SIGNAL'
      : 'FINAL_RESULT_MISSING';
    return {
      matchId: String(row.match_id), matchName: row.match_name,
      pendingLines: Number(row.pending_lines), pendingTickets: Number(row.pending_tickets),
      oldestTicketAt: row.oldest_ticket_at, ageHours,
      kickoff, finalScore, reason,
      marketNames,
      manualOverrides:manualByMatch.get(String(row.match_id))??[],
      statisticsReview:review,
      statisticMarkets:marketNames.filter(name=>isStatisticMarket({market_name:name})).map(name=>({
       marketName:name,needsManualReview:statisticsNeedReview({market_name:name},stored),
       evidence:Object.fromEntries(settlementStatisticFields({market_name:name}).map(field=>[field,{
        primary:stored?.statistics?.[field]??(field==='corners'?{home:stored?.corners_home,away:stored?.corners_away}:field==='cards'?{home:stored?.cards_home,away:stored?.cards_away}:null),
        sources:stored?._settlementSources?.[field]??[],conflict:review?.conflicts?.[field]??null
       }]))
      })),
      feedStatus: current?.feed_status ?? null,
      feedScoreAt: current?.score_at ?? null,
    };
  }));
}

/** A fixture seen recently and not already beyond a day past kickoff. */
function isStillCurrentFixture(match) {
  if (match.active === false || /^(?:ended|finished|cancelled)$/i.test(String(match.status ?? ''))) return false;
  if (!match.start_at) return true;
  const kickoff = new Date(match.start_at).getTime();
  return !Number.isFinite(kickoff) || Date.now() - kickoff <= 24 * 3600000;
}

/** results that still have unsettled lines (the settler's work queue) */
export async function unsettledMatchIds() {
  const res = await query(
    `select distinct l.match_id
       from app_ticket_line l
       join app_match_result r on r.match_id = l.match_id
       join app_ticket t on t.id = l.ticket_id
      where l.status = 'PENDING' and t.status = 'PENDING'
      order by l.match_id`,
  );
  return res.rows.map((r) => r.match_id);
}
