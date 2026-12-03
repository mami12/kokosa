import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {reviewReason,manualReviewQueue,dedupeSupplementalTimelineAgainstPrimary} from '../server/ledger/manual-review-queue.mjs';
import {manualSettlement} from '../server/ledger/financial-monitoring.mjs';
import {SETTLEMENT_REVIEW_SQL} from '../server/ledger/settlement-review.mjs';

const now=Date.parse('2026-11-05T20:00:00Z');
assert.equal(reviewReason({
 line_status:'PENDING',ticket_status:'PENDING',market_name:'Total Cards',
 settlement_reason:'YELLOW_RED_CARD_MANUAL_REVIEW'
},now),'YELLOW_RED_CARD_MANUAL_REVIEW',
 'yellow-red dismissal card selections must be surfaced with the explicit manual-review reason');

const sameMinuteTimeline=dedupeSupplementalTimelineAgainstPrimary([
 {id:'z-corner-1',provider:'zizobet',kind:'corner',team:'home',minute:12,seconds:720},
 {id:'z-corner-2',provider:'zizobet',kind:'corner',team:'home',minute:12,seconds:742},
 {id:'cb-corner-1',provider:'cloudbet',kind:'corner',team:'home',minute:12,seconds:721},
 {id:'cb-corner-2',provider:'cloudbet',kind:'corner',team:'home',minute:12,seconds:743},
]);
assert.equal(sameMinuteTimeline.length,2,
 'Two distinct corners in one minute remain two incidents after cross-provider deduplication');
assert.ok(sameMinuteTimeline.every(event=>event.alsoReportedBy?.includes('cloudbet')),
 'Each deduplicated primary event records that Cloudbet reported the same incident');
const base={line_id:'line-a',ticket_id:'ticket-a',match_id:123,
 market_key:'corner-five',line:'11-15',outcome_key:'Yes',
 market_name:'Corner in minutes 11-15',outcome_name:'Yes',match_name:'Home - Away',
 line_status:'PENDING',ticket_status:'PENDING',result_id:123,
 placed_at:new Date(now-86400000).toISOString(),stake:100,odds_at_placement:2,
 username:'tester',home_score:2,away_score:1,statistics_review:null,
 corners_home:4,corners_away:2,cards_home:1,cards_away:1,result_source:'ZIZOBET',
 final_statistics:{shots:{home:7,away:6},shotsOnTarget:{home:3,away:2},fouls:{home:8,away:9},offsides:{home:1,away:2}},
 placement_snapshot:{isLive:true,scoreHome:1,scoreAway:0,clockMilliseconds:20*60000,
  counters:{goal:{home:1,away:0}},statistics:{home:{shots:3,shotsOnTarget:1},away:{shots:2,shotsOnTarget:0}}},
 feed_status:'FT',match_status:'ended'};
assert.equal(reviewReason(base,now),'MISSING_EVENT_TIMELINE');
assert.equal(reviewReason({...base,market_name:'Total Corners'},now),'MISSING_MARKET_STATISTICS');
assert.equal(reviewReason({...base,market_name:'Total Shots on Target',
 statistics_review:{conflicts:{shotsOnTarget:{a:{home:2,away:3},b:{home:4,away:2}}}}},now),'CONFLICTING_API_STATISTICS');
assert.equal(reviewReason({...base,line_status:'VOID',ticket_status:'VOID'},now),'VOID_NEEDS_CONFIRMATION');
assert.equal(reviewReason({...base,line_status:'VOID',ticket_status:'VOID',
 market_name:'Scoring Type',outcome_name:'Penalty'},now),'MISSING_GOAL_METHOD_EVIDENCE',
 'a Scoring Type VOID stays visible with the precise missing method-evidence reason');
assert.equal(reviewReason({...base,market_name:'Scoring Type',
 accepted_contract:{settlementHold:'NATIVE_FINAL_RULE_UNMAPPED'},
 settlement_reason:'NATIVE_RULE_REVIEW'},now),'MISSING_GOAL_METHOD_EVIDENCE',
 'Scoring Type is identified as missing primary goal-method proof');
