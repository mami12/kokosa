const FINAL_COUNTER_KINDS=new Set(['over','under','exact','atLeast','range','team-total-goals']);
const EVENT_SEQUENCE_KINDS=new Set([
 'sequence','race','nth-time','team-nth-time','lead-up','half-first-event',
 'half-last-event','half-race','half-next-event','last-event','window-first-event'
]);
const PERIOD_RESULT_KINDS=new Set(['period-goal-total','half-combo']);
const PERIOD_COUNTER_KINDS=new Set(['half-total','half-exact-count','half-parity','corner-comparison']);
const EVENT_WINDOW_KINDS=new Set([
 'interval-result','interval-leader','window-total','window-parity','interval-handicap'
]);
const normalizePeriod=value=>{
 const token=String(value??'').trim().toLowerCase().replace(/[^a-z0-9]/g,'');
 if(['1','1h','h1','first','firsthalf','period1','ht','halftime'].includes(token))return 'first_half';
 if(['2','2h','h2','second','secondhalf','period2'].includes(token))return 'second_half';
 if(['ft','full','fulltime','90','regular','regulartime','normaltime'].includes(token))return 'full_time';
 return null;
};
const whole=value=>Number.isSafeInteger(Number(value))?Number(value):null;
const parseContract=line=>{
 let contract=line?.live_contract??line?.accepted_contract??null;
 if(typeof contract==='string'){try{contract=JSON.parse(contract);}catch{return null;}}
 return contract&&typeof contract==='object'?contract:null;
};

/**
 * Central classification of settlement proof. This does not decide WON/LOST:
 * it tells the resolver which evidence class the market is allowed to consume.
 */
export function marketEvidenceRequirement(line={}) {
 const contract=parseContract(line);
 const name=String(line?.market_name??line?.marketName??'').trim().toLowerCase();
 if(/penalt(?:y|ies)[\s-]*(?:shoot[\s-]*out|winning[\s-]*margin|result)/i.test(name)||
    contract?.scope==='penalties'||contract?.phase==='penalties'){
  return {type:'penalty-result',scope:'penalties',event:'penalty',acceptedSources:['ZIZOBET_PENALTY_RESULT']};
 }
 if(contract?.kind==='player-goal'||String(contract?.kind??'').startsWith('player-')||
    /\b(?:player|scorer|assists?)\b/.test(name)){
  return {type:'player-event',scope:'individual-event',event:contract?.event??'goal',
   acceptedSources:['ZIZOBET_TIMELINE','VERIFIED_SUPPLEMENTAL_PLAYER_EVENT']};
 }
 if(contract?.ownGoal===true||contract?.penalty===true||contract?.requiresGoalAttribution===true){
  return {type:'goal-attribution',scope:'individual-event',event:'goal',
   acceptedSources:['ZIZOBET_TIMELINE','VERIFIED_SUPPLEMENTAL_EVENT_ATTRIBUTION']};
 }
 const period=normalizePeriod(contract?.half??contract?.period??line?.period);
 const event=String(contract?.event??'').toLowerCase()||null;
 if(PERIOD_COUNTER_KINDS.has(contract?.kind)&&event&&['corner','card','foul','goal'].includes(event)){
  return {type:'period-counter',scope:period??'match_period',event,
   cardColor:contract?.cardColor??null,
   acceptedSources:['ZIZOBET_PERIOD_RESULT','ZIZOBET_DASHBOARD_PHASE_COUNTERS','VERIFIED_PHASE_TIMELINE']};
 }
 if(PERIOD_RESULT_KINDS.has(contract?.kind)||
    contract?.kind==='score-handicap'&&period&&period!=='full_time'){
  const type=['corner','card','foul'].includes(event)?'period-counter':'period-result';
  return {type,scope:period??'match_period',event:event??'goal',
   acceptedSources:['ZIZOBET_HT_RESULT','ZIZOBET_DASHBOARD_PHASE_COUNTERS','ZIZOBET_FT_PLUS_HT']};
 }
 if(FINAL_COUNTER_KINDS.has(contract?.kind)&&['goal','corner','card','foul'].includes(event)){
  if(period&&period!=='full_time'){
   return {type:'period-counter',scope:period,event,
    cardColor:contract?.cardColor??null,
    acceptedSources:['ZIZOBET_PERIOD_RESULT','ZIZOBET_DASHBOARD_PHASE_COUNTERS','VERIFIED_PHASE_TIMELINE']};
  }
  return {type:'final-counter',scope:'full_time',event,
   cardColor:contract?.cardColor??null,
   acceptedSources:['ZIZOBET_FINAL_STATISTICS','ZIZOBET_DASHBOARD_FINAL_COUNTERS','ZIZOBET_COMPLETE_TIMELINE']};
 }
 if(EVENT_SEQUENCE_KINDS.has(contract?.kind)){
  return {type:'event-sequence',scope:period??'full_time',event,
   acceptedSources:['ZIZOBET_TIMELINE','ZIZOBET_STABLE_DASHBOARD_DELTAS','VERIFIED_SECONDARY_CHRONOLOGY']};
 }
 if(EVENT_WINDOW_KINDS.has(contract?.kind)||contract?.startExclusive===true||
    contract?.fromMinute!=null||contract?.toMinute!=null){
  return {type:'event-window',scope:period??'match_window',event,
   acceptedSources:['ZIZOBET_TIMELINE','ZIZOBET_DASHBOARD_CLOCKED_DELTAS','VERIFIED_SECONDARY_CHRONOLOGY']};
 }
 if(contract?.kind==='half-first-event'){
  return {type:'event-sequence',scope:'first_half',event,
   acceptedSources:['ZIZOBET_TIMELINE','ZIZOBET_STABLE_DASHBOARD_DELTAS']};
 }
 return {type:'final-score',scope:period??'full_time',event:'score',
  acceptedSources:['ZIZOBET_RESULT_FT','ZIZOBET_RESULT_HT']};
}

export function pendingEvidenceReason(line={},result=null) {
 const requirement=marketEvidenceRequirement(line);
 if(!result)return 'FINAL_RESULT_OR_LIVE_FACTS_UNVERIFIED';
 if(requirement.type==='penalty-result')return 'PENALTY_SHOOTOUT_RESULT_UNVERIFIED';
 if(requirement.type==='player-event')return 'PLAYER_IDENTITY_OR_PARTICIPATION_UNVERIFIED';
 if(requirement.type==='goal-attribution')return 'GOAL_ATTRIBUTION_UNVERIFIED';
 if(requirement.type==='event-sequence'){
  return requirement.scope==='first_half'
   ?'FIRST_HALF_EVENT_PHASE_OR_COVERAGE_UNVERIFIED'
   :'EVENT_ORDER_OR_COVERAGE_UNVERIFIED';
 }
 if(requirement.type==='event-window')return 'EVENT_TIME_OR_PHASE_UNVERIFIED';
 if(requirement.type==='period-result'||requirement.type==='period-counter')
  return 'PERIOD_RESULT_OR_STATISTICS_UNVERIFIED';
 if(requirement.type==='final-counter'){
  if(requirement.event==='card'&&requirement.cardColor)return 'CARD_COLOR_OR_TIMELINE_UNVERIFIED';
  return 'FINAL_COUNTER_EVIDENCE_UNVERIFIED';
 }
 return 'FINAL_RESULT_OR_LIVE_FACTS_UNVERIFIED';
}
