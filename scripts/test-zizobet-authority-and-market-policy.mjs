import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {liveContract} from '../server/ledger/live-contract-rules.mjs';
import {gradeLine} from '../server/ledger/settler.mjs';
import {isZizobetNativeOffer} from '../server/ledger/decided-markets.mjs';
import {gradeStoredEventContract} from '../server/ledger/match-event-facts.mjs';
import {isExcludedOfferMarket,isPlayerOfferMarket,isRetiredPlayerOfferMarket} from '../server/market-policy.mjs';
import {isFinished,getResult,FINISHED_RESULT_INSERT} from '../server/ledger/results.mjs';
import {extractConfirmedHalfTimeCandidate} from '../server/ledger/halftime-results.mjs';
import {toDbOddsShape,buildMarkets} from '../server/collector.mjs';
import {SCHEMA_SQL} from '../server/schema.mjs';
import {MARKET_CATEGORY_IDS,catalogRows,setCatalogRows,marketIsEnabled,marketCategories,setCategoryPolicies} from '../server/market-catalog.mjs';
import {snapshotRow} from '../server/ledger/match-snapshots.mjs';
import {createEventEvidenceStore,gradeEventLine} from '../server/ledger/event-evidence.mjs';
import {eventMarketRequirement} from '../server/ledger/event-market-policy.mjs';
import {assertMarketEnabled} from '../server/ledger/market-catalog-store.mjs';

assert.equal(eventMarketRequirement({name:'Scoring Type'}),'GOAL_CONTRACT_DATA_REQUIRED',
 'Scoring Type cannot be settled from aggregate score without explicit goal-method facts');
assert.equal(isZizobetNativeOffer({key:'zz910@e30'}),true,
 'Zizobet market-key identities are recognized as native');
assert.equal(isZizobetNativeOffer({extId:'zz911@e30'}),true,
 'serialized native Zizobet extIds are recognized');
assert.equal(isZizobetNativeOffer({}, {raw:{provider:'ZIZOBET'}}),true,
 'Zizobet match identity is authoritative when the market key is legacy');
assert.equal(isZizobetNativeOffer({key:'yb910@e30'}),false,
 'YBets offers are not mistaken for Zizobet-native offers');

const interval=liveContract({
 market_name:'When will goal 2 be scored',
 outcome_name:'50+',
 market_key:'zz-test'
});
assert.deepEqual(interval,{
 version:1,kind:'nth-time',event:'goal',target:2,choice:'range',from:50,to:130
});

const totalCardsContract=liveContract({market_name:'Total Cards',outcome_name:'Over',line:'2.5'});
assert.deepEqual(totalCardsContract,{version:1,kind:'over',event:'card',threshold:2.5},
 'the native Total Cards offer must retain a Zizobet event-settlement contract');
const yellowCardsContract=liveContract({market_name:'Total Yellow Cards',outcome_name:'Over',line:'0.5'});
assert.equal(yellowCardsContract?.event,'card');
assert.equal(yellowCardsContract?.cardColor,'yellow');
const redCardsContract=liveContract({market_name:'Total Red Cards',outcome_name:'Over',line:'0.5'});
assert.equal(redCardsContract?.event,'card');
assert.equal(redCardsContract?.cardColor,'red');

// At half-time, the first goal exists but goal #2 has not happened. The 50+
// interval is still ahead, so a half-time snapshot cannot mark it LOST.
const observed=new Date('2026-11-16T19:00:00.000Z');
const calls=[];
const halftime=await gradeStoredEventContract({
 id:'line-50-plus',match_id:123,
 live_contract:interval
 },null,{execute:async(sql)=>{
  calls.push(sql);
  return {rows:[{
   total:1,home:1,away:0,color_total:0,color_home:0,color_away:0,
   window_count:0,color_window_count:0,window_home:0,window_away:0,
   rolling_boundary_uncertain:false,ambiguous_order:false,minute_only:false,
   through_minute:45,count_home:1,count_away:0,complete:false,
   observed_at:observed,confirmed_at:observed,card_colors_verified:false,
   second_poll_at:observed,archive_poll_at:null,open_recovery_gap:false,
   last_team:'home',last_same_time:1,nth_team:null,nth_minute:null,nth_same_time:null,
   race_home:null,race_away:null,race_home_time:null,race_away_time:null
  }]};
 }});