assert.equal(reviewReason({...base,market_name:'Native market not mapped',
 accepted_contract:{settlementHold:'NATIVE_FINAL_RULE_UNMAPPED'},
 settlement_reason:'NATIVE_RULE_REVIEW'},now),'NATIVE_CONTRACT_REVIEW');

// A two-way integer total that exactly meets its line is a legitimate push.
// It should not generate a false administrator alert.
const fullTimePush={...base,line_status:'VOID',ticket_status:'VOID',
 market_name:'Total 5',line:'5',outcome_key:'under',outcome_name:'Under',
 home_score:2,away_score:3};
assert.equal(reviewReason(fullTimePush,now),null,'confirmed full-time total push is not a manual-review anomaly');
const halfTimePush={...base,line_status:'VOID',ticket_status:'VOID',
 market_name:'Halftime - Total 3',line:'3',outcome_key:'over',outcome_name:'Over',
 accepted_contract:{providerPeriod:1},home_score:2,away_score:3,
 half_home_score:2,half_away_score:1};
assert.equal(reviewReason(halfTimePush,now),null,'confirmed HT total push is not a manual-review anomaly');
const unknownVoid={...base,line_status:'VOID',ticket_status:'VOID',
 market_name:'Scoring type',line:'',outcome_name:'Penalty'};
assert.equal(reviewReason(unknownVoid,now),'MISSING_GOAL_METHOD_EVIDENCE',
 'Scoring Type VOID keeps its precise missing method-evidence review reason');
assert.equal(reviewReason({...base,result_id:null,match_status:'live',feed_status:'live'},now),null,'active fixtures are not invalid');
assert.equal(reviewReason({...base,result_id:null,match_status:'ended',feed_status:'ended'},now),'MISSING_FINAL_RESULT');
assert.equal(reviewReason({...base,result_id:null,start_at:new Date(now+86400000).toISOString(),match_status:'ended',feed_status:'ended'},now),null,
 'a scheduled future match must not create a missing-final-result review');

