import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {OFFSET} from '../server/zizobet/normalize.mjs';
import {META,CACHE} from '../server/zizobet/transport.mjs';
import {nativeSettlementBlockReason} from '../server/ledger/native-settlement-admission.mjs';
import {
 diagnosePendingSettlementLine,runZizobetMarketSettlementAudit,
 summarizeAllowedZizobetOffers
} from '../server/ledger/zizobet-market-settlement-audit.mjs';
import {hydrateHeldZizobetScoreGrid} from '../server/ledger/settler.mjs';

assert.equal(nativeSettlementBlockReason({nativeQuoteVerified:false,settlementHold:'NATIVE_FINAL_RULE_UNMAPPED'}),null,
 'non-Zizobet legacy sources keep their existing admission rules');
assert.equal(nativeSettlementBlockReason({nativeQuoteVerified:true,settlementHold:'NATIVE_PARAMETERS_UNMAPPED'}),'NATIVE_PARAMETERS_UNMAPPED');
assert.equal(nativeSettlementBlockReason({nativeQuoteVerified:true,settlementHold:null,liveContract:null,hasFinalRule:false}),'NATIVE_FINAL_RULE_UNMAPPED');
assert.equal(nativeSettlementBlockReason({nativeQuoteVerified:true,settlementHold:null,liveContract:{kind:'sequence'},hasFinalRule:false}),null);
assert.equal(nativeSettlementBlockReason({nativeQuoteVerified:true,settlementHold:null,liveContract:null,hasFinalRule:true}),null);

const final={
 result_source:'ZIZOBET',result_home_team:'Home FC',result_away_team:'Away FC',
 result_home_score:2,result_away_score:1,result_half_home_score:1,result_half_away_score:0,
 result_corners_home:5,result_corners_away:3,result_cards_home:1,result_cards_away:2,
 result_statistics:{}
};
const correctScore=diagnosePendingSettlementLine({
 ...final,match_id:101,market_name:'Correct Score',outcome_name:'2:1',
 outcome_key:'2:1',line:'',period:0
});
assert.equal(correctScore.reason,'READY_TO_SETTLE',
 'a pending exact-score selection with a confirmed final score must be identified as gradeable');
assert.equal(correctScore.status,'WON');

const held=diagnosePendingSettlementLine({
 ...final,match_id:102,market_name:'Correct Score',outcome_name:'2:1',
 outcome_key:'2:1',market_key:'zz10@e30',line:'',period:0,
 accepted_contract:{
  sourceProviderId:'ZIZOBET',settlementHold:'NATIVE_FINAL_RULE_UNMAPPED',
  providerMarketName:'Correct Score',providerOutcomeName:'2:1',
  providerMarketKey:'zz10@e30',providerOutcomeKey:'2:1',
  line:'',providerPeriod:0
 }
});
assert.equal(held.reason,'READY_TO_SETTLE',
 'a frozen, identity-matched native Correct Score quote can be retried against the final score');

const legacyOther={
 match_id:105,market_name:'Correct score',outcome_name:'Other home win',
 market_key:'zz472@e30',outcome_key:'z476',line:'',period:0,
 accepted_contract:{
  sourceProviderId:'ZIZOBET',settlementHold:'NATIVE_SCORE_GRID_UNAVAILABLE',
  providerMarketName:'Correct score',providerOutcomeName:'Other home win',
  providerMarketKey:'zz472@e30',providerOutcomeKey:'z476',
  nativeMarketId:'472',nativeMarketName:'Correct score',line:'',providerPeriod:0
 },
 ...{result_source:'ZIZOBET',result_home_team:'Home FC',result_away_team:'Away FC',
  result_home_score:3,result_away_score:1,result_half_home_score:1,result_half_away_score:0,
  result_corners_home:5,result_corners_away:3,result_cards_home:1,result_cards_away:2}
};
assert.equal(await hydrateHeldZizobetScoreGrid([legacyOther],async(sql,params)=>({
 rows:[{native_market_id:'472',native_market_name:'Correct score',scope:'PREMATCH',
  definition:{pos:[{id:1,nm:'0:0'},{id:2,nm:'1:0'},{id:3,nm:'2:1'},{id:4,nm:'Any other score'}]}}]
})),1,'the audit can read and hydrate one unambiguous archived native score grid');
assert.deepEqual(legacyOther.accepted_contract.nativeMarketOutcomes,['0:0','1:0','2:1']);
assert.equal(diagnosePendingSettlementLine(legacyOther).reason,'READY_TO_SETTLE',
 'a legacy Correct Score Other ticket becomes auditable against its recovered provider grid');