assert.equal(halftime,null,'50+ stays pending at half-time');
assert.equal(calls.filter(sql=>sql.startsWith('with covered as')).length,1,
 'the primary Zizobet evidence query runs once');
assert.equal(calls.some(sql=>sql.includes('app_match_event_source_state')),true,
 'the primary timeline authority gate is checked after incomplete evidence');

// A later Zizobet timeline proves the second goal occurred inside 50+.
const later=await gradeStoredEventContract({
 id:'line-50-plus',match_id:123,live_contract:interval
 },null,{execute:async()=>({rows:[{
  total:2,home:1,away:1,color_total:0,color_home:0,color_away:0,
  window_count:1,color_window_count:0,window_home:0,window_away:1,
  rolling_boundary_uncertain:false,ambiguous_order:false,minute_only:false,
  through_minute:61,count_home:1,count_away:1,complete:false,
  observed_at:observed,confirmed_at:observed,card_colors_verified:false,
  second_poll_at:observed,archive_poll_at:null,open_recovery_gap:false,
  last_team:'away',last_same_time:1,nth_team:'away',nth_minute:55,nth_same_time:1,
  race_home:null,race_away:null,race_home_time:null,race_away_time:null
 }]})});
assert.equal(later,'WON','a Zizobet-confirmed goal #2 in 50+ wins');

// Missing primary chronology triggers a read-only lookup for a separately verified historical provider timeline.
const providerQueries=[];
const noPrimary=await gradeStoredEventContract({
 id:'line-primary-only',match_id:124,
 live_contract:{version:1,kind:'window-total',event:'goal',from:50,to:60,choice:'over',threshold:0.5}
 },{home_score:1,away_score:0},{execute:async(sql)=>{
  providerQueries.push(sql);
  return {rows:[]};
 }});
assert.equal(noPrimary,null,'No complete verified secondary timeline means the selection remains pending');
assert.equal(providerQueries.length,3,
 'Dashboard observation clocks cannot settle time-window markets; historical coverage is checked only when primary Timeline is absent');
assert.match(providerQueries[0],/provider=\$16::text/);
assert.match(providerQueries[1],/app_match_event_source_state/);
assert.match(providerQueries[2],/app_match_event_coverage/);
assert.equal(providerQueries.some(sql=>sql.includes("provider='zizobet-dashboard'")),false,
 'Dashboard fallback is not eligible for time-window totals');

// The legacy event-evidence path is also pinned to Zizobet. A complete
// secondary timeline is not a settlement source.
assert.equal(gradeEventLine({
 market_name:'First Goal',outcome_name:'Home'
 },{
 home_score:1,away_score:0,
 event_evidence:{source:'fotmob',complete:true,events:[
  {id:'secondary-goal',type:'goal',team:'home',minute:20}
 ]}
}),null,'secondary provider timelines cannot grade legacy event contracts');
let evidenceQueries=0;
const evidenceStore=createEventEvidenceStore({runQuery:async()=>{
 evidenceQueries++;throw Error('secondary evidence must be rejected before storage');
}});
assert.equal(await evidenceStore.saveEventEvidence(999,{
 source:'aiscore',events:[{type:'goal',team:'home',minute:20}]
}),false);
assert.equal(evidenceQueries,0,'secondary evidence is not written to settlement evidence storage');

