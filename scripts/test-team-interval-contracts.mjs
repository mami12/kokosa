import assert from 'node:assert/strict';
import {resolveMarketTitle} from '../server/zizobet/normalize.mjs';
import {liveContract} from '../server/ledger/live-contract-rules.mjs';
import {frozenLiveContract} from '../server/ledger/live-contract-context.mjs';
import {verifyLiveIntervalAcceptance} from '../server/ledger/live-interval-acceptance.mjs';
import {gradeStoredEventContract} from '../server/ledger/match-event-facts.mjs';
import {recoverLegacyZizobetEventContract} from '../server/ledger/legacy-zizobet-corner-contract.mjs';

const line=(market_name,outcome_name='Over',raw='0.5')=>({market_name,outcome_name,line:raw});
const q={p1:16,p2:20,h:0.5};
const rawHome='Total [total] Corners HomeTeam in 5 minutes interval [from]-[to]';
const rawAway='Total [total] Corners AwayTeam in 5 minutes interval [from]-[to]';
const homeName=resolveMarketTitle(rawHome,q,{intervalWidth:5});
const awayName=resolveMarketTitle(rawAway,q,{intervalWidth:5});
const totalName=resolveMarketTitle('Total [total] Corners in 5 minutes interval [from]-[to]',q,{intervalWidth:5});
assert.equal(homeName,'Total 0.5 home team corners in minutes 16-20 (5-minute interval)');
assert.equal(awayName,'Total 0.5 away team corners in minutes 16-20 (5-minute interval)');
assert.equal(resolveMarketTitle(rawHome,{...q,p2:21}),null);
const home=liveContract(line(homeName)),away=liveContract(line(awayName)),total=liveContract(line(totalName));
assert.deepEqual(home,{version:1,kind:'window-total',event:'corner',side:'home',from:16,to:20,choice:'over',threshold:0.5});
assert.equal(away?.side,'away');
assert.equal(total?.side,undefined);
assert.equal(liveContract(line(homeName,'Under'))?.choice,'under');
assert.equal(liveContract(line('Total home team corners in minutes 16-20 (5-minute interval)','Exactly 2',''))?.target,2);
assert.equal(liveContract(line('Total home team corners in minutes 16-20 (5-minute interval)','2+',''))?.choice,'atLeast');
assert.equal(liveContract(line('Total home team goals in minutes 16-20'))?.event,'goal');
assert.equal(liveContract(line('Total away team cards in minutes 16-20'))?.event,'card');
for(const example of [
 line('Total home team and away team corners in minutes 16-20'),
 line('Total home team corners in minutes 16-20 (10-minute interval)'),
 line(homeName,'Over','1.5'),
 line('Total home team corners in minutes 16-20 and penalties'),
 {...line('Total home team corners in minutes 16-20'),period:2},
 line(homeName,'Mystery'),
])assert.equal(liveContract(example),null,'Fail closed: '+example.market_name);

const stoppageHome=liveContract(line('30:00 - 45+ min. - Total home team corners (0.5)'));
assert.deepEqual({
 kind:stoppageHome?.kind,event:stoppageHome?.event,side:stoppageHome?.side,
 from:stoppageHome?.from,to:stoppageHome?.to,half:stoppageHome?.half,
 phaseScoped:stoppageHome?.phaseScoped,stoppageEnd:stoppageHome?.stoppageEnd,
 choice:stoppageHome?.choice,threshold:stoppageHome?.threshold
},{
 kind:'window-total',event:'corner',side:'home',from:30,to:45,half:1,
 phaseScoped:true,stoppageEnd:true,choice:'over',threshold:0.5
},'A team-specific 30:00-45+ corner total is a first-half phase-scoped interval');


const at=Date.parse('2026-11-08T17:15:00Z');
const prematch={service:'PREMATCH',start_at:'2030-01-01T19:00:00Z',home:'Viktoria Plzen',away:'Sparta Prague'};
assert.deepEqual(frozenLiveContract(line(homeName),prematch,at),home);
const live={service:'LIVE',home:'Viktoria Plzen',away:'Sparta Prague',
 home_score:0,away_score:0,score_at:new Date(at).toISOString(),clock_at:new Date(at).toISOString(),
 match_time_ms:15*60000};
