import {teamsMatch} from './adapters.mjs';
/** Provider-specific event projection. Never infer a corner/card minute from
 * a final team total or an unrelated soccer scoreboard.
 *
 * The returned raw incident timelines are candidates only: historical-timed-
 * events.mjs reconciles their ENTIRE list against the same provider's FT counts.
 */
const teamOf=(raw,home,away)=>{
 const actual=raw?.team?.id??raw?.teamId??raw?.team_id;
 if(actual==null||home==null||away==null)return null;
 return String(actual)===String(home)?'home':String(actual)===String(away)?'away':null;
};
const minuteOf=raw=>{
 if(raw==null||raw==='')return NaN;
 const match=String(raw).match(/^(\d{1,3})(?:\s*\+\s*(\d{1,2}))?$/);
 return match?Number(match[1]):NaN;
};
const addedOf=raw=>{
 const match=String(raw??'').match(/\+\s*(\d{1,2})/);
 return match?Number(match[1]):0;
};
const colorOf=raw=>{
 const s=String(raw??'').trim().toLowerCase();
 if(/second|yellow.?red|yellow.?yellow|2nd/.test(s))return null;
 if(/^(yellow|yellow card|booking)$/.test(s))return 'yellow';
 if(/^(red|red card|straight red)$/.test(s))return 'red';
 return null;
};
const idOf=(event,type,team,minute,color,index,injury=0)=>{
 const explicit=event?.eventId??event?.event_id??event?.id;
 if(explicit!=null&&String(explicit).trim())return String(explicit);
 // Content-derived identity (not array index) permits identical snapshots
 // while refusing indistinguishable duplicate same-minute incidents.
 const actor=event?.player?.id??event?.playerId??event?.player_id??
   event?.player?.name??event?.player_name??event?.nameStr??'';
 return ['unkeyed',type,team??'',minute,injury,actor,color??'',event?.detail??''].join('|');
};
const map=(entries,adapt,{emptyListsAreComplete=false}={})=>{
 const corner=[],card=[];
 for(let i=0;i<entries.length;i++){
  const row=adapt(entries[i],i);
  if(!row)continue;
  if(row.type==='corner')corner.push(row);
  if(row.type==='card')card.push(row);
 }
 const completeEmpty=emptyListsAreComplete&&Array.isArray(entries);
 return {cornerEvents:corner,cardEvents:card,
  cornerTimelineAvailable:corner.length>0||completeEmpty,
  cardTimelineAvailable:card.length>0||completeEmpty};
};
/** Optional actor identity is provenance, not proof of participation or
 * culpability. Never replace a missing player with the team or an assist.
 */
const playerOf=e=>{
 const raw=e?.player??e?.athlete??e?.actor??null;
 const id=raw?.id??e?.playerId??e?.player_id??null;
 const name=typeof raw==='string'?raw:
  raw?.name??raw?.displayName??e?.player_name??e?.playerName??e?.nameStr??null;
 return {
  playerId:id==null||String(id).trim()===''?null:String(id).slice(0,150),
  playerName:typeof name==='string'&&name.trim()?name.trim().slice(0,200):null
 };
};
const make=(event,index,type,team,minute,injury,color=null,detail='')=>({
 id:idOf(event,type,team,minute,color,index,injury),
 type,team,minute,injury,cardColor:color,detail:String(detail??''),...playerOf(event),
 disabled:event?.disabled===true||event?.cancelled===true||event?.canceled===true,
 shootout:event?.shootout===true,
 phase:event?.phase??event?.scoreInfoTime??event?.period??null
});

