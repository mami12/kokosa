/**
 * Select independent final per-team counters for a historical event timeline.
 *
 * Prefer the secondary provider's explicit pair. If it omits that statistic,
 * the archived Zizobet final pair may validate the secondary timeline instead.
 * The event list is NEVER used to manufacture the counters; the persistence
 * boundary still requires every event to reconcile exactly to the pair.
 */
const validCount=value=>value!=null&&value!==''&&
 Number.isSafeInteger(Number(value))&&Number(value)>=0&&Number(value)<=999;
const pair=(home,away)=>validCount(home)&&validCount(away)
 ?{home:Number(home),away:Number(away)}:null;

export function historicalEventCounters({
 providerHome,providerAway,primaryHome,primaryAway
}={}){
 const provider=pair(providerHome,providerAway);
 if(provider)return {...provider,source:'PROVIDER'};
 const primary=pair(primaryHome,primaryAway);
 if(primary)return {...primary,source:'ZIZOBET_FINAL'};
 return null;
}
