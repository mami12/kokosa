/**
 * Choose independent final team counters for a historical timed-event list.
 *
 * Prefer the provider's own explicit pair. Only when that pair is absent may
 * the archived Zizobet final pair validate the secondary provider's complete
 * chronology. The event list is never used to manufacture its own counters.
 */
const validCount=value=>value!=null&&value!==''&&
 Number.isSafeInteger(Number(value))&&Number(value)>=0&&Number(value)<=999;
const pair=(home,away)=>validCount(home)&&validCount(away)
 ?{home:Number(home),away:Number(away)}:null;
export function historicalTimedEventCounters({
 providerHome,providerAway,primaryHome,primaryAway
}={}){
 const provider=pair(providerHome,providerAway);
 if(provider)return {...provider,source:'PROVIDER'};
 const primary=pair(primaryHome,primaryAway);
 if(primary)return {...primary,source:'ZIZOBET_FINAL'};
 return null;
}
export const historicalCardCounters=historicalTimedEventCounters;
export const historicalCornerCounters=historicalTimedEventCounters;
