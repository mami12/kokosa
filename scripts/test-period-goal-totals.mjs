import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {parsePeriodGoalTotal,isPeriodGoalTotal,gradePeriodGoalTotal} from '../server/ledger/period-goal-totals.mjs';
import {gradeLine,hasRequiredSettlementEvidence} from '../server/ledger/settler.mjs';
import {gradeStoredEventContract} from '../server/ledger/match-event-facts.mjs';
const result={source:'WINBEAST_FEEDCONSTRUCT',home_score:3,away_score:2,half_home_score:1,half_away_score:0,
 home_team:'Home',away_team:'Away'};
const quote=(market_name,outcome_name,line='',period=0)=>({market_name,outcome_name,line,period});
for(const market_name of ['Anytime Goalscorer','First Goalscorer','Last Goalscorer',
  'Player to score','Player X Goals']){
  assert.equal(isPeriodGoalTotal(quote(market_name,'Player X')),false,
    'An individual scorer proposition cannot be graded from match goals: '+market_name);
}
for(const [market,label,line,expected]of [
 ['1st Half Total Goals','Over','0.5','WON'],
 ['2nd Half Goals','Over 3.5','','WON'],
 ['Home Team Goals 2nd Half','Under 2.5','','WON'],
 ['2nd Half Away Team Total Goals','Over 1.5','','WON'],
 ['Total Goals 1st Half','Exactly 1','','WON'],
 ['1st Half Team 1 Total Goals','Under','1.0','VOID'],
 ['Full Time Total Goals','Over 4.5','','WON'],
 ['2nd Half Goals','Over 4.0','','VOID'],
 ['First Half Total Goals','Under 0.5','','LOST'],
 ['First Half Home Goals','Over 0.5','','WON'],
 ['2nd Half Goals','3+','','WON']
]){
 const ticket=quote(market,label,line);
 const contract=parsePeriodGoalTotal(ticket,result);
 assert.ok(contract,'Unable to parse '+market);
 assert.equal(gradePeriodGoalTotal(contract,result),expected,market);
 assert.equal(gradeLine(ticket,result),expected,
  'Historical ticket must use same period totals as new frozen bets');
 assert.equal(hasRequiredSettlementEvidence(ticket,result),true);
 assert.equal(await gradeStoredEventContract({live_contract:contract},result,
  {execute:()=>{throw Error('HT/FT scoreboard should not fetch incident list');}}),expected);
}
for(const ticket of [
 quote('First Half Total Goals','Over 1.25'),
 quote('2nd Half Home Team Goals','Over 2.5','1.5'),
 quote('2nd Half Total Goals','Over 1.5','1.5',1),
 quote('Total Corners','Over 5.5'),
 quote('Player Total Goals','Over 1.5'),
 quote('Result and Total Goals','1 and Over 3.5')
]){
 if(['Total Corners','Player Total Goals','Result and Total Goals'].includes(ticket.market_name)){
  assert.equal(isPeriodGoalTotal(ticket),false,'Different market family');
 }else{
  assert.equal(parsePeriodGoalTotal(ticket,result),null,'Malformed period or line');
  assert.equal(gradeLine(ticket,result),null,'Never grade malformed total from match goals');
 }
}
assert.equal(gradePeriodGoalTotal(parsePeriodGoalTotal(quote('2nd Half Total Goals','Over 1.5')),{
 ...result,half_home_score:null}),null);
assert.equal(gradePeriodGoalTotal(parsePeriodGoalTotal(quote('2nd Half Total Goals','Over 1.5')),{
 ...result,half_home_score:9}),null);
assert.equal(gradeLine(quote('2nd Half Away Team Goals','Over 1.5'),result),'WON');
assert.equal(parsePeriodGoalTotal(quote('Home team exact goals','Over 2.5'),result),null,
 'Exact Goals is a count selection, never a generic Over/Under team total');
assert.equal(gradeLine(quote('Home team exact goals','Over 2.5'),result),null,
 'Wrongly-labeled exact market is not a team Over payout');
