import {query} from '../db.mjs';

const phaseBucket=value=>{
 const phase=String(value??'').toLowerCase().replace(/[^a-z0-9]/g,'');
 if(/^(?:1|1h|h1|1sthalf|firsthalf|half1|period1)$/.test(phase))return 'first';
 if(/^(?:2|2h|h2|2ndhalf|secondhalf|half2|period2)$/.test(phase))return 'second';
 if(/extra|shootout|penalt/.test(phase))return 'extra';
 return null;
};
const number=value=>value!=null&&value!==''&&Number.isFinite(Number(value))?Number(value):null;
const absoluteTime=event=>{
 const seconds=number(event.seconds);
 if(seconds!==null&&seconds>=0)return seconds;
 const minute=number(event.minute);
 return minute===null||minute<0?null:minute*60;
};
const comparableEvent=(event,source)=>{
 const minute=number(event.minute),seconds=number(event.seconds);
 const injury=source==='winbeast-feedconstruct'?number(event.injury)??0:0;
 const absoluteMinute=minute===null?null:minute+injury;
 const time=absoluteTime(source==='winbeast-feedconstruct'
  ?{minute:absoluteMinute,seconds:absoluteMinute===null?null:absoluteMinute*60+(seconds??0)}
  :event);
 const explicitPhase=phaseBucket(event.phase);
 const inferredPhase=explicitPhase??(absoluteMinute!==null&&absoluteMinute<45?'first':
  absoluteMinute!==null&&absoluteMinute>45&&absoluteMinute<=90?'second':null);
 return {
  team:event.team??null,
  time,
  phase:inferredPhase,
  cardColor:event.cardColor??event.card_color??null
 };
};
const sortEvents=events=>events.map(event=>comparableEvent(event,event.source??''))
 .sort((a,b)=>(a.time??Number.MAX_SAFE_INTEGER)-(b.time??Number.MAX_SAFE_INTEGER)||
  String(a.team).localeCompare(String(b.team)));
function compareKind(kind,winbeastEvents,zizobetEvents){
 const a=sortEvents(winbeastEvents),b=sortEvents(zizobetEvents);
 if(a.length!==b.length)return {status:'MISMATCH',reason:'EVENT_COUNT_MISMATCH',winbeast:a.length,zizobet:b.length};
 for(let i=0;i<a.length;i++){
  const left=a[i],right=b[i];
  if(!['home','away'].includes(left.team)||left.team!==right.team)
   return {status:'MISMATCH',reason:'EVENT_TEAM_MISMATCH',index:i};
  if(left.time===null||right.time===null)
   return {status:'INCOMPLETE',reason:'EVENT_CLOCK_MISSING',index:i};
  if(Math.abs(left.time-right.time)>60)
   return {status:'MISMATCH',reason:'EVENT_TIME_MISMATCH',index:i,
    winbeastSeconds:left.time,zizobetSeconds:right.time};
  if(left.phase&&right.phase&&left.phase!==right.phase)
   return {status:'MISMATCH',reason:'EVENT_PERIOD_MISMATCH',index:i,
    winbeastPhase:left.phase,zizobetPhase:right.phase};
  if(kind==='card'&&left.cardColor&&right.cardColor&&left.cardColor!==right.cardColor)
   return {status:'MISMATCH',reason:'CARD_COLOR_MISMATCH',index:i};
 }
 return {status:'MATCH',events:a.length};
}

/**
 * Final reconciliation. Winbeast verifies score/state; FeedConstruct supplies
 * the event chronology. Zizobet's own confirmed Timeline must independently
 * match goals and corners before final-result/event facts may settle. Cards
 * are reconciled separately; yellow-red dismissals remain manual-review only.
 */
