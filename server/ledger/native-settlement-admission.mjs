/**
 * Fail-closed gate for Zizobet-native offers.
 *
 * A provider quote being real does not prove that Kokosa can grade it. Native
 * offers are accepted only when a frozen event contract or a known final-result
 * rule exists. This prevents new tickets from being charged and then parked in
 * PENDING solely because no settlement rule was known at acceptance time.
 */
export function nativeSettlementBlockReason({
 nativeQuoteVerified=false,settlementHold=null,liveContract=null,hasFinalRule=false
}={}){
 if(!nativeQuoteVerified)return null;
 if(settlementHold)return String(settlementHold);
 if(!liveContract&&!hasFinalRule)return 'NATIVE_FINAL_RULE_UNMAPPED';
 return null;
}