assert.equal(gradeLine(quote('Home team exact goals','Exactly 3'),result),'WON',
 'Genuine home exact-goal selection uses only home score, not both teams');

// The 6+/9+ suffix is a catalogue cap, not the winning threshold.
// The numbered outcome remains an exact match-goal count.
for (const market of ['Exact goals 6+','Exact goals 9+']) {
 const ticket=quote(market,'5');
 const contract=parsePeriodGoalTotal(ticket,result);
 assert.equal(contract?.selection,'exact',market+' uses the selected exact count');
 assert.equal(contract?.target,5,market+' does not impose the catalogue suffix as a minimum');
 assert.equal(gradePeriodGoalTotal(contract,result),'WON');
 assert.equal(gradeLine(ticket,result),'WON');
 assert.equal(hasRequiredSettlementEvidence(ticket,result),true);
}

// Provider labels without a space are normalized, and multigoals remains
// team-scoped instead of accidentally counting both sides.
const multi=quote('Multigoals awayteam','2');
assert.equal(parsePeriodGoalTotal(multi,result)?.side,'away');
assert.equal(gradeLine(multi,result),'WON');
const htResult={...result,home_score:2,away_score:3,half_home_score:2,half_away_score:1};
for (const [market,outcome,expected] of [
 ['1st Half Goals awayteam','1','WON'],
 ['1st Half Goals hometeam','2','WON'],
 ['Halftime - Total 3','Over','VOID'],
 ['Halftime - Total 3','Under','VOID']
]) {
 const ticket=quote(market,outcome,market==='Halftime - Total 3'?'3':'');
 const contract=parsePeriodGoalTotal(ticket,htResult);
 assert.ok(contract,market+' contract parses');
 assert.equal(contract.half,1,market+' uses verified first-half score');
 assert.equal(gradePeriodGoalTotal(contract,htResult),expected);
 assert.equal(gradeLine(ticket,htResult),expected);
 assert.equal(hasRequiredSettlementEvidence(ticket,htResult),true);
}



for(const [market,outcome,expected] of [
 ['Number of Goals 7+','4-6 goals','WON'],
 ['Number of Goals 7+','0-1 goals','LOST'],
 ['Number of Goals 7+','7+ goals','LOST'],
 ['Number of Goals 6+','4-5 goals','WON'],
 ['Multigoals awayteam','2-3','WON'],
 ['Multigoals awayteam','4+','LOST'],
 ['Multigoals hometeam','1-2','LOST']
]){
 const ticket=quote(market,outcome);
 const contract=parsePeriodGoalTotal(ticket,result);
 assert.ok(contract,market+' parses selection '+outcome);
 assert.equal(gradePeriodGoalTotal(contract,result),expected,market+' '+outcome);
 assert.equal(gradeLine(ticket,result),expected,'legacy ticket '+market+' '+outcome);
 assert.equal(hasRequiredSettlementEvidence(ticket,result),true);
}


const fullAnyYes=quote('* Any Team To Score','Yes');
const fullAnyNo=quote('Any Team To Score','No');
assert.equal(isPeriodGoalTotal(fullAnyYes),true,'Any Team To Score is an explicit goal-total proposition');
assert.deepEqual(
 {selection:parsePeriodGoalTotal(fullAnyYes,result)?.selection,target:parsePeriodGoalTotal(fullAnyYes,result)?.target},
 {selection:'atLeast',target:1});