const rows=[
 base,
 {...base,line_id:'line-b',ticket_id:'ticket-b',market_name:'Total Corners'},
 {...base,line_id:'line-c',ticket_id:'ticket-c',line_status:'VOID',ticket_status:'VOID'},
 {...base,line_id:'line-d',ticket_id:'ticket-d',result_id:null,feed_status:'live',match_status:'live'},
 {...fullTimePush,line_id:'line-e',ticket_id:'ticket-e'},
 {...halfTimePush,line_id:'line-f',ticket_id:'ticket-f'},
 {...unknownVoid,line_id:'line-g',ticket_id:'ticket-g'},
];
let observedSql='',observedParams,noticeBatchCalls=0;
const notices=new Map();
const runQuery=async(sql,params)=>{
 if(sql.includes('insert into app_manual_review_notice')){
  noticeBatchCalls++;
  for(const id of params[0])if(!notices.has(id))notices.set(id,params[1]);
  return {rows:[]};
 }
 if(sql.includes('select line_id,first_seen_at from app_manual_review_notice')){
  return {rows:params[0].filter(id=>notices.has(id)).map(id=>({line_id:id,first_seen_at:notices.get(id)}))};
 }
 if(sql.includes('from app_zizobet_dashboard_observation o')){
  assert.deepEqual(params,[[123]],'individual ticket proof loads Dashboard observations by shared match ID');
  return {rows:[{
   match_id:123,id:901,observation_type:'event',kind:'goal',team:'home',card_color:null,
   observed_at:new Date(now).toISOString(),observed_clock_minute:117,observed_clock_second:50,
   before_count:3,after_count:4,counter_ordinal:4,phase:'penalties',display_minute:117,
   minute_source:'zizobet_dashboard',event_minute:null,event_seconds:null,retracted_at:null,
   retraction_reason:null,provider_event_id:null,player_name:null,status:'confirmed-by-stable-dashboard',
   confirmation_source:'ZIZOBET_DASHBOARD_STABLE_SNAPSHOT',primary_source:'zizobet-dashboard',
   canonical_event_id:'zizobet:123:goal:home:none:4',final_confirmation:null,final_confirmed_at:null,
   supplemental_player_name:null,supplemental_actor_provider:null,supplemental_verified:false,
   supplemental_own_goal:null,supplemental_penalty:null,supplemental_method_provider:null,
   supplemental_method_verified:false,supplemental_method_conflict:false
  }]};
 }
 if(sql.includes('from app_match_half_result')){
  return {rows:[]};
 }
 if(sql.includes('from app_match_penalty_result')){
  return {rows:[{match_id:123,home_team:'Home',away_team:'Away',home_score:4,away_score:3,
   base_home_score:4,base_away_score:4,source:'ZIZOBET',recorded_at:new Date(now).toISOString()}]};
 }
 if(sql.includes('from app_supplemental_match_incident')){
 return {rows:[
  {match_id:123,provider:'cloudbet',provider_event_id:'cloudbet-goal-12',kind:'goal',team:'home',minute:12,
   added_minute:0,seconds:720,player_name:'Cloudbet Scorer',card_color:null,raw:{ownGoal:false}},
  {match_id:123,provider:'cloudbet',provider_event_id:'cloudbet-corner-31-duplicate',kind:'corner',team:'away',minute:31,
   added_minute:0,seconds:1872,player_name:null,card_color:null,raw:{}},
  {match_id:123,provider:'cloudbet',provider_event_id:'cloudbet-card-40-duplicate',kind:'card',team:'home',minute:40,
   added_minute:0,seconds:2409,player_name:'Booked Player',card_color:'yellow',raw:{}},
  {match_id:123,provider:'cloudbet',provider_event_id:'cloudbet-corner-33',kind:'corner',team:'away',minute:33,
   added_minute:0,seconds:1980,player_name:null,card_color:null,raw:{}}
 ]};
}
if(sql.includes('from app_zizobet_match_incident z')){
  return {rows:[{match_id:123,provider_event_id:'corner-90-plus-4',kind:'corner',
   team:'home',minute:94,detail:{minuteLabel:'90+4',seconds:5646,phase:'2nd half'}}]};
 }
 if(sql.includes('from app_match_event_coverage c')){
  return {rows:[
   {match_id:123,coverage_kind:'goal',through_minute:90,complete:true,
    confirmed_at:new Date(now).toISOString(),count_home:2,count_away:1,
    card_colors_verified:false,provider_event_id:'goal-24',event_kind:'goal',
    team:'home',minute:24,seconds:1450,player_name:'Test Scorer',card_color:null,
    own_goal:false,phase:'2',canonical_event_id:'zizobet:123:goal:home:none:1'},
   {match_id:123,coverage_provider:'zizobet-dashboard',coverage_kind:'goal',
    through_minute:90,complete:false,confirmed_at:null,count_home:0,count_away:0,
    card_colors_verified:false,dashboard_count_home:2,dashboard_count_away:1,
    dashboard_yellow_home:null,dashboard_yellow_away:null,
    dashboard_red_home:null,dashboard_red_away:null,dashboard_count_complete:true,
    dashboard_count_confirmed_at:new Date(now).toISOString(),provider_event_id:null,
    event_kind:null,team:null,minute:null,seconds:null,player_name:null,card_color:null,
    own_goal:null,phase:null},
   {match_id:123,coverage_kind:'corner',through_minute:90,complete:true,
    confirmed_at:null,count_home:4,count_away:2,
    card_colors_verified:false,provider_event_id:'corner-31',event_kind:'corner',
    team:'away',minute:31,seconds:1870,player_name:null,card_color:null,
    own_goal:null,phase:'2'},
   {match_id:123,coverage_kind:'card',through_minute:90,complete:true,
    confirmed_at:new Date(now).toISOString(),count_home:1,count_away:1,
    card_colors_verified:true,provider_event_id:'card-40',event_kind:'card',
    team:'home',minute:40,seconds:2405,player_name:'Booked Player',card_color:'yellow',
    own_goal:null,phase:'2'},
   {match_id:123,coverage_kind:'foul',through_minute:90,complete:true,
    confirmed_at:null,count_home:8,count_away:6,
    card_colors_verified:false,provider_event_id:'foul-42',event_kind:'foul',
    team:'away',minute:42,seconds:2530,player_name:null,card_color:null,
    own_goal:null,phase:'2'},
  ]};
 }
 observedSql=sql;observedParams=params;
 return {rows:rows.map(row=>({...row,first_seen_at:notices.get(row.line_id)}))};
};
const queue=await manualReviewQueue({runQuery,now,limit:25});
assert.equal(queue.notificationCount,4);
assert.equal(noticeBatchCalls,1,'all first-seen notices are registered in one batch query');
assert.equal(queue.items[0].noticeExpiresAt,new Date(now+48*3600000).toISOString());
const justBefore=await manualReviewQueue({runQuery,now:now+48*3600000-1,limit:25});
assert.equal(justBefore.notificationCount,4);
const expired=await manualReviewQueue({runQuery,now:now+48*3600000,limit:25});
assert.equal(expired.notificationCount,0);
assert.equal(expired.items.length,5,'expiry does not close unresolved cases and ordinary Pending tickets stay listed');
assert.equal(expired.items.find(item=>item.lineId==='line-d').reason,'AWAITING_RESULT');
assert.equal(expired.items.find(item=>item.lineId==='line-d').requiresReview,false);
assert.equal(expired.items.find(item=>item.lineId==='line-d').notificationActive,false);
assert.match(observedSql,/o.status='PENDING'/,'an explicit pending decision keeps the review open');
assert.equal(queue.items.length,5,'all Pending players are listed, even when no manual-review reason exists');
assert.deepEqual(queue.items.map(r=>r.lineId),['line-a','line-b','line-c','line-d','line-g']);
assert.deepEqual(queue.items.filter(item=>item.requiresReview).map(item=>item.lineId),['line-a','line-b','line-c','line-g']);
assert.equal(queue.items[0].finalScore,'2 - 1');
assert.equal(queue.items[0].finalCounters.corners.home,4);
assert.equal(queue.items[0].finalCounters.cards.away,1);
assert.equal(queue.items[0].finalCounters.statistics.shotsOnTarget.home,3);
assert.equal(queue.items[0].finalCounters.source,'ZIZOBET');
assert.equal(queue.items[0].dashboardObservations.length,1,
 'The individual settlement ticket receives the same shared Dashboard observations as the all-ticket match view');
