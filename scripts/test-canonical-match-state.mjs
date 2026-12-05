import assert from 'node:assert/strict';
import {buildCanonicalMatchState} from '../server/ledger/canonical-match-state.mjs';

const state=buildCanonicalMatchState(8000079216911,{
 result:{
  source:'WINBEAST_FEEDCONSTRUCT',home_team:'Cordobes FC II',away_team:'Ajolotes Lerma FC',
  home_score:2,away_score:1,half_home_score:null,half_away_score:null,
  corners_home:7,corners_away:4,cards_home:2,cards_away:1,
  finished_at:'2026-12-02T00:40:00Z',
  statistics:{
   yellow:{home:2,away:1},red:{home:0,away:0},
   fouls:{home:10,away:9},
   periods:{
    firstHalf:{corners:{home:3,away:2},yellow:{home:1,away:0},red:{home:0,away:0},cards:{home:1,away:0},fouls:{home:4,away:5}},
    secondHalf:{corners:{home:4,away:2},yellow:{home:1,away:1},red:{home:0,away:0},cards:{home:1,away:1},fouls:{home:6,away:4}}
   }
  }
 },
 halfTime:{
  source:'WINBEAST_FEEDCONSTRUCT',half_home_score:2,half_away_score:0,
  first_seen_at:'2026-12-01T21:44:58Z',confirmed_at:'2026-12-02T00:45:00Z',
  evidence:{source:'winbeast-feedconstruct',identityVerified:true,scoreVerified:true}
 },
 penalties:{
  home_team:'Cordobes FC II',away_team:'Ajolotes Lerma FC',
  home_score:4,away_score:3,base_home_score:2,base_away_score:1,
  source:'ZIZOBET',recorded_at:'2026-12-02T00:43:00Z'
 },
 eventCoverage:[
  {provider:'zizobet-dashboard',kind:'goal',complete:false,
   dashboard_count_home:2,dashboard_count_away:1,
   dashboard_count_complete:true,dashboard_count_confirmed_at:'2026-12-02T00:42:00Z'},
  {provider:'zizobet',kind:'goal',complete:false,confirmed_at:null}
 ],
 dashboardObservations:[
  {id:1,observation_type:'aggregate_dashboard_correction',kind:'goal',team:'home',
   before_count:0,after_count:2,counter_ordinal:2,phase:'first',
   status:'confirmed-by-final-result',observed_at:'2026-12-01T21:44:58Z'},
  {id:2,observation_type:'event',kind:'goal',team:'away',
   before_count:0,after_count:1,counter_ordinal:1,phase:'second',
   status:'confirmed-by-final-result',observed_at:'2026-12-02T00:25:00Z',
   canonical_event_id:'away-event-1',event_minute:null,event_seconds:null,
   display_minute:83,observed_clock_minute:83,observed_clock_second:12,
   minute_source:'zizobet_dashboard'}
 ],
 eventTimeline:[
  {id:'a-goal',provider:'zizobet',kind:'goal',team:'home',minute:29,seconds:1740,phase:'first_half'},
  {id:'b-goal',provider:'zizobet',kind:'goal',team:'away',minute:83,seconds:4980,
   phase:'second_half',canonicalEventId:'away-event-1'}
 ],
 dashboardSnapshots:[
  {id:11,observed_at:'2026-12-01T21:44:58Z',phase:'first',observed_clock_minute:45,
   score_home:2,score_away:0,corners_home:3,corners_away:2},
  {id:12,observed_at:'2026-12-01T21:45:05Z',phase:'second',observed_clock_minute:45,
   score_home:2,score_away:0,corners_home:3,corners_away:2},
  {id:13,observed_at:'2026-12-02T00:40:00Z',phase:'second',finished:true,
   score_home:2,score_away:1,corners_home:7,corners_away:4}
 ]
});