assert.deepEqual(frozenLiveContract(line(homeName),live,at),home);
for(const minute of [16,18])assert.deepEqual(
 frozenLiveContract(line(homeName),{...live,match_time_ms:minute*60000},at),home,
 'An in-progress fixed interval can still be offered for future incidents: '+minute);
await assert.rejects(
 ()=>verifyLiveIntervalAcceptance(frozenLiveContract(line(homeName),
  {...live,match_time_ms:21*60000},at),
  {...live,match_time_ms:21*60000},{at}),
 error=>error?.code==='MARKET_DECIDED',
 'An expired generic minute range cannot accept a NEW live ticket');
assert.throws(()=>frozenLiveContract(line(homeName),
 {...live,clock_at:new Date(at-120000).toISOString()},at),
 error=>error?.code==='MARKET_EVIDENCE_UNSUPPORTED');
assert.equal(
 frozenLiveContract(line('Who takes most corners in minutes 16-20 (5-minute interval)','1',''),
  {...live,match_time_ms:18*60000},at)?.kind,'interval-leader',
 'A timed leader bought LIVE is determined from events after its saved acceptance baseline');

async function settle(contract,teams,through=21){
 const execute=async(sql,args)=>{
  if(sql.includes('app_match_event_source_state'))return {rows:[{timeline_available:true}]};
  if(sql.includes("provider='zizobet-dashboard'"))return {rows:[]};
  assert.match(sql,/with covered as/);
  assert.match(sql,/team=\$5/,'SQL must filter by contract.side');
  assert.equal(args[4],contract.side??null);
  const h=teams.filter(x=>x==='home').length,a=teams.filter(x=>x==='away').length;
  const count=teams.filter(x=>args[4]==null||x===args[4]).length;
  return {rows:[{home:h,away:a,total:teams.length,count_home:h,count_away:a,
    through_minute:through,complete:false,open_recovery_gap:false,
    observed_at:'2026-11-08T17:22:00Z',confirmed_at:'2026-11-08T17:21:59Z',
    second_poll_at:'2026-11-08T17:22:00Z',window_count:count,color_window_count:0}]};
 };
 return gradeStoredEventContract({id:'test',match_id:1,live_contract:contract},null,{execute});
}
assert.equal(await settle(home,['home']),'WON');
assert.equal(await settle(home,['away']),'LOST','Away corner must never win a home corner bet');
assert.equal(await settle(total,['away']),'WON');
assert.equal(await settle(away,['away']),'WON');
assert.equal(await settle(home,[]),'LOST');
assert.equal(await settle(home,['home'],18),'WON','A verified in-window corner proves Over 0.5 even before the interval ends');
assert.equal(await settle(home,[],18),null,'An absent corner cannot be assumed before verified interval completion');
assert.equal(await settle(liveContract(line(homeName,'Under')),['away']),'WON');

const legacyQuote=(market,outcome,{clock=17,counters={},period=0,lineValue=''}={})=>{
 const accepted={
  version:1,sourceProviderId:'ZIZOBET',
  providerMarketKey:'zz777@e30',providerOutcomeKey:outcome,
  providerMarketName:market,providerOutcomeName:outcome,
  providerPeriod:period,line:lineValue,
  nativeMarketId:'777',nativeOutcomeId:'1',nativeMarketName:market,
  nativeOutcomeName:outcome,
  homeTeamName:'Viktoria Plzen',awayTeamName:'Sparta Prague',
  acceptedLiveSnapshot:{
   isLive:true,clockMilliseconds:clock*60000,
   capturedAt:'2026-11-08T17:15:00Z',
   counters
  },
  settlementHold:'NATIVE_INTERVAL_BASELINE_UNVERIFIED'
 };
 return {
  market_key:'zz777@e30',outcome_key:outcome,market_name:market,
  outcome_name:outcome,line:lineValue,period,accepted_contract:accepted
 };
};
const recoveredCard= recoverLegacyZizobetEventContract(legacyQuote(
 'Will there be a card in first 10 minutes','Yes',
 {clock:5,counters:{card:{home:1,away:0}}}
));
assert.equal(recoveredCard?.kind,'window');
assert.equal(recoveredCard?.event,'card');
assert.deepEqual(recoveredCard?.entryBaseline,{home:1,away:0},
 'A held first-10-minute card bet excludes cards already recorded before acceptance');