assert.equal(queue.items[0].dashboardObservations[0].canonicalEventId,'zizobet:123:goal:home:none:4');
assert.equal(queue.items[0].dashboardObservations[0].phase,'penalties');
assert.deepEqual(queue.items[0].penaltyShootoutResult,{
 homeTeam:'Home',awayTeam:'Away',homeScore:4,awayScore:3,
 baseHomeScore:4,baseAwayScore:4,source:'ZIZOBET',recordedAt:new Date(now).toISOString()
},'Individual ticket review displays the separately archived penalty result and normal-score baseline');

assert.equal(queue.items[0].placementSnapshot.scoreHome,1);
assert.equal(queue.items[0].placementSnapshot.scoreAway,0);
assert.equal(queue.items[0].eventTimeline.length,7,
 'Zizobet and separately archived Cloudbet events remain visible in Admin: '+JSON.stringify(queue.items[0].eventTimeline.map(event=>({provider:event.provider,kind:event.kind,team:event.team,minute:event.minute,seconds:event.seconds,alsoReportedBy:event.alsoReportedBy}))));
assert.equal(queue.items[0].eventTimeline[0].minute,12);
assert.equal(queue.items[0].eventTimeline[1].minute,24);
assert.equal(queue.items[0].eventTimeline[1].playerName,'Test Scorer');
assert.equal(queue.items[0].eventTimeline[1].canonicalEventId,'zizobet:123:goal:home:none:1',
 'Provider chronology carries the canonical identity used to deduplicate it against Dashboard');
