/** Full-time and period-scoped card comparisons from one verified card chronology. */
const norm=value=>String(value??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'')
 .toLowerCase().replace(/^\s*\*+\s*/,'').replace(/\b(home|away)team\b/g,'$1 team')
 .replace(/[^a-z0-9]+/g,' ').replace(/\s+/g,' ').trim();
const sideOf=(value,teams={})=>{
 const n=norm(value),home=norm(teams.home??teams.home_team),away=norm(teams.away??teams.away_team);
 if(['1','home','home team','team 1'].includes(n)||home&&n===home)return 'home';
 if(['2','away','away team','team 2'].includes(n)||away&&n===away)return 'away';
 if(['x','draw','tie','none','neither'].includes(n))return 'none';
 return null;
};
const yesNo=value=>{
 const n=norm(value);
 return ['yes','po'].includes(n)?true:['no','jo'].includes(n)?false:null;
};
const drawOffered=(line,side)=>line.cardDrawOffered===true||line.drawOffered===true||
 side==='none'||(Array.isArray(line.outcomes)&&line.outcomes.some(item=>
  sideOf(item?.outcome_name??item?.outcomeName??item?.name??item?.outcome_key) === 'none'));
const selectedColor=(title,line)=>{
 const explicit=String(line.cardColor??line.card_color??'').toLowerCase();
 if(['yellow','red'].includes(explicit))return explicit;
 const m=title.match(/\b(yellow|red)\s+cards?\b/);
 return m?.[1]??null;
};
export function parseCardComparison(line={},teams={}){
 const title=norm(line.market_name??line.marketName??line.name);
 const color=selectedColor(title,line);
 const selection=line.outcome_name??line.outcomeName??line.outcome_key??line.outcomeKey;
 const suppliedPeriod=Number(line.period??0);
 if(!Number.isInteger(suppliedPeriod)||![0,1,2].includes(suppliedPeriod))return null;
 const comparableTitle=title.replace(/\b(?:yellow|red)\s+(cards?)\b/g,'$1');
 const titleHalf=comparableTitle.match(/^(1st|first|2nd|second) half (.+)$/);
 const namedHalf=titleHalf?(/^(?:1st|first)$/.test(titleHalf[1])?1:2):null;
 if(namedHalf&&suppliedPeriod&&namedHalf!==suppliedPeriod)return null;
 const half=namedHalf??(suppliedPeriod||null);
 const name=titleHalf?titleHalf[2]:comparableTitle;
 const mostCards=/^(?:most cards?|which team (?:gets|receives) most cards?)$/.test(name)||
  /^(?:most cards?|which team (?:gets|receives) most cards?) in (?:the )?(?:1st|first|2nd|second) half$/.test(name);
 if(mostCards){
  const side=sideOf(selection,teams);
  if(!side)return null;
  const periodFromTitle=name.match(/ in (?:the )?(1st|first|2nd|second) half$/);
  const parsedHalf=periodFromTitle?(/^(?:1st|first)$/.test(periodFromTitle[1])?1:2):half;
  if(periodFromTitle&&half&&parsedHalf!==half)return null;
  return {version:1,kind:'card-comparison',event:'card',
   mode:parsedHalf?'most-team-period':'most-team',side,
   ...(parsedHalf?{half:parsedHalf}:{}),...(color?{cardColor:color}:{}),
   noneOffered:drawOffered(line,side)};
 }
 if(/^(?:highest scoring hal(?:f|ve|ves) in cards?|half with (?:the )?most cards?|most cards in (?:the )?half)$/.test(name)){
  if(half)return null;
  const raw=norm(selection);
  const choice=['1','1st','first','1st half','first half'].includes(raw)?1:
   ['2','2nd','second','2nd half','second half'].includes(raw)?2:
   ['x','draw','tie','none'].includes(raw)?0:null;
  return choice===null?null:{version:1,kind:'card-comparison',event:'card',
   mode:'most-half',choice,drawOffered:drawOffered(line,choice===0?'none':null)||choice===0,
   ...(color?{cardColor:color}:{})};
 }
 if(/^(?:both teams? to receive cards?|both teams? receive cards?)$/.test(name)){
  if(half)return null;
  const choice=yesNo(selection);
  return choice===null?null:{version:1,kind:'card-comparison',event:'card',
   mode:'both-teams',choice,...(color?{cardColor:color}:{})};
 }
 if(/^(?:card shown in both halves|cards? in both halves|both halves? to have a card)$/.test(name)){
  if(half)return null;
  const choice=yesNo(selection);
  return choice===null?null:{version:1,kind:'card-comparison',event:'card',
   mode:'both-halves',choice,...(color?{cardColor:color}:{})};
 }
 return null;
}
const firstHalf=new Set(['1','h1','1h','1sthalf','firsthalf','half1','firstperiod','1stperiod','period1']);
const secondHalf=new Set(['2','h2','2h','2ndhalf','secondhalf','half2','secondperiod','2ndperiod','period2']);
const extraTime=new Set(['et','et1','et2','extratime','aet','overtime','extra1','extra2',
 'extratime1','extratime2','extratimefirsthalf','extratimesecondhalf',
 'firstextratime','secondextratime','extratimeperiod1','extratimeperiod2']);
