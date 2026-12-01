/**
 * Read-only, live Zizobet market audit.
 *
 * Runs from the Kokosa server so the request uses the same outbound network and
 * provider transport as the production feed. It intersects real quoted offers
 * with the persisted admin market policy, then diagnoses currently PENDING lines
 * against the result snapshot and exact accepted contract.
 */
import {CACHE,META,get,decode} from '../zizobet/transport.mjs';
import {oddsOf,OFFSET} from '../zizobet/normalize.mjs';
import {getMatches} from '../matches.mjs';
import {marketIsEnabled,isAllowedTotalLine} from '../market-catalog.mjs';
import {refreshMarketCatalog} from './market-catalog-store.mjs';
import {auditQuotedMarket} from './market-coverage.mjs';
import {gradeLine,gradeHeldNativeCombo,hasRequiredSettlementEvidence,hydrateHeldZizobetScoreGrid} from './settler.mjs';
import {query} from '../db.mjs';

const MAX_MATCHES=80;
const MAX_PENDING=3000;
const VALID_STATUSES=new Set(['WON','LOST','VOID']);
const text=value=>String(value??'').trim();
const nativeIdOf=row=>{
 const direct=Number(row?.raw?.nativeId??row?.raw?.ID??row?.native_id);
 if(Number.isSafeInteger(direct)&&direct>0)return direct;
 const matchId=Number(row?.match_id);
 const id=matchId>OFFSET?matchId-OFFSET:matchId;
 return Number.isSafeInteger(id)&&id>0?id:null;
};
const mapLimit=async(items,limit,fn)=>{
 const rows=[...items],out=new Array(rows.length);let cursor=0;
 await Promise.all(Array.from({length:Math.min(rows.length,Math.max(1,limit))},async()=>{
  while(true){const index=cursor++;if(index>=rows.length)return;out[index]=await fn(rows[index],index);}
 }));
 return out;
};
const mapOf=(rows,key,value)=>new Map((Array.isArray(rows)?rows:[])
 .filter(row=>row?.[key]!=null).map(row=>[Number(row[key]),value?value(row):row]));
const parseJson=value=>{
 if(typeof value!=='string')return value??null;
 try{return JSON.parse(value);}catch{return null;}
};

function metadataShape(teams,live,pre){
 if(!live||!Array.isArray(live.MarketNames)||!Array.isArray(live.PositionNames))
  throw Error('Zizobet LIVE market dictionary is incomplete');
 const definitions=Array.isArray(pre)?pre[0]:pre?.['1'];
 if(!definitions||Object.keys(definitions).length<10)
  throw Error('Zizobet football PREMATCH market dictionary is incomplete');
 const meta={teams:new Map(),regions:new Map(),champs:new Map(),
  liveMarkets:new Map(),preMarkets:new Map(),positions:new Map(),statuses:new Map()};
 for(const team of Array.isArray(teams)?teams:[])if(Number(team.Sport)===1)meta.teams.set(Number(team.ID),team);
 for(const status of live.StatusNames??[])meta.statuses.set(status.it,status.nm);
 for(const position of live.PositionNames??[])meta.positions.set(String(position.it),position.nm);
 for(const market of live.MarketNames??[]){
  const id=Number(market.it);
  if(Number.isSafeInteger(id)&&id>0)meta.liveMarkets.set(id,{ID:id,Name:market.nm});
 }
 for(const [id,market] of Object.entries(definitions)){
  const numeric=Number(id);
  if(Number.isSafeInteger(numeric)&&numeric>0)meta.preMarkets.set(numeric,market);
 }
 return meta;
}

function flattenPrematchQuotes(game){
 const quotes=[];
 for(const[mid,values]of Object.entries(game?.ev??{}))
  for(const[id,value]of Object.entries(values??{}))
   if(value&&typeof value==='object')quotes.push({...value,id,mid});
 return quotes;
}

