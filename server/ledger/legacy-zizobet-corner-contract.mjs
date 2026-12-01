import {nativeZizobetContractRow} from './native-zizobet-contract.mjs';
import {liveContract} from './live-contract-rules.mjs';
import {SUPPORTED_FACT_KINDS} from './match-event-facts.mjs';
import {intervalBounds} from './live-interval-acceptance.mjs';

/**
 * Rebuild an old event contract only from its immutable accepted Zizobet quote.
 * The provider title, outcome, line, period and purchase-time counters are
 * re-read together. No translated/AAMS title or later scoreboard may replace
 * the accepted quote. The grader still requires the matching confirmed event
 * chronology before any financial decision.
 */
export function recoverLegacyZizobetEventContract(line){
 let accepted=line?.accepted_contract;
 if(typeof accepted==='string'){
  try{accepted=JSON.parse(accepted);}catch{return null;}
 }
 if(!accepted||typeof accepted!=='object')return null;
 const hold=String(accepted.settlementHold??'');
 const recoverable=new Set([
  '','NATIVE_PARAMETERS_UNMAPPED','NATIVE_FINAL_RULE_UNMAPPED',
  'NATIVE_PERIOD_GOAL_UNMAPPED','NATIVE_STATISTIC_UNMAPPED','NATIVE_HTFT_UNMAPPED',
  'NATIVE_INTERVAL_BASELINE_UNVERIFIED','NATIVE_CONTRACT_REVIEW'
 ]);
 if(!recoverable.has(hold)||String(accepted.sourceProviderId??'').toUpperCase()!=='ZIZOBET')return null;

 // The ticket display row must still be the exact accepted quote. A similar
 // market/outcome or a changed line is not authority to reconstruct a payout.
 const identity=[
  // market_name is a display translation and can legitimately differ from
  // the immutable provider title. Native market ID + encoded market_key
  // identify the provider contract; the outcome key, line and period finish
  // the identity check.
  ['market_key','providerMarketKey'],['outcome_key','providerOutcomeKey'],
  ['outcome_name','providerOutcomeName'],['line','line']
 ];
 for(const [field,savedField] of identity){
  if(line?.[field]!=null&&accepted?.[savedField]!=null&&
     String(line[field])!==String(accepted[savedField]))return null;
 }
 const nativeKey=String(accepted.providerMarketKey??line.market_key??'').match(/^zz(\\d+)@/);
 if(!nativeKey||(accepted.nativeMarketId!=null&&
    String(Number(accepted.nativeMarketId))!==nativeKey[1]))return null;
 if(line?.period!=null&&accepted.providerPeriod!=null&&
    Number(line.period)!==Number(accepted.providerPeriod))return null;

 const nativeName=String(accepted.nativeMarketName??accepted.providerMarketName??'')
  .trim().replace(/^\*\s*/,'');
 if(!nativeName||/\baams(?:[-\s]?logic)?\b/i.test(nativeName))return null;
 const row={
  provider_id:'ZIZOBET',
  market_key:accepted.providerMarketKey??line.market_key,
  market_name:accepted.providerMarketName??line.market_name,
  outcome_key:accepted.providerOutcomeKey??line.outcome_key,
  outcome_name:accepted.nativeOutcomeName??accepted.providerOutcomeName??line.outcome_name,
  line:accepted.line??line.line??'',
  period:accepted.providerPeriod??line.period??0,
  native_market_id:accepted.nativeMarketId??null,
  native_outcome_id:accepted.nativeOutcomeId??null,
  native_market_name:nativeName,
  native_outcome_name:accepted.nativeOutcomeName??null,
  native_parameters:accepted.nativeParameters??null
 };
 let normalized;
 try{
  normalized=nativeZizobetContractRow(row,{competitors:{
   home:accepted.homeTeamName??line.home_team,
   away:accepted.awayTeamName??line.away_team
  }});
 }catch{return null;}

 const snapshot=accepted.acceptedLiveSnapshot??{};
 const counts=snapshot.counters??{};
 const rawClock=snapshot.clockMilliseconds;
 const clock=rawClock==null||!Number.isFinite(Number(rawClock))?null:Number(rawClock)/60000;
 const teams={home:accepted.homeTeamName??line.home_team,
  away:accepted.awayTeamName??line.away_team};
 const quoted={
  ...line,...normalized,
  market_name:normalized?.market_name??nativeName,
  outcome_key:row.outcome_key,
  outcome_name:row.outcome_name,
  line:row.line,
  period:row.period
 };
 let contract;
 try{contract=liveContract(quoted,{counts,clock,teams});}catch{return null;}
 if(!contract||!SUPPORTED_FACT_KINDS.has(contract.kind)||
    !['goal','corner','card','foul'].includes(contract.event)||
    String(contract.kind).startsWith('player-'))return null;

 // A reconstructed live interval must preserve the purchase-time event
 // baseline. Without it, a delayed Timeline could count a card/corner that
 // happened before the player placed the bet. The exact accepted clock is
 // also required to rebuild rolling "next N minutes" windows.
 const bounds=intervalBounds(contract);
 if(bounds&&snapshot.isLive!==false){
  if(clock===null)return null;
  const pair=counts[contract.event];
  const home=pair?.home==null?null:Number(pair.home);
  const away=pair?.away==null?null:Number(pair.away);
  const validPair=Number.isSafeInteger(home)&&home>=0&&
   Number.isSafeInteger(away)&&away>=0;
  if(validPair){
   contract={...contract,entryBaseline:{home,away},
    entryClockMinute:clock,
    entryObservedAt:snapshot.capturedAt??snapshot.clockObservedAt??null};
  }else if(clock>=bounds.from&&clock<bounds.toExclusive){
   // The interval was already open when accepted. No baseline means no safe
   // way to distinguish pre-bet incidents from post-bet incidents.
   return null;
  }
 }
 // A first-half race is measured from the beginning of the half, not from the
 // purchase instant. 2H races need a separately verified HT baseline and are
 // deliberately not reconstructed from cumulative FT counters.
 if(snapshot.isLive!==false&&contract.kind==='half-race'){
  if(contract.half===1)contract={...contract,baseline:{home:0,away:0}};
  else if(!contract.baseline)return null;
 }
 return contract;
}

export function recoverLegacyZizobetCornerContract(line){
 const contract=recoverLegacyZizobetEventContract(line);
 return contract?.event==='corner'?contract:null;
}
