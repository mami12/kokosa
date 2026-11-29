/**
 * Reconcile FotMob's two corner chronology endpoints:
 * matchDetails (matchFacts.events) and the separate LTC commentary feed.
 *
 * They are two endpoints from the SAME provider, so a union is allowed only
 * after cross-endpoint duplicate removal. Settlement still requires the full
 * merged list to match independent per-team counters exactly.
 */
const minuteOf=event=>Number(event?.minute);
const addedOf=event=>Number(event?.injury??event?.addedMinute??0);
const absoluteMinute=event=>minuteOf(event)+addedOf(event);
const validSide=event=>event?.team==='home'||event?.team==='away';
const validCount=value=>value!=null&&value!==''&&
 Number.isSafeInteger(Number(value))&&Number(value)>=0;
const timeKey=event=>JSON.stringify([
 event.team,minuteOf(event),addedOf(event)
]);
const idKey=event=>event?.id==null?null:String(event.id);
const sameTimeline=(left,right)=>{
 if(left.length!==right.length)return false;
 const a=left.map(timeKey).sort(),b=right.map(timeKey).sort();
 return a.every((value,index)=>value===b[index]);
};
export function fotMobCornerTimelineMatches(events,expected={}){
 if(!Array.isArray(events)||!validCount(expected.home)||!validCount(expected.away))return false;
 const home=Number(expected.home),away=Number(expected.away);
 return events.length===home+away&&events.every(event=>validSide(event)&&
  Number.isSafeInteger(absoluteMinute(event))&&absoluteMinute(event)>=0&&absoluteMinute(event)<=130)&&
  events.filter(event=>event.team==='home').length===home&&
  events.filter(event=>event.team==='away').length===away;
}
const mergeUnique=(first,second)=>{
 const valid=events=>(Array.isArray(events)?events:[]).filter(event=>
  event&&validSide(event)&&Number.isSafeInteger(absoluteMinute(event))&&
  absoluteMinute(event)>=0&&absoluteMinute(event)<=130);
 const primary=valid(first),secondary=valid(second);
 const output=[],ids=new Set(),primaryMultiplicity=new Map(),secondaryMultiplicity=new Map();
 // Preserve multiple legitimate corners in the same minute inside either
 // endpoint. Only remove cross-endpoint duplicates, using the maximum
 // multiplicity of each team/minute slot rather than a Set.
 for(const event of primary){
  const id=idKey(event),time=timeKey(event);
  if(id&&ids.has(id))continue;
  if(id)ids.add(id);
  primaryMultiplicity.set(time,(primaryMultiplicity.get(time)??0)+1);
  output.push({...event,injury:addedOf(event)});
 }
 for(const event of secondary){
  const id=idKey(event),time=timeKey(event);
  if(id&&ids.has(id))continue;
  const occurrence=(secondaryMultiplicity.get(time)??0)+1;
  secondaryMultiplicity.set(time,occurrence);
  if(occurrence<=(primaryMultiplicity.get(time)??0)){
   if(id)ids.add(id);
   continue;
  }
  if(id)ids.add(id);
  output.push({...event,injury:addedOf(event)});
 }
 return output.sort((a,b)=>absoluteMinute(a)-absoluteMinute(b)||
  Number(a.seconds??0)-Number(b.seconds??0)||String(a.id??'').localeCompare(String(b.id??'')));
};
export function mergeFotMobCornerTimelines(livetickerEvents=[],detailEvents=[],expected=null){
 const ltc=Array.isArray(livetickerEvents)?livetickerEvents:[];
 const details=Array.isArray(detailEvents)?detailEvents:[];
 const ltcComplete=fotMobCornerTimelineMatches(ltc,expected);
 const detailsComplete=fotMobCornerTimelineMatches(details,expected);
 if(ltcComplete&&detailsComplete){
  // Both endpoints claim completeness. If their chronology differs, hold it.
  return sameTimeline(ltc,details)?mergeUnique(ltc,[]):[];
 }
 if(ltcComplete)return mergeUnique(ltc,[]);
 if(detailsComplete)return mergeUnique(details,[]);
 // Neither endpoint is complete alone: use only their distinct combined rows.
 // persistHistoricalTimedEvents performs the final exact count reconciliation.
 return mergeUnique(ltc,details);
}