assert.equal(gradeLine(fullAnyYes,result),'WON','a confirmed match goal wins Any Team To Score Yes');
assert.equal(gradeLine(fullAnyNo,result),'LOST','a confirmed match goal loses Any Team To Score No');
const scoreless={...result,home_score:0,away_score:0,half_home_score:0,half_away_score:0};
assert.equal(gradeLine(quote('Any Team To Score','No'),scoreless),'WON');
assert.equal(gradeLine(quote('Any Team To Score','Yes'),scoreless),'LOST');
for(const [market,halfResult,yesExpected,noExpected] of [
 ['1st Half - Any Team To Score',result,'WON','LOST'],
 ['Any Team To Score in 1st Half',result,'WON','LOST'],
 ['2nd Half - Any Team To Score',result,'WON','LOST'],
 ['Any Team To Score in 2nd Half',result,'WON','LOST'],
 ['* Full Time - Exact Goals',result,'WON','LOST']
]){
 if(market.includes('Exact Goals'))continue;
 assert.equal(gradeLine(quote(market,'Yes'),halfResult),yesExpected,market+' Yes');
 assert.equal(gradeLine(quote(market,'No'),halfResult),noExpected,market+' No');
}
const starredHalf=quote('* 1st Half - Total Goals','Exactly 1');
assert.equal(parsePeriodGoalTotal(starredHalf,result)?.half,1);
assert.equal(gradeLine(starredHalf,result),'WON','starred first-half exact goals use the HT score');
const starredFull=quote('* Full Time - Exact Goals','5');
assert.equal(parsePeriodGoalTotal(starredFull,result)?.selection,'exact');
assert.equal(gradeLine(starredFull,result),'WON');
const restStar={market_name:'* Who wins the rest of the match',outcome_name:'Away',outcome_key:'2',
 accepted_contract:{acceptedLiveSnapshot:{scoreHome:2,scoreAway:0}}};
assert.equal(gradeLine(restStar,{...result,home_score:2,away_score:2}),'WON',
 'starred Who Wins the Rest uses the immutable accepted score baseline');

const extraTimeResult={...result,source:'WINBEAST_FEEDCONSTRUCT',statistics:{periods:{extraTime:{
 score:{home:1,away:1},
 _evidence:{source:'WINBEAST_FEEDCONSTRUCT_PERIOD_DELTA',confirmed:true}
}}}};
const extraTimeOver=quote('Extra Time Total Goals','Over 1.5','1.5');
assert.equal(parsePeriodGoalTotal(extraTimeOver,extraTimeResult)?.half,3);
assert.equal(parsePeriodGoalTotal(quote('ET Total Goals','Over 1.5','1.5'),extraTimeResult)?.half,3,
 'ET abbreviation is an explicit extra-time scope');
assert.equal(parsePeriodGoalTotal(quote('Extra-Time Total Goals','Over 1.5','1.5'),extraTimeResult)?.half,3,
 'hyphenated Extra-Time title is an explicit extra-time scope');
assert.equal(gradePeriodGoalTotal(parsePeriodGoalTotal(extraTimeOver,extraTimeResult),extraTimeResult),'WON');
assert.equal(gradeLine(extraTimeOver,extraTimeResult),'WON',
 'explicit extra-time goals use the ET-only counter pair');
assert.equal(gradePeriodGoalTotal(parsePeriodGoalTotal(extraTimeOver,extraTimeResult),{
 ...extraTimeResult,statistics:{periods:{extraTime:{score:{home:1,away:1},
  _evidence:{source:'WINBEAST_FEEDCONSTRUCT_CUMULATIVE_AFTER_EXTRA_TIME',confirmed:false}}}}
}),null,'unconfirmed ET boundary must not settle a market');
assert.equal(parsePeriodGoalTotal(quote('Total Goals','Over 1.5','1.5',3),extraTimeResult)?.half,0,
 'a period code alone cannot silently redefine an ordinary total as extra time');
assert.equal(gradePeriodGoalTotal(
 parsePeriodGoalTotal(quote('Total Goals','Over 1.5','1.5',3),extraTimeResult),
 {...extraTimeResult,home_score:3,away_score:2}
),'WON','an ordinary total with stale period=3 still uses the regular-time result');

console.log('PASS half/team/match/extra-time goals O/U, exact, 3+, integer pushes, contradictory half/FT and no incident SQL');


assert.equal(isPeriodGoalTotal({market_name:'After Extra Time Total Cards'}),false,
 'After Extra Time card totals must not be intercepted by the goal-total parser');
assert.equal(isPeriodGoalTotal({market_name:'Penalty Shootout Total Goals'}),false,
 'Penalty Shootout goals continue through the separate shootout-result contract');
assert.equal(isPeriodGoalTotal({market_name:'After Extra Time Total Goals'}),true);