assert.equal(state.match_id,'8000079216911');
assert.deepEqual(state.score,{
 home:2,away:1,ht_home:2,ht_away:0,ft_home:2,ft_away:1,
 second_half_home:0,second_half_away:1
},'regular-time score and period scores remain independent from penalties');
assert.deepEqual([state.penalties.home,state.penalties.away,state.penalties.margin],[4,3,1]);
assert.deepEqual([state.counters.goals_home,state.counters.goals_away],[2,1]);
assert.deepEqual([state.counters.corners_home_1h,state.counters.corners_away_1h],[3,2]);
assert.deepEqual([state.counters.corners_home_2h,state.counters.corners_away_2h],[4,2]);
assert.deepEqual([state.counters.cards_home_1h,state.counters.cards_away_1h],[1,0]);
assert.equal(state.final_result.status,'confirmed');
assert.equal(state.per_market_readiness.fullTimeScore,true);
assert.equal(state.per_market_readiness.firstHalfScore,true);
assert.equal(state.per_market_readiness.secondHalfScore,true);
assert.equal(state.per_market_readiness.penalties,true);
assert.equal(state.evidence.eventCoverage['zizobet-dashboard:goal'].dashboardCountComplete,true);
assert.equal(state.evidence.eventCoverage['zizobet:goal'].complete,false,
 'Dashboard aggregate count confirmation must not imply individual timeline completeness');
assert.equal(state.evidence.dashboardObservations[0].observationType,'aggregate_dashboard_correction');
assert.equal(state.events.length,2);
assert.equal(state.events[0].minute,29);
assert.equal(state.events[1].minute,83);
assert.equal(state.events[1].seconds,83*60+12,
 'confirmed Dashboard match-clock seconds remain part of canonical event time');
assert.equal(state.events[1].minuteSource,'zizobet_dashboard',
 'canonical chronology preserves the exact time source');

const pending=buildCanonicalMatchState(123,{});
assert.equal(pending.final_result.status,'unavailable');
assert.equal(pending.per_market_readiness.fullTimeScore,false);
assert.equal(pending.penalties,null);

const unconfirmedHalf=buildCanonicalMatchState(124,{
 result:{source:'FEED',home_score:2,away_score:1},
 halfTime:{source:'ZIZOBET_DASHBOARD',half_home_score:2,half_away_score:0,
  confirmed_at:null,evidence:{source:'zizobet-dashboard'}}
});
assert.equal(unconfirmedHalf.evidence.halfTime?.source,'ZIZOBET_DASHBOARD',
 'Unconfirmed HT evidence stays visible for audit rather than disappearing');
assert.equal(unconfirmedHalf.score.ht_home,null,
 'Unconfirmed HT score is not exposed as a verified period score');
assert.equal(unconfirmedHalf.per_market_readiness.firstHalfScore,false,
 'Unconfirmed HT evidence cannot unlock first-half settlement');
const reconciledEventState=buildCanonicalMatchState(777,{
 result:{source:'ZIZOBET',home_score:1,away_score:0},
 dashboardObservations:[{
  id:71,observation_type:'event',kind:'goal',team:'home',before_count:0,after_count:1,
  counter_ordinal:1,phase:'first',status:'confirmed-by-stable-dashboard',
  observed_at:'2026-12-02T10:00:00Z',observed_clock_minute:12,observed_clock_second:15,
  display_minute:12,event_minute:12,event_seconds:735,minute_source:'zizobet_dashboard',
  canonical_event_id:'zizobet:777:goal:home:none:1'
 }],
 eventTimeline:[{
  id:'provider-goal-777',provider:'zizobet',kind:'goal',team:'home',minute:12,seconds:735,
  phase:'first',playerName:'Timeline Scorer',
  canonicalEventId:'zizobet:777:goal:home:none:1'
 }]
});
assert.equal(reconciledEventState.events.length,1,
 'The Timeline incident and Dashboard counter fact with the same canonical ID are one event');
assert.equal(reconciledEventState.events[0].player,'Timeline Scorer',
 'Timeline actor details enrich the Dashboard-owned canonical event');
assert.equal(reconciledEventState.events[0].minuteSource,'zizobet_dashboard',
 'Dashboard event-time provenance remains explicit after Timeline enrichment');

console.log('PASS canonical match state keeps score, periods, counter proof, chronology and shootout evidence distinct');

const explicitPeriods=buildCanonicalMatchState(1300,{
 result:{source:'ZIZOBET',home_score:2,away_score:1},
 eventTimeline:[
  {id:'et-one',provider:'zizobet',kind:'goal',team:'home',minute:100,phase:'1st half of extra time'},
  {id:'et-two',provider:'zizobet',kind:'goal',team:'away',minute:117,phase:'2nd half of extra time'},
  {id:'shootout-one',provider:'zizobet',kind:'goal',team:'home',minute:120,phase:'Penalty Shootout'}
 ]
});
assert.deepEqual(explicitPeriods.events.map(event=>event.phase),
 ['extra_time_1','extra_time_2','penalties'],
 'Timeline phase labels normalize both extra-time halves and penalty shootout separately');