assert.equal(queue.items[0].eventTimeline[2].kind,'corner');
assert.equal(queue.items[0].eventTimeline[2].provider,'zizobet');
assert.ok(queue.items[0].eventTimeline[2].alsoReportedBy?.includes('cloudbet'),
 'An event reported by both Zizobet and Cloudbet is represented once and retains source overlap');
assert.ok(!queue.items[0].eventTimeline.some(event=>
 event.provider==='cloudbet'&&event.kind==='corner'&&event.minute===31),
 'A duplicate Cloudbet corner does not inflate the Admin chronology');
assert.ok(queue.items[0].eventTimeline.find(event=>
 event.provider==='zizobet'&&event.kind==='card'&&event.minute===40)?.alsoReportedBy?.includes('cloudbet'),
 'Matching card copies are collapsed while the source overlap remains auditable');
assert.equal(queue.items[0].eventTimeline[2].verified,false,'archived but unconfirmed incidents remain visible and clearly labelled');
assert.equal(queue.items[0].eventTimeline[3].provider,'cloudbet');
assert.equal(queue.items[0].eventTimeline[3].displayOnly,true);
assert.equal(queue.items[0].eventTimeline[4].kind,'card');
assert.equal(queue.items[0].eventTimeline[4].cardColor,'yellow');
assert.equal(queue.items[0].eventTimeline[5].kind,'foul');
assert.equal(queue.items[0].eventTimeline[6].minute,94);
assert.equal(queue.items[0].eventTimeline[6].minuteLabel,'90+4');
assert.equal(queue.items[0].eventTimeline[6].verified,false,
 'The 90+4 native incident is visible but remains explicitly unconfirmed');
assert.equal(queue.items[0].eventCoverage.find(item=>item.kind==='card').cardColorsVerified,true);
assert.equal(queue.items[0].eventCoverage.find(item=>item.kind==='goal'&&item.provider==='zizobet').countHome,2);
const dashboardGoalCoverage=queue.items[0].eventCoverage.find(item=>
 item.kind==='goal'&&item.provider==='zizobet-dashboard');
assert.equal(dashboardGoalCoverage.dashboardCountComplete,true,
 'Manual review exposes the independent Dashboard final-count proof');
assert.deepEqual([dashboardGoalCoverage.dashboardCountHome,dashboardGoalCoverage.dashboardCountAway],[2,1]);
assert.equal(queue.items[0].eventTimelineSource,'MULTI_PROVIDER');
assert.ok(queue.items[0].eventTimeline.some(event=>event.provider==='cloudbet'&&event.kind==='goal'&&event.verified===false),
 'Cloudbet goals are visible as advisory rows, not financial facts');
assert.ok(queue.items[0].eventTimeline.some(event=>event.provider==='cloudbet'&&event.kind==='corner'&&event.displayOnly===true),
 'Cloudbet corners are visible in Admin without being marked verified');
assert.equal(queue.items[2].lineStatus,'VOID');
assert.match(observedSql,/app_settlement_override/);
assert.deepEqual(observedParams,[25,0,false]);
const expanded=await manualReviewQueue({runQuery,now,limit:1800});
assert.equal(expanded.items.length,5);
assert.deepEqual(observedParams,[1800,0,false],'regular Pending view pages the requested 1,800 rows');
const reviewOnly=await manualReviewQueue({runQuery,now,limit:25,reviewOnly:true});
assert.equal(reviewOnly.items.length,4,'Stitch alert queue stays limited to actual review cases');
assert.ok(reviewOnly.items.every(item=>item.requiresReview));
assert.deepEqual(observedParams,[250,0,true]);
await manualReviewQueue({runQuery,now,limit:25,offset:25});
assert.deepEqual(observedParams,[25,25,false],'Pending list supports offset pagination');