// Offers that the operator does not use are rejected at the global ingest gate.
for(const name of [
 'Asian Handicap','Total Fouls','Team fouls','Player Shots On Target',
 'Anytime Goalscorer','First Goal Scorer','Goalkeeper Saves','Total Tackles','Throw-ins',
 'Scoring Type','{!scorenr} scoring type','Offsides odd/even','First offside',
 '1 minute - total offsides from {from} to {to} (0.5)',
 'Who takes the [corner!] corner','Sending off',
 '1st team ball possession %','Team ball possession'
])assert.equal(isExcludedOfferMarket({market_name:name}),true,name+' must be excluded');
assert.equal(isExcludedOfferMarket({market_name:'Total Goals',line:'0.25'}),true);
assert.equal(isExcludedOfferMarket({market_name:'Total Goals',line:'0.75'}),true);
assert.equal(isExcludedOfferMarket({market_name:'Total Corners',line:'1.75'}),true);
assert.equal(isExcludedOfferMarket({market_name:'Total Goals',line:'0.5'}),false);
await assert.rejects(
 ()=>assertMarketEnabled({market_name:'Total Goals',line:'0.25'},async()=>({rows:[]})),
 error=>error.code==='MARKET_NOT_OFFERED'
);
assert.equal(isExcludedOfferMarket({market_name:'Total Goals'}),false);
assert.equal(isExcludedOfferMarket({market_name:'Total Corners'}),false);
const zizobetCards={market_key:'zz18639@e30',market_name:'Total Cards'};
assert.equal(isExcludedOfferMarket(zizobetCards),false,
 'a native Zizobet Total Cards quote is publishable');
assert.equal(isExcludedOfferMarket({market_key:'zz18640@e30',market_name:'Total Yellow Cards'}),false);
assert.equal(isExcludedOfferMarket({market_key:'zz18641@e30',market_name:'Total Red Cards'}),false);
assert.equal(isExcludedOfferMarket({market_key:'yb18639@e30',market_name:'Total Cards'}),true,
 'secondary-book card quotes cannot enter the sportsbook');
assert.equal(isExcludedOfferMarket({extId:'yb18640@e30',market_name:'Total Cards'}),true,
 'the client market identity also rejects non-Zizobet card offers');
assert.equal(isExcludedOfferMarket({extId:'zz18640@e30',market_name:'Total Cards'}),false,
 'the client market identity retains native Zizobet cards');
assert.equal(isExcludedOfferMarket({market_key:'external-card-market',market_name:'Total Cards'}),true,
 'a card offer without a native Zizobet identity is rejected');
assert.equal(isExcludedOfferMarket({name:'Total Cards',key:'total cards'}),false,
 'the generic card family remains available in the admin catalogue');
assert.deepEqual(marketCategories('Total Cards'),['totals','cards']);
assert.equal(isExcludedOfferMarket({market_key:'zz18642@e30',market_name:'Corners and Total Shots'}),true,
 'a combined corners/shots offer must not bypass the explicit shots exclusion');
assert.equal(isExcludedOfferMarket({market_name:'Full Time Result'}),false);
assert.equal(isExcludedOfferMarket({market_name:'Early Payout'}),true,
 'early payout is excluded at publication and must also be rejected at native placement');
assert.equal(isExcludedOfferMarket({key:'zizobet:live:27073',name:'Special Offer'}),true,
 'the native early-payout ID stays excluded even when its display title is generic');
assert.equal(isExcludedOfferMarket({market_name:'Total Goals',pl:'player-42'}),true,
 'a native player parameter retires the market even if the display title hides the player');
assert.equal(isExcludedOfferMarket({market_name:'Total Goals {pl}'}),true,
 'an unresolved native player placeholder must not leak into public markets');


// All final-score paths require the primary feed identity, not merely an FT label.
const finishedRow={
 match_id:700,home:'A',away:'B',
 raw:{provider:'ZIZOBET'},feed_status:'Finished',
 home_score:2,away_score:1,
 score_at:'2026-11-16T18:00:00.000Z'
};

// Durable restart snapshots must retain the provider identity used by
// isFinished(), otherwise verified Zizobet results disappear after a restart.
assert.equal(snapshotRow(finishedRow).raw.provider,'ZIZOBET');

assert.equal(isFinished(finishedRow),true);
for(const provider of ['FOTMOB','AISCORE','YBETS','SPORTRADAR'])
 assert.equal(isFinished({...finishedRow,raw:{provider}}),false,
  provider+' cannot supply a financial final result');
assert.match(FINISHED_RESULT_INSERT,/source\s*\)\s*values[^;]*'ZIZOBET'/s);

