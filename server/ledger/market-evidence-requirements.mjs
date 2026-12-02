const FINAL_COUNTER_KINDS=new Set(['over','under','exact','atLeast','range','team-total-goals']);
const EVENT_SEQUENCE_KINDS=new Set([
 'sequence','race','nth-time','team-nth-time','lead-up','last-event',
 'half-first-event','half-last-event','half-race','half-next-event',
 'window-first-event','multi-corners','card-comparison'
]);
const EVENT_WINDOW_KINDS=new Set([
 'window','interval-result','interval-leader','window-total','window-parity','interval-handicap'
]);
const PLAYER_EVENT_KINDS=new Set([
 'player-goal','player-ordinal-goal','player-goal-special','player-card'
]);
const PERIOD_SCORE_KINDS=new Set(['period-goal-total','half-combo']);
const PERIOD_COUNTER_KINDS=new Set(['half-total','half-exact-count','half-parity']);
const normalizePeriod=value=>{
 const token=String(value??'').trim().toLowerCase().replace(/[^a-z0-9]/g,'');
 if(['1','1h','h1','first','firsthalf','1sthalf','period1','ht','halftime'].includes(token))return 'first_half';
 if(['2','2h','h2','second','secondhalf','2ndhalf','period2'].includes(token))return 'second_half';
 if(['3','et','aet','extratime','extratime1','extratime2','overtime',
  'firsthalfofextratime','secondhalfofextratime','extra1','extra2'].includes(token))return 'extra_time';
 if(['4','penalty','penalties','shootout','penaltyshootout','penaltyshootoutphase',
  'penaltytime','awaitingpenalty','awaitingpenalties'].includes(token))return 'penalties';
 if(['5','afterextratime','includingextratime','postextratime'].includes(token))return 'after_extra_time';
 if(['ft','full','fulltime','90','regular','regulartime','normaltime'].includes(token))return 'full_time';
 if(['both','bothhalves','eachhalf','bothperiods'].includes(token))return 'both_halves';
 return null;
};
const normalizeEvent=value=>{
 const token=String(value??'').trim().toLowerCase().replace(/[^a-z]/g,'');
 if(['goal','goals'].includes(token))return 'goal';
 if(['corner','corners'].includes(token))return 'corner';
 if(['card','cards','booking','bookings'].includes(token))return 'card';
 if(['foul','fouls'].includes(token))return 'foul';
 if(['offside','offsides'].includes(token))return 'offside';
 return null;
};
const parseContract=line=>{
 let contract=line?.live_contract??line?.accepted_contract??null;
 if(typeof contract==='string'){try{contract=JSON.parse(contract);}catch{return null;}}
 return contract&&typeof contract==='object'?contract:null;
};
const resultSources=['ZIZOBET_RESULT_FT','ZIZOBET_RESULT_HT'];
const counterSources=['ZIZOBET_FINAL_STATISTICS','ZIZOBET_DASHBOARD_FINAL_COUNTERS','ZIZOBET_COMPLETE_TIMELINE'];
const periodSources=['ZIZOBET_PERIOD_RESULT','ZIZOBET_DASHBOARD_PHASE_COUNTERS','VERIFIED_PHASE_TIMELINE'];
const sequenceSources=['ZIZOBET_TIMELINE','ZIZOBET_STABLE_DASHBOARD_DELTAS','VERIFIED_SECONDARY_CHRONOLOGY'];
const windowSources=['ZIZOBET_TIMELINE','ZIZOBET_DASHBOARD_CLOCKED_DELTAS','VERIFIED_SECONDARY_CHRONOLOGY'];

/**
 * Classifies every supported event contract into the evidence it consumes.
 * Unknown kinds deliberately remain unmapped rather than silently becoming
 * a final-score market.
 */
