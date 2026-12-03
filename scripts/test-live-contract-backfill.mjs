import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {backfillPendingGoalTotalContracts} from '../server/ledger/live-contract-backfill.mjs';

const updates=[];
const rows=[
 {id:'ft',market_name:'Total Goals',line:'2.5',outcome_name:'Over 2.5',outcome_key:'over_2_5',
  accepted_contract:{sourceProviderId:'ZIZOBET',providerPeriod:0,providerMarketName:'Total Goals',
   providerOutcomeName:'Over 2.5',line:'2.5'}},
 {id:'first-half',market_name:'Total Goals',line:'0.5',outcome_name:'Over 0.5',outcome_key:'over_0_5',
  accepted_contract:{sourceProviderId:'ZIZOBET',providerPeriod:1,providerMarketName:'1st Half Total Goals',
   providerOutcomeName:'Over 0.5',line:'0.5'}},
 {id:'extra-time',market_name:'Total Goals',line:'0.5',outcome_name:'Over 0.5',outcome_key:'over_0_5',
  accepted_contract:{sourceProviderId:'ZIZOBET',providerPeriod:3,providerMarketName:'Total Goals',
   providerOutcomeName:'Over 0.5',line:'0.5'}}
];
const runQuery=async(sql,args=[])=>{
 if(sql.includes('select l.id,l.market_name')){
  assert.doesNotMatch(sql,/\bl\.period\b/i,
   'The legacy backfill must not read a period column that app_ticket_line does not have');
  assert.match(sql,/l\.accepted_contract/,'Accepted quote is the source of the provider period');
  assert.deepEqual(args,[250,null]);
  return {rows};
 }
 if(sql.includes('update app_ticket_line set live_contract')){
  updates.push({id:args[0],contract:JSON.parse(args[1])});
  return {rowCount:1,rows:[]};
 }
 throw new Error('Unexpected backfill SQL: '+sql);
};
const result=await backfillPendingGoalTotalContracts({runQuery});
assert.deepEqual(result,{examined:3,filled:1});
assert.equal(updates.length,1);
assert.equal(updates[0].id,'ft');
assert.equal(updates[0].contract.event,'goal');
assert.equal(updates[0].contract.kind,'over');
assert.equal(updates[0].contract.threshold,2.5);
console.log('PASS legacy goal-total backfill uses accepted providerPeriod without querying l.period; only FT quotes are recovered');