export function summarizeAllowedZizobetOffers(offers=[]){
 const groups=new Map();
 for(const item of offers){
  const quote=item.quote??item;
  const scope=String(item.scope??'').toUpperCase();
  const id=text(quote.nativeMarketId??quote.native_market_id);
  const name=text(quote.nativeMarketName??quote.native_market_name??quote.marketName??quote.market_name);
  if(!id||!name)continue;
  const key=[scope,id,name.toLowerCase()].join('|');
  let group=groups.get(key);
  if(!group){group={scope,nativeMarketId:id,marketName:name,quoteRows:0,openQuoteRows:0,
   mappedOutcomes:0,unmappedOutcomes:0,ruleTypes:new Set(),unmappedExamples:[],seen:new Set()};groups.set(key,group);}
  const signature=[quote.marketKey??quote.market_key,quote.line,quote.outcomeKey??quote.outcome_key,
   quote.outcomeName??quote.outcome_name,quote.period].map(text).join('|');
  if(group.seen.has(signature))continue;
  group.seen.add(signature);group.quoteRows++;
  if(quote.suspended!==true)group.openQuoteRows++;
  const finding=auditQuotedMarket({
   market_name:quote.marketName??quote.market_name??name,
   native_market_name:name,market_key:quote.marketKey??quote.market_key,
   outcome_name:quote.outcomeName??quote.outcome_name,
   outcome_key:quote.outcomeKey??quote.outcome_key,
   line:quote.line,period:quote.period??0,
   native_market_outcomes:quote.nativeMarketOutcomes??quote.native_market_outcomes??null
  });
  if(finding.status==='RULE_MAPPED'){
   group.mappedOutcomes++;
   if(finding.rule)group.ruleTypes.add(finding.rule);
  }else{
   group.unmappedOutcomes++;
   if(group.unmappedExamples.length<5)group.unmappedExamples.push({
    outcome:quote.outcomeName??quote.outcome_name??'',
    line:text(quote.line),reason:finding.reason??'NO_FINANCIAL_GRADER'
   });
  }
 }
 const markets=[...groups.values()].map(({seen,ruleTypes,...row})=>({
  ...row,ruleTypes:[...ruleTypes],
  status:row.unmappedOutcomes===0?'ALL_SAMPLED_OUTCOMES_MAPPED':
   row.mappedOutcomes===0?'NO_SAMPLED_OUTCOME_MAPPED':'PARTIALLY_MAPPED'
 }));
 const rank={NO_SAMPLED_OUTCOME_MAPPED:0,PARTIALLY_MAPPED:1,ALL_SAMPLED_OUTCOMES_MAPPED:2};
 markets.sort((a,b)=>rank[a.status]-rank[b.status]||b.unmappedOutcomes-a.unmappedOutcomes||
  a.marketName.localeCompare(b.marketName));
 const summary={
  marketFamilies:markets.length,quotedOutcomes:markets.reduce((n,row)=>n+row.quoteRows,0),
  openQuotedOutcomes:markets.reduce((n,row)=>n+row.openQuoteRows,0),
  mappedOutcomes:markets.reduce((n,row)=>n+row.mappedOutcomes,0),
  unmappedOutcomes:markets.reduce((n,row)=>n+row.unmappedOutcomes,0),
  unmappedFamilies:markets.filter(row=>row.unmappedOutcomes>0).length
 };
 return {summary,markets};
}

export function diagnosePendingSettlementLine(row){
 const accepted=parseJson(row?.accepted_contract);
 const liveContract=parseJson(row?.live_contract);
 const periodValue=Number(row?.period??accepted?.providerPeriod??0);
 const line={...row,period:Number.isInteger(periodValue)?periodValue:0,
  accepted_contract:accepted??row?.accepted_contract??null,
  live_contract:liveContract??row?.live_contract??null};
 const result=row?.result??(row?.result_source?{
  source:row.result_source,home_team:row.result_home_team,away_team:row.result_away_team,
  home_score:row.result_home_score,away_score:row.result_away_score,
  half_home_score:row.result_half_home_score,half_away_score:row.result_half_away_score,
  corners_home:row.result_corners_home,corners_away:row.result_corners_away,
  cards_home:row.result_cards_home,cards_away:row.result_cards_away,
  statistics:parseJson(row.result_statistics)
 }:null);
 let status=null,evidence=false,error=null;
 if(result){
  try{
   const heldStatus=line.accepted_contract?.settlementHold
    ?gradeHeldNativeCombo(line,result):null;
   evidence=hasRequiredSettlementEvidence(line,result);
   status=heldStatus??gradeLine(line,result);
  }catch(cause){error=String(cause?.message??cause);}
 }
 const finalScore=result&&result.home_score!=null&&result.away_score!=null;
 const hold=text(line.accepted_contract?.settlementHold);
 let reason='NO_MATCHING_SETTLEMENT_RULE';
 if(VALID_STATUSES.has(status)&&evidence)reason='READY_TO_SETTLE';
 else if(error)reason='GRADER_ERROR';
 else if(!result||!finalScore||!['ZIZOBET','ADMIN'].includes(String(result?.source??'').toUpperCase()))
  reason='NO_VERIFIED_FINAL_RESULT';
 else if(hold)reason=hold;
 else if(line.live_contract?.event)reason='REQUIRES_EVENT_TIMELINE';
 else if(/(?:1st|first|2nd|second)\s*half|half[ -]?time|\bht\s*\/\s*ft/i.test(String(line.market_name??''))&&
   (result.half_home_score==null||result.half_away_score==null))
  reason='MISSING_VERIFIED_HALF_TIME_SCORE';
 else if(/corner|card|booking|shot|foul|offside/i.test(String(line.market_name??''))&&
   result.corners_home==null&&result.cards_home==null&&!result.statistics)
  reason='MISSING_FINAL_STATISTICS';
 return {reason,status:VALID_STATUSES.has(status)&&evidence?status:null,
  evidence,hold:hold||null,matchId:String(row.match_id??''),
  marketName:text(row.market_name)||'Unknown market',
  outcomeName:text(row.outcome_name),line:text(row.line),
  period:Number(row.period??0),settlementReason:text(row.settlement_reason)||null};
}