export function fotMobTimedIncidents(rawEvents,details=null,statusHint=null){
 if(!Array.isArray(rawEvents))return {cornerEvents:[],cardEvents:[],cornerTimelineAvailable:false,cardTimelineAvailable:false};
 const home=details?.general?.homeTeam??details?.header?.teams?.[0]??{};
 const away=details?.general?.awayTeam??details?.header?.teams?.[1]??{};
 const statusLabels=[details?.header?.status?.reason?.short,
  details?.header?.status?.reason?.long,details?.header?.status?.reason?.text,
  details?.general?.status?.reason?.short,statusHint].filter(Boolean).join(' ');
 const extraTimeFinished=/\b(?:aet|after\s*extra\s*time|after\s*et|extra[- ]?time)\b/i.test(statusLabels);
 const sideOf=e=>{
  if(e?.isHome===true||e?.isHomeTeam===true||e?.is_home===true||e?.team?.isHome===true)return 'home';
  if(e?.isHome===false||e?.isHomeTeam===false||e?.is_home===false||e?.team?.isHome===false)return 'away';
  const side=String(e?.side??e?.teamSide??e?.team_side??'').toLowerCase();
  if(['home','home team','h','1'].includes(side))return 'home';
  if(['away','away team','a','2'].includes(side))return 'away';
  const id=e?.teamId??e?.team_id??e?.team?.id;
  if(id!=null&&home?.id!=null&&String(id)===String(home.id))return 'home';
  if(id!=null&&away?.id!=null&&String(id)===String(away.id))return 'away';
  const name=e?.teamName??e?.team_name??e?.team?.name??(typeof e?.team==='string'?e.team:null);
  if(name&&[home?.name,home?.shortName].some(label=>label&&teamsMatch(name,label)))return 'home';
  if(name&&[away?.name,away?.shortName].some(label=>label&&teamsMatch(name,label)))return 'away';
  return null;
 };
 return map(rawEvents,(e,index)=>{
  const rawLabel=String(e?.type??e?.eventType??e?.event_type??'')
   .replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase().replace(/[\s_-]+/g,' ').trim();
  const compact=rawLabel.replace(/\s+/g,'');
  const detail=e?.card??e?.cardType??e?.card_type??e?.detail??e?.description??'';
  const type=/^(?:corner|corner kick|corner awarded)$/.test(rawLabel)?'corner':
   /^(?:card|yellow card|red card|booking|caution|sending off|dismissal|yellowcard|redcard)$/.test(compact)?'card':null;
  if(!type||e?.cancelled===true||e?.canceled===true||e?.disabled===true||
     e?.isDisallowed===true||e?.isPenaltyShootoutEvent===true)return null;
  const timeObject=e?.time&&typeof e.time==='object'?e.time:null;
  const time=timeObject
   ?(timeObject.display??timeObject.label??
     (timeObject.elapsed!=null?String(timeObject.elapsed)+(Number(timeObject.extra??0)>0?'+'+Number(timeObject.extra):''):
      timeObject.minute??timeObject.min??e?.minute))
   :e?.time??e?.timeStr??e?.minute??e?.clock;
  const minute=minuteOf(time),injury=addedOf(time);
  const color=compact==='yellowcard'?'yellow':compact==='redcard'?'red':colorOf(detail||rawLabel);
  const suppliedPhase=e?.phase??e?.scoreInfoTime??e?.period??null;
  const extraTimeEvent=extraTimeFinished&&minute>90&&
    !/shootout|penalt/i.test(String(suppliedPhase??''))&&e?.shootout!==true;
  const phase=extraTimeEvent?'AET':suppliedPhase;
  return make(phase==null?e:{...e,phase},index,type,sideOf(e),minute,injury,color,detail||rawLabel);
 },{emptyListsAreComplete:true});
}

