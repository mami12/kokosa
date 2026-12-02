/**
 * Period-scoped football facts for settlement.
 *
 * Dashboard counters are cumulative. They are safe for a normal FT match, but
 * they must not be reused as 90-minute or extra-time totals after ET occurs.
 * A period is created only from confirmed Zizobet event facts whose complete
 * category coverage reconciles to the provider counter. Missing phase data is
 * deliberately left unavailable.
 */
const asCount=value=>value!==null&&value!==undefined&&value!==''&&
 Number.isSafeInteger(Number(value))&&Number(value)>=0?Number(value):null;
const validPair=value=>{
 const home=asCount(value?.home),away=asCount(value?.away);
 return home===null||away===null?null:{home,away};
};
const sumPair=(a,b)=>{
 const first=validPair(a),second=validPair(b);
 return first&&second?{home:first.home+second.home,away:first.away+second.away}:null;
};
const subtractPair=(total,base)=>{
 const a=validPair(total),b=validPair(base);
 if(!a||!b||a.home<b.home||a.away<b.away)return null;
 return {home:a.home-b.home,away:a.away-b.away};
};
const normalize=value=>String(value??'').trim().toLowerCase().replace(/[^a-z0-9]/g,'');
export function normalizeMatchPeriod(value){
 const token=normalize(value);
 if(['1','h1','1h','first','firsthalf','1sthalf','half1','period1','ht'].includes(token))return 'firstHalf';
 if(['2','h2','2h','second','secondhalf','2ndhalf','half2','period2'].includes(token))return 'secondHalf';
 if(['3','et','aet','extratime','extratime1','et1','1sthalfofextratime','firsthalfofextratime',
  'extra1','extra1sthalf','extratimefirsthalf'].includes(token))return 'extraTime';
 if(['extratime2','et2','2ndhalfofextratime','secondhalfofextratime','extra2','extra2ndhalf',
  'extratimesecondhalf'].includes(token))return 'extraTime';
 if(['4','penalty','penalties','shootout','penaltyshootout','penaltyshootoutphase',
  'awaitingpenalty','awaitingpenalties','afterpenalty','afterpenalties'].includes(token))return 'penalties';
 return null;
}
const factPhase=fact=>normalizeMatchPeriod(fact?.phase??fact?.period);
const pairFrom=(row,home,away)=>validPair({home:row?.[home],away:row?.[away]});
const kindOf=value=>{
 const kind=normalize(value);
 if(['goal','goals','score'].includes(kind))return 'goals';
 if(['corner','corners'].includes(kind))return 'corners';
 if(['card','cards','booking','bookings'].includes(kind))return 'cards';
 if(['foul','fouls'].includes(kind))return 'fouls';
 return null;
};
const isConfirmedCoverage=row=>row?.complete===true&&
 (row?.confirmed_at!=null||row?.confirmedAt!=null);
const sourceRank=row=>String(row?.provider??'').toLowerCase()==='zizobet-dashboard'?0:
 String(row?.provider??'').toLowerCase()==='zizobet'?1:9;