async function loadPendingAudit(execute,pendingLimit){
 const {rows}=await execute(`select l.match_id,l.market_name,l.outcome_name,l.line,
    case when l.accepted_contract->>'providerPeriod' ~ '^-?[0-9]+    mr.source as result_source,mr.home_team as result_home_team,mr.away_team as result_away_team,
    mr.home_score as result_home_score,mr.away_score as result_away_score,
    mr.half_home_score as result_half_home_score,mr.half_away_score as result_half_away_score,
    mr.corners_home as result_corners_home,mr.corners_away as result_corners_away,
    mr.cards_home as result_cards_home,mr.cards_away as result_cards_away,
    mr.statistics as result_statistics
   from app_ticket_line l join app_ticket t on t.id=l.ticket_id
   left join app_match_result mr on mr.match_id=l.match_id
   where l.status='PENDING' and t.status='PENDING'
    and not exists(select 1 from app_settlement_override o where o.line_id=l.id)
   order by l.match_id,l.id limit $1`,[pendingLimit]);
 // Run the same read-only legacy Correct Score grid recovery used by the
 // settlement worker before classifying pending rows. This query only reads
 // archived provider definitions and mutates the in-memory audit rows.
 for(const row of rows)row.accepted_contract=parseJson(row.accepted_contract)??row.accepted_contract;
 await hydrateHeldZizobetScoreGrid(rows,execute);
 const grouped=new Map(),diagnostics=rows.map(diagnosePendingSettlementLine);
 for(const row of diagnostics){
  const key=[row.marketName,row.outcomeName,row.line,row.period,row.reason,row.hold??''].join('|');
  let group=grouped.get(key);
  if(!group){group={marketName:row.marketName,outcomeName:row.outcomeName,line:row.line,
   period:row.period,reason:row.reason,hold:row.hold,count:0,matchIds:[],settlementReasons:[]};grouped.set(key,group);}
  group.count++;
  if(group.matchIds.length<6&&!group.matchIds.includes(row.matchId))group.matchIds.push(row.matchId);
  if(row.settlementReason&&!group.settlementReasons.includes(row.settlementReason)&&group.settlementReasons.length<3)
   group.settlementReasons.push(row.settlementReason);
 }
 const pending=[...grouped.values()].sort((a,b)=>
  (a.reason==='READY_TO_SETTLE'?-1:0)-(b.reason==='READY_TO_SETTLE'?-1:0)||
  b.count-a.count||a.marketName.localeCompare(b.marketName));
 return {totalRows:rows.length,truncated:rows.length>=pendingLimit,
  readyToSettleRows:diagnostics.filter(row=>row.reason==='READY_TO_SETTLE').length,
  groups:pending.slice(0,200)};
}