const missingHalf=diagnosePendingSettlementLine({
 ...final,result_half_home_score:null,result_half_away_score:null,
 match_id:103,market_name:'1st half - correct score 1:0',
 outcome_name:'1:0',outcome_key:'1:0',line:'',period:1
});
assert.equal(missingHalf.reason,'MISSING_VERIFIED_HALF_TIME_SCORE');

const heldCardInterval=diagnosePendingSettlementLine({
 ...final,match_id:107,market_name:'Will there be a card in first 10 minutes',
 outcome_name:'Yes',outcome_key:'Yes',market_key:'zz6001@e30',line:'',period:0,
 accepted_contract:{
  sourceProviderId:'ZIZOBET',settlementHold:'NATIVE_INTERVAL_BASELINE_UNVERIFIED',
  providerMarketName:'Will there be a card in first 10 minutes',
  providerOutcomeName:'Yes',providerMarketKey:'zz6001@e30',
  providerOutcomeKey:'Yes',line:'',providerPeriod:0,
  nativeMarketId:'6001',nativeMarketName:'Will there be a card in first 10 minutes',
  nativeOutcomeName:'Yes',homeTeamName:'Home FC',awayTeamName:'Away FC',
  acceptedLiveSnapshot:{
   isLive:true,clockMilliseconds:5*60000,capturedAt:'2026-12-01T11:05:00Z',
   counters:{card:{home:0,away:0}}
  }
 }
});
assert.equal(heldCardInterval.reason,'REQUIRES_EVENT_TIMELINE',
 'The audit identifies a recoverable card interval as waiting for confirmed event chronology');


const missingFinal=diagnosePendingSettlementLine({
 match_id:104,market_name:'Correct Score',outcome_name:'2:1',
 outcome_key:'2:1',line:'',period:0,result_source:null
});
assert.equal(missingFinal.reason,'NO_VERIFIED_FINAL_RESULT');

const summary=summarizeAllowedZizobetOffers([
 {scope:'LIVE',quote:{nativeMarketId:'600',nativeMarketName:'Correct Score',
  marketName:'Correct Score',marketKey:'zz600@e30',outcomeName:'2:1',outcomeKey:'2:1',period:0}},
 {scope:'LIVE',quote:{nativeMarketId:'600',nativeMarketName:'Correct Score',
  marketName:'Correct Score',marketKey:'zz600@e30',outcomeName:'2:0',outcomeKey:'2:0',period:0}},
 {scope:'PREMATCH',quote:{nativeMarketId:'601',nativeMarketName:'Match result',
  marketName:'Match result',marketKey:'zz601@e30',outcomeName:'1',outcomeKey:'1',period:0}}
]);
assert.equal(summary.summary.marketFamilies,2);
assert.equal(summary.markets.find(row=>row.nativeMarketId==='600').quoteRows,2,
 'actual native outcome variants are grouped under their correct market identity');

const otherScoreSummary=summarizeAllowedZizobetOffers([
 {scope:'PREMATCH',quote:{nativeMarketId:'475',nativeMarketName:'Correct Score',
  marketName:'Correct Score',marketKey:'zz475@e30',outcomeName:'Any other score',
  outcomeKey:'z475',period:0,nativeMarketOutcomes:['0:0','1:0','2:1']}},
 {scope:'PREMATCH',quote:{nativeMarketId:'475',nativeMarketName:'Correct Score',
  marketName:'Correct Score',marketKey:'zz475@e30',outcomeName:'Other home win',
  outcomeKey:'z476',period:0}}
]);
const otherScoreFamily=otherScoreSummary.markets.find(row=>row.nativeMarketId==='475');
assert.equal(otherScoreFamily?.mappedOutcomes,1,
 'Correct Score Other maps only when the full provider-owned score grid is available');