// Half-time settlement also requires a positive Zizobet source identity.
const halftimeRow={
 ...finishedRow,home_score:1,away_score:0,feed_status:'HT',
 feed_status_at:'2026-11-16T18:00:00.000Z',
 clock_at:'2026-11-16T18:00:02.000Z',
 periods_score:[{t1:1,t2:0}]
};
assert.equal(extractConfirmedHalfTimeCandidate(halftimeRow)?.home,1);
for(const provider of ['FOTMOB','AISCORE','YBETS'])
 assert.equal(extractConfirmedHalfTimeCandidate({...halftimeRow,raw:{provider}}),null);

// Secondary statistics can be shown to admins but cannot fill missing
// Zizobet settlement statistics.
let resultQuery=0;
const stored=await getResult(700,{
 execute:async sql=>{
  resultQuery++;
  if(sql.includes('app_match_result'))return {rows:[{
   source:'ZIZOBET',home_score:1,away_score:0,
   statistics:{shots:{home:2,away:3}}
  }]};
  if(sql.includes('app_stat_review'))return {rows:[{payload:{
   complete:true,consensus:{shots:{home:99,away:99}},conflicts:{}
  }}]};
  return {rows:[]};
 },
 readEvidence:async()=>null
});
assert.deepEqual(stored.statistics,{shots:{home:2,away:3}});
assert.equal(stored.statistics_review.consensus.shots.home,99);
assert.equal(await getResult(701,{
 execute:async()=>({rows:[{source:'RECOVERY',home_score:4,away_score:0}]})
}),null,'secondary recovered score cannot enter settlement');

// Player markets are blocked even if the display title was normalized and
// the original native title/parameter still identifies the player quote.
assert.equal(isPlayerOfferMarket({market_name:'Total Goals',native_parameters:{pl:'player-7'}}),true);
assert.equal(isPlayerOfferMarket({market_name:'Total Goals',accepted_contract:{
 nativeParameters:{pl:'player-7'}
}}),true);
assert.equal(isPlayerOfferMarket({market_name:'Total Goals',native_market_name:'Anytime Goalscorer'}),true);
for(const market of [
 'Player Shots On Target','Anytime Goalscorer','First Goal Scorer',
 'Goalkeeper Saves','Total Fouls','Total Tackles','Throw-ins',
 'Asian Handicap'
])assert.equal(isRetiredPlayerOfferMarket({market_name:market}),true,market);
for(const market of ['Home team to score','Away team to win','Manchester United to win',
 'Total Goals','Full Time Result','Total Corners','Total Cards'])
 assert.equal(isRetiredPlayerOfferMarket({market_name:market}),false,market+' must not be misclassified');

// Confirmed legacy Zizobet hold: the leading star is display-only and must
// not prevent a final away-team corner total from using verified FT counters.
const starredCornerLine={
 market_name:'* Total Corners awayteam',outcome_name:'Under',outcome_key:'Under',
 market_key:'zz658@e30',line:'3.5',period:0,
 accepted_contract:{
  sourceProviderId:'ZIZOBET',settlementHold:'NATIVE_FINAL_RULE_UNMAPPED',
  providerMarketName:'* Total Corners awayteam',providerOutcomeName:'Under',
  providerMarketKey:'zz658@e30',providerOutcomeKey:'Under',line:'3.5',providerPeriod:0
 }
};
assert.equal(gradeLine(starredCornerLine,{
 source:'ZIZOBET',home_score:3,away_score:3,corners_home:7,corners_away:4
}),'LOST','Awayteam Under 3.5 must lose when Zizobet final away corners equal 4');
assert.equal(starredCornerLine.market_name,'* Total Corners awayteam',
 'Parsing must not rewrite the ticket title');
assert.equal(starredCornerLine.accepted_contract.providerMarketName,'* Total Corners awayteam',
 'Parsing must preserve the immutable accepted provider title');


