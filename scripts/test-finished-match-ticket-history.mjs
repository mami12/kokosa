import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {listActive,listHistory} from '../server/ledger/bets.mjs';
import {playerBetStatuses} from '../server/ledger/bet-history.mjs';
import {MATCH_RESULT_FINISHED_AT_MIGRATION_SQL} from '../server/ledger/schema.mjs';

assert.deepEqual(playerBetStatuses('ALL').statuses,['WON','LOST','CANCELLED','REVERTED','VOID'],
 'transaction bet history must exclude PENDING tickets');
// Existing databases can predate the finished_at column. The automatic
// settlement verifier selects it directly, so schema initialization must add it.
{
 const legacy=new PGlite();
 try{
  await legacy.exec(`create table app_match_result(match_id bigint primary key,home_score integer,away_score integer);
   insert into app_match_result(match_id,home_score,away_score) values(77,2,1);`);
  await legacy.exec(MATCH_RESULT_FINISHED_AT_MIGRATION_SQL);
  const migrated=await legacy.query('select finished_at from app_match_result where match_id=77');
  assert.ok(migrated.rows[0]?.finished_at,'legacy final result receives finished_at');
  await legacy.query(`insert into app_match_result(match_id,home_score,away_score)
   values(78,0,0)`);
  const fresh=await legacy.query('select finished_at from app_match_result where match_id=78');
  assert.ok(fresh.rows[0]?.finished_at,'new final results receive finished_at by default');
 }finally{await legacy.close();}
}

assert.throws(()=>playerBetStatuses('PENDING'),/Filtër i pavlefshëm/,
 'pending tickets belong to the dedicated Active Bets view, not transaction history');

const db=new PGlite();
const user='10000000-0000-4000-8000-000000000001';
const tickets=[
 '20000000-0000-4000-8000-000000000001', // all fixtures finished, ticket still awaiting evidence
 '20000000-0000-4000-8000-000000000002', // fixture still active
 '20000000-0000-4000-8000-000000000003', // accumulator: only one of two fixtures finished
 '20000000-0000-4000-8000-000000000004', // already settled
];

try{
 await db.exec(`
  create table app_user(id uuid primary key,username text,manager_id uuid);
  create table app_ticket(
   id uuid primary key,booking_code text,user_id uuid,stake numeric,total_odds numeric,
   potential_payout numeric,original_potential_payout numeric,
   potential_quote_reconstructed boolean,ticket_type text,system_type text,status text,
   placed_at timestamptz,settled_at timestamptz);
  create table app_ticket_batch(
   id uuid primary key,user_id uuid,ticket_ids uuid[],created_at timestamptz,selection_order jsonb);
  create table app_ticket_line(
   id uuid primary key,ticket_id uuid,match_id bigint,market_key text,line text,
   outcome_key text,outcome_name text,market_name text,match_name text,
   odds_at_placement numeric,settled_odds numeric,status text);
  create table app_match_result(match_id bigint primary key,home_score integer,away_score integer);
 `);
 await db.query('insert into app_user(id,username) values($1,$2)',[user,'history-test']);
 const rows=[
  [tickets[0],'PENDING','2026-11-30T09:00:00Z'],
  [tickets[1],'PENDING','2026-11-30T09:01:00Z'],
  [tickets[2],'PENDING','2026-11-30T09:02:00Z'],
  [tickets[3],'WON','2026-11-30T09:03:00Z'],
 ];
 for(const [id,status,placedAt] of rows){
  await db.query(`insert into app_ticket
   (id,user_id,stake,total_odds,potential_payout,original_potential_payout,
    potential_quote_reconstructed,ticket_type,status,placed_at)
   values($1,$2,100,2,200,200,false,'SINGLE',$3,$4)`,
   [id,user,status,placedAt]);
 }
 const line=(id,ticketId,matchId,status='PENDING')=>db.query(`insert into app_ticket_line
  (id,ticket_id,match_id,market_key,line,outcome_key,outcome_name,market_name,
   match_name,odds_at_placement,status)
  values($1,$2,$3,'1X2','','1','Home','Match Result','Home vs Away',2,$4)`,
  [id,ticketId,matchId,status]);
 await line('30000000-0000-4000-8000-000000000001',tickets[0],9001);
 await line('30000000-0000-4000-8000-000000000002',tickets[1],9002);
 await line('30000000-0000-4000-8000-000000000003',tickets[2],9003);
 await line('30000000-0000-4000-8000-000000000004',tickets[2],9004);
 await line('30000000-0000-4000-8000-000000000005',tickets[3],9005,'WON');
 await db.query('insert into app_match_result(match_id,home_score,away_score) values($1,2,1),($2,1,1),($3,0,0)',
  [9001,9003,9005]);
 // Ticket 0 has a final score but remains PENDING while its event-market proof is checked.
 // Ticket 2 is an accumulator with one unfinished fixture, so it must remain active.
 const history=await listHistory(user,{runQuery:(sql,params)=>db.query(sql,params)});
 const active=await listActive(user,{runQuery:(sql,params)=>db.query(sql,params)});
 assert.deepEqual(history.map(ticket=>ticket.id),[tickets[3]],
  'history contains only tickets with a final financial status');
 assert.ok(history.every(ticket=>['WON','LOST','VOID','REVERTED','CANCELLED'].includes(ticket.status)),
  'history must never display PENDING tickets');
 assert.deepEqual(active.map(ticket=>ticket.id),[tickets[2],tickets[1],tickets[0]],
  'every PENDING ticket stays in Active, even when all its fixtures have finished');
 assert.equal(active.find(ticket=>ticket.id===tickets[0]).status,'PENDING',
  'a finished fixture without sufficient market evidence remains pending in Active');
 assert.ok(!history.some(ticket=>ticket.id===tickets[0]),
  'a finished match alone must not move a pending ticket into history');
 console.log('PASS every PENDING ticket stays in Active; history shows only financially settled tickets');
}finally{
 await db.close();
}
