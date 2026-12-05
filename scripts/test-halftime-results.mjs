import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {HALFTIME_RESULT_SQL,extractConfirmedHalfTimeCandidate,
 persistHalfTimeCandidate,deriveDashboardHalfTimeCandidate} from '../server/ledger/halftime-results.mjs';
import {infoOf} from '../server/zizobet/normalize.mjs';
import {normalizeTeamStatistics} from '../server/match-statistics.mjs';
import {firstHalfScoreOnly,gradeAtVerifiedHalfTime,scorePeriodOf} from '../server/ledger/settler.mjs';
import {gradeStoredEventContract} from '../server/ledger/match-event-facts.mjs';
import {snapshotRow} from '../server/ledger/match-snapshots.mjs';
import {deriveVerifiedSecondHalfStatistics} from '../server/ledger/results.mjs';
const observed='2026-11-11T20:45:30Z',status='2026-11-11T20:45:31Z';
const live={match_id:123,home:'Red FC',away:'Blue FC',home_score:2,away_score:1,
 periods_score:[{t1:2,t2:1}],feed_status:'HT',score_at:observed,
 feed_status_at:status,clock_at:'2026-11-11T20:45:32Z',raw:{provider:'ZIZOBET'}};
// Native Zizobet SetScores can report only one completed period at HT.
const feedMeta={statuses:new Map([['1_31','Half Time'],['1_30','1st half']])};
const htNative=infoOf({match_id:123,service:'LIVE'},
 {EventStatus:31,Score:'2:1',SetScores:['2:1']},feedMeta);
assert.deepEqual(htNative.periodsScore,[{t1:2,t2:1}]);
assert.equal(htNative.feedStatus,'Half Time');
const inPlay=infoOf({match_id:123,service:'LIVE'},
 {EventStatus:30,Score:'2:1',SetScores:['2:1']},feedMeta);
assert.equal(inPlay.periodsScore,undefined,
 'A single first-period value is not final before HT');
const candidate=extractConfirmedHalfTimeCandidate(live);
assert.equal(Date.parse(candidate.observedAt),Date.parse(live.clock_at),
 'HT confirmation uses the time of the provider clock snapshot, not frozen score/phase timestamps');
const secondPoll=extractConfirmedHalfTimeCandidate({...live,
 clock_at:'2026-11-11T20:45:38Z'});
assert.ok(Date.parse(secondPoll.observedAt)>Date.parse(candidate.observedAt),
 'A later unchanged 2:1 HT observation has a strictly newer independent snapshot time');
assert.equal(extractConfirmedHalfTimeCandidate({...live,clock_at:null}),null,
 'No new primary clock observation cannot confirm a repeated half-time score');
const persistedSnapshot=snapshotRow(live);
assert.equal(persistedSnapshot.clock_at,live.clock_at,
 'Durable match snapshots retain the match-info clock observation timestamp');

assert.deepEqual([candidate.home,candidate.away],[2,1]);
assert.equal(candidate.source,'ZIZOBET');
const withStats=extractConfirmedHalfTimeCandidate({...live,stats:{
 home:normalizeTeamStatistics({shots:10,shotsOnTarget:4,fouls:7,offsides:2,corners:6,yellow:1,red:0},{observedAt:status}),
 away:normalizeTeamStatistics({shots:5,shotsOnTarget:2,fouls:8,offsides:1,corners:4,yellow:2,red:0},{observedAt:status})
}});
assert.deepEqual(withStats.statistics,{
 shots:{home:10,away:5},shotsOnTarget:{home:4,away:2},fouls:{home:7,away:8},
 offsides:{home:2,away:1},corners:{home:6,away:4},yellow:{home:1,away:2},
 red:{home:0,away:0},cards:{home:1,away:2}
},'HT snapshot archives the cumulative first-half statistic counters');
assert.ok(HALFTIME_RESULT_SQL.includes('app_match_half_result'));
for(const phase of ['LIVE','PREMATCH','1H','']){
 assert.equal(extractConfirmedHalfTimeCandidate({...live,feed_status:phase}),null);
}
assert.equal(extractConfirmedHalfTimeCandidate({...live,raw:{provider:'YBETS'}}),null);
assert.equal(extractConfirmedHalfTimeCandidate({...live,raw:{provider:'FOTMOB'}}),null);
assert.equal(extractConfirmedHalfTimeCandidate({...live,home_score:3}),null,
 'At HT, current score and confirmed first period must agree');
