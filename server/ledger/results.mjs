/**
 * Final results.
 *
 * The board keeps matches in memory, so when a match is seen finished its result is copied
 * here immediately. Settlement then never depends on the live feed: it works after a
 * restart, and later (admin "settle") for matches that have long left the board.
 */
import { query } from '../db.mjs';
import {loadEventEvidence,isVerifiedWinbeastFeedConstructEvidence} from './event-evidence.mjs';
import { getMatches, getMatchById } from '../matches.mjs';
import {matchSnapshots} from './match-snapshots.mjs';
import {eventMarketRequirement} from './event-market-policy.mjs';
import {teamStatisticsFromRow,verifiedFinalStatistics} from '../match-statistics.mjs';
import {isStatisticMarket,hasStatisticEvidence} from './statistic-markets.mjs';
import {reconcileFinalWinbeastFeedConstructWithZizobet} from './winbeast-feedconstruct-zizobet-reconciliation.mjs';
import {resolveSettlementStatistics,statisticsNeedReview,settlementStatisticFields} from './settlement-review.mjs';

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

const dashboardPair=value=>value&&['home','away'].every(side=>
 value[side]!=null&&value[side]!==''&&Number.isSafeInteger(Number(value[side]))&&Number(value[side])>=0)
 ?{home:Number(value.home),away:Number(value.away)}:null;
const dashboardPayload=value=>{
 if(typeof value==='string'){try{return JSON.parse(value);}catch{return null;}}
 return value&&typeof value==='object'?value:null;
};

/**
 * A finished Zizobet Dashboard snapshot is an authoritative primary result
 * when the ordinary match feed has already dropped the fixture. Never use a
 * shootout or extra-time scoreboard as the regular-time result.
 */
export function dashboardFinishedResultParameters(match,snapshot){
 if(snapshot?.finished!==true)return null;
 const payload=dashboardPayload(snapshot.payload);
 // The database finished flag is written only from an explicit Zizobet
 // Dashboard FT signal. Do not require the raw payload to repeat that flag.
 const phase=[payload.phase,snapshot.phase,payload.feedStatus,payload.dashboardStatus]
  .filter(value=>value!=null).join(' ').toLowerCase().replace(/[^a-z0-9]/g,'');
 if(/extratime|penalt|shootout/.test(phase))return null;
 const score=dashboardPair(payload.score)??(
  snapshot.score_home!=null&&snapshot.score_home!==''&&Number.isSafeInteger(Number(snapshot.score_home))&&Number(snapshot.score_home)>=0&&
  snapshot.score_away!=null&&snapshot.score_away!==''&&Number.isSafeInteger(Number(snapshot.score_away))&&Number(snapshot.score_away)>=0
   ?{home:Number(snapshot.score_home),away:Number(snapshot.score_away)}:null);
 const home=String(match?.home??match?.home_team??payload.homeTeam??'').trim();
 const away=String(match?.away??match?.away_team??payload.awayTeam??'').trim();
 if(!score||!home||!away||home.toLowerCase()===away.toLowerCase())return null;
 const counters=payload.counters??{};
 const snapshotPair=(home,away)=>dashboardPair({home,away});
 const corners=dashboardPair(counters.corner)??snapshotPair(snapshot.corners_home,snapshot.corners_away);
 const yellow=dashboardPair(counters.yellow)??snapshotPair(snapshot.yellow_home,snapshot.yellow_away);
 const red=dashboardPair(counters.red)??snapshotPair(snapshot.red_home,snapshot.red_away);
 const cards=dashboardPair(counters.card)??(yellow&&red?{
  home:yellow.home+red.home,away:yellow.away+red.away
 }:null);
 const statistics={};
 if(corners)statistics.corners=corners;
 if(yellow)statistics.yellow=yellow;
 if(red)statistics.red=red;
 if(cards)statistics.cards=cards;
 const fouls=dashboardPair(counters.foul)??snapshotPair(snapshot.fouls_home,snapshot.fouls_away);
 if(fouls)statistics.fouls=fouls;
 const observedAt=snapshot.observed_at??payload.observedAt??null;
 if(!observedAt||!Number.isFinite(Date.parse(observedAt)))return null;
 return [Number(snapshot.match_id),home,away,score.home,score.away,
  corners?.home??null,corners?.away??null,cards?.home??null,cards?.away??null,
  JSON.stringify(statistics),observedAt];
}

