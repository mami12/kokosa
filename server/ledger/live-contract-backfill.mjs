import {query} from '../db.mjs';
import {parseTeamGoalMarket,parseGoalTotalMarket} from './live-contract-rules.mjs';
import {recoverLegacyZizobetEventContract} from './legacy-zizobet-corner-contract.mjs';

/** Previous releases stored some ordinary home/away goal totals without a
 * frozen live contract. These totals do not depend on an acceptance-time goal
 * baseline, so their original market, line and choice can be recovered safely.
 *
 * Do not backfill Next Goal or Race to X: those require the exact snapshot at
 * acceptance and must never be guessed from the latest score.
 */
export async function backfillPendingTeamGoalContracts({runQuery=query,limit=250}={}){
 const cap=Math.max(1,Math.min(1000,Math.trunc(Number(limit)||250)));
 const {rows}=await runQuery(`select l.id,l.market_name,l.line,l.outcome_name,l.outcome_key
  from app_ticket_line l join app_ticket t on t.id=l.ticket_id
  where l.status='PENDING' and t.status='PENDING' and l.live_contract is null
    and lower(l.market_name) like '%team%' and lower(l.market_name) like '%total%'
    and not exists(select 1 from app_settlement_override o where o.line_id=l.id)
  order by t.placed_at,l.id limit $1`,[cap]);
 let filled=0;
 for(const line of rows){
  const contract=parseTeamGoalMarket(line);
  if(!contract)continue;
  const updated=await runQuery(`update app_ticket_line set live_contract=$2::jsonb
    where id=$1 and status='PENDING' and live_contract is null
      and exists(select 1 from app_ticket t
                 where t.id=app_ticket_line.ticket_id and t.status='PENDING')`,
    [line.id,JSON.stringify(contract)]);
  filled+=updated.rowCount??0;
 }
 return {examined:rows.length,filled};
}


/** Recover legacy full-time total-goal contracts from the immutable accepted quote.
 * Only simple, unambiguous FT Over/Under totals are eligible. Half, interval,
 * Asian, player and compound markets remain untouched.
 */
export async function backfillPendingGoalTotalContracts({
 runQuery=query,limit=250,matchId=null
}={}){
 const cap=Math.max(1,Math.min(1000,Math.trunc(Number(limit)||250)));
 const {rows}=await runQuery(`select l.id,l.market_name,l.line,l.outcome_name,l.outcome_key,
    l.period,l.accepted_contract
   from app_ticket_line l join app_ticket t on t.id=l.ticket_id
   where l.status='PENDING' and t.status='PENDING' and l.live_contract is null
    and lower(l.market_name) like '%goal%'
    and (upper(coalesce(l.accepted_contract->>'sourceProviderId',''))='ZIZOBET'
      or (l.match_id>=8000000000000 and l.match_id<8100000000000))
    and not exists(select 1 from app_settlement_override o where o.line_id=l.id)
    and ($2::bigint is null or l.match_id=$2)
   order by t.placed_at,l.id limit $1`,[cap,matchId==null?null:Number(matchId)]);
 let filled=0;
 for(const line of rows){
  let accepted=line.accepted_contract;
  if(typeof accepted==='string'){try{accepted=JSON.parse(accepted);}catch{accepted=null;}}
  const contract=parseGoalTotalMarket({
   ...line,
   market_name:accepted?.nativeMarketName??accepted?.providerMarketName??line.market_name,
   outcome_name:accepted?.providerOutcomeName??line.outcome_name,
   line:accepted?.line??line.line,
   period:accepted?.providerPeriod??line.period
  });
  if(!contract)continue;
  const updated=await runQuery(`update app_ticket_line set live_contract=$2::jsonb
   where id=$1 and status='PENDING' and live_contract is null
    and exists(select 1 from app_ticket t
      where t.id=app_ticket_line.ticket_id and t.status='PENDING')
    and not exists(select 1 from app_settlement_override o where o.line_id=app_ticket_line.id)`,
   [line.id,JSON.stringify(contract)]);
  filled+=updated.rowCount??0;
 }
 return {examined:rows.length,filled};
}

/** Older native Zizobet team-corner tickets may predate frozen live contracts.
 * Recover the exact team and line from their immutable quote before live
 * chronology settlement, so a crossed Under/Over line is not stranded PENDING.
 */
export async function backfillPendingTeamCornerContracts({
 runQuery=query,limit=250,matchId=null
}={}){
 const cap=Math.max(1,Math.min(1000,Math.trunc(Number(limit)||250)));
 const {rows}=await runQuery(`select l.* from app_ticket_line l
  join app_ticket t on t.id=l.ticket_id
  where l.status='PENDING' and t.status='PENDING' and l.live_contract is null
    and upper(coalesce(l.accepted_contract->>'sourceProviderId',''))='ZIZOBET'
    and lower(coalesce(l.accepted_contract->>'nativeMarketName',
       l.accepted_contract->>'providerMarketName',l.market_name,'')) ~ '(corner|kornera)'
    and coalesce(l.accepted_contract->>'settlementHold','') in
      ('','NATIVE_PARAMETERS_UNMAPPED','NATIVE_FINAL_RULE_UNMAPPED',
       'NATIVE_PERIOD_GOAL_UNMAPPED','NATIVE_STATISTIC_UNMAPPED','NATIVE_CONTRACT_REVIEW')
    and not exists(select 1 from app_settlement_override o where o.line_id=l.id)
    and ($2::bigint is null or l.match_id=$2)
  order by t.placed_at,l.id limit $1`,[cap,matchId==null?null:Number(matchId)]);
 let filled=0;
 for(const line of rows){
  const contract=recoverLegacyZizobetEventContract(line);
  if(contract?.event!=='corner')continue;
  const updated=await runQuery(`update app_ticket_line set live_contract=$2::jsonb
    where id=$1 and status='PENDING' and live_contract is null
      and exists(select 1 from app_ticket t
        where t.id=app_ticket_line.ticket_id and t.status='PENDING')
      and not exists(select 1 from app_settlement_override o where o.line_id=app_ticket_line.id)`,
    [line.id,JSON.stringify(contract)]);
  filled+=updated.rowCount??0;
 }
 return {examined:rows.length,filled};
}