assert.equal(extractConfirmedHalfTimeCandidate({...live,
 feed_status_at:'2026-11-11T20:50:00Z'}),null,'reject stale half time scores');
assert.equal(extractConfirmedHalfTimeCandidate({...live,feed_status:'2H',
 home_score:3,away_score:1}),null,'a later 2H snapshot cannot establish the cutoff for live bets placed after HT');
assert.equal(extractConfirmedHalfTimeCandidate({...live,feed_status:'FT',
 home_score:3,away_score:1}),null,'an FT snapshot cannot be backdated as the HT transition');
const half={home_team:'Red FC',away_team:'Blue FC',half_home_score:2,
 half_away_score:1,confirmed_at:'2026-11-11T20:46:00Z',statistics:withStats.statistics};
const pick=(market_name,outcome_name,opts={})=>({
 market_name,outcome_name,outcome_key:outcome_name,period:1,
 line:'',...opts
});
const check=(line,expected)=>assert.equal(gradeAtVerifiedHalfTime(line,half),expected,
 JSON.stringify(line));
check(pick('1st half - Total Goals','Over',{line:'2.5'}),'WON');
check(pick('1st half - Total Shots','Over',{line:'14.5'}),'WON');
check(pick('1st half - Total Shots on Target','Over',{line:'5.5'}),'WON');
check(pick('1st half - Total Fouls','Over',{line:'14.5'}),'WON');
check(pick('1st half - Total Offsides','Over',{line:'2.5'}),'WON');
check(pick('1st half - Total Corners','Over',{line:'9.5'}),'WON');
check(pick('1st half - Total Cards','Over',{line:'2.5'}),'WON');
check(pick('1st half - Total Goals','Under',{line:'2.5'}),'LOST');
const halfScoreOneZero={...half,half_home_score:1,half_away_score:0};
const underHalfGoal={version:1,kind:'half-total',event:'goal',half:1,choice:'under',threshold:0.5};
const overHalfGoal={...underHalfGoal,choice:'over'};
const underHalfLine=pick('1st half - Total Goals','Under',{line:'0.5',live_contract:underHalfGoal});
const overHalfLine=pick('1st half - Total Goals','Over',{line:'0.5',live_contract:overHalfGoal});
assert.equal(firstHalfScoreOnly(underHalfLine),true,
 'A frozen first-half total counter contract is eligible for HT settlement');
assert.equal(gradeAtVerifiedHalfTime(underHalfLine,halfScoreOneZero),'LOST',
 'Under 0.5 first-half goals loses at confirmed HT when the score is 1-0');
assert.equal(gradeAtVerifiedHalfTime(overHalfLine,halfScoreOneZero),'WON',
 'Over 0.5 first-half goals wins at confirmed HT when the score is 1-0');
const underNoGoal={...underHalfLine,market_name:'1st half - Total Goals'};
assert.equal(gradeAtVerifiedHalfTime(underNoGoal,{...half,half_home_score:0,half_away_score:0}),'WON',
 'Under 0.5 first-half goals wins at confirmed HT when the score is 0-0');
const firstHalfCornerUnder=pick('1st half - Total Corners','Under',{
 line:'10.5',live_contract:{version:1,kind:'half-total',event:'corner',half:1,choice:'under',threshold:10.5}
});
assert.equal(gradeAtVerifiedHalfTime(firstHalfCornerUnder,half),'WON',
 'First-half corner total contracts use only the confirmed HT corner counters');
const firstHalfCardOver=pick('1st half - Total Cards','Over',{
 line:'2.5',live_contract:{version:1,kind:'half-total',event:'card',half:1,choice:'over',threshold:2.5}
});
assert.equal(gradeAtVerifiedHalfTime(firstHalfCardOver,half),'WON',
 'First-half card totals settle from the confirmed yellow-plus-red HT counters');
const firstHalfExactPush=pick('1st half - Total Goals','Over',{
 line:'3',live_contract:{version:1,kind:'half-total',event:'goal',half:1,choice:'over',threshold:3}
});
assert.equal(gradeAtVerifiedHalfTime(firstHalfExactPush,half),'VOID',
 'A confirmed integer first-half total push can be voided without waiting for FT');