const dedupeFacts=rows=>{
 const map=new Map();
 for(const row of rows??[]){
  if(row?.active===false||!['home','away'].includes(String(row?.team)))continue;
  const kind=kindOf(row.kind);if(!kind)continue;
  const provider=String(row.provider??'').toLowerCase();
  const canonical=row.canonical_event_id??row.canonicalEventId;
  // The same incident may have both Dashboard and timeline representations.
  // Keep one fact per provider so later coverage reconciliation can select
  // Dashboard as primary without accidentally inheriting a timeline row.
  const key=canonical
   ?provider+':canonical:'+String(canonical)
   :provider+':'+String(row.provider_event_id??row.providerEventId??row.id??'');
  if(!key||key.endsWith(':'))continue;
  const old=map.get(key);
  if(!old){map.set(key,{...row,_periodConflict:false});continue;}
  const oldPhase=factPhase(old),newPhase=factPhase(row);
  if(oldPhase&&newPhase&&oldPhase!==newPhase)old._periodConflict=true;
  map.set(key,{
   ...old,...row,
   phase:row.phase??old.phase,
   card_color:row.card_color??row.cardColor??old.card_color??old.cardColor,
   _periodConflict:old._periodConflict||Boolean(oldPhase&&newPhase&&oldPhase!==newPhase)
  });
 }
 return [...map.values()];
};
const zeroPairs=()=>({home:0,away:0});
const pairForFacts=(events,period,filter=()=>true)=>{
 const selected=events.filter(event=>factPhase(event)===period&&filter(event));
 return {
  home:selected.filter(event=>event.team==='home').length,
  away:selected.filter(event=>event.team==='away').length
 };
};
const allPhasesKnown=events=>events.every(event=>factPhase(event)!==null&&!event._periodConflict);
const eventCountPair=events=>({
 home:events.filter(event=>event.team==='home').length,
 away:events.filter(event=>event.team==='away').length
});
const pairsEqual=(a,b)=>!!a&&!!b&&a.home===b.home&&a.away===b.away;
const coverageFor=(coverage,kind)=>{
 return [...(coverage??[])].filter(row=>kindOf(row.kind)===kind&&
  ['zizobet-dashboard','zizobet'].includes(String(row.provider??'').toLowerCase())&&
  isConfirmedCoverage(row)).sort((a,b)=>sourceRank(a)-sourceRank(b))[0]??null;
};
const categoryFacts=(facts,coverage,kind)=>{
 const row=coverageFor(coverage,kind);
 if(!row)return {complete:false,events:[],coverage:null};
 const provider=String(row.provider??'').toLowerCase();
 const events=facts.filter(event=>{
  const source=String(event.provider??'').toLowerCase();
  return kindOf(event.kind)===kind&&source===provider;
 });
 const expected=validPair({
  home:row.count_home??row.countHome??row.dashboard_count_home??row.dashboardCountHome,
  away:row.count_away??row.countAway??row.dashboard_count_away??row.dashboardCountAway
 });
 if(!expected||!allPhasesKnown(events)||!pairsEqual(eventCountPair(events),expected))
  return {complete:false,events,coverage:row};
 return {complete:true,events,coverage:row};
};
const colorCountsComplete=(coverage,events)=>{
 if(coverage?.card_colors_verified!==true||coverage?.dashboard_count_complete!==true||
    coverage?.dashboard_count_confirmed_at==null)return false;
 const expected={
  yellow:{home:asCount(coverage.dashboard_yellow_home),away:asCount(coverage.dashboard_yellow_away)},
  red:{home:asCount(coverage.dashboard_red_home),away:asCount(coverage.dashboard_red_away)}
 };
 for(const color of ['yellow','red']){
  if(expected[color].home===null||expected[color].away===null)return false;
  const actual={
   home:events.filter(event=>event.team==='home'&&normalize(event.card_color??event.cardColor)===color).length,
   away:events.filter(event=>event.team==='away'&&normalize(event.card_color??event.cardColor)===color).length
  };
  if(!pairsEqual(actual,expected[color]))return false;
 }
 return true;
};
const sumPeriod=(events,period,kind,filter=()=>true)=>{
 const first=pairForFacts(events,'firstHalf',filter);
 const second=pairForFacts(events,'secondHalf',filter);
 const extra=pairForFacts(events,'extraTime',filter);
 const penalties=pairForFacts(events,'penalties',filter);
 if(period==='firstHalf')return first;
 if(period==='secondHalf')return second;
 if(period==='regularTime')return {home:first.home+second.home,away:first.away+second.away};
 if(period==='extraTime')return extra;
 if(period==='penalties')return penalties;
 return null;
};
const validPenaltyResult=(penaltyResult,result)=>{
 if(!penaltyResult)return null;
 const source=String(penaltyResult.source??'').toUpperCase();
 if(!['ZIZOBET','ADMIN'].includes(source))return null;
 const goals=validPair({
  home:penaltyResult.home_score??penaltyResult.homeScore,
  away:penaltyResult.away_score??penaltyResult.awayScore
 });
 if(!goals)return null;
 const base=validPair({
  home:penaltyResult.base_home_score??penaltyResult.baseHomeScore,
  away:penaltyResult.base_away_score??penaltyResult.baseAwayScore
 });
 if(source==='ZIZOBET'){
  const final=validPair({home:result?.home_score,away:result?.away_score});
  if(!base||!final||!pairsEqual(base,final))return null;
 }
 return goals;
};