// The admin market catalog must not reintroduce markets removed from the board.
setCatalogRows([
 {key:'player-market',name:'Anytime Goalscorer',enabled:true},
 {key:'scoring-type-market',name:'{!scorenr} scoring type',enabled:true},
 {key:'offside-market',name:'Offsides odd/even',enabled:true},
 {key:'corner-taker-market',name:'Who takes the [corner!] corner',enabled:true},
 {key:'sending-off-market',name:'Sending off',enabled:true},
 {key:'possession-market',name:'1st team ball possession %',enabled:true},
 {key:'fouls-market',name:'Total Fouls',enabled:true},
 {key:'quarter-total-market',name:'Total Goals (0.75)',enabled:true},
 {key:'cards-market',name:'Total Cards',enabled:true},
 {key:'handicap-market',name:'Asian Handicap',enabled:true},
 {key:'early-payout-market',name:'Early Payout',enabled:true},
 {key:'goals-market',name:'Total Goals',enabled:true}
]);
assert.deepEqual(catalogRows().map(row=>row.key),['cards-market','goals-market']);
assert.equal(marketIsEnabled({market_name:'Early Payout'}),false,
 'excluded promotions cannot pass a catalog-only market check');
assert.equal(marketIsEnabled({market_name:'Asian Handicap'}),false,
 'excluded handicap offers cannot pass a catalog-only market check');
assert.equal(MARKET_CATEGORY_IDS.includes('cards'),true,'Cards must be globally manageable from the admin catalogue');
for(const category of ['players','fouls'])
 assert.equal(MARKET_CATEGORY_IDS.includes(category),false,category+' category must not be offered');
setCategoryPolicies([{category:'cards',enabled:false}]);
assert.equal(marketIsEnabled(zizobetCards),false,'the global Cards category switch blocks new card wagers');
setCategoryPolicies([{category:'cards',enabled:true}]);
assert.equal(marketIsEnabled(zizobetCards),true,'the global Cards category switch re-enables native Zizobet card offers');

// DB odds mode must retain the same native identity as memory mode. Otherwise
// placement silently stops recognizing a verified Zizobet quote.
const shaped=toDbOddsShape([{
 matchId:123,marketKey:'zz18639@eyJwMyI6IjE6MCJ9',marketName:'Correct score rest of match',
 line:'',outcomeKey:'z9',outcomeName:'1:0',price:2.5,suspended:false,
 providerId:'ZIZOBET',nativeMarketId:'18639',nativeOutcomeId:'9',
 nativeMarketName:'Correct score [{score}]',nativeOutcomeName:'1:0',
 nativeParameters:{p3:'1:0'},nativeQuote:{mid:18639,p3:'1:0',v:2.5}
}])[0];
assert.equal(shaped.provider_id,'ZIZOBET');
assert.equal(shaped.native_market_id,'18639');
assert.equal(shaped.native_outcome_id,'9');
assert.equal(shaped.native_market_name,'Correct score [{score}]');
assert.deepEqual(shaped.native_parameters,{p3:'1:0'});
assert.deepEqual(shaped.native_quote,{mid:18639,p3:'1:0',v:2.5});
for(const column of ['provider_id','native_market_id','native_outcome_id',
 'native_market_name','native_outcome_name','native_parameters','native_quote'])
 assert.match(SCHEMA_SQL,new RegExp('add column if not exists '+column));
const oldDbPlayerRow=buildMarkets([{
 match_id:123,market_key:'zz500@e30',market_name:'Total Goals',
 native_market_name:'Anytime Goalscorer',native_parameters:{pl:'player-42'},
 line:'',outcome_key:'yes',outcome_name:'Yes',price:2,suspended:false
}]);
assert.equal(oldDbPlayerRow.length,0,'legacy DB player quotes are hidden by native metadata');
const nativeCardRows=buildMarkets([{
 match_id:123,market_key:'zz18639@e30',market_name:'Total Cards',
 line:'2.5',outcome_key:'over',outcome_name:'Over',price:1.9,suspended:false
}]);
assert.equal(nativeCardRows.length,1,'native Zizobet card markets must reach the match detail catalogue');
assert.equal(nativeCardRows[0].column,'cards','the Zizobet card quote must be categorized as Cards');
const foreignCardRows=buildMarkets([{
 match_id:123,market_key:'yb18639@e30',market_name:'Total Cards',
 line:'2.5',outcome_key:'over',outcome_name:'Over',price:1.9,suspended:false
}]);
assert.equal(foreignCardRows.length,0,'non-Zizobet card odds must never be displayed');

console.log('PASS Zizobet-only settlement, 50+ halftime protection, and excluded-market policy');
