/**
 * Reconcile Zizobet's paired counters against its canonical incident list.
 * A final-result field is not authoritative when it disagrees with the
 * complete Match statistics and events chronology.
 */
const clean=value=>String(value??'').trim().toLowerCase();
export function isActiveZizobetEvent(event={}){
 const falseFlags=[
  event.disabled,event.cancelled,event.canceled,event.isCancelled,event.isCanceled,
  event.isDisallowed,event.disallowed,event.isOverturned,event.overturned,
  event.isDeleted,event.deleted,event.removed,event.isVoid,event.voided,
  event.isActive===false,event.active===false,event.isValid===false,event.valid===false
 ];
 if(falseFlags.some(value=>value===true||value===1||/^(?:1|true|yes)$/i.test(String(value??''))))return false;
 if([event.isActive,event.active,event.isValid,event.valid,event.isConfirmed,event.confirmed]
  .some(value=>value===false||value===0||/^(?:0|false|no)$/i.test(String(value??''))))return false;
 const status=[event.status,event.eventStatus,event.EventStatus,event.state,event.result]
  .map(clean).filter(Boolean).join(' ');
 return !/(?:cancelled|canceled|voided|disallowed|overturned|ruled\s*out|deleted|removed|not\s*confirmed|pending|awarded|not[_ -]?taken|unexecuted|not[_ -]?executed)/i.test(status);
}
export function isZizobetCornerNotTaken(event={}){
 const type=clean(event.type).replace(/[\s-]+/g,'_');
 if(type!=='corner_kick'&&type!=='corner')return false;
 const notTaken=value=>value===false||value===0||/^(?:false|0|no)$/i.test(String(value??''));
 return notTaken(event.isTaken)||notTaken(event.taken)||
  /^(?:awarded|not[_ -]?taken|unexecuted|not[_ -]?executed)$/i.test(String(event.status??'').trim());
}
const sideOf=value=>{
 const side=clean(value);
 if(['1','home','h'].includes(side))return 'home';
 if(['2','away','a'].includes(side))return 'away';
 return null;
};
const eventKind=event=>{
 const type=clean(event?.type).replace(/[\s-]+/g,'_');
 if(type==='score_change'||type==='goal')return 'goal';
 if(type==='corner_kick'||type==='corner')return 'corner';
 if(/yellow|red|booking|card/.test(type)||
    [event?.cardColor,event?.card_color,event?.card,event?.cardType,event?.card_type,event?.color]
      .some(value=>value!=null&&String(value).trim()!==''))return 'card';
 if(/foul/.test(type))return 'foul';
 return null;
};
/** Returns null if any relevant incident has an unknown team or invalid row. */
export function zizobetTimelinePair(rows,kind){
 if(!Array.isArray(rows))return null;
 const counts={home:0,away:0};
 for(const event of rows){
  if(!isActiveZizobetEvent(event))continue;
  if(eventKind(event)!==kind)continue;
  if(kind==='corner'&&isZizobetCornerNotTaken(event))continue;
  const side=sideOf(event.team);
  if(!side)return null;
  counts[side]++;
 }
 return counts;
}
export function isCompletePair(pair){
 return !!pair&&['home','away'].every(side=>
  Number.isSafeInteger(Number(pair[side]))&&pair[side]!=null&&Number(pair[side])>=0);
}
export function pairMatchesTimeline(pair,timelinePair){
 return isCompletePair(pair)&&isCompletePair(timelinePair)&&
  Number(pair.home)===Number(timelinePair.home)&&
  Number(pair.away)===Number(timelinePair.away);
}
/**
 * Prefer whichever native pair is actually proven by the event chronology.
 * If neither agrees, retain a display fallback but leave the caller's
 * coverage check to reject it; never manufacture a reconciled result.
 */
export function reconcileZizobetPair(primary,fallback,timelinePair){
 if(pairMatchesTimeline(primary,timelinePair))return primary;
 if(pairMatchesTimeline(fallback,timelinePair))return fallback;
 return isCompletePair(primary)?primary:isCompletePair(fallback)?fallback:null;
}