// Simulate one approved selection only, in a two-line ticket. No live DB
// or wallet is used; assert that only the selected UUID is changed.
const admin={id:'admin',username:'admin'};
const ticketId='00000000-0000-4000-8000-000000000001';
const lineId='00000000-0000-4000-8000-000000000002';
const otherId='00000000-0000-4000-8000-000000000003';
const lines=[
 {id:lineId,ticket_id:ticketId,match_id:123,market_key:'corner',line:'',outcome_key:'Yes',status:'PENDING',odds_at_placement:2},
 {id:otherId,ticket_id:ticketId,match_id:124,market_key:'result',line:'',outcome_key:'1',status:'PENDING',odds_at_placement:2},
];
const ticket={id:ticketId,user_id:'player',stake:100,status:'PENDING',potential_payout:400,original_potential_payout:400};
const writes=[],calls=[];
const client={async query(sql,params=[]){
 calls.push(sql);
 if(sql==='select role,status,deleted_at from app_user where id=$1 for share')return {rows:[{role:'ADMIN',status:'ACTIVE',deleted_at:null}]};
 if(sql==='select * from app_ticket_line where id=$1')return {rows:lines.filter(l=>l.id===params[0]).map(l=>({...l}))};
 if(sql==='select * from app_ticket where id=$1 for update')return {rows:[{...ticket}]};
 if(sql==='select * from app_ticket_line where ticket_id=$1 order by id for update')return {rows:lines.map(l=>({...l}))};
 if(sql.startsWith('update app_ticket_line')){writes.push({id:params[0],status:params[1]});return {rowCount:1};}
 if(sql.startsWith('insert into app_settlement_override'))return {rowCount:1};
 if(sql.startsWith('update app_ticket set'))return {rowCount:1};
 if(sql.startsWith('insert into app_admin_audit'))return {rowCount:1};
 if(sql==='begin'||sql==='commit'||sql==='rollback')return {};
 throw Error('Unexpected SQL: '+sql);
 },release(){}};
const database={connect:async()=>client};
const result=await manualSettlement({lineId,status:'VOID',reason:'Confirmed market cancellation',source:'Official provider'},admin,{database});
assert.equal(result.changed.length,1);
assert.deepEqual(writes,[{id:lineId,status:'VOID'}]);
assert.match(SETTLEMENT_REVIEW_SQL,/PENDING','WON','LOST','VOID/);
await assert.rejects(()=>manualSettlement({lineId:otherId,status:'NOT_VALID',reason:'x',source:'x'},admin,{database}),e=>e.status===400);

const adminQueueUi=readFileSync(new URL('../web/src/components/Admin/ManualReviewQueue.tsx',import.meta.url),'utf8');
assert.ok(adminQueueUi.includes('setAllTickets(previous=>'), 'the admin match groups accumulate every ticket status across pages');
assert.ok(adminQueueUi.includes('params:{limit:pageSize,offset}'), 'the admin ticket list requests bounded pages until the full history is loaded');
assert.ok(!adminQueueUi.includes("rows.filter((ticket: any) => ticket.status === 'PENDING')"),
 'the match groups must not filter out settled, cancelled, reverted or cashed-out tickets');
assert.ok(adminQueueUi.includes("statusText(String(ticket.status ?? 'PENDING'))"),
 'each grouped ticket displays its actual status');
assert.ok(adminQueueUi.includes('dashboardObservations'),
 'the all-ticket match group exposes the Dashboard observation ledger');
assert.ok(adminQueueUi.includes('sharedMatchEvidenceByMatch.get(item.matchId)'),
 'an individual ticket falls back to shared match observations when its queue payload is empty');
assert.ok(adminQueueUi.includes('canonicalDashboardObservations') && adminQueueUi.includes('canonicalDashboardObservations.length > 0'),
 'an empty canonical array cannot hide the non-empty shared Dashboard observation list');
assert.ok(adminQueueUi.includes('eventPhaseLabel') && adminQueueUi.includes('Pjesa e dytë e kohës shtesë'),
 'Admin translates explicit extra-time and shootout phases instead of exposing provider tokens');