const DASHBOARD_FINAL_RESULT_UPSERT=`
 insert into app_match_result
  (match_id,home_team,away_team,home_score,away_score,corners_home,corners_away,
   cards_home,cards_away,statistics,source,finished_at)
 values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,'ZIZOBET',$11)
 on conflict(match_id) do update set
  home_team=excluded.home_team,away_team=excluded.away_team,
  home_score=excluded.home_score,away_score=excluded.away_score,
  corners_home=coalesce(excluded.corners_home,app_match_result.corners_home),
  corners_away=coalesce(excluded.corners_away,app_match_result.corners_away),
  cards_home=coalesce(excluded.cards_home,app_match_result.cards_home),
  cards_away=coalesce(excluded.cards_away,app_match_result.cards_away),
  statistics=coalesce(app_match_result.statistics,'{}'::jsonb)||excluded.statistics,
  source='ZIZOBET',finished_at=coalesce(app_match_result.finished_at,excluded.finished_at)
 where app_match_result.source in ('FEED','ZIZOBET','RECOVERY','UNVERIFIED_LEGACY')
  and app_match_result.settled_at is null
 returning (xmax=0) as inserted
`;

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

/**
 * Persist a final score and counters only after the Winbeast/FeedConstruct
 * identity, final status, score and FeedConstruct chronology have reconciled.
 * Zizobet may have created an earlier provisional result row; this verified
 * provider result replaces it, but never overwrites an admin correction or a
 * result whose ticket settlement is already frozen.
 */