const gradeRecovered=async(contract,{home,away,windowCount,colorWindowCount=0})=>{
 const observed='2026-11-08T17:22:00Z';
 return gradeStoredEventContract({id:'recovered',match_id:999,live_contract:contract},null,{
  execute:async(sql,args)=>{
   assert.match(sql,/with covered as/);
   assert.equal(args[16],true,'Recovered LIVE intervals pass their saved purchase-time baseline');
   assert.equal(args[17],contract.entryBaseline.home);
   assert.equal(args[18],contract.entryBaseline.away);
   return {rows:[{
    home,away,total:home+away,count_home:home,count_away:away,
    through_minute:23,complete:false,open_recovery_gap:false,
    observed_at:observed,confirmed_at:observed,second_poll_at:observed,
    window_count:windowCount,color_window_count:colorWindowCount,
    phase_ambiguous:false,card_colors_verified:false
   }]};
  }
 });
};
assert.equal(await gradeRecovered(recoveredCard,{
 home:2,away:0,windowCount:1
 }),'WON','the recovered YES card-in-first-10 contract grades a post-acceptance card');

assert.equal(recoveredCard?.from,0);
assert.equal(recoveredCard?.to,9);

const recoveredCorner= recoverLegacyZizobetEventContract(legacyQuote(
 'Total away team corners in minutes 16-20 (5-minute interval)','Over',
 {clock:17,counters:{corner:{home:4,away:2}},lineValue:'0.5'}
));
assert.equal(recoveredCorner?.kind,'window-total');
assert.equal(recoveredCorner?.event,'corner');
assert.equal(recoveredCorner?.side,'away');
assert.deepEqual(recoveredCorner?.entryBaseline,{home:4,away:2},
 'A held team-corner interval must retain its purchase-time per-team baseline');
assert.equal(await gradeRecovered(recoveredCorner,{
 home:5,away:3,windowCount:1
 }),'WON','the recovered away-corner Over uses only events after the accepted baseline');


const recoveredRolling= recoverLegacyZizobetEventContract(legacyQuote(
 'Corner in next 10 minutes','Yes',
 {clock:12.5,counters:{corner:{home:2,away:1}}}
));
assert.equal(recoveredRolling?.kind,'window');
assert.equal(recoveredRolling?.startExclusive,true);
assert.equal(recoveredRolling?.from,12.5);
assert.equal(recoveredRolling?.to,22.5);
assert.deepEqual(recoveredRolling?.entryBaseline,{home:2,away:1},
 'A rolling window is rebuilt from the exact accepted clock and counters');

assert.equal(recoverLegacyZizobetEventContract(legacyQuote(
 'Total away team corners in minutes 16-20 (5-minute interval)','Over',
 {clock:17,counters:{},lineValue:'0.5'}
)),null,'A started interval without a saved event baseline cannot be safely graded');
const futureBand= recoverLegacyZizobetEventContract(legacyQuote(
 'Total away team corners in minutes 16-20 (5-minute interval)','Over',
 {clock:15,counters:{},lineValue:'0.5'}
));
assert.equal(futureBand?.kind,'window-total',
 'A future interval can be recovered without a baseline because all its events are after acceptance');
assert.equal(futureBand?.entryBaseline,undefined);

const changedAcceptedQuote=legacyQuote(
 'Will there be a card in first 10 minutes','Yes',
 {clock:5,counters:{card:{home:1,away:0}}}
);
changedAcceptedQuote.outcome_key='No';
assert.equal(recoverLegacyZizobetEventContract(changedAcceptedQuote),null,
 'A changed outcome key cannot inherit a saved settlement contract');
const mismatchedNativeId=legacyQuote(
 'Will there be a card in first 10 minutes','Yes',
 {clock:5,counters:{card:{home:0,away:0}}}
);
mismatchedNativeId.accepted_contract.nativeMarketId='778';
assert.equal(recoverLegacyZizobetEventContract(mismatchedNativeId),null,
 'A native market ID cannot be detached from its encoded Zizobet quote key');


const firstHalfRace=recoverLegacyZizobetEventContract(legacyQuote(
 '1st half - Race to 2 corners','1',
 {clock:15,counters:{corner:{home:1,away:0}},period:1}
));
assert.equal(firstHalfRace?.kind,'half-race');
assert.deepEqual(firstHalfRace?.baseline,{home:0,away:0},
 'A first-half race counts all first-half events, not only events after purchase');

console.log('PASS scoped interval market parsing, acceptance and settlement');
