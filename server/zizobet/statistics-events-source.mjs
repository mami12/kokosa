import {providerResultPair} from '../match-statistics.mjs';
import {classifyZizobetCardEvents} from './card-events.mjs';
import {isActiveZizobetEvent,isZizobetCornerNotTaken} from './event-reconciliation.mjs';

const dedicatedRoots=data=>[
 data?.MatchStatisticsAndEvents,data?.MatchStatisticsEvents,data?.StatisticsAndEvents,
 data?.Match?.MatchStatisticsAndEvents,data?.Match?.MatchStatisticsEvents,
 data?.Match?.StatisticsAndEvents,data?.statisticsAndEvents
];
const keys=['Events','events','Incidents','incidents','TimeLines','Timelines','timeline','MatchEvents','matchEvents'];
const nestedKeys=['Data','data','Match','match','EventList','eventList','Statistics','statistics','Timeline','timeline'];

function collectArrays(root,output,depth=0){
 if(Array.isArray(root)){output.push(root);return;}
 if(!root||typeof root!=='object'||depth>3)return;
 for(const key of keys)if(Array.isArray(root[key]))output.push(root[key]);
 for(const key of nestedKeys){
  const nested=root[key];
  if(Array.isArray(nested))output.push(nested);
  else if(nested&&typeof nested==='object')collectArrays(nested,output,depth+1);
 }
}
function uniqueArrays(arrays){
 const seen=new Set();
 return arrays.filter(rows=>{
  if(!Array.isArray(rows)||seen.has(rows))return false;
  seen.add(rows);return true;
 });
}
export function zizobetStatisticsEventSectionPresent(data){
 return dedicatedRoots(data).some(root=>root!=null)||
  Array.isArray(data?.TimeLines)||Array.isArray(data?.Match?.TimeLines);
}
export function zizobetStatisticsEventCandidates(data){
 const roots=dedicatedRoots(data),hasDedicated=roots.some(root=>root!=null);
 const candidates=[];
 for(const root of roots)if(root!=null)collectArrays(root,candidates);
 if(!hasDedicated){
  if(Array.isArray(data?.TimeLines))candidates.push(data.TimeLines);
  else if(Array.isArray(data?.Match?.TimeLines))candidates.push(data.Match.TimeLines);
  // The separate MatchEvents view is deliberately not a fallback.
  return uniqueArrays(candidates);
 }
 // When a dedicated section exists, compare any parallel TimeLines snapshot
 // against its counters. This is not an unconditional fallback: malformed
 // dedicated sections remain unavailable, and stale alternatives lose when
 // they disagree with the native score/statistics.
 if(candidates.length){
  if(Array.isArray(data?.TimeLines))candidates.push(data.TimeLines);
  if(Array.isArray(data?.Match?.TimeLines))candidates.push(data.Match.TimeLines);
 }
 return uniqueArrays(candidates);
}
const whole=value=>value!=null&&String(value).trim()!==''&&
 Number.isSafeInteger(Number(value))&&Number(value)>=0?Number(value):null;
const pair=(game,field)=>{
 const native=providerResultPair(game,field);
 if(native)return native;
 const home=whole(game?.[field+'Team1']),away=whole(game?.[field+'Team2']);
 return home===null||away===null?null:{home,away};
};
function expectedCounters(game){
 const score=String(game?.Score??'').match(/^(\d+):(\d+)$/);
 const goals=score?{home:Number(score[1]),away:Number(score[2])}:null;
 const corners=pair(game,'Corners');
 const yellow=pair(game,'YellowCards');
 const red=pair(game,'RedCards');
 const cards=yellow&&red?{
  home:yellow.home+red.home,away:yellow.away+red.away
 }:null;
 return {
  goal:goals,corner:corners,card:cards,foul:pair(game,'Fouls')
 };
}
const sideOf=value=>{
 const side=String(value??'').trim().toLowerCase();
 if(['1','home','h'].includes(side))return 'home';
 if(['2','away','a'].includes(side))return 'away';
 return null;
};
function evaluateCandidate(rows,game){
 const counters=expectedCounters(game),counts={goal:{home:0,away:0},corner:{home:0,away:0},
  card:{home:0,away:0},foul:{home:0,away:0}},invalid=new Set();
 const cards=classifyZizobetCardEvents(rows,game);
 for(const [index,row] of rows.entries()){
  if(!isActiveZizobetEvent(row))continue;
  const type=String(row?.type??'').toLowerCase().replace(/[\s-]+/g,'_');
  let kind=type==='score_change'||type==='goal'?'goal':
   type==='corner_kick'||type==='corner'?'corner':
   cards.cardIndices.has(index)?'card':/foul/.test(type)?'foul':null;
  if(!kind)continue;
  if(kind==='corner'&&isZizobetCornerNotTaken(row))continue;
  const side=sideOf(row?.team);
  if(!side){invalid.add(kind);continue;}
  counts[kind][side]++;
 }
 let matches=0,mismatches=0,checked=0,recognized=0;
 for(const [kind,expected] of Object.entries(counters)){
  if(!expected)continue;
  checked++;
  if(rows.some((row,index)=>{
   if(!isActiveZizobetEvent(row))return false;
   const type=String(row?.type??'').toLowerCase().replace(/[\s-]+/g,'_');
   return kind==='goal'?(type==='score_change'||type==='goal'):
    kind==='corner'?(type==='corner_kick'||type==='corner')&& !isZizobetCornerNotTaken(row):
    kind==='card'?cards.cardIndices.has(index):/foul/.test(type);
  }))recognized++;
  if(!invalid.has(kind)&&counts[kind].home===expected.home&&
     counts[kind].away===expected.away)matches++;
  else mismatches++;
 }
 return {matches,mismatches,checked,recognized};
}
/**
 * Select the event array that reconciles with the counters in the SAME native
 * Zizobet response. The dedicated statistics section wins ties; a parallel
 * stale list cannot override a version that matches goals/corners/cards/fouls.
 */
export function zizobetStatisticsEventRows(data){
 const candidates=zizobetStatisticsEventCandidates(data);
 const hasDedicated=dedicatedRoots(data).some(root=>root!=null);
 if(!candidates.length)return undefined;
 const game=data?.Match??data??{};
 return candidates.map((rows,index)=>({rows,index,...evaluateCandidate(rows,game)}))
  .sort((a,b)=>b.matches-a.matches||a.mismatches-b.mismatches||
   b.recognized-a.recognized||a.index-b.index)[0].rows;
}