export async function runZizobetMarketSettlementAudit({
 request=get,readMatches=getMatches,execute=query,refreshCatalog=refreshMarketCatalog,
 isEnabled=marketIsEnabled,isAllowedLine=isAllowedTotalLine,sampleLimit=24,pendingLimit=MAX_PENDING,
 now=()=>new Date()
}={}){
 const matchLimit=Math.max(10,Math.min(MAX_MATCHES,Math.floor(Number(sampleLimit)||24)));
 const pendingCap=Math.max(100,Math.min(MAX_PENDING,Math.floor(Number(pendingLimit)||MAX_PENDING)));
 const requestedAt=now().toISOString();
 await refreshCatalog();
 const [teams,live,pre]=await Promise.all([
  request(META+'sport/getheader/teams/en'),
  request(META+'sport/getlivemarkets/en'),
  request(META+'prematch/getprematchmarketsbysport/en/,1,')
 ]);
 const meta=metadataShape(teams,live,pre);
 const listed=await readMatches({includeEnded:false,limit:2000});
 const football=(listed??[]).filter(row=>Number(row.sport_id??row.sportId)===1&&
  ['LIVE','PREMATCH'].includes(String(row.service??'').toUpperCase())&&nativeIdOf(row));
 const liveRows=football.filter(row=>String(row.service).toUpperCase()==='LIVE');
 const preRows=football.filter(row=>String(row.service).toUpperCase()==='PREMATCH');
 const liveCount=Math.min(liveRows.length,Math.ceil(matchLimit/2));
 const preCount=Math.min(preRows.length,matchLimit-liveCount);
 const selected=[...liveRows.slice(0,liveCount),...preRows.slice(0,preCount)];
 if(selected.length<matchLimit){
  const used=new Set(selected.map(row=>Number(row.match_id)));
  selected.push(...football.filter(row=>!used.has(Number(row.match_id))).slice(0,matchLimit-selected.length));
 }
 const liveSelected=selected.filter(row=>String(row.service).toUpperCase()==='LIVE');
 const preSelected=selected.filter(row=>String(row.service).toUpperCase()==='PREMATCH');
 const errors=[],offers=[];
 const liveResults=await mapLimit(liveSelected,5,async row=>{
  const id=nativeIdOf(row);
  try{
   const detail=await request(CACHE+'live/gamenew/'+id);
   if(Number(detail?.Match?.GameID)!==id)throw Error('Zizobet live match identity mismatch');
   for(const market of detail.mk??[]){
    const marketId=Number(market.ID);
    if(Number.isSafeInteger(marketId)&&marketId>0)meta.liveMarkets.set(marketId,market);
   }
   const normalized=oddsOf(row,Array.isArray(detail.gmk)?detail.gmk:[],meta,true,true);
   return normalized.filter(quote=>isAllowedLine(quote)&&isEnabled(quote,row)).map(quote=>({scope:'LIVE',quote,matchId:String(row.match_id)}));
  }catch(error){errors.push({matchId:String(row.match_id),scope:'LIVE',error:String(error?.message??error)});return [];}
 });
 offers.push(...liveResults.flat());
 if(preSelected.length){
  const results=await mapLimit(preSelected,4,async row=>{
   const id=nativeIdOf(row);
   try{
    // The board endpoint only returns the compact main-market set. The
    // full-detail endpoint is the same one used when Kokosa opens a match's
    // complete PREMATCH odds tree, so it exposes the allowed market variants
    // this audit is meant to validate.
    const response=await request(META+'prematch/getprematchgamefull/319/'+id);
    const game=decode(response?.game);
    if(Number(game?.id)!==id)throw Error('Zizobet PREMATCH full-game identity mismatch');
    const disabled=new Set((Array.isArray(response?.disableMarkets)?response.disableMarkets:[]).map(Number));
    const quotes=flattenPrematchQuotes(game).filter(quote=>
     !disabled.has(Number(quote.mid??quote.marketId??quote.market_id)));
    const normalized=oddsOf(row,quotes,meta,false,true);
    return {rows:normalized.filter(quote=>isAllowedLine(quote)&&isEnabled(quote,row))
     .map(quote=>({scope:'PREMATCH',quote,matchId:String(row.match_id)}))};
   }catch(error){
    return {rows:[],error:{matchId:String(row.match_id),scope:'PREMATCH',
     error:String(error?.message??error)}};
   }
  });
  for(const result of results){
   offers.push(...result.rows);
   if(result.error)errors.push(result.error);
  }
 }
 const marketAudit=summarizeAllowedZizobetOffers(offers);
 const pending=await loadPendingAudit(execute,pendingCap);
 return {
  requestedAt,source:'LIVE_ZIZOBET_API',
  sampledMatches:{total:selected.length,live:liveSelected.length,prematch:preSelected.length},
  apiMarketDefinitions:{live:live.MarketNames.length,prematch:meta.preMarkets.size},
  summary:{...marketAudit.summary,apiErrors:errors.length,
   pendingRows:pending.totalRows,readyToSettlePendingRows:pending.readyToSettleRows},
  markets:marketAudit.markets,pending:pending.groups,errors:errors.slice(0,30),
  pendingTruncated:pending.truncated,
  note:'Market mapping is only a rule-presence check. Pending rows are separately diagnosed against their saved quote and latest stored final-result evidence; this endpoint does not settle or change tickets.'
 };
}

      then (l.accepted_contract->>'providerPeriod')::int else 0 end as period,
    l.settlement_reason,l.accepted_contract,l.live_contract,
    mr.source as result_source,mr.home_team as result_home_team,mr.away_team as result_away_team,
    mr.home_score as result_home_score,mr.away_score as result_away_score,
    mr.half_home_score as result_half_home_score,mr.half_away_score as result_half_away_score,
    mr.corners_home as result_corners_home,mr.corners_away as result_corners_away,
    mr.cards_home as result_cards_home,mr.cards_away as result_cards_away,
    mr.statistics as result_statistics
   from app_ticket_line l join app_ticket t on t.id=l.ticket_id
   left join app_match_result mr on mr.match_id=l.match_id
   where l.status='PENDING' and t.status='PENDING'
    and not exists(select 1 from app_settlement_override o where o.line_id=l.id)
   order by l.match_id,l.id limit $1`,[pendingLimit]);
 // Run the same read-only legacy Correct Score grid recovery used by the
 // settlement worker before classifying pending rows. This query only reads
 // archived provider definitions and mutates the in-memory audit rows.
 for(const row of rows)row.accepted_contract=parseJson(row.accepted_contract)??row.accepted_contract;
 await hydrateHeldZizobetScoreGrid(rows,execute);
 const grouped=new Map(),diagnostics=rows.map(diagnosePendingSettlementLine);
 for(const row of diagnostics){
  const key=[row.marketName,row.outcomeName,row.line,row.period,row.reason,row.hold??''].join('|');
  let group=grouped.get(key);
  if(!group){group={marketName:row.marketName,outcomeName:row.outcomeName,line:row.line,
   period:row.period,reason:row.reason,hold:row.hold,count:0,matchIds:[],settlementReasons:[]};grouped.set(key,group);}
  group.count++;
  if(group.matchIds.length<6&&!group.matchIds.includes(row.matchId))group.matchIds.push(row.matchId);
  if(row.settlementReason&&!group.settlementReasons.includes(row.settlementReason)&&group.settlementReasons.length<3)
   group.settlementReasons.push(row.settlementReason);
 }
 const pending=[...grouped.values()].sort((a,b)=>
  (a.reason==='READY_TO_SETTLE'?-1:0)-(b.reason==='READY_TO_SETTLE'?-1:0)||
  b.count-a.count||a.marketName.localeCompare(b.marketName));
 return {totalRows:rows.length,truncated:rows.length>=pendingLimit,
  readyToSettleRows:diagnostics.filter(row=>row.reason==='READY_TO_SETTLE').length,
  groups:pending.slice(0,200)};
}

export async function runZizobetMarketSettlementAudit({
 request=get,readMatches=getMatches,execute=query,refreshCatalog=refreshMarketCatalog,
 isEnabled=marketIsEnabled,isAllowedLine=isAllowedTotalLine,sampleLimit=24,pendingLimit=MAX_PENDING,
 now=()=>new Date()
}={}){
 const matchLimit=Math.max(10,Math.min(MAX_MATCHES,Math.floor(Number(sampleLimit)||24)));
 const pendingCap=Math.max(100,Math.min(MAX_PENDING,Math.floor(Number(pendingLimit)||MAX_PENDING)));
 const requestedAt=now().toISOString();
 await refreshCatalog();
 const [teams,live,pre]=await Promise.all([
  request(META+'sport/getheader/teams/en'),
  request(META+'sport/getlivemarkets/en'),
  request(META+'prematch/getprematchmarketsbysport/en/,1,')
 ]);
 const meta=metadataShape(teams,live,pre);
 const listed=await readMatches({includeEnded:false,limit:2000});
 const football=(listed??[]).filter(row=>Number(row.sport_id??row.sportId)===1&&
  ['LIVE','PREMATCH'].includes(String(row.service??'').toUpperCase())&&nativeIdOf(row));
 const liveRows=football.filter(row=>String(row.service).toUpperCase()==='LIVE');
 const preRows=football.filter(row=>String(row.service).toUpperCase()==='PREMATCH');
 const liveCount=Math.min(liveRows.length,Math.ceil(matchLimit/2));
 const preCount=Math.min(preRows.length,matchLimit-liveCount);
 const selected=[...liveRows.slice(0,liveCount),...preRows.slice(0,preCount)];
 if(selected.length<matchLimit){
  const used=new Set(selected.map(row=>Number(row.match_id)));
  selected.push(...football.filter(row=>!used.has(Number(row.match_id))).slice(0,matchLimit-selected.length));
 }
 const liveSelected=selected.filter(row=>String(row.service).toUpperCase()==='LIVE');
 const preSelected=selected.filter(row=>String(row.service).toUpperCase()==='PREMATCH');
 const errors=[],offers=[];
 const liveResults=await mapLimit(liveSelected,5,async row=>{
  const id=nativeIdOf(row);
  try{
   const detail=await request(CACHE+'live/gamenew/'+id);
   if(Number(detail?.Match?.GameID)!==id)throw Error('Zizobet live match identity mismatch');
   for(const market of detail.mk??[]){
    const marketId=Number(market.ID);
    if(Number.isSafeInteger(marketId)&&marketId>0)meta.liveMarkets.set(marketId,market);
   }
   const normalized=oddsOf(row,Array.isArray(detail.gmk)?detail.gmk:[],meta,true,true);
   return normalized.filter(quote=>isAllowedLine(quote)&&isEnabled(quote,row)).map(quote=>({scope:'LIVE',quote,matchId:String(row.match_id)}));
  }catch(error){errors.push({matchId:String(row.match_id),scope:'LIVE',error:String(error?.message??error)});return [];}
 });
 offers.push(...liveResults.flat());
 if(preSelected.length){
  const results=await mapLimit(preSelected,4,async row=>{
   const id=nativeIdOf(row);
   try{
    // The board endpoint only returns the compact main-market set. The
    // full-detail endpoint is the same one used when Kokosa opens a match's
    // complete PREMATCH odds tree, so it exposes the allowed market variants
    // this audit is meant to validate.
    const response=await request(META+'prematch/getprematchgamefull/319/'+id);
    const game=decode(response?.game);
    if(Number(game?.id)!==id)throw Error('Zizobet PREMATCH full-game identity mismatch');
    const disabled=new Set((Array.isArray(response?.disableMarkets)?response.disableMarkets:[]).map(Number));
    const quotes=flattenPrematchQuotes(game).filter(quote=>
     !disabled.has(Number(quote.mid??quote.marketId??quote.market_id)));
    const normalized=oddsOf(row,quotes,meta,false,true);
    return {rows:normalized.filter(quote=>isAllowedLine(quote)&&isEnabled(quote,row))
     .map(quote=>({scope:'PREMATCH',quote,matchId:String(row.match_id)}))};
   }catch(error){
    return {rows:[],error:{matchId:String(row.match_id),scope:'PREMATCH',
     error:String(error?.message??error)}};
   }
  });
  for(const result of results){
   offers.push(...result.rows);
   if(result.error)errors.push(result.error);
  }
 }
 const marketAudit=summarizeAllowedZizobetOffers(offers);
 const pending=await loadPendingAudit(execute,pendingCap);
 return {
  requestedAt,source:'LIVE_ZIZOBET_API',
  sampledMatches:{total:selected.length,live:liveSelected.length,prematch:preSelected.length},
  apiMarketDefinitions:{live:live.MarketNames.length,prematch:meta.preMarkets.size},
  summary:{...marketAudit.summary,apiErrors:errors.length,
   pendingRows:pending.totalRows,readyToSettlePendingRows:pending.readyToSettleRows},
  markets:marketAudit.markets,pending:pending.groups,errors:errors.slice(0,30),
  pendingTruncated:pending.truncated,
  note:'Market mapping is only a rule-presence check. Pending rows are separately diagnosed against their saved quote and latest stored final-result evidence; this endpoint does not settle or change tickets.'
 };
}