const regulationEtShootoutState=buildCanonicalMatchState(1301,{
 result:{source:'WINBEAST_FEEDCONSTRUCT',home_team:'Home',away_team:'Away',
  home_score:3,away_score:2,half_home_score:null,half_away_score:null,
  corners_home:7,corners_away:6,cards_home:4,cards_away:4,
  statistics:{
   yellow:{home:2,away:2},red:{home:0,away:0},
   periods:{
    firstHalf:{corners:{home:5,away:4},cards:{home:2,away:2}},
    secondHalf:{corners:{home:2,away:2},cards:{home:2,away:2}}
   }
  }},
 halfTime:{
  source:'WINBEAST_FEEDCONSTRUCT',half_home_score:1,half_away_score:1,
  first_seen_at:'2026-12-02T10:00:00Z',confirmed_at:'2026-12-02T10:05:00Z',
  evidence:{source:'winbeast-feedconstruct',identityVerified:true,scoreVerified:true}
 },
 penalties:{home_score:4,away_score:3,base_home_score:3,base_away_score:2,
  source:'ZIZOBET',home_team:'Home',away_team:'Away'},
 dashboardSnapshots:[
  {id:1301,observed_at:'2026-12-02T10:00:00Z',phase:'second_half',observed_clock_minute:90,
   finished:false,score_home:2,score_away:1,corners_home:5,corners_away:4,
   yellow_home:1,yellow_away:1,red_home:0,red_away:0,fouls_home:8,fouls_away:7},
  {id:1302,observed_at:'2026-12-02T10:16:00Z',phase:'extra_time_2',observed_clock_minute:120,
   finished:true,score_home:3,score_away:2,corners_home:7,corners_away:6,
   yellow_home:2,yellow_away:2,red_home:0,red_away:0,fouls_home:12,fouls_away:10},
  {id:1303,observed_at:'2026-12-02T10:20:00Z',phase:'penalties',observed_clock_minute:120,
   finished:true,score_home:3,score_away:2,corners_home:7,corners_away:6,
   yellow_home:2,yellow_away:2,red_home:0,red_away:0,fouls_home:12,fouls_away:10}
 ]
});
assert.deepEqual(regulationEtShootoutState.score,{
 home:3,away:2,ht_home:1,ht_away:1,ft_home:3,ft_away:2,
 second_half_home:1,second_half_away:0
},'90-minute second-half goals exclude the extra-time score delta');
assert.deepEqual([regulationEtShootoutState.counters.goals_home_2h,
 regulationEtShootoutState.counters.goals_away_2h],[1,0]);
assert.deepEqual(regulationEtShootoutState.settlementResult.statistics.periods.afterExtraTime.score,
 {home:3,away:2});
assert.deepEqual(regulationEtShootoutState.settlementResult.statistics.periods.penalties.goals,
 {home:4,away:3});
assert.deepEqual(regulationEtShootoutState.settlementResult.statistics.periods.penalties.cards,
 {home:0,away:0});
assert.equal(regulationEtShootoutState.periodScopes.afterExtraTimeSnapshot,1302);
assert.equal(regulationEtShootoutState.periodScopes.penaltyBoundaryVerified,true);

const alternativeOnlyState=buildCanonicalMatchState(9002,{
 result:{source:'ZIZOBET',home_score:1,away_score:0,corners_home:2,corners_away:3,
  cards_home:1,cards_away:0,
  statistics:{corners:{home:2,away:3},yellow:{home:1,away:0},red:{home:0,away:0}}},
 supplementalStatistics:[{
  provider:'cloudbet',fixtureId:'cb-9002',observedAt:'2026-12-02T12:30:00Z',
  statistics:{corners:{home:9,away:8},yellow:{home:4,away:5}},
  score:{home:4,away:4},eventCount:20
 }]
});
assert.deepEqual(alternativeOnlyState.evidence.supplementalStatistics[0].statistics,{
 corners:{home:9,away:8},yellow:{home:4,away:5}
},'alternative provider aggregates remain available for audit');
assert.deepEqual([
 alternativeOnlyState.counters.corners_home,alternativeOnlyState.counters.corners_away,
 alternativeOnlyState.counters.yellow_home,alternativeOnlyState.counters.yellow_away
],[2,3,1,0],'alternative provider statistics cannot overwrite Zizobet counters');
assert.equal(alternativeOnlyState.evidence.supplementalStatistics[0].settlementAuthority,false,
 'alternative provider snapshots are explicitly non-authoritative');