check(pick('1st half - Result','1'),'WON');
check(pick('1st half - Result','2'),'LOST');
check(pick('Halftime - 3way','1'),'WON');
check(pick('1st half - Correct score','2:1'),'WON');
check(pick('1st half - Correct score','0:0'),'LOST');
check(pick('1st half - Both teams to score','Yes'),'WON');
check(pick('1st half - Double chance','X2'),'LOST');
check(pick('Draw No Bet first half','1'),'WON');
check(pick('1st half - Total Goals','Over',{line:'3.0'}),'VOID');
const noEvidence={...half,confirmed_at:null};
const acceptedAfterHT={...pick('1st half - Result','1'),
 placed_at:'2026-11-11T20:46:00Z'};
const priorHT={...half,first_seen_at:'2026-11-11T20:45:40Z'};
assert.equal(gradeAtVerifiedHalfTime(acceptedAfterHT,priorHT),null,
 'A bet accepted after known HT cannot auto-grade from that known past result');
assert.equal(gradeAtVerifiedHalfTime({...acceptedAfterHT,
 placed_at:'2026-11-11T20:40:00Z'},priorHT),'WON');
assert.equal(gradeAtVerifiedHalfTime(pick('1st half - Result','1'),noEvidence),null);
const frozen=pick('1X2','1',{period:undefined,
 accepted_contract:{providerPeriod:1}});
assert.equal(scorePeriodOf(frozen),1);
assert.equal(gradeAtVerifiedHalfTime(frozen,half),'WON');
assert.equal(gradeAtVerifiedHalfTime(pick('1X2','1',{period:0}),half),null);
for(const line of [
 pick('Full Time Result','1',{period:0}),
 pick('HT/FT','1/1'),
 pick('2nd half - Result','1',{period:2}),
 pick('Both teams to score in both halves','Yes'),
 pick('1st half - Exact cards','3'),
 pick('First corner','1'),
 pick('Anytime goalscorer','Yes')
]){
 assert.equal(firstHalfScoreOnly(line),false,'Other scopes require different evidence: '+line.market_name);
 assert.equal(gradeAtVerifiedHalfTime(line,half),null);
}
let sql='',args;
const firstPending=await persistHalfTimeCandidate(withStats,{execute:async(q,p)=>{
 sql=q;args=p;return {rowCount:1,rows:[{confirmed_at:null,correction_count:0}]};
}});
assert.equal(firstPending.confirmed,false,'One HT sample cannot confirm a financial cutoff');
assert.match(sql,/excluded\.observed_at>app_match_half_result\.observed_at/);
assert.match(sql,/confirmed_at=case/);
assert.match(sql,/interval '5 seconds'/);
assert.match(sql,/first_seen_at=case/);
assert.match(sql,/else null end/);
assert.match(sql,/not \(app_match_half_result\.source='ZIZOBET' and excluded\.source='ZIZOBET_DASHBOARD'\)/,
 'A derived Dashboard HT result cannot overwrite a stronger native Zizobet HT result');
assert.equal(args[0],123);
assert.equal(args[7],'ZIZOBET');
assert.equal(args[8],withStats.observedAt,'Native HT cutoff remains the HT observation time');
assert.equal(JSON.parse(args[9]).shots.home,10,'persisted HT statistics use the new durable JSON argument');
assert.ok(HALFTIME_RESULT_SQL.includes('evidence jsonb'), 'HT proof provenance is persisted separately from the score');