/** API-Football fixture event rows; corners are not assumed to be supplied. */
export function apiFootballTimedIncidents(rawEvents,fixture){
 if(!Array.isArray(rawEvents))return {cornerEvents:[],cardEvents:[],cornerTimelineAvailable:false,cardTimelineAvailable:false};
 const home=fixture?.teams?.home?.id,away=fixture?.teams?.away?.id;
 return map(rawEvents,(e,index)=>{
  const label=String(e?.type??'').toLowerCase();
  const type=label==='corner'||label==='corner kick'?'corner':label==='card'?'card':null;
  if(!type)return null;
  const side=teamOf(e,home,away),minute=minuteOf(e.time?.elapsed);
  const injury=Number(e.time?.extra??0);
  return make(e,index,type,side,minute,injury,type==='card'?colorOf(e.detail):null,e.detail);
 });
}
export function bsdTimedIncidents(rawIncidents,commentaryPayload=null,availability=null){
 const incidents=Array.isArray(rawIncidents)?rawIncidents:[];
 const commentary=Array.isArray(commentaryPayload?.commentary)?commentaryPayload.commentary:[];
 const sideOf=e=>e?.team==='home'||e?.team==='away'?e.team:
  e?.is_home===true?'home':e?.is_home===false?'away':null;
 const phaseOf=period=>{
  const value=Number(period);
  return value===1?'H1':value===2?'H2':Number.isSafeInteger(value)&&value>=3?'ET':null;
 };
 const exactSeconds=(event,minute,added)=>{
  const second=Number(event?.second);
  return event?.second!=null&&Number.isSafeInteger(second)&&second>=0&&second<=59
   ?(minute+added)*60+second:null;
 };
 const rescindedEvents=incidents.filter(event=>event?.rescinded===true).map(event=>({
  id:event?.id??event?.event_id??null,
  team:sideOf(event),minute:minuteOf(event?.minute),
  playerId:event?.player?.id??event?.playerId??event?.player_id??null
 }));
 const commentaryRows=[];
 for(let index=0;index<commentary.length;index++){
  const event=commentary[index]??{},label=String(event.type??'').trim().toLowerCase();
  const type=label==='corner'?'corner':
   ['yellow_card','second_yellow_card','red_card'].includes(label)?'card':null;
  if(!type||event.disabled===true||event.cancelled===true||event.canceled===true)continue;
  const team=sideOf(event),minute=minuteOf(event.minute);
  const playerId=event?.player?.id??event?.playerId??event?.player_id??null;
  const rescinded=type==='card'&&rescindedEvents.some(item=>
   item.id!=null&&event.id!=null&&String(item.id)===String(event.id)||
   item.team===team&&item.minute===minute&&item.playerId!=null&&playerId!=null&&
    String(item.playerId)===String(playerId));
  if(rescinded)continue;
  const injury=Number(event.added_time??0);
  if(!team||!Number.isSafeInteger(minute)||minute<0||minute>130||
     !Number.isSafeInteger(injury)||injury<0||injury>30)continue;
  const color=label==='yellow_card'?'yellow':
   label==='red_card'?'red':
   label==='second_yellow_card'?null:
   colorOf(event.card_type??event.card_color??event.color);
  const row=make({...event,phase:phaseOf(event.period)??event.period},index,type,team,minute,
   injury,color,event.text??label);
  row.seconds=exactSeconds(event,minute,injury);
  row.providerEventId=row.id;
  commentaryRows.push(row);
 }
 const incidentCards=[];
 for(let index=0;index<incidents.length;index++){
  const event=incidents[index]??{},label=String(event.type??'').trim().toLowerCase();
  if(label!=='card'||event.rescinded===true||event.disabled===true||event.cancelled===true)continue;
  const team=sideOf(event),minute=minuteOf(event.minute);
  const injury=Number(event.added_time??addedOf(event.minute)??0);
  if(!team||!Number.isSafeInteger(minute)||minute<0||minute>130||
     !Number.isSafeInteger(injury)||injury<0||injury>30)continue;
  const cardDetail=event.card_type??event.card_color??event.color??event.detail??event.card??'';
  const color=colorOf(cardDetail);
  const row=make({...event,phase:phaseOf(event.period)??event.period},index,'card',team,minute,
   injury,color,cardDetail);
  row.seconds=null;
  row.providerEventId=row.id;
  incidentCards.push(row);
 }
 // Commentary carries an explicit yellow/red type, while /incidents/ carries
 // rescission state and sub-minute ordering. Merge matching IDs/unique actors;
 // never count the same booking twice because the two endpoints label it differently.
 const cardEvents=[];
 for(const candidate of [...commentaryRows.filter(row=>row.type==='card'),...incidentCards]){
  const sameId=cardEvents.findIndex(row=>String(row.id)===String(candidate.id));
  const sameIncident=cardEvents.findIndex(row=>row.team===candidate.team&&
   row.minute===candidate.minute&&row.playerId!=null&&
   String(row.playerId)===String(candidate.playerId));
  const match=sameId>=0?sameId:sameIncident;
  if(match<0){cardEvents.push(candidate);continue;}
  const prior=cardEvents[match];
  const preferred=candidate.cardColor?candidate:prior;
  cardEvents[match]={...prior,...candidate,
   cardColor:preferred.cardColor??null,
   seconds:prior.seconds??candidate.seconds??null,
   playerId:prior.playerId??candidate.playerId??null,
   playerName:prior.playerName??candidate.playerName??null};
 }
 const cornerEvents=commentaryRows.filter(row=>row.type==='corner');
 return {
  cornerEvents,cardEvents,
  // The documentation explicitly says corners need play-by-play coverage.
  // A partial commentary array must never certify a complete corner timeline.
  cornerTimelineAvailable:commentaryPayload?.has_play_by_play===true&&Array.isArray(commentaryPayload?.commentary),
  // /incidents/ is the dedicated complete card/goal incident stream; commentary
  // still supplies card rows on matches without corner play-by-play coverage.
  cardTimelineAvailable:availability?.available?.incidents===true&&Array.isArray(rawIncidents)||
   Array.isArray(commentaryPayload?.commentary)
 };
}
export function sportApiTimedIncidents(rawEvents){
 if(!Array.isArray(rawEvents))return {cornerEvents:[],cardEvents:[],cornerTimelineAvailable:false,cardTimelineAvailable:false};
 return map(rawEvents,(e,index)=>{
  const label=String(e?.event_type??'').toLowerCase();
  const type=['corner','corner_kick'].includes(label)?'corner':
   ['card','yellow_card','red_card'].includes(label)?'card':null;
  if(!type)return null;
  const team=e.team_side==='home'||e.team_side==='away'?e.team_side:null;
  const minute=minuteOf(e.minute),injury=addedOf(e.minute);
  const color=label==='yellow_card'?'yellow':label==='red_card'?'red':
   colorOf(e.card_type??e.card_color??e.extra_info);
  return make(e,index,type,team,minute,injury,color,e.extra_info??'');
 });
}
export function goalApiTimedIncidents(rawEvents){
 if(!Array.isArray(rawEvents))return {cornerEvents:[],cardEvents:[],cornerTimelineAvailable:false,cardTimelineAvailable:false};
 return map(rawEvents,(e,index)=>{
  const label=String(e?.type??'').toLowerCase();
  const type=['corner','corner_kick'].includes(label)?'corner':
   ['card','yellow_card','red_card'].includes(label)?'card':null;
  if(!type)return null;
  const team=e.team_side==='home'||e.team_side==='away'?e.team_side:
   e.isHome===true?'home':e.isHome===false?'away':null;
  const minute=minuteOf(e.time),injury=addedOf(e.time);
  const color=label==='yellow_card'?'yellow':label==='red_card'?'red':
   colorOf(e.info??e.cardType);
  return make(e,index,type,team,minute,injury,color,e.info??'');
 });
}
