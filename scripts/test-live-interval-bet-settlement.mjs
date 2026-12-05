import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {LEDGER_SQL} from '../server/ledger/schema.mjs';
import {gradeStoredEventContract} from '../server/ledger/match-event-facts.mjs';
import {parseIntervalCount,parseNumberedGoalWindow,parseClockWindowTotal} from '../server/ledger/live-contract-rules.mjs';

const db=new PGlite();
const observed=new Date('2026-11-12T20:00:00Z');
const run=(sql,params=[])=>db.query(sql,params);
const id='00000000-0000-4000-8000-000000000006';
let checked=0;
const freeze=(match_id,event,kind,settings={})=>({id,match_id,
 live_contract:{version:1,event,kind,from:1,to:10,...settings}});
const add=async(match,event,key,team,minute)=>{
 await run(`insert into app_match_event_fact
  (match_id,provider,provider_event_id,kind,team,minute,seconds,active)
  values($1,'winbeast-feedconstruct',$2,$3,$4,$5,$6,true)`,
  [match,key,event,team,minute,minute*60+12]);
};
const setCoverage=async(match,event,home,away,through)=>{
 await run(`insert into app_match_event_coverage
  (match_id,provider,kind,through_minute,count_home,count_away,complete,observed_at,confirmed_at)
  values($1,'winbeast-feedconstruct',$2,$3,$4,$5,false,$6,$6)
  on conflict(match_id,provider,kind) do update set
   through_minute=excluded.through_minute,count_home=excluded.count_home,
   count_away=excluded.count_away,observed_at=excluded.observed_at,
   confirmed_at=excluded.confirmed_at`,[match,event,through,home,away,observed]);
};
const grade=(line)=>gradeStoredEventContract(line,{source:'WINBEAST_FEEDCONSTRUCT'},{execute:run});
try{
 await db.exec(LEDGER_SQL);
 for(const [event,match] of [['goal',97001],['corner',97002],['card',97003],['foul',97004]]){
  await run(`insert into app_live_event_cursor(match_id,last_seen_at)
      values($1,$2) on conflict(match_id) do update set last_seen_at=excluded.last_seen_at`,
    [match,observed]);
  // Incident before acceptance: the already-observed cumulative count is 1:0.
  await add(match,event,event+'-before','home',2);
  await setCoverage(match,event,1,0,6);
  const after= {entryBaseline:{home:1,away:0},entryClockMinute:6,entryObservedAt:observed.toISOString()};
  const over=freeze(match,event,'window-total',{...after,threshold:0.5,choice:'over'});
  const under=freeze(match,event,'window-total',{...after,threshold:0.5,choice:'under'});
  assert.equal(await grade(over),null,event+' previous event must not prepay the new bet');
  assert.equal(await grade(under),null,event+' previous event must not lose the new bet');
  await add(match,event,event+'-after','away',7);
  await setCoverage(match,event,1,1,8);
  assert.equal(await grade(over),'WON',event+' post-placement event wins the timed Over');
  assert.equal(await grade(under),'LOST',event+' post-placement event loses the timed Under');
  await setCoverage(match,event,1,1,12);
  const leader=freeze(match,event,'interval-leader',{...after,side:'away'});
  assert.equal(await grade(leader),'WON',event+' leader counts only incidents since purchase');
  checked+=5;
 }
 // No new goal during the accepted interval, despite a pre-purchase goal.
 const match=97005,event='goal',prior={entryBaseline:{home:1,away:0},entryClockMinute:6};
 await run('insert into app_live_event_cursor(match_id,last_seen_at) values($1,$2)',[match,observed]);
 await add(match,event,'previous','home',2);
 await setCoverage(match,event,1,0,12);
 assert.equal(await grade(freeze(match,event,'window-total',{...prior,threshold:0.5,choice:'under'})),'WON');
 assert.equal(await grade(freeze(match,event,'window-total',{...prior,threshold:0.5,choice:'over'})),'LOST');
 // First goal in minutes 6-10 asks about goal #1 of the MATCH, not a future
 // in-window goal after purchase. Its first goal was at minute 2.
 const ordinal={id,match_id:match,live_contract:{
  version:1,kind:'nth-time',event:'goal',target:1,from:6,to:10,choice:'team-window',side:'home'}};
 assert.equal(await grade(ordinal),'LOST');
 assert.equal(await grade({...ordinal,live_contract:{...ordinal.live_contract,choice:'none',side:undefined}}),'WON');
 checked+=4;

 // Same global score of 90-0 does not imply 90 goals in a NEW minute range.
 const large=97006;
 await run('insert into app_live_event_cursor(match_id,last_seen_at) values($1,$2)',[large,observed]);
 for(let i=1;i<=90;i++)await add(large,'goal','early-'+i,'home',2);
 await setCoverage(large,'goal',90,0,64);
 const next=freeze(large,'goal','window-total',{from:61,to:70,entryBaseline:{home:90,away:0},threshold:0.5,choice:'over'});
 assert.equal(await grade(next),null,'90 earlier goals cannot win a later window');
 await add(large,'goal','later-goal','away',65);
 await setCoverage(large,'goal',90,1,66);
 assert.equal(await grade(next),'WON','one new goal in minutes 61-70 wins despite 90-0 earlier score');
 checked+=2;

 // A live "next goal" interval placed at 2-0 must inspect goal #3,
 // not the first goal of the match. The third goal at minute 37 wins 31-45.
 const nextMatch=97007;
 await run('insert into app_live_event_cursor(match_id,last_seen_at) values($1,$2)',[nextMatch,observed]);
 await add(nextMatch,'goal','goal-1','home',11);
 await add(nextMatch,'goal','goal-2','home',14);
 await add(nextMatch,'goal','goal-3','away',37);
 await setCoverage(nextMatch,'goal',2,1,45);
 const nextGoal={id,match_id:nextMatch,live_contract:{
  version:1,kind:'nth-time',event:'goal',target:3,from:31,to:45,choice:'range'}};
 const lateRange={...nextGoal,live_contract:{...nextGoal.live_contract,from:76,to:90}};
 assert.equal(await grade(nextGoal),'WON','third match goal is the next goal after accepted 2-0 score');
 assert.equal(await grade(lateRange),'LOST','third goal at 37 is not in the later 76-90 interval');
 checked+=2;

 // A confirmed first goal outside a numbered minute band is already LOST,
 // including a legacy/prematch accepted contract without a live snapshot.
 const prematchGoal=97012;
 await run('insert into app_live_event_cursor(match_id,last_seen_at) values($1,$2)',[prematchGoal,observed]);
 await add(prematchGoal,'goal','first-goal-away','away',43);
 await setCoverage(prematchGoal,'goal',0,1,45);
 const numberedMarket={market_name:'Who scores goal 1 in minutes 16-20 (5-minute interval)',
  outcome_name:'2',outcome_key:'2'};
 const numberedContract=parseNumberedGoalWindow(numberedMarket);
 assert.deepEqual({kind:numberedContract?.kind,target:numberedContract?.target,
  from:numberedContract?.from,to:numberedContract?.to,choice:numberedContract?.choice,side:numberedContract?.side},
  {kind:'nth-time',target:1,from:16,to:20,choice:'team-window',side:'away'},
  'provider five-minute interval title freezes the exact goal ordinal and bounds');
 const prematchNumbered={id,match_id:prematchGoal,...numberedMarket,
  accepted_contract:{sourceProviderId:'WINBEAST_FEEDCONSTRUCT'},live_contract:numberedContract};
 assert.equal(await grade(prematchNumbered),'LOST',
  'confirmed Goal 1 at 43 loses Who scores Goal 1 in minutes 16-20 at halftime');
 checked++;

 // For "Who scores Goal 1 in minutes 46-60", a Goal 1 already scored at
 // 27' makes "No goal" a correct immediate result, even at minute 43.
 // The bulk test must therefore exclude the market instead of creating probes.
 const alreadyDecided=97008;
 await run('insert into app_live_event_cursor(match_id,last_seen_at) values($1,$2)',[alreadyDecided,observed]);
 await add(alreadyDecided,'goal','ordinal-goal-1','home',27);
 await add(alreadyDecided,'goal','ordinal-goal-2','away',30);
 await setCoverage(alreadyDecided,'goal',1,1,43);
 const goalOneInterval={id,match_id:alreadyDecided,live_contract:{
  version:1,kind:'nth-time',event:'goal',target:1,from:46,to:60,choice:'none'}};
 assert.equal(await grade(goalOneInterval),'WON',
  'Goal 1 before the interval makes No goal a decided result before minute 46');
 checked++;

 // In contrast, a genuinely unscored Goal 1 must remain unresolved until
 // the entire interval has passed. It must not become WON at minute 43 or 46.
 const openInterval=97009;
 await run('insert into app_live_event_cursor(match_id,last_seen_at) values($1,$2)',[openInterval,observed]);
 const noGoalYet={id,match_id:openInterval,live_contract:{
  version:1,kind:'nth-time',event:'goal',target:1,from:46,to:60,choice:'none'}};
 await setCoverage(openInterval,'goal',0,0,43);
 assert.equal(await grade(noGoalYet),null,'No goal must stay PENDING before the interval opens');
 await setCoverage(openInterval,'goal',0,0,46);
 assert.equal(await grade(noGoalYet),null,'No goal must stay PENDING while the interval is in progress');
 await setCoverage(openInterval,'goal',0,0,60);
 assert.equal(await grade(noGoalYet),null,'No goal must stay PENDING through minute 60');
 await setCoverage(openInterval,'goal',0,0,61);
 assert.equal(await grade(noGoalYet),'WON','No goal wins only after the 46-60 window has elapsed');
 checked+=4;


 // Goal bands in a fixed interval remain unresolved while the interval is
 // open, then settle from the confirmed Zizobet timeline when it closes.
 const bandMatch=97010;
 await run('insert into app_live_event_cursor(match_id,last_seen_at) values($1,$2)',[bandMatch,observed]);
 await add(bandMatch,'goal','band-home-1','home',3);
 await add(bandMatch,'goal','band-away-2','away',8);
 await setCoverage(bandMatch,'goal',1,1,8);
 const band13=parseIntervalCount({market_name:'Total Goals in minutes 1-10',outcome_name:'1-3 goals'});
 const band25=parseIntervalCount({market_name:'Total Goals in minutes 1-10',outcome_name:'2-5 goals'});
 assert.deepEqual({kind:band13?.kind,choice:band13?.choice,min:band13?.min,max:band13?.max},
  {kind:'window-total',choice:'range',min:1,max:3});
 assert.deepEqual({kind:band25?.kind,choice:band25?.choice,min:band25?.min,max:band25?.max},
  {kind:'window-total',choice:'range',min:2,max:5});
 const bandLine=(contract)=>({id,match_id:bandMatch,live_contract:contract});
 assert.equal(await grade(bandLine(band13)),null,'1-3 goals stays PENDING before minute 11');
 assert.equal(await grade(bandLine(band25)),null,'2-5 goals stays PENDING before minute 11');
 await setCoverage(bandMatch,'goal',1,1,11);
 assert.equal(await grade(bandLine(band13)),'WON','two goals close inside the 1-3 band');
 assert.equal(await grade(bandLine(band25)),'WON','two goals close inside the 2-5 band');
 checked+=4;
 // A range is irreversibly LOST as soon as the confirmed count exceeds max,
 // even while the window is still open.
 const overBandMatch=97011;
 await run('insert into app_live_event_cursor(match_id,last_seen_at) values($1,$2)',[overBandMatch,observed]);
 for(let i=1;i<=4;i++)await add(overBandMatch,'goal','over-band-'+i,i%2?'home':'away',2+i);
 await setCoverage(overBandMatch,'goal',2,2,8);
 const overBand={id,match_id:overBandMatch,live_contract:band13};
 assert.equal(await grade(overBand),'LOST','four goals already exceed the upper bound of 1-3');
 checked++;

 
 // Clock-formatted stoppage windows must include their own 45+/90+ incidents,
 // while excluding events from the opposite half. This exercises the real
 // PostgreSQL event-fact grader, not just parser acceptance.
 const addPhased=async(match,event,key,team,minute,phase)=>{
  await run("insert into app_match_event_fact\n   (match_id,provider,provider_event_id,kind,team,minute,seconds,phase,active)\n   values($1,'winbeast-feedconstruct',$2,$3,$4,$5,$6,$7,true)",
   [match,key,event,team,minute,minute*60+12,phase]);
 };
 const completeCoverage=async(match,event,home,away,through)=>{
  await setCoverage(match,event,home,away,through);
  await run("update app_match_event_coverage set complete=true\n   where match_id=$1 and provider='winbeast-feedconstruct' and kind=$2",[match,event]);
 };
 const gradeFinal=(line,result)=>gradeStoredEventContract(line,result,{execute:run});

 const firstStoppage=97013;
 await run('insert into app_live_event_cursor(match_id,last_seen_at) values($1,$2)',[firstStoppage,observed]);
 await addPhased(firstStoppage,'corner','h1-32','home',32,'1H');
 await addPhased(firstStoppage,'corner','h1-45plus2','away',47,'45+2');
 await addPhased(firstStoppage,'corner','h2-58','home',58,'2H');
 await addPhased(firstStoppage,'corner','h2-90plus2','away',92,'90+2');
 await completeCoverage(firstStoppage,'corner',2,2,92);
 const firstHalfWindow=parseClockWindowTotal({market_name:'30:00 - 45+ min. - Total corners',
  outcome_name:'Over',line:'1.5'});
 assert.deepEqual({kind:firstHalfWindow?.kind,from:firstHalfWindow?.from,to:firstHalfWindow?.to,
  half:firstHalfWindow?.half,phaseScoped:firstHalfWindow?.phaseScoped,stoppageEnd:firstHalfWindow?.stoppageEnd},
  {kind:'window-total',from:30,to:45,half:1,phaseScoped:true,stoppageEnd:true});
 const cornerResult={source:'WINBEAST_FEEDCONSTRUCT',home_score:0,away_score:0,corners_home:2,corners_away:2};
 assert.equal(await gradeFinal({id,match_id:firstStoppage,live_contract:firstHalfWindow},cornerResult),'WON',
  '45+2 corner belongs to the first-half 30:00–45+ interval');
 const firstHalfUnder=parseClockWindowTotal({market_name:'30:00 - 45+ min. - Total corners',
  outcome_name:'Under',line:'2.5'});
 assert.equal(await gradeFinal({id,match_id:firstStoppage,live_contract:firstHalfUnder},cornerResult),'WON',
  'H2 and 90+ corners do not inflate the first-half Under total');
 const firstHalfOver=parseClockWindowTotal({market_name:'30:00 - 45+ min. - Total corners',
  outcome_name:'Over',line:'2.5'});
 assert.equal(await gradeFinal({id,match_id:firstStoppage,live_contract:firstHalfOver},cornerResult),'LOST',
  'The first-half interval closes against its own two confirmed corners, not whole-match corners');
 checked+=3;

 const secondStoppage=97014;
 await run('insert into app_live_event_cursor(match_id,last_seen_at) values($1,$2)',[secondStoppage,observed]);
 await addPhased(secondStoppage,'goal','h2-82','home',82,'2H');
 await addPhased(secondStoppage,'goal','h2-90plus2','away',92,'90+2');
 await completeCoverage(secondStoppage,'goal',1,1,92);
 const secondHalfWindow=parseClockWindowTotal({market_name:'75:00 - 90+ min. - Total goals',
  outcome_name:'Over',line:'1.5'});
 assert.deepEqual({kind:secondHalfWindow?.kind,from:secondHalfWindow?.from,to:secondHalfWindow?.to,
  half:secondHalfWindow?.half,phaseScoped:secondHalfWindow?.phaseScoped,stoppageEnd:secondHalfWindow?.stoppageEnd},
  {kind:'window-total',from:75,to:90,half:2,phaseScoped:true,stoppageEnd:true});
 const goalResult={source:'WINBEAST_FEEDCONSTRUCT',home_score:1,away_score:1};
 assert.equal(await gradeFinal({id,match_id:secondStoppage,live_contract:secondHalfWindow},goalResult),'WON',
  '90+2 goal belongs to the second-half 75:00–90+ interval');
 const secondHalfUnder=parseClockWindowTotal({market_name:'75:00 - 90+ min. - Total goals',
  outcome_name:'Under',line:'2.5'});
 assert.equal(await gradeFinal({id,match_id:secondStoppage,live_contract:secondHalfUnder},goalResult),'WON',
  'The 75:00–90+ Under uses only the second-half and stoppage chronology');
 checked+=2;

console.log('PASS '+checked+' LIVE PostgreSQL grading checks: purchased event baselines, four kinds, total-vs-ordinal, and 90-0');
}finally{await db.close();}
