/**
 * Choose independent final team booking counts for a historical card timeline.
 *
 * FotMob's event chronology may be complete even when its separate yellow/red
 * statistics rows are absent. In that case the already archived Zizobet FT
 * card pair can validate the secondary event list. The persistence boundary
 * still reconciles every FotMob event to that pair and rejects any mismatch.
 * Never manufacture counts from the event list being validated.
 */
const validCount=value=>value!=null&&value!==''&&
 Number.isSafeInteger(Number(value))&&Number(value)>=0&&Number(value)<=999;

const pair=(home,away)=>validCount(home)&&validCount(away)
 ?{home:Number(home),away:Number(away)}:null;

export function historicalCardCounters({
 providerHome,providerAway,primaryHome,primaryAway
}={}){
 const provider=pair(providerHome,providerAway);
 if(provider)return {...provider,source:'PROVIDER'};
 const primary=pair(primaryHome,primaryAway);
 if(primary)return {...primary,source:'ZIZOBET_FINAL'};
 return null;
}