export async function reconcileFinalWinbeastFeedConstructWithZizobet(matchId,evidence,{execute=query}={}){
 const id=Number(matchId);
 if(!Number.isSafeInteger(id)||id<=0||evidence?.source!=='winbeast-feedconstruct'||
    evidence?.matchStatus!=='FINISHED'||evidence?.settlementEligible!==true||
    evidence?.mappingVerified!==true||evidence?.scoreVerified!==true||
    evidence?.timelineComplete!==true||!Array.isArray(evidence.events))
  return {status:'INCOMPLETE',reason:'WINBEAST_FEEDCONSTRUCT_EVIDENCE_NOT_FINAL'};
 const rows=(await execute(`select c.kind,c.complete,c.confirmed_at,c.count_home,c.count_away,
    c.card_colors_verified,f.provider_event_id,f.kind as event_kind,f.team,f.minute,f.seconds,
    f.phase,f.card_color
   from app_match_event_coverage c
   left join app_match_event_fact f on f.match_id=c.match_id and f.provider=c.provider
    and f.kind=c.kind and f.active=true
   where c.match_id=$1 and c.provider='zizobet' and c.kind=any($2::text[])
   order by c.kind,f.minute,f.seconds nulls last,f.provider_event_id`,
  [id,['goal','corner','card']])).rows;
 const grouped=new Map();
 for(const row of rows){
  if(!grouped.has(row.kind))grouped.set(row.kind,{coverage:row,events:[]});
  if(row.provider_event_id!=null)grouped.get(row.kind).events.push({
   id:String(row.provider_event_id),team:row.team,minute:row.minute,
   seconds:row.seconds,phase:row.phase,cardColor:row.card_color
  });
 }
 const result={source:'WINBEAST_FEEDCONSTRUCT+ZIZOBET',checkedAt:new Date().toISOString(),kinds:{}};
 for(const kind of ['goal','corner']){
  const saved=grouped.get(kind);
  if(!saved||saved.coverage.complete!==true||saved.coverage.confirmed_at==null)
   return {status:'INCOMPLETE',reason:'ZIZOBET_TIMELINE_NOT_CONFIRMED',kind,
    kinds:result.kinds};
  const winEvents=evidence.events.filter(event=>event.type===kind).map(event=>({
   ...event,source:'winbeast-feedconstruct'
  }));
  const compared=compareKind(kind,winEvents,saved.events.map(event=>({...event,source:'zizobet'})));
  result.kinds[kind]={...compared,zizobetConfirmedAt:saved.coverage.confirmed_at};
  if(compared.status!=='MATCH')
   return {status:compared.status,reason:compared.reason,kind,kinds:result.kinds};
  const expected=kind==='goal'?evidence.score:
   evidence.counts?.corner;
  if(!expected||Number(saved.coverage.count_home)!==Number(expected.home)||
     Number(saved.coverage.count_away)!==Number(expected.away))
   return {status:'MISMATCH',reason:'ZIZOBET_TIMELINE_COUNTER_MISMATCH',kind,kinds:result.kinds};
 }
 if(evidence.hasYellowRed===true){
  result.kinds.card={status:'MANUAL_REVIEW',reason:'YELLOW_RED_CARD_MANUAL_REVIEW'};
 }else{
  const saved=grouped.get('card');
  if(!saved||saved.coverage.complete!==true||saved.coverage.confirmed_at==null){
   result.kinds.card={status:'INCOMPLETE',reason:'ZIZOBET_CARD_TIMELINE_NOT_CONFIRMED'};
  }else if(evidence.cardColorsVerified!==true||saved.coverage.card_colors_verified!==true){
   result.kinds.card={status:'INCOMPLETE',reason:'CARD_COLOR_SPLIT_NOT_VERIFIED'};
  }else{
   const winEvents=evidence.events.filter(event=>event.type==='card').map(event=>({
    ...event,source:'winbeast-feedconstruct'
   }));
   const compared=compareKind('card',winEvents,saved.events.map(event=>({...event,source:'zizobet'})));
   const counts=evidence.counts?.card;
   const countsMatch=!!counts&&Number(saved.coverage.count_home)===Number(counts.home)&&
    Number(saved.coverage.count_away)===Number(counts.away);
   const colorsMatch=countsMatch&&['home','away'].every(side=>
    winEvents.filter(event=>event.team===side&&event.cardColor==='yellow').length===
     saved.events.filter(event=>event.team===side&&event.cardColor==='yellow').length&&
    winEvents.filter(event=>event.team===side&&event.cardColor==='red').length===
     saved.events.filter(event=>event.team===side&&event.cardColor==='red').length);
   result.kinds.card={
    ...compared,
    status:compared.status==='MATCH'&&countsMatch&&colorsMatch?'MATCH':
     compared.status==='MATCH'?'MISMATCH':compared.status,
    reason:compared.status==='MATCH'&&!countsMatch?'ZIZOBET_CARD_COUNTER_MISMATCH':
     compared.status==='MATCH'&&countsMatch&&!colorsMatch?'CARD_COLOR_SPLIT_MISMATCH':compared.reason,
    cardColorsVerified:true,
    zizobetConfirmedAt:saved.coverage.confirmed_at
   };
  }
 }
 return {status:'MATCH',kinds:result.kinds,checkedAt:result.checkedAt,source:result.source};
}