export function marketEvidenceRequirement(line={}) {
 const contract=parseContract(line);
 const kind=String(contract?.kind??'');
 const name=String(line?.market_name??line?.marketName??'').trim().toLowerCase();
 const titlePeriod=/\b(?:after\s+(?:the\s+)?extra\s+time|including\s+(?:the\s+)?extra\s+time)\b/.test(name)
  ?'after_extra_time'
  :/\b(?:penalt(?:y|ies)\s*(?:shoot\s*out|time|kicks?)|shootout)\b/.test(name)
   ?'penalties'
   :/\b(?:extra\s*time|overtime|aet)\b/.test(name)?'extra_time':null;
 const period=titlePeriod??normalizePeriod(contract?.half??contract?.period??contract?.providerPeriod??line?.period);
 const event=normalizeEvent(contract?.event)??(
  /\b(?:corner|corners)\b/.test(name)?'corner':
  /\b(?:card|cards|booking|bookings)\b/.test(name)?'card':
  /\b(?:foul|fouls)\b/.test(name)?'foul':
  /\b(?:goal|goals|scor|btts|both teams)\b/.test(name)?'goal':null
 );
 if((period==='penalties'&&
     (event==='goal'||/\b(?:winning\s+margin|match\s+result|penalty\s+result)\b/i.test(name)))||
    /\bpenalt(?:y|ies)\s*(?:winning\s+margin|match\s+result)\b/i.test(name)){
  return {type:'penalty-result',scope:'penalties',event:'penalty',
   acceptedSources:['ZIZOBET_PENALTY_RESULT']};
 }
 if(PLAYER_EVENT_KINDS.has(kind)||/\b(?:player|scorer|assists?)\b/.test(name)){
  return {type:'player-event',scope:'individual-event',event:event??'goal',
   acceptedSources:['ZIZOBET_TIMELINE','VERIFIED_SUPPLEMENTAL_PLAYER_EVENT']};
 }
 if(contract?.ownGoal===true||contract?.penalty===true||contract?.requiresGoalAttribution===true){
  return {type:'goal-attribution',scope:'individual-event',event:'goal',
   acceptedSources:['ZIZOBET_TIMELINE','VERIFIED_SUPPLEMENTAL_EVENT_ATTRIBUTION']};
 }
 if(EVENT_SEQUENCE_KINDS.has(kind)){
  return {type:'event-sequence',
   scope:kind==='half-first-event'||kind==='card-comparison'&&contract?.half===1?'first_half':period??'full_time',event,
   acceptedSources:sequenceSources};
 }
 if(EVENT_WINDOW_KINDS.has(kind)||contract?.startExclusive===true||
    contract?.fromMinute!=null||contract?.toMinute!=null){
  return {type:'event-window',scope:period??'match_window',event,
   acceptedSources:windowSources};
 }
 if(PERIOD_SCORE_KINDS.has(kind)){
  if(['corner','card','foul'].includes(event)){
   return {type:'period-counter',scope:period??'match_period',event,
    acceptedSources:periodSources};
  }
  return {type:'period-result',scope:period??'match_period',event:event??'goal',
   acceptedSources:['ZIZOBET_HT_RESULT','ZIZOBET_DASHBOARD_PHASE_COUNTERS','ZIZOBET_FT_PLUS_HT']};
 }
 if(PERIOD_COUNTER_KINDS.has(kind)){
  // Goal odd/even is a period-score market, not an individual goal sequence.
  // HT score (or FT minus HT for 2H) is sufficient once that result is verified.
  if(kind==='half-parity'&&event==='goal')return {
   type:'period-result',scope:period??'match_period',event:'goal',
   acceptedSources:['ZIZOBET_HT_RESULT','ZIZOBET_DASHBOARD_PHASE_COUNTERS','ZIZOBET_FT_PLUS_HT']
  };
  if(!['corner','card','foul'].includes(event)){
   return {type:'unmapped',scope:period??'match_period',event,
    reason:'PERIOD_COUNTER_REQUIRES_KNOWN_STATISTIC',
    acceptedSources:[]};
  }
  return {type:'period-counter',scope:period??'match_period',event,
   cardColor:contract?.cardColor??null,acceptedSources:periodSources};
 }
 if(kind==='corner-comparison'){
  const periodMode=period&&period!=='full_time'||
   ['half-full-result','most-half','wins-both','period-result'].includes(contract?.mode);
  return {
   type:periodMode?'period-counter':'final-counter',
   scope:periodMode?(period??'both_halves'):'full_time',
   event:'corner',
   acceptedSources:periodMode?periodSources:counterSources
  };
 }
 if(kind==='score-handicap'){
  if(['corner','card','foul'].includes(event)){
   return period&&period!=='full_time'
    ?{type:'period-counter',scope:period,event,acceptedSources:periodSources}
    :{type:'final-counter',scope:'full_time',event,acceptedSources:counterSources};
  }
  return period&&period!=='full_time'
   ?{type:'period-result',scope:period,event:'goal',
      acceptedSources:['ZIZOBET_HT_RESULT','ZIZOBET_DASHBOARD_PHASE_COUNTERS','ZIZOBET_FT_PLUS_HT']}
   :{type:'final-score',scope:'full_time',event:'score',acceptedSources:resultSources};
 }
 if(FINAL_COUNTER_KINDS.has(kind)){
  const counterEvent=event??(kind==='team-total-goals'?'goal':null);
  if(!['goal','corner','card','foul'].includes(counterEvent)){
   return {type:'unmapped',scope:period??'full_time',event:counterEvent,
    reason:'COUNTER_CONTRACT_REQUIRES_KNOWN_STATISTIC',acceptedSources:[]};
  }
  if(period&&period!=='full_time'){
   return {type:'period-counter',scope:period,event:counterEvent,
    cardColor:contract?.cardColor??null,acceptedSources:periodSources};
  }
  return {type:'final-counter',scope:'full_time',event:counterEvent,
   cardColor:contract?.cardColor??null,acceptedSources:counterSources};
 }
 if(kind==='half-first-event'){
  return {type:'event-sequence',scope:'first_half',event,
   acceptedSources:sequenceSources};
 }
 if(PERIOD_SCORE_KINDS.has(kind)||PERIOD_COUNTER_KINDS.has(kind)){
  return {type:'unmapped',scope:period??'match_period',event,
   reason:'PERIOD_CONTRACT_REQUIRES_KNOWN_STATISTIC',acceptedSources:[]};
 }
 if(['1x2','match result','full time result','double chance','correct score','btts','both teams to score','odd/even'].some(token=>name.includes(token))){
  return {type:'final-score',scope:'full_time',event:'score',acceptedSources:resultSources};
 }
 return {type:'unmapped',scope:period??'full_time',event,
  reason:contract?'UNSUPPORTED_CONTRACT_KIND':'MISSING_LIVE_CONTRACT',
  acceptedSources:[]};
}

export function pendingEvidenceReason(line={},result=null) {
 const requirement=marketEvidenceRequirement(line);
 if(!result)return 'FINAL_RESULT_OR_LIVE_FACTS_UNVERIFIED';
 if(requirement.type==='unmapped')return 'NO_SETTLEMENT_RULE';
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