const regulationPhase=new Set(['regular','regulartime','ft','fulltime','normal','normaltime',
 'regulation','regulationtime']);
const halfOf=(fact,minute)=>{
 const raw=String(fact?.phase??fact?.period??'').trim().toLowerCase();
 const phase=raw.replace(/[^a-z0-9]/g,'');
 if(extraTime.has(phase)||/^penalt|shootout/.test(phase))return 0;
 if(firstHalf.has(phase)||/^45\d{1,2}$/.test(phase)||/^45\s*\+\s*\d*$/i.test(raw))return 1;
 if(secondHalf.has(phase)||/^90\d{1,2}$/.test(phase)||/^90\s*\+\s*\d*$/i.test(raw))return 2;
 if(regulationPhase.has(phase)){
  if(minute<45)return 1;
  if(minute>45)return 2;
  return null;
 }
 if(phase)return null;
 if(minute<45)return 1;
 if(minute>45&&minute<=90)return 2;
 return null;
};
export function gradeCardComparisonFacts(contract,facts,{complete=false,cardColorsVerified=false}={}){
 if(!complete||contract?.kind!=='card-comparison'||contract.event!=='card'||!Array.isArray(facts))return null;
 if(contract.cardColor!=null&&
    (!['yellow','red'].includes(contract.cardColor)||cardColorsVerified!==true))return null;
 const counts={1:{home:0,away:0},2:{home:0,away:0}};
 for(const fact of facts){
  const minute=Number(fact?.minute),seconds=fact?.seconds==null?null:Number(fact.seconds);
  if(!Number.isSafeInteger(minute)||minute<0||minute>130||
     seconds!==null&&(!Number.isFinite(seconds)||seconds<0)||
     !['home','away'].includes(fact?.team))return null;
  const half=halfOf(fact,minute);
  if(half===0)continue;
  if(half===null)return null;
  if(contract.cardColor!=null){
   const color=String(fact?.card_color??fact?.cardColor??'').toLowerCase();
   if(!['yellow','red'].includes(color))return null;
   if(color!==contract.cardColor)continue;
  }
  counts[half][fact.team]++;
 }
 const home=counts[1].home+counts[2].home;
 const away=counts[1].away+counts[2].away;
 const winner=(h,a)=>h>a?'home':a>h?'away':'none';
 if(contract.mode==='most-team'||contract.mode==='most-team-period'){
  if(!['home','away','none'].includes(contract.side)||
     contract.half!=null&&![1,2].includes(contract.half))return null;
  if(contract.mode==='most-team-period'&&![1,2].includes(contract.half))return null;
  const scoped=contract.half?counts[contract.half]:null;
  const found=winner(scoped?scoped.home:home,scoped?scoped.away:away);
  if(found==='none')return contract.noneOffered===true?
   (contract.side==='none'?'WON':'LOST'):'VOID';
  return found===contract.side?'WON':'LOST';
 }
 if(contract.mode==='most-half'){
  if(![0,1,2].includes(contract.choice))return null;
  const first=counts[1].home+counts[1].away;
  const second=counts[2].home+counts[2].away;
  const chosen=first>second?1:second>first?2:0;
  if(chosen===0)return contract.drawOffered===true?
   (contract.choice===0?'WON':'LOST'):'VOID';
  return chosen===contract.choice?'WON':'LOST';
 }
 if(contract.mode==='both-teams'){
  if(typeof contract.choice!=='boolean')return null;
  return (home>0&&away>0)===contract.choice?'WON':'LOST';
 }
 if(contract.mode==='both-halves'){
  if(typeof contract.choice!=='boolean')return null;
  const both=counts[1].home+counts[1].away>0&&counts[2].home+counts[2].away>0;
  return both===contract.choice?'WON':'LOST';
 }
 return null;
}
