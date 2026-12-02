const countOf=value=>{
  const count=Number(value);
  return value!==null&&value!==undefined&&value!==''&&Number.isSafeInteger(count)&&count>=0?count:null;
};

const kindOf=event=>{
  const type=String(event?.type??'').toLowerCase();
  if(type==='goal')return 'goal';
  if(type==='corner')return 'corner';
  if(['card','yellow_card','red_card'].includes(type))return 'card';
  return null;
};

const slotOf=event=>{
  const minute=Number(event?.minute);
  if(!Number.isFinite(minute)||minute<0||!['home','away'].includes(event?.team))return null;
  const label=String(event?.minuteLabel??'').replace(/[’'′]/g,'').trim();
  const match=label.match(/^(\d{1,3})(?:\s*\+\s*(\d{1,2}))?$/);
  let base=minute;
  let added=countOf(event?.addedMinute??event?.added_minute)??0;
  if(match){
    base=Number(match[1]);
    // A plain numeric label is already the absolute elapsed minute (47/92).
    // Only an explicit 45+2/90+2 label carries a separate base+offset pair.
    added=match[2]===undefined?0:Number(match[2]);
  }
  if(!Number.isSafeInteger(base)||base<0||base>130||!Number.isSafeInteger(added)||added<0||added>30)return null;
  return {key:[base,added].join('+'),base,added};
};

const addSlot=(map,key)=>{
  map.set(key,(map.get(key)??0)+1);
};

const countsByTeam=(events,kind)=>{
  const result={home:0,away:0};
  for(const event of events){
    if(kindOf(event)!==kind||!['home','away'].includes(event?.team))continue;
    result[event.team]++;
  }
  return result;
};

const validPair=pair=>!!pair&&countOf(pair.home)!==null&&countOf(pair.away)!==null;

/**
 * Admit secondary match events only when they add a distinct incident and,
 * every secondary source, the merged chronology exactly matches primary live counters.
 * This is display reconciliation, not financial settlement evidence.
 */
export function verifiedSupplementalIncidents(primary=[],supplemental=[],expected={}){
  const sourceRows=Array.isArray(supplemental)?supplemental:[];
  const base=Array.isArray(primary)?primary:[];
  const accepted=[];
  const seenIds=new Set(base.map(event=>event?.id).filter(id=>id!=null).map(String));
  const groups=new Map();

  for(const event of sourceRows){
    const kind=kindOf(event);
    const slot=slotOf(event);
    if(!kind||!slot||!event?.source)continue;
    const source=String(event.source).toLowerCase();
    const groupKey=source+'|'+kind;
    if(!groups.has(groupKey))groups.set(groupKey,{source,kind,events:[]});
    groups.get(groupKey).events.push(event);
  }

  for(const group of groups.values()){
    const current=[...base,...accepted];
    const currentSlots=new Map();
    for(const event of current){
      if(kindOf(event)!==group.kind)continue;
      const slot=slotOf(event);
      if(slot)addSlot(currentSlots,[group.kind,event.team,slot.key].join('|'));
    }
    const consumed=new Map(),localIds=new Set(),candidates=[];
    for(const event of group.events){
      const id=event?.id==null?null:String(event.id);
      if(id&&(seenIds.has(id)||localIds.has(id)))continue;
      if(id)localIds.add(id);
      const slot=slotOf(event);
      if(!slot)continue;
      const key=[group.kind,event.team,slot.key].join('|');
      const used=consumed.get(key)??0;
      const existing=currentSlots.get(key)??0;
      if(used<existing){
        consumed.set(key,used+1);
        continue;
      }
      consumed.set(key,used+1);
      candidates.push(event);
    }
    if(!candidates.length)continue;

    // Every backup timeline is potentially partial or noisy. Admit it only
    // when the merged chronology exactly reconciles with primary Zizobet
    // per-team counters; never privilege one retired provider by name.
    const pair=expected[group.kind];
    if(!validPair(pair))continue;
    const combined=[...current,...candidates];
    const actual=countsByTeam(combined,group.kind);
    if(actual.home!==countOf(pair.home)||actual.away!==countOf(pair.away))continue;

    for(const event of candidates){
      accepted.push(event);
      if(event?.id!=null)seenIds.add(String(event.id));
    }
  }

  return accepted;
}