/**
 * Build exact period totals from confirmed Zizobet facts. The complete
 * coverage row proves the all-match count; every individual incident must
 * also carry an explicit phase before it can be assigned to a period.
 */
export function buildPeriodStatistics({
 snapshots=[],eventFacts=[],coverage=[],result=null,penaltyResult=null
}={}){
 const facts=dedupeFacts(eventFacts);
 const snapshotPhases=(snapshots??[]).map(row=>normalizeMatchPeriod(row.phase)).filter(Boolean);
 const factPhases=facts.map(factPhase).filter(Boolean);
 const extraTimeOccurred=snapshotPhases.includes('extraTime')||factPhases.includes('extraTime');
 const penaltiesOccurred=snapshotPhases.includes('penalties')||factPhases.includes('penalties')||
  Boolean(validPenaltyResult(penaltyResult,result));
 const byKind={
  goals:categoryFacts(facts,coverage,'goals'),
  corners:categoryFacts(facts,coverage,'corners'),
  cards:categoryFacts(facts,coverage,'cards'),
  fouls:categoryFacts(facts,coverage,'fouls')
 };
 const periods={
  firstHalf:{},secondHalf:{},regularTime:{},extraTime:{},penalties:{}
 };
 for(const [name,item] of Object.entries(byKind)){
  if(!item.complete)continue;
  for(const period of ['firstHalf','secondHalf','regularTime','extraTime','penalties']){
   const value=sumPeriod(item.events,period,name);
   if(value)periods[period][name]=value;
  }
 }
 const cardFacts=byKind.cards;
 if(cardFacts.complete&&colorCountsComplete(cardFacts.coverage,cardFacts.events)){
  for(const period of ['firstHalf','secondHalf','regularTime','extraTime','penalties']){
   periods[period].yellow=sumPeriod(cardFacts.events,period,'cards',
    event=>normalize(event.card_color??event.cardColor)==='yellow');
   periods[period].red=sumPeriod(cardFacts.events,period,'cards',
    event=>normalize(event.card_color??event.cardColor)==='red');
  }
 }
 for(const period of Object.values(periods)){
  const yellow=validPair(period.yellow),red=validPair(period.red);
  if(!period.cards&&yellow&&red)period.cards={home:yellow.home+red.home,away:yellow.away+red.away};
 }
 const penaltyGoals=validPenaltyResult(penaltyResult,result);
 if(penaltyGoals)periods.penalties.goals=penaltyGoals;
 const regularGoalEvents=byKind.goals.complete;
 let regularScore=periods.regularTime.goals??null;
 let etScore=periods.extraTime.goals??null;
 const matchScore=validPair({home:result?.home_score,away:result?.away_score});
 const combinedPhases=sumPair(regularScore,etScore);
 const goalPhasesReconciled=!extraTimeOccurred||
  Boolean(regularGoalEvents&&matchScore&&combinedPhases&&pairsEqual(combinedPhases,matchScore));
 if(extraTimeOccurred&&!goalPhasesReconciled){
  // The pre-shootout score is the reconciliation boundary. A split that
  // cannot add back to that score is not safe for financial grading.
  delete periods.regularTime.goals;
  delete periods.extraTime.goals;
  regularScore=null;
  etScore=null;
 }
 return {
  periods,extraTimeOccurred,penaltiesOccurred,
  evidence:{
   source:'zizobet-dashboard-phase-facts',
   categories:Object.fromEntries(Object.entries(byKind).map(([name,item])=>[
    name,{complete:item.complete,provider:item.coverage?.provider??null,
     confirmedAt:item.coverage?.confirmed_at??item.coverage?.confirmedAt??null,
     events:item.events.length}
   ])),
   goalPhasesReconciled,
   regularTimeGoalsComplete:regularGoalEvents&&goalPhasesReconciled&&regularScore!==null,
   extraTimeGoalsComplete:regularGoalEvents&&goalPhasesReconciled&&etScore!==null,
   penaltyResultComplete:penaltyGoals!==null
  }
 };
}

