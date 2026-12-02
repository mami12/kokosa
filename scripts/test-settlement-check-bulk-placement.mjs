import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {LEDGER_SQL} from '../server/ledger/schema.mjs';
import {createSettlementCheckSinglesPlacer} from '../server/ledger/bets.mjs';

const db=new PGlite();
const runQuery=(sql,params=[])=>db.query(sql,params);
const database={connect:async()=>({
 query:runQuery,
 release(){}
})};
const calls=[];
const resolve=async(selection)=>{
 calls.push(selection.outcomeId);
 if(selection.outcomeId==='stale-quote')throw Object.assign(new Error('Kuota ndryshoi ose u pezullua.'),{status:400});
 return {
  matchId:String(selection.matchId),
  marketKey:'native:full-time-result',
  line:'',
  outcomeKey:selection.outcomeId,
  outcomeName:'Home',
  marketName:'Full Time Result',
  matchName:'Home FC vs Away FC',
  price:2.25,
  providerPeriod:0,
  sourceProviderId:'ZIZOBET',
  liveContract:null,
  settlementHold:null
 };
};
const place=createSettlementCheckSinglesPlacer({
 database,runQuery,resolve,concurrency:4,
 lockRisk:async()=>({enabled:false,combosEnabled:true,limits:{maxLiveStake:null,maxLivePayout:null,maxMatchExposure:null}}),
 assertRisk:async()=>{},
 assertPlayer:async()=>{}
});
const playerName='settlement-check-bulk-test';
const requestIds=[
 '30000000-0000-4000-8000-000000000001',
 '30000000-0000-4000-8000-000000000002',
 '30000000-0000-4000-8000-000000000003'
];
try{
 await db.exec(LEDGER_SQL);
 const player=(await runQuery(
  "insert into app_user(username,password_hash,role,status,balance) values($1,'isolated','PLAYER','ACTIVE',500) returning id",
  [playerName]
 )).rows[0];
 const selections=[
  {matchId:'800001',outcomeId:'first-quote',clientRequestId:requestIds[0]},
  {matchId:'800002',outcomeId:'second-quote',clientRequestId:requestIds[1]},
  {matchId:'800002',outcomeId:'stale-quote',clientRequestId:requestIds[2]}
 ];
 const first=await place({user:player,stake:100,selections});
 assert.equal(first.placed.length,2,'two valid quotes create two individual tickets');
 assert.equal(first.skipped.length,1,'one stale quote is skipped independently');
 assert.equal(first.totalStake,200);
 assert.equal((await runQuery('select count(*)::int as n from app_ticket where user_id=$1',[player.id])).rows[0].n,2);
 assert.equal((await runQuery("select count(*)::int as n from app_transaction where user_id=$1 and type='BET_PLACED'",[player.id])).rows[0].n,2);
 assert.equal(Number((await runQuery('select balance from app_user where id=$1',[player.id])).rows[0].balance),300);
 assert.equal((await runQuery('select count(*)::int as n from app_ticket_line where ticket_id in (select id from app_ticket where user_id=$1)',[player.id])).rows[0].n,2);
 assert.equal((await runQuery('select count(*)::int as n from app_ticket_line where accepted_contract is not null',[ ])).rows[0].n,2,
  'the accepted provider contract is archived for both created tickets');

 const retry=await place({user:player,stake:100,selections});
 assert.equal(retry.placed.length,2,'retry returns the same two tickets');
 assert.ok(retry.placed.every(row=>row.reused===true));
 assert.equal(retry.skipped.length,1);
 assert.equal((await runQuery('select count(*)::int as n from app_ticket where user_id=$1',[player.id])).rows[0].n,2,
  'a timed-out request retry cannot create duplicate tickets');
 assert.equal((await runQuery("select count(*)::int as n from app_transaction where user_id=$1 and type='BET_PLACED'",[player.id])).rows[0].n,2,
  'a retry cannot debit the wallet twice');
 assert.equal(Number((await runQuery('select balance from app_user where id=$1',[player.id])).rows[0].balance),300);

 const changedPayload=await place({user:player,stake:200,selections});
 assert.equal(changedPayload.placed.length,0);
 assert.equal(changedPayload.skipped.length,3,
  'a request ID cannot be reused with another stake amount');
 console.log('PASS settlement-check bulk placement, per-quote skip, batched wallet ledger, accepted-contract archive and idempotent retries');
}finally{
 await db.close();
}