// Exercise the actual PostgreSQL upsert: first observation pending, unchanged
// observation after five seconds confirmed, corrected signature pending again.
const halftimeDb=new PGlite();
try{
 await halftimeDb.exec(HALFTIME_RESULT_SQL);
 const persist=candidate=>persistHalfTimeCandidate(candidate,{
  execute:(query,params)=>halftimeDb.query(query,params)
 });
 const first=await persist(withStats);
 assert.equal(first.stored,true);
 assert.equal(first.confirmed,false);
 const later={...withStats,observedAt:new Date(Date.parse(withStats.observedAt)+6000).toISOString()};
 const confirmed=await persist(later);
 assert.equal(confirmed.confirmed,true,'Two independent matching HT samples at least five seconds apart confirm');
 const weakerDashboardCandidate={...later,source:'ZIZOBET_DASHBOARD',
  firstSeenAt:new Date(Date.parse(later.observedAt)-10000).toISOString(),
  evidence:{source:'zizobet-dashboard'}};
 const weakerDashboard=await persist({...weakerDashboardCandidate,
  observedAt:new Date(Date.parse(later.observedAt)+6000).toISOString()});
 assert.equal(weakerDashboard.stored,false,
  'Dashboard-derived HT evidence cannot overwrite an existing confirmed native HT record');
 const nativeStillStored=(await halftimeDb.query(
  'select source,confirmed_at from app_match_half_result where match_id=$1',[123]
 )).rows[0];
 assert.equal(nativeStillStored.source,'ZIZOBET');
 assert.ok(nativeStillStored.confirmed_at);
 const correction={...later,signature:'corrected-ht-signature',
  observedAt:new Date(Date.parse(later.observedAt)+6000).toISOString()};
 const reset=await persist(correction);
 assert.equal(reset.confirmed,false,'A corrected HT score resets the confirmation window');
 assert.equal(reset.corrections,1);
 const stored=(await halftimeDb.query(
  'select first_seen_at,signature_first_seen_at,confirmed_at,correction_count from app_match_half_result where match_id=$1',[123]
 )).rows[0];
 assert.equal(new Date(stored.first_seen_at).toISOString(),withStats.observedAt,
  'A score correction must not move the original 1H betting cutoff');
 assert.equal(new Date(stored.signature_first_seen_at).toISOString(),correction.observedAt,
  'The corrected HT signature starts a new verification interval');
 assert.equal(stored.confirmed_at,null);

 // A pre-existing legacy/unverified row with an old first_seen_at must not
 // count as the first Zizobet observation for the new two-snapshot rule.
 const oldObserved=new Date(Date.parse(withStats.observedAt)-30000).toISOString();
 const oldFirstSeen=new Date(Date.parse(oldObserved)-3600000).toISOString();
 await halftimeDb.query(
  'insert into app_match_half_result(match_id,home_team,away_team,half_home_score,half_away_score,signature,first_seen_at,signature_first_seen_at,observed_at,source) values($1,$2,$3,$4,$5,$6,$7::timestamptz,$7::timestamptz,$8::timestamptz,\'UNVERIFIED_LEGACY\')',
  [124,withStats.homeTeam,withStats.awayTeam,withStats.home,withStats.away,withStats.signature,oldFirstSeen,oldObserved]
 );
 const firstZizobet=await persist({...withStats,matchId:124});
 assert.equal(firstZizobet.confirmed,false,
  'Legacy first_seen_at cannot bypass the two independent Zizobet observations');
 const legacyRow=(await halftimeDb.query(
  'select first_seen_at,signature_first_seen_at,confirmed_at from app_match_half_result where match_id=$1',[124]
 )).rows[0];
 assert.equal(new Date(legacyRow.first_seen_at).toISOString(),withStats.observedAt);
 assert.equal(new Date(legacyRow.signature_first_seen_at).toISOString(),withStats.observedAt);
 assert.equal(legacyRow.confirmed_at,null);
 const secondZizobet=await persist({...withStats,matchId:124,
  observedAt:new Date(Date.parse(withStats.observedAt)+6000).toISOString()});
 assert.equal(secondZizobet.confirmed,true);
}finally{await halftimeDb.close();}