assert.ok(adminQueueUi.includes('Vëzhgimet e Dashboard-it Zizobet'),
 'the opened match shows Dashboard observations next to its provider Timeline');
assert.ok(adminQueueUi.includes('Dashboard: {observedClock}'),
 'the admin audit distinguishes the Dashboard observation clock from the actual event minute');
assert.ok(adminQueueUi.includes('confirmed-by-stable-dashboard') && adminQueueUi.includes('Konfirmuar nga snapshot i qëndrueshëm i Dashboard-it'),
 'stable Dashboard confirmations receive a human-readable confirmed status');
assert.ok(adminQueueUi.includes('shootoutOrdinal') && adminQueueUi.includes("'Penallti #' + shootoutOrdinal"),
 'legacy cumulative goal ordinals are converted to penalty kick numbers using the regular-time baseline');
assert.ok(adminQueueUi.includes('confirmed-by-final-result')&&adminQueueUi.includes('timeline-confirmed')&&adminQueueUi.includes('reversed'),
 'Dashboard evidence statuses and corrections remain visible for manual inspection');
assert.ok(adminQueueUi.includes("CASHED_OUT: 'Cash Out'"), 'cash-out status has a distinct admin label');
assert.ok(adminQueueUi.includes("CANCELLED: 'Anuluar'"), 'cancelled status has a distinct admin label');
assert.ok(adminQueueUi.includes("REVERTED: 'Rikthyer'"), 'reverted status has a distinct admin label');

const logicalTicketsSource=readFileSync(new URL('../server/ledger/bets.mjs',import.meta.url),'utf8');
assert.ok(logicalTicketsSource.includes('offset = 0'), 'logical-ticket pagination is backwards-compatible by default');
assert.ok(logicalTicketsSource.includes('limit $${limitIndex} offset $${offsetIndex}'),
 'the logical-ticket query applies both page size and page offset');
const adminRoutesSource=readFileSync(new URL('../server/ledger/admin.mjs',import.meta.url),'utf8');
assert.ok(adminRoutesSource.includes('const offset = Math.max(0,Math.trunc(Number(req.query.offset)||0));'),
 'the admin tickets endpoint accepts a non-negative page offset');

assert.ok(adminQueueUi.includes('Konfirmimi i ngjarjeve për këtë ndeshje'),
 'all-status ticket groups keep the match event verification audit visible');
assert.ok(adminQueueUi.includes('penaltyShootoutResult: matchLine.penaltyShootoutResult ?? null'),
 'the grouped match view displays the separate shootout result when one is confirmed');
assert.ok(adminQueueUi.includes("cloudbet: 'CLOUDBET · verifikim alternativ'") &&
 adminQueueUi.includes("'zizobet-dashboard': 'ZIZOBET DASHBOARD · numëruesi kryesor'"),
 'the audit distinguishes Zizobet Timeline, Zizobet Dashboard counters and Cloudbet');
assert.ok(adminQueueUi.includes('Numëruesi final i konfirmuar') &&
 adminQueueUi.includes('Kronologjia e plotë'),
 'the audit displays counter confirmation separately from complete incident chronology');
assert.ok(adminQueueUi.includes("{ kind: 'corner', label: 'Kornera' }") &&
 adminQueueUi.includes("{ kind: 'card', label: 'Kartona' }"),
 'the grouped audit verifies corners and cards as separate categories');
assert.ok(adminRoutesSource.includes('attachTicketMatchEvidence(tickets,'),
 'the all-ticket endpoint attaches shared match evidence to settled as well as pending tickets');
const matchEvidenceSource=readFileSync(new URL('../server/ledger/ticket-match-evidence.mjs',import.meta.url),'utf8');
assert.ok(matchEvidenceSource.includes('matchEvidenceById'),
 'each ticket receives a canonical match evidence map independent of the first ticket in the result list');

console.log('PASS manual review queue and selection-specific audited decisions; no real wallet writes');