assert.equal(otherScoreFamily?.unmappedOutcomes,1,
 'the audit must flag a score complement without its exact provider dictionary grid');

const definitions={};
for(let id=1;id<=10;id++)definitions[id]={ID:id,Name:'Market '+id};
definitions[448]={ID:448,Name:'Match result',pos:[{id:1,nm:'1'}]};
definitions[449]={ID:449,Name:'Correct score',pos:[{id:1,nm:'1:0'}]};
definitions[537]={ID:537,Name:'Total',pos:[{id:1,nm:'Over'},{id:2,nm:'Under'}]};
const calls=[];
let pendingSql='';
const response=async url=>{
 calls.push(url);
 if(url===META+'sport/getheader/teams/en')return [{Sport:1,ID:1}];
 if(url===META+'sport/getlivemarkets/en')return {
  MarketNames:[{it:602,nm:'Full Time Result'}],
  PositionNames:[{it:1,nm:'1'}],StatusNames:[]
 };
 if(url===META+'prematch/getprematchmarketsbysport/en/,1,')return {'1':definitions};
 if(url===CACHE+'live/gamenew/101')return {
  Match:{GameID:101},mk:[{ID:602,Name:'Full Time Result',pos:[{id:1,nm:'1'}]}],
  gmk:[{mid:602,id:11,pos:1,v:1.95}]
 };
 if(url===META+'prematch/getprematchgamefull/319/201')return {
  disableMarkets:[449],
  game:{id:201,ev:{
   448:{'22':{id:22,pos:1,coef:2.05}},
   449:{'23':{id:23,pos:1,coef:4.5}},
   537:{'24':{id:24,pos:1,coef:1.9,h:'2.25'}}
  }}
 };
 throw Error('Unexpected Zizobet request '+url);
};
const audited=await runZizobetMarketSettlementAudit({
 request:response,
 readMatches:async()=>[
  {match_id:OFFSET+101,sport_id:1,service:'LIVE',raw:{nativeId:101},home:'Home FC',away:'Away FC'},
  {match_id:OFFSET+201,sport_id:1,service:'PREMATCH',raw:{nativeId:201},home:'Home FC',away:'Away FC'}
 ],
 execute:async(sql)=>{pendingSql=sql;return {rows:[]};},refreshCatalog:async()=>{},isEnabled:()=>true,
 sampleLimit:10,pendingLimit:100,now:()=>new Date('2026-12-01T12:00:00.000Z')
});
assert.equal(audited.source,'LIVE_ZIZOBET_API');
assert.deepEqual(audited.sampledMatches,{total:2,live:1,prematch:1});
assert.ok(calls.includes(META+'sport/getlivemarkets/en'));
assert.ok(calls.includes(META+'prematch/getprematchgamefull/319/201'));
assert.equal(audited.summary.quotedOutcomes,2,
 'The audit must normalize both fresh LIVE and PREMATCH provider quote grids');
assert.equal(audited.errors.length,0);
assert.doesNotMatch(pendingSql,/l\.period/,
 'PENDING audit never queries a non-existent app_ticket_line.period column');
assert.match(pendingSql,/l\.market_key/);
assert.match(pendingSql,/l\.outcome_key/,
 'PENDING audit loads the exact frozen quote identity before recovering a held contract');
const frozenPeriod=diagnosePendingSettlementLine({
 ...final,match_id:106,market_name:'1st half - correct score 1:0',
 outcome_name:'1:0',outcome_key:'1:0',line:'',
 accepted_contract:{providerPeriod:1}
});
assert.equal(frozenPeriod.period,1,
 'period-specific audits read providerPeriod from the immutable accepted quote');
console.log('PASS live Zizobet market audit, active quote grouping, pending-line diagnostics, and native admission gate');