// A 2H counter may be derived only when the final and HT pairs have the same
// verified provider. FotMob FT minus Zizobet HT is not a valid 2H statistic.
const htStats={corners:{home:6,away:4}};
const mixed=deriveVerifiedSecondHalfStatistics(
 {source:'WINBEAST_FEEDCONSTRUCT'},
 {statistics:{corners:{home:17,away:9}},
  _settlementSources:{corners:[{provider:'fotmob'}]}},
 htStats
);
assert.deepEqual(mixed,{});
const sameSource=deriveVerifiedSecondHalfStatistics(
 {source:'WINBEAST_FEEDCONSTRUCT'},
 {statistics:{corners:{home:17,away:9}},
  _settlementSources:{corners:['WINBEAST_FEEDCONSTRUCT']}},
 htStats
);
assert.deepEqual(sameSource,{corners:{home:11,away:5}});
assert.deepEqual(deriveVerifiedSecondHalfStatistics(
 {source:'ADMIN'},
 {statistics:{corners:{home:17,away:9}},_settlementSources:{corners:['ADMIN']}},
 htStats
),{},'Manual FT totals cannot be mixed with Zizobet HT evidence');
// First-half corners/cards use the actual verified PRIMARY chronology; the
// half-time score alone is insufficient to decide their event totals.
const facts=[
 {team:'home',minute:12,phase:'First Half',seconds:null},
 {team:'home',minute:25,phase:'First Half',seconds:null},
 {team:'away',minute:41,phase:'First Half',seconds:null}
];
const cornerContract={kind:'half-total',event:'corner',half:1,side:'home',
 choice:'over',threshold:1.5};
const verifiedCorner=async(sql)=>{
 if(sql.includes("provider='zizobet-dashboard'"))return {rows:[]};
 if(sql.startsWith('with covered as'))return {rows:[{
  home:2,away:1,total:3,count_home:2,count_away:1,complete:false,
  through_minute:45,open_recovery_gap:false,card_colors_verified:false,
  confirmed_at:'2026-11-11T20:46:00Z',observed_at:'2026-11-11T20:47:00Z',
  second_poll_at:'2026-11-11T20:47:00Z'
 }]};
 if(sql.includes('from app_match_half_result'))return {rows:[{
   confirmed_at:'2026-11-11T20:46:30Z'
 }]};
 if(sql.includes('select minute,seconds,team,phase,card_color'))return {rows:facts};
 throw Error('Unexpected query '+sql);
};
assert.equal(await gradeStoredEventContract({id:'a',match_id:123,live_contract:cornerContract},
 {source:'WINBEAST_FEEDCONSTRUCT'},{execute:verifiedCorner}),'WON',
 '1H corner contract can settle from the confirmed HT primary chronology');
const noHT=async sql=>sql.includes('from app_match_half_result')?{rows:[]}:
 sql.includes('app_match_event_source_state')?{rows:[{timeline_available:true}]}:verifiedCorner(sql);
assert.equal(await gradeStoredEventContract({id:'a',match_id:123,live_contract:cornerContract},
 {source:'WINBEAST_FEEDCONSTRUCT'},{execute:noHT}),null,'No HT confirmation => no 1H corner payout');


const dashboardObservations=[
 {id:101,observation_type:'aggregate_dashboard_correction',kind:'goal',team:'home',
  before_count:0,after_count:2,counter_ordinal:2,phase:'first',
  status:'confirmed-by-final-result'},
 {id:102,observation_type:'event',kind:'goal',team:'away',
  before_count:0,after_count:1,counter_ordinal:1,phase:'second',
  status:'confirmed-by-final-result'}
];
const dashboardSnapshots=[
 {id:201,observed_at:'2026-12-01T21:44:58Z',observed_clock_minute:45,
  phase:'first',finished:false,score_home:2,score_away:0,
  corners_home:3,corners_away:2,yellow_home:1,yellow_away:0,
  red_home:0,red_away:0,fouls_home:4,fouls_away:5},
 {id:202,observed_at:'2026-12-01T21:45:05Z',observed_clock_minute:45,
  phase:'second',finished:false,score_home:2,score_away:0,
  corners_home:3,corners_away:2,yellow_home:1,yellow_away:0,
  red_home:0,red_away:0,fouls_home:4,fouls_away:5},
 {id:203,observed_at:'2026-12-01T22:35:00Z',observed_clock_minute:90,
  phase:'second',finished:true,score_home:2,score_away:1,
  corners_home:7,corners_away:4,yellow_home:2,yellow_away:1,
  red_home:0,red_away:0,fouls_home:10,fouls_away:9}
];
const dashboardHalf=deriveDashboardHalfTimeCandidate({
 matchId:8000079216911,homeTeam:'Cordobes FC II',awayTeam:'Ajolotes Lerma FC',
 finalHome:2,finalAway:1,observations:dashboardObservations,
 snapshots:dashboardSnapshots,
 finalStatistics:{corners:{home:7,away:4},yellow:{home:2,away:1},red:{home:0,away:0},fouls:{home:10,away:9}},
 finalCorners:{home:7,away:4},finalCards:{home:2,away:1},
 observedAt:'2026-12-01T22:40:00Z'
});
assert.deepEqual([dashboardHalf?.home,dashboardHalf?.away],[2,0],
 'A confirmed 0→2 first-half Dashboard aggregate plus a confirmed second-half goal reconstructs HT 2–0');