const lineText=line=>String(line?.market_name??line?.marketName??line?.name??'')
 .normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
const explicitPeriod=line=>{
 const contract=line?.live_contract??line?.accepted_contract??{};
 const raw=contract?.providerPeriod??contract?.period??contract?.phase??contract?.scope??line?.period;
 const phase=normalizeMatchPeriod(raw);
 return phase==='extraTime'?'extra_time':phase==='penalties'?'penalties':null;
};
export function settlementPeriodScope(line={}){
 const name=lineText(line);
 if(/\b(?:penalt(?:y|ies)[\s-]*(?:shoot[\s-]*out|time|kicks?)|shootout)\b/.test(name))
  return 'penalties';
 if(/\bafter\s+(?:the\s+)?extra\s+time\b|\bincluding\s+extra\s+time\b|\bafter\s+aet\b/.test(name))
  return 'after_extra_time';
 if(explicitPeriod(line))return explicitPeriod(line);
 if(/\b(?:extra\s+time|overtime|aet)\b/.test(name))return 'extra_time';
 return 'regular_time';
}
const statsOf=result=>{
 let value=result?.statistics;
 if(typeof value==='string'){try{value=JSON.parse(value);}catch{value={};}}
 return value&&typeof value==='object'?value:{};
};
const writePair=(object,pair,homeKey,awayKey)=>{
 object[homeKey]=pair?.home??null;object[awayKey]=pair?.away??null;
};
const projectedStatistics=(result,stats,period)=>{
 const next={...stats,periods:{...(stats.periods??{}),fullTime:period}};
 for(const field of ['goals','corners','cards','yellow','red','fouls']){
  next[field]=period?.[field]??{home:null,away:null};
 }
 return next;
};

/**
 * The ordinary sportsbook FT contract means the 90-minute result. After an
 * explicit ET phase, only the explicitly scoped ET/penalty market may consume
 * those later facts. "After Extra Time" remains a cumulative 120-minute result.
 */
export function projectSettlementResult(line,result){
 if(!result||typeof result!=='object')return result;
 const scope=settlementPeriodScope(line);
 if(scope==='after_extra_time')return result;
 const stats=statsOf(result);
 const periods=stats.periods??{};
 const meta=result._periodScope??{};
 if(scope==='regular_time'){
  if(meta.extraTimeOccurred!==true)return result;
  const period=periods.regularTime;
  const projected={...result,statistics:projectedStatistics(result,stats,period)};
  writePair(projected,period?.goals,'home_score','away_score');
  writePair(projected,period?.corners,'corners_home','corners_away');
  writePair(projected,period?.cards,'cards_home','cards_away');
  return projected;
 }
 if(scope==='extra_time'||scope==='penalties'){
  const period=scope==='extra_time'?periods.extraTime:periods.penalties;
  const projected={...result,statistics:projectedStatistics(result,stats,period)};
  writePair(projected,period?.goals,'home_score','away_score');
  writePair(projected,period?.corners,'corners_home','corners_away');
  writePair(projected,period?.cards,'cards_home','cards_away');
  projected.half_home_score=null;projected.half_away_score=null;
  return projected;
 }
 return result;
}
