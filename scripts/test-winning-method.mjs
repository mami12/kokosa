import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {parseWinningMethod,gradeWinningMethod} from '../server/ledger/winning-method.mjs';
import {hasFinalSettlementRule} from '../server/ledger/market-settlement-preflight.mjs';
import {gradeLine} from '../server/ledger/settler.mjs';

const line=(outcome_name)=>({market_name:'Winning method',outcome_name});
const normal={
 source:'ZIZOBET',home_team:'Home FC',away_team:'Away FC',
 home_score:2,away_score:1
};
assert.deepEqual(parseWinningMethod(line('Home FC Regular Time'),{
 home:normal.home_team,away:normal.away_team
 }),{version:1,kind:'winning-method',side:'home',method:'regular-time'});
assert.equal(parseWinningMethod(line('Unknown Extra Time'),{
 home:normal.home_team,away:normal.away_team
 }),null);
assert.equal(gradeWinningMethod(line('Home FC Regular Time'),normal),'WON');
assert.equal(gradeWinningMethod(line('Away FC Regular Time'),normal),'LOST');
assert.equal(gradeWinningMethod(line('Home FC Overtime'),normal),'LOST');
assert.equal(gradeWinningMethod(line('Home FC Penalties'),normal),'LOST');
assert.equal(gradeWinningMethod(line('Home FC Regular Time'),{
 ...normal,home_score:1,away_score:1
 }),null,'A regulation draw does not decide a winning method');

const quote={provider_id:'ZIZOBET',market_name:'Winning method',
 outcome_name:'Home FC Regular Time'};
assert.equal(hasFinalSettlementRule(quote,{home:'Home FC',away:'Away FC'}),true,
 'a fully decoded Zizobet Winning Method quote has a dedicated settlement rule');
assert.equal(hasFinalSettlementRule({...quote,outcome_name:'Unknown Regular Time'},
 {home:'Home FC',away:'Away FC'}),false,
 'unknown native team names are not admitted');
assert.equal(hasFinalSettlementRule({...quote,provider_id:'OTHER'},
 {home:'Home FC',away:'Away FC'}),false,
 'the Zizobet football contract is not generalized to unrelated providers');

const etStats={
 periods:{
  regulation:{_evidence:{source:'ZIZOBET_DASHBOARD',confirmed:true}},
  extraTime:{
   score:{home:1,away:0},
   _evidence:{source:'ZIZOBET_DASHBOARD_PERIOD_DELTA',confirmed:true}
  }
 }
};
const afterEt={
 source:'ZIZOBET',home_team:'Home FC',away_team:'Away FC',
 home_score:1,away_score:1,statistics:etStats,
 _periodScopes:{extraTimeDetected:true,boundariesVerified:true},
 _postExtraTimeResult:{source:'ZIZOBET',home_score:2,away_score:1}
};
assert.equal(gradeWinningMethod(line('Home FC Overtime'),afterEt),'WON');
assert.equal(gradeWinningMethod(line('Away FC Overtime'),afterEt),'LOST');
assert.equal(gradeWinningMethod(line('Home FC Regular Time'),afterEt),'LOST');
assert.equal(gradeWinningMethod(line('Home FC Overtime'),{
 ...afterEt,_periodScopes:{extraTimeDetected:true,boundariesVerified:false}
 }),null,'ET without both verified boundaries stays pending');
assert.equal(gradeWinningMethod(line('Home FC Overtime'),{
 ...afterEt,_postExtraTimeResult:{source:'ZIZOBET',home_score:3,away_score:1}
 }),null,'a cumulative post-ET score that disagrees with the verified phase delta is rejected');

const penaltyStats={
 periods:{
  regulation:{_evidence:{source:'ZIZOBET_DASHBOARD',confirmed:true}},
  extraTime:{
   score:{home:0,away:0},
   _evidence:{source:'ZIZOBET_DASHBOARD_PERIOD_DELTA',confirmed:true}
  }
 }
};
const afterPenalties={
 source:'ZIZOBET',home_team:'Home FC',away_team:'Away FC',
 home_score:1,away_score:1,statistics:penaltyStats,
 _periodScopes:{extraTimeDetected:true,boundariesVerified:true},
 _postExtraTimeResult:{source:'ZIZOBET',home_score:1,away_score:1},
 _penaltyShootout:{
  source:'ZIZOBET',home_score:3,away_score:4,
  base_home_score:1,base_away_score:1
 }
};
assert.equal(gradeWinningMethod(line('Away FC Penalties'),afterPenalties),'WON');
assert.equal(gradeWinningMethod(line('Home FC Penalties'),afterPenalties),'LOST');
assert.equal(gradeWinningMethod(line('Away FC Overtime'),afterPenalties),'LOST');
assert.equal(gradeWinningMethod(line('Away FC Penalties'),{
 ...afterPenalties,_penaltyShootout:{...afterPenalties._penaltyShootout,base_home_score:0}
}),null,'a mismatched pre-shootout baseline stays pending');
assert.equal(gradeWinningMethod(line('Away FC Penalties'),{
 ...afterPenalties,_penaltyShootout:{...afterPenalties._penaltyShootout,home_score:3,away_score:3}
}),null,'a tied shootout cannot decide a winning method');
assert.equal(gradeWinningMethod(line('Away FC Penalties'),{
 ...afterPenalties,_penaltyShootout:null
}),null,'the shootout must be separately verified');

const explicit={
 ...normal,
 statistics:{winningMethod:{verified:true,source:'ZIZOBET',winnerSide:'away',method:'penalties'}}
};
assert.equal(gradeWinningMethod(line('Away FC Penalties'),explicit),'WON',
 'an explicit, verified Zizobet method result remains supported');
assert.equal(gradeWinningMethod(line('Home FC Penalties'),explicit),'LOST');
assert.equal(gradeLine(line('Home FC Regular Time'),normal),'WON',
 'the normal settlement entry point uses the dedicated Winning Method grader');
assert.equal(gradeLine(line('Home FC Overtime'),afterEt),'WON',
 'the normal settlement entry point receives verified ET phase evidence');
assert.equal(gradeLine(line('Away FC Penalties'),afterPenalties),'WON',
 'the normal settlement entry point receives the separate verified shootout row');
assert.equal(gradeWinningMethod(line('Away FC Penalties'),{
 ...explicit,source:'ADMIN'
}),null,'an admin result cannot reuse a stale Zizobet method observation');

console.log('PASS Winning Method uses verified regulation, extra-time and penalty evidence');