assert.equal(dashboardHalf.source,'ZIZOBET_DASHBOARD');
assert.equal(dashboardHalf.firstSeenAt,'2026-12-01T21:44:58.000Z',
 'The first-half cutoff is conservatively anchored before the phase transition, not at final confirmation');
assert.equal(dashboardHalf.evidence.firstHalfSnapshotId,201);
assert.equal(dashboardHalf.evidence.secondHalfBoundarySnapshotId,202);
assert.equal(dashboardHalf.evidence.goalObservationIds.length,2);
assert.deepEqual(dashboardHalf.statistics,{
 corners:{home:3,away:2},yellow:{home:1,away:0},red:{home:0,away:0},
 cards:{home:1,away:0},fouls:{home:4,away:5}
},'Dashboard HT snapshot supplies only counters reconciled with Zizobet final statistics');
const derivedSecondHalf=deriveVerifiedSecondHalfStatistics(
 {source:'WINBEAST_FEEDCONSTRUCT'},
 {statistics:{
  corners:{home:7,away:4},yellow:{home:2,away:1},red:{home:0,away:0},
  cards:{home:2,away:1},fouls:{home:10,away:9}
 },_settlementSources:{
  corners:['WINBEAST_FEEDCONSTRUCT'],yellow:['WINBEAST_FEEDCONSTRUCT'],red:['WINBEAST_FEEDCONSTRUCT'],
  cards:['WINBEAST_FEEDCONSTRUCT'],fouls:['WINBEAST_FEEDCONSTRUCT']
 }},
 dashboardHalf.statistics
);
assert.deepEqual(derivedSecondHalf,{
 corners:{home:4,away:2},yellow:{home:1,away:1},red:{home:0,away:0},
 cards:{home:1,away:1},fouls:{home:6,away:4}
},'Second-half counters require FT totals and HT cutoff from the same Winbeast + FeedConstruct evidence source');
 // A Dashboard-derived HT reconstruction remains visible for audit, but it
 // cannot be combined with Winbeast + FeedConstruct FT counters for settlement.
 assert.deepEqual(deriveVerifiedSecondHalfStatistics(
  {source:'WINBEAST_FEEDCONSTRUCT'},
  {statistics:{corners:{home:7,away:4}},
   _settlementSources:{corners:['WINBEAST_FEEDCONSTRUCT']}},
  dashboardHalf.statistics
 ),{},'Dashboard HT counters are not interchangeable with Winbeast + FeedConstruct HT proof');
assert.equal(deriveDashboardHalfTimeCandidate({
 matchId:8000079216911,homeTeam:'Cordobes FC II',awayTeam:'Ajolotes Lerma FC',
 finalHome:2,finalAway:1,observations:dashboardObservations,
 snapshots:dashboardSnapshots.filter(row=>row.id!==202),
 observedAt:'2026-12-01T22:40:00Z'
}),null,'Without a verified second-half boundary the cutoff stays unknown');
assert.equal(deriveDashboardHalfTimeCandidate({
 matchId:8000079216911,homeTeam:'Cordobes FC II',awayTeam:'Ajolotes Lerma FC',
 finalHome:2,finalAway:1,
 observations:[{...dashboardObservations[0],status:'manual-review'},dashboardObservations[1]],
 snapshots:dashboardSnapshots,observedAt:'2026-12-01T22:40:00Z'
}),null,'Unresolved aggregate corrections must not become a half-time score');
assert.equal(deriveDashboardHalfTimeCandidate({
 matchId:8000079216911,homeTeam:'Cordobes FC II',awayTeam:'Ajolotes Lerma FC',
 finalHome:2,finalAway:1,
 observations:[{...dashboardObservations[0],phase:null},dashboardObservations[1]],
 snapshots:dashboardSnapshots,observedAt:'2026-12-01T22:40:00Z'
}),null,'Unknown phase is never inferred from minute alone');
assert.equal(deriveDashboardHalfTimeCandidate({
 matchId:8000079216911,homeTeam:'Cordobes FC II',awayTeam:'Ajolotes Lerma FC',
 finalHome:2,finalAway:1,
 observations:[dashboardObservations[0],{...dashboardObservations[1],phase:'extra_time'}],
 snapshots:dashboardSnapshots,observedAt:'2026-12-01T22:40:00Z'
}),null,'Extra-time goals cannot be folded into regular-time HT reconstruction');