export async function storeWinbeastFeedConstructResult(matchId,evidence,{execute=query}={}){
 const id=Number(matchId),score=evidence?.score??{},counts=evidence?.counts??{};
 if(!Number.isSafeInteger(id)||id<=0||!isVerifiedWinbeastFeedConstructEvidence(evidence)||
    evidence.zizobetReconciled!==true)
  return {recorded:false,reason:'WINBEAST_FEEDCONSTRUCT_ZIZOBET_RECONCILIATION_REQUIRED'};
 const whole=value=>value!=null&&Number.isSafeInteger(Number(value))&&Number(value)>=0?Number(value):null;
 const home=whole(score.home),away=whole(score.away);
 const cornersHome=whole(counts.corner?.home),cornersAway=whole(counts.corner?.away);
 const hasYellowRed=evidence.hasYellowRed===true;
 const cardsReconciled=evidence.cardsReconciled===true;
 const cardsHome=hasYellowRed||!cardsReconciled?null:whole(counts.card?.home);
 const cardsAway=hasYellowRed||!cardsReconciled?null:whole(counts.card?.away);
 if(home===null||away===null||home!==evidence.events.filter(event=>event.type==='goal'&&event.team==='home').length||
    away!==evidence.events.filter(event=>event.type==='goal'&&event.team==='away').length||
    cornersHome===null||cornersAway===null||(cardsReconciled&&!hasYellowRed&&(cardsHome===null||cardsAway===null)))
  return {recorded:false,reason:'FINAL_PROVIDER_COUNTERS_INCOMPLETE'};
 const statistics={
  goals:{home,away},corners:{home:cornersHome,away:cornersAway},
  cards:hasYellowRed?null:{home:cardsHome,away:cardsAway},
  yellow:hasYellowRed?null:(counts.yellow??null),
  red:hasYellowRed?null:(counts.red??null),
  cardReviewRequired:hasYellowRed||!cardsReconciled,
  source:'WINBEAST_FEEDCONSTRUCT'
 };
 const result=await execute(`insert into app_match_result
  (match_id,home_team,away_team,home_score,away_score,corners_home,corners_away,
   cards_home,cards_away,statistics,source,finished_at)
  values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,'WINBEAST_FEEDCONSTRUCT',now())
  on conflict(match_id) do update set
   home_team=excluded.home_team,away_team=excluded.away_team,
   home_score=excluded.home_score,away_score=excluded.away_score,
   corners_home=excluded.corners_home,corners_away=excluded.corners_away,
   cards_home=excluded.cards_home,cards_away=excluded.cards_away,
   statistics=excluded.statistics,source='WINBEAST_FEEDCONSTRUCT',
   finished_at=excluded.finished_at
  where app_match_result.source in ('FEED','ZIZOBET','RECOVERY','UNVERIFIED_LEGACY','WINBEAST_FEEDCONSTRUCT')
    and app_match_result.settled_at is null
  returning match_id,source,finished_at`,
  [id,String(evidence.feedConstructMemberMap?.home?.name??evidence.events.find(event=>event.team==='home')?.teamName??'Home'),
   String(evidence.feedConstructMemberMap?.away?.name??evidence.events.find(event=>event.team==='away')?.teamName??'Away'),
   home,away,cornersHome,cornersAway,cardsHome,cardsAway,JSON.stringify(statistics)]);
 return {recorded:(result.rowCount??result.rows?.length??0)>0,row:result.rows?.[0]??null};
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
  const pendingLines = await query(`select l.match_id,
      max(nullif(l.accepted_contract->>'homeTeamName','')) as home_team,
      max(nullif(l.accepted_contract->>'awayTeamName','')) as away_team
    from app_ticket_line l join app_ticket t on t.id=l.ticket_id
    where l.status='PENDING' and t.status='PENDING'
    group by l.match_id order by l.match_id`);
  const pendingMatchIds = new Set(pendingLines.rows.map((r) => Number(r.match_id)));
  const pendingTeamNames = new Map(pendingLines.rows.map(r=>[Number(r.match_id),{
    home:r.home_team??null,away:r.away_team??null
  }]));

  const candidateMatches = new Map(rows.map(row => [Number(row.match_id), row]));
  for(const persisted of await matchSnapshots.load([...pendingMatchIds])){
    const id=Number(persisted.match_id);
    if(isFinished(persisted))
      candidateMatches.set(id,preferVerifiedFinal(candidateMatches.get(id),persisted));
    else if(!candidateMatches.has(id))
      // Even a non-final cached row carries the fixture's verified team names.
      // The separate Dashboard snapshot below is the authority for FT status.
      candidateMatches.set(id,persisted);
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
      if (result.recorded) stored++;
    } catch (e) {
      // A single malformed feed record may not block settlement of hundreds
      // of unrelated football fixtures already saved to the ledger.
      console.error('[settle] result archive failed for match', row.match_id, e.message);
    }
  }

  // The match catalogue can drop a finished fixture before the ordinary
  // FT archiver sees it. Recover only explicit, finished Zizobet Dashboard
  // snapshots for matches that still have pending player tickets.
  if(pendingMatchIds.size){
    try{
      const snapshots=(await query(`select distinct on(match_id) *
       from app_zizobet_dashboard_snapshot
       where match_id=any($1::bigint[]) and finished=true
        and score_home is not null and score_away is not null
       order by match_id,observed_at desc,id desc`,[[...pendingMatchIds]])).rows;
      for(const snapshot of snapshots){
        const id=Number(snapshot.match_id);
        let match=candidateMatches.get(id)??null;
        if(!match)match=await getMatchById(id);
        if(!match){
          const names=pendingTeamNames.get(id)??{};
          match={home:names.home,away:names.away};
        }
        const params=dashboardFinishedResultParameters(match,snapshot);
        if(!params)continue;
        try{
          const saved=await query(DASHBOARD_FINAL_RESULT_UPSERT,params);
          if((saved.rowCount??saved.rows?.length??0)>0)stored++;
        }catch(error){
          console.error('[settle] Dashboard final result archive failed for match',id,error.message);
        }
      }
    }catch(error){
      // Older database snapshots may predate the Dashboard archive migration.
      console.warn('[settle] Dashboard final result recovery unavailable:',error.message);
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
 const finalSource=String(result?.source??'').toUpperCase();
 if(finalSource!=='WINBEAST_FEEDCONSTRUCT')return secondHalf;
 for(const field of ['shots','shotsOnTarget','fouls','offsides','corners','yellow','red','cards']){
  const sources=resolved?._settlementSources?.[field];
  const sameSource=Array.isArray(sources)&&sources.length===1&&
   String(sources[0]).toUpperCase()===finalSource;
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
  let primaryEvidence=null;
  if(source==='WINBEAST_FEEDCONSTRUCT'){
    try{primaryEvidence=await readEvidence(matchId);}catch{return null;}
    if(!isVerifiedWinbeastFeedConstructEvidence(primaryEvidence))return null;
    // Re-run the cross-check against the latest confirmed Zizobet Timeline on
    // every financial read. A previously matched snapshot cannot outlive a
    // newer correction or an invalidated/incomplete Zizobet event archive.
    const reconciliation=await reconcileFinalWinbeastFeedConstructWithZizobet(
      Number(matchId),primaryEvidence,{execute});
    if(reconciliation.status!=='MATCH')return null;
    primaryEvidence={
      ...primaryEvidence,
      zizobetReconciliation:reconciliation,
      zizobetReconciled:true,
      cardsReconciled:reconciliation.kinds?.card?.status==='MATCH'
    };
  }else if(source!=='ADMIN'){
    // Zizobet and legacy FEED rows only discover the fixture/result candidate.
    // They are never a financial verification source; wait for the verified
    // Winbeast score + FeedConstruct chronology or an explicit admin result.
    return null;
  }
  const review=(await execute('select payload from app_stat_review where match_id=$1',[Number(matchId)])).rows[0]?.payload;
  result.statistics_review=review??null;
  result.statistics_review_pending=process.env.STATS_PROVIDERS_ENABLED!=='false'&&!review;
  // For automated settlement, this row is written only from the reconciled
  // Winbeast score and FeedConstruct event/count evidence. Admin rows remain manual.
  // Optional timeline storage must not stop ordinary result/statistics tickets.
  try{result.event_evidence=primaryEvidence??await readEvidence(matchId);}catch(error){
    result.event_evidence=null;
    if(onEvidenceError)onEvidenceError(error);
    else if(Date.now()-evidenceWarningAt>60000){evidenceWarningAt=Date.now();console.warn('[settle] optional event evidence unavailable; event selections remain pending');}
  }
  if(source==='WINBEAST_FEEDCONSTRUCT'){
    let statistics=result.statistics;
    if(typeof statistics==='string'){try{statistics=JSON.parse(statistics||'{}');}catch{statistics={};}}
    statistics={...(statistics??{})};
    if(primaryEvidence.cardsReconciled===true&&primaryEvidence.hasYellowRed!==true){
      const cards=primaryEvidence.counts?.card;
      const yellow=primaryEvidence.counts?.yellow,red=primaryEvidence.counts?.red;
      if(cards&&yellow&&red){
        result.cards_home=Number(cards.home);result.cards_away=Number(cards.away);
        statistics.cards={home:Number(cards.home),away:Number(cards.away)};
        statistics.yellow={home:Number(yellow.home),away:Number(yellow.away)};
        statistics.red={home:Number(red.home),away:Number(red.away)};
        statistics.cardReviewRequired=false;
      }
    }else{
      result.cards_home=null;result.cards_away=null;
      statistics.cards=null;statistics.yellow=null;statistics.red=null;
      statistics.cardReviewRequired=true;
    }
    result.statistics=statistics;
  }
  const resolved=resolveSettlementStatistics(result);
  // HT aggregate counters are archived separately from the final scoreboard.
  // Derive second-half counts only when both independently recorded periods
  // are available and the final cumulative counter is not below the HT count.
  let firstHalf={},halfEvidence=null;
  try{
    halfEvidence=(await execute(
      "select half_home_score,half_away_score,statistics,source,signature_first_seen_at as first_seen_at,confirmed_at,evidence "+
      "from app_match_half_result where match_id=$1 and source='WINBEAST_FEEDCONSTRUCT' "+
      "and confirmed_at is not null order by confirmed_at desc limit 1",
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
export async function unsettledMatchIds({runQuery=query}={}) {
  // Include every pending-ticket match, even before an FT result row exists.
  // Live milestone grading and missing-result diagnostics must not silently
  // disappear behind an INNER JOIN to app_match_result.
  const res = await runQuery(
    `select distinct l.match_id
       from app_ticket_line l
       join app_ticket t on t.id = l.ticket_id
      where l.status = 'PENDING' and t.status = 'PENDING'
      order by l.match_id`,
  );
  return res.rows.map((r) => r.match_id);
}
