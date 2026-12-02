import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {
 advanceAutoSettlementVerification,verifyAutomaticSettlementBatch,
 AUTO_SETTLEMENT_HOLD_MS,AUTO_SETTLEMENT_RECHECK_MS,AUTO_SETTLEMENT_REQUIRED_CHECKS,
 AUTO_SETTLEMENT_VERIFICATION_SQL
} from '../server/ledger/auto-settlement-verification.mjs';

const db=new PGlite();
const client={query:(sql,values)=>db.query(sql,values)};
const ticket='10000000-0000-4000-8000-000000000001';
const lineIds=[
 '20000000-0000-4000-8000-000000000001',
 '20000000-0000-4000-8000-000000000002',
 '20000000-0000-4000-8000-000000000003',
 '20000000-0000-4000-8000-000000000004',
 '20000000-0000-4000-8000-000000000005',
 '20000000-0000-4000-8000-000000000007'
];
const match=88001;
const start=Date.parse('2026-11-29T12:00:00Z');
const item=(lineId,status='WON')=>({lineId,ticketId:ticket,status});
const date=ms=>new Date(ms).toISOString();

try{
 await db.exec(`
  create table app_ticket(id uuid primary key,status text not null,placed_at timestamptz);
  create table app_ticket_line(
   id uuid primary key,ticket_id uuid not null,match_id bigint not null,status text not null,
   market_key text,market_name text,line text,outcome_key text,outcome_name text,
   accepted_contract jsonb,live_contract jsonb,builder_legs jsonb);
  create table app_match_result(
   match_id bigint primary key,source text,home_score integer,away_score integer,
   finished_at timestamptz default now(),half_home_score integer,half_away_score integer,corners_home integer,corners_away integer,
   cards_home integer,cards_away integer,statistics jsonb);
  create table app_match_half_result(
   match_id bigint primary key,source text,half_home_score integer,half_away_score integer,
   signature text,first_seen_at timestamptz,signature_first_seen_at timestamptz,
   confirmed_at timestamptz,statistics jsonb);
  create table app_match_penalty_result(
   match_id bigint primary key,home_team text,away_team text,home_score integer,away_score integer,
   base_home_score integer,base_away_score integer,source text,recorded_at timestamptz);
  create table app_live_event_cursor(match_id bigint primary key,last_seen_at timestamptz not null);
  create table app_match_event_coverage(
   match_id bigint,provider text,kind text,count_home integer,count_away integer,
   complete boolean,card_colors_verified boolean,sample_signature text,confirmed_at timestamptz);
  create table app_match_event_fact(
   match_id bigint,provider text,provider_event_id text,kind text,team text,minute integer,
   seconds numeric,sequence integer,card_color text,own_goal boolean,phase text,
   observed_at timestamptz,active boolean);
  create table app_live_event_frame(
   id bigserial primary key,match_id bigint,observed_at timestamptz,payload jsonb);
  create table app_settlement_override(line_id uuid primary key);
  ${AUTO_SETTLEMENT_VERIFICATION_SQL}
 `);
 await db.query('insert into app_ticket(id,status,placed_at) values($1,$2,$3)',[ticket,'PENDING',date(start-600_000)]);
 // Match the production schema: app_ticket_line has no physical period column.
 // The provider period is frozen inside accepted_contract.providerPeriod.
 const marketRows=[
  [lineIds[0],'Full Time Result','1','Home',0,null],
  [lineIds[1],'Next Goal','home','Home',1,null],
  [lineIds[2],'Total Goals','2.5','Over',2,null],
  [lineIds[3],'Over/Under 46-60 Goals','0.5','Over',0,{
   version:1,kind:'window-total',event:'goal',from:46,to:60,
   choice:'over',threshold:0.5,entryBaseline:{home:0,away:0},
   entryClockMinute:45,entryObservedAt:date(start)
  }],
  [lineIds[4],'Race to 3 Corners','3','Home',0,{
   version:1,kind:'race',event:'corner',target:3,side:'home',
   baseline:{home:0,away:0}
  }],
  [lineIds[5],'Penalty shootout - Winning Margin','away by 3+','Awayteam by 3+',0,null]
 ];
 for(const [id,name,key,outcome,providerPeriod,liveContract] of marketRows){
  await db.query(`insert into app_ticket_line
   (id,ticket_id,match_id,status,market_key,market_name,line,outcome_key,outcome_name,accepted_contract,live_contract)
   values($1,$2,$3,'PENDING',$4,$5,'',$6,$7,$8::jsonb,$9::jsonb)`,
   [id,ticket,match,'market:'+name,name,key,outcome,JSON.stringify({providerPeriod}),
    liveContract==null?null:JSON.stringify(liveContract)]);
 }
 await db.query(`insert into app_match_result
  (match_id,source,home_score,away_score,corners_home,corners_away,cards_home,cards_away,statistics)
  values($1,'ZIZOBET',1,0,4,2,1,0,'{}'::jsonb)`,[match]);
 await db.query(`insert into app_match_penalty_result
  (match_id,home_team,away_team,home_score,away_score,base_home_score,base_away_score,source,recorded_at)
  values($1,'Home','Away',4,3,1,0,'ZIZOBET',$2)`,[match,date(start-600_000)]);
 await db.query('insert into app_live_event_cursor(match_id,last_seen_at) values($1,$2)',[match,date(start)]);
 await db.query(`insert into app_match_event_fact
  (match_id,provider,provider_event_id,kind,team,minute,seconds,phase,observed_at,active)
  values($1,'zizobet','goal-11','goal','home',11,660,'1', $2,true)`,[match,date(start)]);
 await db.query(`insert into app_match_event_coverage
  (match_id,provider,kind,count_home,count_away,complete,card_colors_verified,sample_signature,confirmed_at)
  values($1,'zizobet','goal',1,0,false,false,'goal-signature-v1',$2)`,[match,date(start)]);

 const first=await verifyAutomaticSettlementBatch(client,lineIds.map(id=>item(id)),{now:start});
 assert.equal(first.length,0,'no market is allowed to settle on the first observation');
 const initial=(await db.query('select verification_count,ready_at from app_auto_settlement_verification order by line_id')).rows;
 assert.equal(initial.length,6,'1X2, Next Goal, Totals, Race to X and penalty shootout Winning Margin all enter the same global delay gate');
 assert.ok(initial.every(row=>row.verification_count===1&&row.ready_at===null));

 for(let check=1;check<AUTO_SETTLEMENT_REQUIRED_CHECKS;check++){
  const at=start+check*AUTO_SETTLEMENT_RECHECK_MS;
  await db.query('update app_live_event_cursor set last_seen_at=$2 where match_id=$1',[match,date(at)]);
  const result=await verifyAutomaticSettlementBatch(client,lineIds.map(id=>item(id)),{now:at});
  assert.equal(result.length,check===AUTO_SETTLEMENT_REQUIRED_CHECKS-1?6:0,
   'only after five minutes and all 45-second checks may any market move');
 }
 const checks=(await db.query('select verification_count,ready_at,first_seen_at,last_verified_at from app_auto_settlement_verification')).rows;
 assert.ok(checks.every(row=>row.verification_count===AUTO_SETTLEMENT_REQUIRED_CHECKS));
 assert.ok(checks.every(row=>row.ready_at!==null));
 assert.ok(checks.every(row=>new Date(row.ready_at)-new Date(row.first_seen_at)>=AUTO_SETTLEMENT_HOLD_MS));
 assert.equal(AUTO_SETTLEMENT_RECHECK_MS,50_000);
 assert.equal(AUTO_SETTLEMENT_REQUIRED_CHECKS,7);

 // A changed result or provider event chronology restarts the full 5-minute hold.
 const correctionAt=start+AUTO_SETTLEMENT_REQUIRED_CHECKS*AUTO_SETTLEMENT_RECHECK_MS;
 await db.query('update app_match_result set home_score=0,away_score=0 where match_id=$1',[match]);
 // VAR correction: the originally active minute-11 goal is removed from the
 // primary event set, and the provider's matching counter/signature changes.
 await db.query(`update app_match_event_fact set active=false,observed_at=$2
  where match_id=$1 and provider_event_id='goal-11'`,[match,date(correctionAt)]);
 await db.query(`update app_match_event_coverage set count_home=0,sample_signature='goal-signature-var-corrected',
  confirmed_at=$2 where match_id=$1 and provider='zizobet' and kind='goal'`,[match,date(correctionAt)]);
 await db.query('update app_live_event_cursor set last_seen_at=$2 where match_id=$1',[match,date(correctionAt)]);
 const changed=await verifyAutomaticSettlementBatch(client,[item(lineIds[0],'LOST'),item(lineIds[1],'WON'),item(lineIds[4],'WON'),item(lineIds[5],'WON')],{now:correctionAt});
 assert.equal(changed.length,1,'only the unaffected corner Race to X may retain its already-mature confirmation');
 assert.deepEqual(changed.map(item=>item.lineId),[lineIds[4]],
  'A goal correction restarts goal, Next Goal and interval-goal holds but does not reset an unrelated corner Race to X hold');
 const unrelated=(await db.query('select verification_count,ready_at from app_auto_settlement_verification where line_id=$1',[lineIds[4]])).rows[0];
 assert.equal(unrelated.verification_count,AUTO_SETTLEMENT_REQUIRED_CHECKS);
 assert.ok(unrelated.ready_at!==null,'unrelated event changes do not restart a market-specific five-minute hold');
 const reset=(await db.query('select proposed_status,verification_count,ready_at,first_seen_at from app_auto_settlement_verification where line_id=$1',[lineIds[0]])).rows[0];
 const varReset=(await db.query('select proposed_status,verification_count,ready_at,first_seen_at from app_auto_settlement_verification where line_id=$1',[lineIds[1]])).rows[0];
 const penaltyReset=(await db.query('select proposed_status,verification_count,ready_at,first_seen_at from app_auto_settlement_verification where line_id=$1',[lineIds[5]])).rows[0];
 for(const row of [reset,varReset,penaltyReset]){
  assert.equal(row.verification_count,1);
  assert.equal(row.ready_at,null);
  assert.equal(new Date(row.first_seen_at).getTime(),correctionAt);
 }
 assert.equal(reset.proposed_status,'LOST');
 assert.equal(varReset.proposed_status,'WON');

 // Re-reading the same source timestamp is not an independent verification.
 const repeated=await verifyAutomaticSettlementBatch(client,[item(lineIds[0],'LOST')],{now:correctionAt+AUTO_SETTLEMENT_RECHECK_MS});
 assert.equal(repeated.length,0);
 const repeatedState=(await db.query('select verification_count from app_auto_settlement_verification where line_id=$1',[lineIds[0]])).rows[0];
 assert.equal(repeatedState.verification_count,1);

 // A gap or stale primary feed also invalidates the old confirmation chain.
 const stale=advanceAutoSettlementVerification({
  proposed_status:'WON',evidence_signature:'same',first_seen_at:date(start),
  last_verified_at:date(start+45_000),last_source_seen_at:date(start+45_000),
  verification_count:2,ready_at:null
 },{
  status:'WON',evidenceSignature:'same',sourceSeenAt:date(start+46_000),
  now:start+200_000,maxGapMs:90_000
 });
 assert.equal(stale.ready,false);
 assert.equal(stale.reason,'PRIMARY_OBSERVATION_MISSING_OR_STALE');

 // A confirmed final result remains settleable after Zizobet removes the
 // fixture from the live dashboard. Repeated DB reads must still observe the
 // exact same score/statistics/event signature for the full five-minute hold.
 const ticket2='10000000-0000-4000-8000-000000000002';
 const line2='20000000-0000-4000-8000-000000000006';
 const match2=88002;
 await db.query('insert into app_ticket(id,status,placed_at) values($1,$2,$3)',[ticket2,'PENDING',date(start-600_000)]);
 await db.query(`insert into app_ticket_line
  (id,ticket_id,match_id,status,market_key,market_name,line,outcome_key,outcome_name,accepted_contract)
  values($1,$2,$3,'PENDING','market:Full Time Result','Full Time Result','','1','Home',$4::jsonb)`,
  [line2,ticket2,match2,JSON.stringify({providerPeriod:0})]);
 await db.query(`insert into app_match_result
  (match_id,source,home_score,away_score,finished_at,statistics)
  values($1,'ZIZOBET',1,0,$2,'{}'::jsonb)`,[match2,date(start-600_000)]);
 // Deliberately no live cursor: the finished match is no longer polled.
 const persistedFirst=await verifyAutomaticSettlementBatch(client,[{lineId:line2,ticketId:ticket2,status:'WON'}],{now:start});
 assert.equal(persistedFirst.length,0,'persisted FT evidence still observes the five-minute hold');
 for(let check=1;check<AUTO_SETTLEMENT_REQUIRED_CHECKS;check++){
  const at=start+check*AUTO_SETTLEMENT_RECHECK_MS;
  const matured=await verifyAutomaticSettlementBatch(client,[{lineId:line2,ticketId:ticket2,status:'WON'}],{now:at});
  assert.equal(matured.length,check===AUTO_SETTLEMENT_REQUIRED_CHECKS-1?1:0,
   'a finished fixture without fresh dashboard polls must mature from stable persisted final evidence');
 }

 // A completed first-half market holds against its frozen HT result, not
 // cumulative 2H counters. New second-half goals must not restart the 1H hold.
 const ticket3='10000000-0000-4000-8000-000000000003';
 const line3='20000000-0000-4000-8000-000000000008';
 const match3=88003,halfAt=date(start-300_000);
 await db.query('insert into app_ticket(id,status,placed_at) values($1,$2,$3)',
  [ticket3,'PENDING',date(start-600_000)]);
 await db.query(`insert into app_ticket_line
  (id,ticket_id,match_id,status,market_key,market_name,line,outcome_key,outcome_name,accepted_contract)
  values($1,$2,$3,'PENDING','market:1H BTTS','1st half - Both Teams to Score','','no','No',$4::jsonb)`,
  [line3,ticket3,match3,JSON.stringify({providerPeriod:1})]);
 await db.query(`insert into app_match_half_result
  (match_id,source,half_home_score,half_away_score,signature,first_seen_at,
   signature_first_seen_at,confirmed_at,statistics)
  values($1,'ZIZOBET',1,0,'confirmed-ht-1-0',$2,$2,$3,'{}'::jsonb)`,
  [match3,halfAt,date(start-294_000)]);
 await db.query(`insert into app_match_event_fact
  (match_id,provider,provider_event_id,kind,team,minute,seconds,phase,observed_at,active)
  values($1,'zizobet','ht-goal','goal','home',22,1320,'H1',$2,true),
        ($1,'zizobet','2h-goal','goal','home',60,3600,'H2',$2,true)`,
  [match3,date(start-1000)]);
 await db.query(`insert into app_live_event_frame(match_id,observed_at,payload)
  values($1,$2,$3::jsonb)`,[match3,date(start-1000),JSON.stringify({
   source:'zizobet-dashboard',teams:{goal:{home:2,away:0}},correctionRevision:0
  })]);
 const halfTicketItem={lineId:line3,ticketId:ticket3,status:'LOST'};
 const halfStart=await verifyAutomaticSettlementBatch(client,[halfTicketItem],{now:start});
 assert.equal(halfStart.length,0,'confirmed HT evidence begins its own five-minute hold');
 for(let check=1;check<AUTO_SETTLEMENT_REQUIRED_CHECKS;check++){
  const at=start+check*AUTO_SETTLEMENT_RECHECK_MS;
  await db.query(`insert into app_live_event_frame(match_id,observed_at,payload)
   values($1,$2,$3::jsonb)`,[match3,date(at),JSON.stringify({
    source:'zizobet-dashboard',teams:{goal:{home:2+check,away:0}},correctionRevision:0
   })]);
  await db.query(`insert into app_match_event_fact
   (match_id,provider,provider_event_id,kind,team,minute,seconds,phase,observed_at,active)
   values($1,'zizobet',$2,'goal','home',$3,$3*60,'H2',$4,true)`,
   [match3,'2h-goal-'+check,60+check,date(at)]);
  const matured=await verifyAutomaticSettlementBatch(client,[halfTicketItem],{now:at});
  assert.equal(matured.length,check===AUTO_SETTLEMENT_REQUIRED_CHECKS-1?1:0,
   'new 2H goal/counter updates cannot restart the completed 1H verification');
 }
 const halfState=(await db.query('select verification_count,ready_at from app_auto_settlement_verification where line_id=$1',[line3])).rows[0];
 assert.equal(halfState.verification_count,AUTO_SETTLEMENT_REQUIRED_CHECKS);
 assert.ok(halfState.ready_at!==null);
 const varAt=start+AUTO_SETTLEMENT_REQUIRED_CHECKS*AUTO_SETTLEMENT_RECHECK_MS;
 await db.query(`update app_match_half_result set signature='var-removed-ht-goal',
  half_home_score=0,half_away_score=0,signature_first_seen_at=$2,confirmed_at=$2
  where match_id=$1`,[match3,date(varAt)]);
 const corrected=await verifyAutomaticSettlementBatch(client,[{...halfTicketItem,status:'WON'}],
  {now:varAt});
 assert.equal(corrected.length,0,'a VAR correction to the HT signature restarts the full hold');
 const correctedState=(await db.query('select proposed_status,verification_count,ready_at from app_auto_settlement_verification where line_id=$1',[line3])).rows[0];
 assert.equal(correctedState.proposed_status,'WON');
 assert.equal(correctedState.verification_count,1);
 assert.equal(correctedState.ready_at,null);


 
 // First-half Race to X can complete before HT. Its five-minute evidence
 // signature is restricted to H1 facts; ordinary 2H counters must not reset it.
 const ticket4='10000000-0000-4000-8000-000000000004';
 const line4='20000000-0000-4000-8000-000000000009';
 const match4=88004;
 await db.query('insert into app_ticket(id,status,placed_at) values($1,$2,$3)',
  [ticket4,'PENDING',date(start-600_000)]);
 await db.query(`insert into app_ticket_line
  (id,ticket_id,match_id,status,market_key,market_name,line,outcome_key,outcome_name,accepted_contract,live_contract)
  values($1,$2,$3,'PENDING','market:1H Race to 2 Corners','1st half - Race to 2 Corners',
   '2','home','Home',$4::jsonb,$5::jsonb)`,
  [line4,ticket4,match4,JSON.stringify({providerPeriod:1}),
   JSON.stringify({version:1,kind:'half-race',event:'corner',half:1,target:2,
    side:'home',baseline:{home:0,away:0}})]);
 await db.query('insert into app_live_event_cursor(match_id,last_seen_at) values($1,$2)',
  [match4,date(start)]);
 await db.query(`insert into app_match_event_fact
  (match_id,provider,provider_event_id,kind,team,minute,seconds,phase,observed_at,active)
  values($1,'zizobet','h1-corner-2','corner','home',40,2400,'H1',$2,true)`,
  [match4,date(start)]);
 await db.query(`insert into app_live_event_frame(match_id,observed_at,payload)
  values($1,$2,$3::jsonb)`,[match4,date(start),JSON.stringify({
   source:'zizobet-dashboard',phase:'first',clock:40,
   teams:{corner:{home:2,away:0}},counts:{corner:2},correctionRevision:0
  })]);
 const raceItem={lineId:line4,ticketId:ticket4,status:'WON'};
 const raceStart=await verifyAutomaticSettlementBatch(client,[raceItem],{now:start});
 assert.equal(raceStart.length,0,'first-half Race to X starts the common verification before HT');
 for(let check=1;check<AUTO_SETTLEMENT_REQUIRED_CHECKS;check++){
  const at=start+check*AUTO_SETTLEMENT_RECHECK_MS;
  await db.query('update app_live_event_cursor set last_seen_at=$2 where match_id=$1',
   [match4,date(at)]);
  await db.query(`insert into app_live_event_frame(match_id,observed_at,payload)
   values($1,$2,$3::jsonb)`,[match4,date(at),JSON.stringify({
    source:'zizobet-dashboard',phase:'second',clock:46+check,
    teams:{corner:{home:2+check,away:0}},counts:{corner:2+check},correctionRevision:0
   })]);
  if(check>0)await db.query(`insert into app_match_event_fact
   (match_id,provider,provider_event_id,kind,team,minute,seconds,phase,observed_at,active)
   values($1,'zizobet',$2,'corner','home',$3,$3*60,'H2',$4,true)`,
   [match4,'h2-corner-'+check,46+check,date(at)]);
  const matured=await verifyAutomaticSettlementBatch(client,[raceItem],{now:at});
  assert.equal(matured.length,check===AUTO_SETTLEMENT_REQUIRED_CHECKS-1?1:0,
   'second-half corners cannot restart a completed first-half Race to X hold');
 }
 const raceState=(await db.query('select verification_count,ready_at from app_auto_settlement_verification where line_id=$1',[line4])).rows[0];
 assert.equal(raceState.verification_count,AUTO_SETTLEMENT_REQUIRED_CHECKS);
 assert.ok(raceState.ready_at!==null);
 const raceVarAt=start+AUTO_SETTLEMENT_REQUIRED_CHECKS*AUTO_SETTLEMENT_RECHECK_MS;
 await db.query(`update app_match_event_fact set active=false,observed_at=$2
  where match_id=$1 and provider_event_id='h1-corner-2'`,[match4,date(raceVarAt)]);
 await db.query('update app_live_event_cursor set last_seen_at=$2 where match_id=$1',
  [match4,date(raceVarAt)]);
 await db.query(`insert into app_live_event_frame(match_id,observed_at,payload)
  values($1,$2,$3::jsonb)`,[match4,date(raceVarAt),JSON.stringify({
   source:'zizobet-dashboard',phase:'second',clock:60,
   teams:{corner:{home:5,away:0}},counts:{corner:5},correctionRevision:1
  })]);
 const raceCorrected=await verifyAutomaticSettlementBatch(client,[raceItem],{now:raceVarAt});
 assert.equal(raceCorrected.length,0,'a correction removing the first-half race event restarts verification');
 const raceReset=(await db.query('select verification_count,ready_at from app_auto_settlement_verification where line_id=$1',[line4])).rows[0];
 assert.equal(raceReset.verification_count,1);
 assert.equal(raceReset.ready_at,null);

 console.log('PASS global 5-minute settlement hold, persisted FT rechecks, independent penalty-shootout evidence and baseline-correction reset');
}finally{
 await db.close();
}