assert.equal(deriveDashboardHalfTimeCandidate({
 matchId:8000079216911,homeTeam:'Cordobes FC II',awayTeam:'Ajolotes Lerma FC',
 finalHome:2,finalAway:1,
 observations:[...dashboardObservations.slice(0,1).map(row=>({...row,payload:{reason:'dashboard_score_baseline_missing'}})),dashboardObservations[1]],
 snapshots:dashboardSnapshots,observedAt:'2026-12-01T22:40:00Z'
}),null,'A missing Dashboard baseline cannot assign old goals to a phase');



const dashboardHalftimeLine=pick('1st half - Odd/Even','Odd',{
 placed_at:'2026-12-01T21:15:00Z'
});
const dashboardHalftimeRecord={
 ...dashboardHalf,home_team:'Cordobes FC II',away_team:'Ajolotes Lerma FC',
 half_home_score:dashboardHalf.home,half_away_score:dashboardHalf.away,
 confirmed_at:'2026-12-01T22:40:06Z',first_seen_at:dashboardHalf.firstSeenAt
};
assert.equal(gradeAtVerifiedHalfTime(dashboardHalftimeLine,dashboardHalftimeRecord),'LOST',
 'Cordobes 2–0 HT is even, so the first-half Odd selection loses from Dashboard-derived evidence');
const contractDashboardHalftimeLine={...dashboardHalftimeLine,period:1,
 live_contract:{kind:'half-parity',event:'goal',half:'1st Half',choice:'odd'}};
assert.equal(firstHalfScoreOnly(contractDashboardHalftimeLine),true,
 'A first-half goal parity contract needs HT score, not event chronology');
assert.equal(gradeAtVerifiedHalfTime(contractDashboardHalftimeLine,dashboardHalftimeRecord),'LOST',
 'A frozen half-parity goal contract grades directly from the confirmed Dashboard HT score');
assert.equal(gradeAtVerifiedHalfTime({...dashboardHalftimeLine,
 placed_at:'2026-12-01T21:45:00Z'},dashboardHalftimeRecord),null,
 'A ticket at/after the conservative Dashboard HT cutoff cannot use the reconstructed result');
const dashboardDb=new PGlite();
try{
 await dashboardDb.exec(HALFTIME_RESULT_SQL);
 const persistDashboard=candidate=>persistHalfTimeCandidate(candidate,{
  execute:(query,params)=>dashboardDb.query(query,params)
 });
 const initial=await persistDashboard(dashboardHalf);
 assert.equal(initial.stored,true);
 assert.equal(initial.confirmed,false);
 const repeat=await persistDashboard({...dashboardHalf,
  observedAt:new Date(Date.parse(dashboardHalf.observedAt)+6000).toISOString()});
 assert.equal(repeat.confirmed,true,
  'The same Dashboard proof must be seen again before it becomes financial HT evidence');
 const storedDashboard=(await dashboardDb.query(
  'select source,half_home_score,half_away_score,first_seen_at,confirmed_at,evidence from app_match_half_result where match_id=$1',
  [dashboardHalf.matchId])).rows[0];
 assert.equal(storedDashboard.source,'ZIZOBET_DASHBOARD');
 assert.deepEqual([storedDashboard.half_home_score,storedDashboard.half_away_score],[2,0]);
 assert.equal(new Date(storedDashboard.first_seen_at).toISOString(),dashboardHalf.firstSeenAt,
  'Repeated confirmation must not move the original conservative HT cutoff');
 assert.equal(storedDashboard.evidence.source,'zizobet-dashboard');
}finally{
 await dashboardDb.close();
}

console.log('PASS HT-only native and Dashboard evidence, Cordobes odd/even, cutoff and stable persistence');
