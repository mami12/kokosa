import {isBoardOddsRow} from './ledger/board-projection.mjs';
import {isRetiredPlayerOfferMarket} from './market-policy.mjs';
import {CACHE,META,get,decode,startMqtt} from './zizobet/transport.mjs';
import {rowOf,infoOf,oddsOf,isZizoId,OFFSET,mergeDashboardCounterPair} from './zizobet/normalize.mjs';
import {rankCompetitionRow} from './football-competitions.mjs';
import {collectEventEvidence} from './zizobet/event-collector.mjs';
import {zizobetStatisticsEventRows} from './zizobet/statistics-events-source.mjs';
import {evaluateZizobetWatchdog} from './zizobet/watchdog-policy.mjs';
import {archiveZizobetMatchHistory} from './ledger/zizobet-match-history.mjs';
import {providerTimeline,inheritEventPlayers,mergeProviderTimeline} from './live-event-timeline.mjs';
import {normalizeLiveFrame} from './ledger/live-observation-store.mjs';
import {classifyZizobetPhase,isAwaitingZizobetPenalty,isFinalZizobetMatch,shouldProcessFinalHistoryDetail} from './zizobet/status.mjs';
export {classifyZizobetPhase,isAwaitingZizobetPenalty,isFinalZizobetMatch,shouldProcessFinalHistoryDetail} from './zizobet/status.mjs';

// Keep checking the native event list briefly after FT: providers can publish
// stoppage-time incidents or timeline corrections after their first final frame.
const POST_FINAL_HISTORY_GRACE_MS=Math.max(10*60_000,Number(process.env.ZIZO_POST_FINAL_HISTORY_GRACE_MS)||45*60_000);


/** Keep polling frequently while providers publish late stoppage-time events.
 * After ten minutes, back off without ending the post-FT recovery window.
 */
export function postFinalHistoryRetryDelay(elapsedMs,intervalMs=60000,attempts=1){
 const interval=Math.max(30000,Number(intervalMs)||60000);
 const elapsed=Math.max(0,Number(elapsedMs)||0);
 if(elapsed>=POST_FINAL_HISTORY_GRACE_MS)return Math.max(300000,interval*5);
 const count=Math.max(1,Math.floor(Number(attempts)||1));
 if(count<=10)return 6000;
 if(count<=20)return 15000;
 if(count<=40)return 30000;
 return interval;
}
/** Live Dashboard deltas get two bounded Timeline retries before normal polling. */
export function liveTimelineRetryDelay(attempts,intervalMs=60000){
 const interval=Math.max(30000,Number(intervalMs)||60000);
 const count=Math.max(1,Math.floor(Number(attempts)||1));
 if(count===1)return 10000;
 if(count===2)return 25000;
 return interval;
}
/** Compare the native event list with the aggregate counters in the same Zizobet snapshot.
 * A mismatch triggers a bounded re-fetch; it never fabricates an event.
 */
export function timelineCounterMismatches(data){
 if(!data?.Match||typeof data.Match!=='object')return [];
 const frame=normalizeLiveFrame(data);
 const kinds=['goal','corner','card','foul'];
 // A score/stat snapshot without TimeLines is still a missing timeline when
 // it reports one or more incidents. It must enter the short retry path.
 if(!frame.eventListAvailable){
  return kinds.filter(kind=>{
   const pair=frame.teams?.[kind];
   return Number.isSafeInteger(pair?.home)&&Number.isSafeInteger(pair?.away)&&
    (pair.home+pair.away)>0;
  });
 }
 return kinds.filter(kind=>{
  const pair=frame.teams?.[kind];
  if(!Number.isSafeInteger(pair?.home)||!Number.isSafeInteger(pair?.away))return false;
  const events=frame.events.filter(event=>event.type===kind);
  const mismatch=events.filter(event=>event.team==='home').length!==pair.home||
   events.filter(event=>event.team==='away').length!==pair.away;
  return mismatch||frame.rawTimelineTruncated&&(pair.home+pair.away)>0;
 });
}
export function newlyConfirmedHistoryKinds(previous=[],current=[]){
 const before=new Set(Array.isArray(previous)?previous:[]);
 return [...new Set(Array.isArray(current)?current:[])].filter(kind=>!before.has(kind));
}
export {isZizoId};
export function startZizoFeed({onMatch,onInfo,onOdds,onStatus,onCycle,onMarketDefinitions=()=>{},onFixtureDiscovered=()=>{},onHistoryConfirmed=()=>{},onDashboardObservation=()=>{},selectRows=r=>r,getWatchedIds=()=>[],request=get,connectMqtt=startMqtt,autoStart=true,now=()=>Date.now(),transitionGraceMs=120000,retentionMs=21600000,historyEnabled=autoStart,archiveHistory=archiveZizobetMatchHistory}={}){
 const meta={teams:new Map(),regions:new Map(),champs:new Map(),liveMarkets:new Map(),preMarkets:new Map(),positions:new Map(),statuses:new Map()};
 const footballLiveMarkets=new Map();
 const state={provider:'ZIZOBET',transport:'MQTT cache invalidations + HTTP snapshots',running:false,cycles:0,syncedAt:null,lastError:null,received:0,kept:0,paused:false,pauses:0,resumes:0,watchdogRecoveries:0,lastWatchdogRecoveryAt:null};
 const games=new Map(),quotes=new Map(),focused=new Map(),focusAttemptAt=new Map(),inflight=new Map(),dirty=new Set(),versions=new Map(),fullObserved=new Map(),watchedSnapshotAt=new Map(),transitions=new Map(),historyPollAt=new Map(),historyFtStartedAt=new Map(),historyFtAttempts=new Map(),historyConfirmedKinds=new Map(),historyMismatchAttempts=new Map(),headerEventSignals=new Map(),eventRefreshIds=new Set(),historyBootstrapIds=new Set(),historyBootstrapNextAt=new Map();let stopped=false,work=Promise.resolve(),mqtt,catalogAt=0,revision=0,tickGeneration=0,tickStartedAt=0,tickProgressAt=0,flushGeneration=0,flushingStartedAt=0,flushProgressAt=0,lastWatchdogAt=0;
 const queue=fn=>{const p=work.then(()=>stopped||state.paused?undefined:fn());work=p.catch(e=>{state.lastError=e.message;});return p;};
 const headerEventSignal=(row,game,previousSignal=null)=>{
  const parsed=value=>{try{return value==null?null:JSON.parse(value);}catch{return null;}};
  const previousPhase=parsed(previousSignal?.phase);
  const previousScore=parsed(previousSignal?.score);
  const previousFeedStatus=parsed(previousSignal?.feedStatus);
  const providerStatus=Number(game.EventStatus??game.MatchStatusID);
  const statusName=meta.statuses.get('1_'+providerStatus)??'';
  const awaitingPenaltyPhase=!statusName&&isAwaitingZizobetPenalty(previousFeedStatus);
  const info=infoOf(row,game,meta,{penaltyPhase:previousPhase==='penalties',
   awaitingPenaltyPhase}),signal={};
  if(Number.isFinite(providerStatus))signal.providerStatus=providerStatus;
  if(typeof info.feedStatus==='string'&&info.feedStatus.trim())
   signal.feedStatus=info.feedStatus.trim().toLowerCase();
  const rawClock=String(game.MatchTimeExtended??'').match(/^(\d{1,3}):([0-5]\d)$/);
  const clockMinute=rawClock?Number(rawClock[1])+Number(rawClock[2])/60:
   game.MatchTime==null?null:Number(game.MatchTime);
  if(Number.isFinite(clockMinute)&&clockMinute>=0)
   signal.clock={minute:Math.floor(clockMinute),second:rawClock?Number(rawClock[2]):null};
  const phase=classifyZizobetPhase({phaseLabel:statusName,feedStatus:info.feedStatus,
   clockMinute,previousPhase});
  signal.phase=phase;
  const rawScore=info.penaltyShootoutScore??
   (Number.isSafeInteger(info.homeScore)&&Number.isSafeInteger(info.awayScore)
    ?{home:info.homeScore,away:info.awayScore}:null);
  if(phase==='penalties'){
   // Before the phase transition, the regular score is stored as [home, away].
   // Normalize that previous sample before deriving the separate shootout
   // counter, otherwise the first penalty frame can accidentally use the
   // shootout scoreboard as its own baseline.
   const previousRegularScore=Array.isArray(previousScore)
    ?{home:Number(previousScore[0]),away:Number(previousScore[1])}
    :previousScore&&['home','away'].every(side=>Number.isSafeInteger(Number(previousScore[side])))
     ?{home:Number(previousScore.home),away:Number(previousScore.away)}:null;
   const rowRegularScore=Number.isSafeInteger(row.home_score)&&Number.isSafeInteger(row.away_score)
    ?{home:Number(row.home_score),away:Number(row.away_score)}:null;
   const base=previousRegularScore??rowRegularScore??rawScore;
   if(base&&rawScore&&['home','away'].every(side=>
      Number.isSafeInteger(Number(base[side]))&&Number.isSafeInteger(Number(rawScore[side]))&&
      Number(rawScore[side])>=Number(base[side]))){
    signal.score={home:Number(base.home),away:Number(base.away)};
    signal.penaltyBaseScore=signal.score;
    signal.penaltyScore={home:Number(rawScore.home)-Number(base.home),
     away:Number(rawScore.away)-Number(base.away)};
   }else if(base&&['home','away'].every(side=>Number.isSafeInteger(Number(base[side])))){
    signal.score={home:Number(base.home),away:Number(base.away)};
   }
  }else if(Number.isSafeInteger(info.homeScore)&&Number.isSafeInteger(info.awayScore)){
   signal.score=[info.homeScore,info.awayScore];
  }
  if(Array.isArray(info.periodsScore))
   signal.periodScores=info.periodsScore.map(value=>[value.t1,value.t2]);
  for(const side of ['home','away']){
   for(const field of ['corners','yellow','red','fouls']){
    const value=info.stats?.[side]?.[field];
    if(Number.isSafeInteger(value))signal['stats:'+side+':'+field]=value;
   }
  }
  return signal;
 };
 const observeHeaderEvents=(id,row,game,{updateSignal=true,triggerRefresh=true}={})=>{
  const previous=headerEventSignals.get(id),incoming=headerEventSignal(row,game,previous);
  const previousValue=key=>{
   if(!previous||previous[key]==null)return null;
   try{return JSON.parse(previous[key]);}catch{return null;}
  };
  let changed=false;
  // Clock seconds are retained for the user-facing timer, but they are not
  // an incident change and must not force a full Timeline refresh every poll.
  if(previous)for(const [key,value] of Object.entries(incoming))
   if(key!=='clock'&&previous[key]!==JSON.stringify(value)){changed=true;break;}
  const previousClock=previousValue('clock');
  const next={...(previous??{})};
  for(const [key,value] of Object.entries(incoming))next[key]=JSON.stringify(value);
  if(updateSignal){
   headerEventSignals.delete(id);
   headerEventSignals.set(id,next);
   if(headerEventSignals.size>3000)headerEventSignals.delete(headerEventSignals.keys().next().value);
  }
  if(triggerRefresh&&previous&&changed){
   eventRefreshIds.add(id);
   historyMismatchAttempts.delete(id);
   historyPollAt.set(id,0);
  }

  const status=Number(game.EventStatus??game.MatchStatusID);
  const finished=isFinalZizobetMatch(game,incoming.feedStatus);
  const observedClock=incoming.clock??(finished?previousClock:null);
  // Capture every live Dashboard snapshot from the first live poll.
  // Do not gate chronology on minute 88: late events are only the most visible failure.
  if(row.status!=='live'&&!finished)return;
  const changes=[];
  const pushChange=(kind,team,beforeCount,afterCount,cardColor=null)=>{
   const before=Number(beforeCount),after=Number(afterCount);
   if(!Number.isSafeInteger(before)||before<0||!Number.isSafeInteger(after)||after<0||before===after)return;
   changes.push({kind,team,cardColor,beforeCount:before,afterCount:after,delta:after-before});
  };
  const oldScore=previousValue('score'),newScore=incoming.score;
  if(Array.isArray(oldScore)&&Array.isArray(newScore)){
   pushChange('goal','home',oldScore[0],newScore[0]);
   pushChange('goal','away',oldScore[1],newScore[1]);
  }
  for(const team of ['home','away']){
   for(const field of ['corners','yellow','red','fouls']){
    const key='stats:'+team+':'+field;
    const before=previousValue(key),after=incoming[key];
    if(after==null||before==null)continue;
    if(field==='corners')pushChange('corner',team,before,after);
    else pushChange('card',team,before,after,field==='yellow'?'yellow':'red');
   }
  }
  const pair=prefix=>mergeDashboardCounterPair({
   home:incoming['stats:home:'+prefix],away:incoming['stats:away:'+prefix]
  },{
   home:previousValue('stats:home:'+prefix),away:previousValue('stats:away:'+prefix)
  });
  const score=Array.isArray(incoming.score)?{home:incoming.score[0],away:incoming.score[1]}:incoming.score&&['home','away'].every(side=>Number.isSafeInteger(incoming.score[side]))?{home:incoming.score.home,away:incoming.score.away}:null;
  const yellow=pair('yellow'),red=pair('red'),corners=pair('corners'),fouls=pair('fouls');
  const card=yellow&&red?{home:yellow.home+red.home,away:yellow.away+red.away}:null;
  const payload={
   matchId:Number(row.match_id),source:'zizobet-dashboard',
   homeTeam:row.home??null,awayTeam:row.away??null,
   baselineMissing:!previous,
   observedAt:new Date(now()).toISOString(),
   observedClock:observedClock?{minute:observedClock.minute,second:observedClock.second??null}:null,
   phase:incoming.phase??null,feedStatus:incoming.feedStatus??null,
   finished,score,penaltyScore:incoming.penaltyScore??null,penaltyBaseScore:incoming.penaltyBaseScore??null,counters:{
    ...(corners?{corner:corners}:{}),...(yellow?{yellow}:{}),
    ...(red?{red}:{}),...(card?{card}:{}),...(fouls?{foul:fouls}:{})
   },
   changes
  };
  Promise.resolve().then(()=>onDashboardObservation(payload)).catch(error=>
   console.warn('[zizobet] Dashboard observation archive:',row.match_id,error?.message));
 };
 const archiveMarketDefinitions=()=>{
  // Prematch definitions come from getprematchmarketsbysport(...,1), an
  // explicitly football-scoped dictionary. Live definitions are admitted
  // only after their native IDs are actually quoted by a Sport=1 fixture.
  const definitions=[
   ...[...footballLiveMarkets].map(([id,definition])=>({
    provider:'ZIZOBET',sportId:1,scope:'LIVE',id,
    name:definition.Name??definition.name??definition.nm,definition
   })),
   ...[...meta.preMarkets].map(([id,definition])=>({
    provider:'ZIZOBET',sportId:1,scope:'PREMATCH',id,
    name:definition.Name??definition.name??definition.nm,definition
   }))
  ].filter(def=>def.name&&!isRetiredPlayerOfferMarket({name:def.name}));
  if(!definitions.length)return;
  void Promise.resolve().then(()=>onMarketDefinitions(definitions))
   .catch(e=>console.warn('[zizobet] football market catalog archive:',e.message));
 };
 const quoteMarketName=quote=>{
  const nested=quote?.market&&typeof quote.market==='object'?quote.market:{};
  const value=quote?.marketName??quote?.market_name??quote?.marketTitle??quote?.market_title??
   quote?.mn??nested.Name??nested.name??nested.nm??(typeof quote?.market==='string'?quote.market:null);
  return typeof value==='string'?String(value).trim():'';
 };
 const rememberFootballLiveMarkets=quotes=>{
  let changed=false;
  for(const quote of quotes??[]){
   const id=Number(quote?.mid??quote?.marketId??quote?.market_id);
   if(!Number.isSafeInteger(id)||id<=0)continue;
   let definition=meta.liveMarkets.get(id);
   // A football quote can carry its own title even when the shared dictionary
   // omitted this market ID. Hydrate the per-match definition from that native
   // title so the offer can be normalized and archived instead of discarded.
   if(!definition){
    const name=quoteMarketName(quote);
    if(name){definition={ID:id,Name:name};meta.liveMarkets.set(id,definition);}
   }
   if(!definition)continue;
   const previous=footballLiveMarkets.get(id);
   if(!previous||JSON.stringify(previous)!==JSON.stringify(definition)){
    footballLiveMarkets.set(id,definition);changed=true;
   }
  }
  return changed;
 };
 const rememberFootballPrematchMarkets=quotes=>{
  let changed=false;
  for(const quote of quotes??[]){
   const id=Number(quote?.mid??quote?.marketId??quote?.market_id);
   if(!Number.isSafeInteger(id)||id<=0||meta.preMarkets.has(id))continue;
   const name=quoteMarketName(quote);
   if(!name)continue;
   meta.preMarkets.set(id,{ID:id,Name:name});
   changed=true;
  }
  if(changed)archiveMarketDefinitions();
  return changed;
 };
 const mainQuotes=(quotes,live)=>(quotes??[]).filter(q=>{
  const id=Number(q.mid??q.marketId??q.market_id),def=(live?meta.liveMarkets:meta.preMarkets).get(id);
  const name=(live&&id===602)||(!live&&id===448)?'Full Time Result':
   (live&&id===603)||(!live&&id===537)?'Total Goals':
   def?.Name??def?.name??def?.nm??quoteMarketName(q);
  return isBoardOddsRow({market_name:name,period:/\b(?:half|period)\b/i.test(name)?1:0});
 });
 const normalizeQuotes=(row,list,live,open,{full=false}={})=>{
  const diagnostics={};
  const normalized=oddsOf(row,list,meta,live,open,diagnostics);
  if(full&&['missingMarketId','missingMarketDefinition','missingMarketName','missingOutcomeLabel','missingOutcomeId'].some(key=>diagnostics[key])){
   console.warn('[zizobet] full market snapshot contains quotes without enough native metadata',{
    matchId:row.match_id,service:live?'LIVE':'PREMATCH',rawQuotes:diagnostics.rawQuotes??0,
    normalizedRows:diagnostics.normalizedRows??0,
    missingMarketId:diagnostics.missingMarketId??0,
    missingMarketDefinition:diagnostics.missingMarketDefinition??0,
    missingMarketName:diagnostics.missingMarketName??0,
    missingOutcomeLabel:diagnostics.missingOutcomeLabel??0,
    missingOutcomeId:diagnostics.missingOutcomeId??0
   });
  }
  return normalized;
 };
 async function publish(row,game,rows,{complete=false,startedAt=++revision}={}){
  if(startedAt<(versions.get(row.match_id)??0))return;versions.set(row.match_id,startedAt);
  const entry=games.get(Number(row.raw?.nativeId));
  const eventRows=zizobetStatisticsEventRows(game);
  const received=providerTimeline(row.match_id,eventRows,game);
  const previousTimeline=entry?.row?.raw?.eventTimeline??row.raw?.eventTimeline;
  let timeline;
  if(Array.isArray(received)){
   // A partially populated or delayed TimeLines response must not wipe the
   // last observed goal/corner/card. Replace only kinds reconciled to this
   // exact Zizobet snapshot's counters.
   const frame=normalizeLiveFrame({Match:game,
    ...(Array.isArray(eventRows)?{TimeLines:eventRows}:{})});
   const verifiedKinds=['goal','corner','card','foul']
    .filter(kind=>frame.coverage?.[kind+'Through']!=null);
   const incoming=inheritEventPlayers(received,previousTimeline);
   timeline=mergeProviderTimeline(previousTimeline,incoming,{
    verifiedKinds,rawTimelineTruncated:frame.rawTimelineTruncated
   });
  }else timeline=previousTimeline;
  if(Array.isArray(timeline))row={...row,raw:{...row.raw,eventTimeline:timeline}};
  if(entry)entry.row=row;
  await onMatch(row);const previousSignal=headerEventSignals.get(Number(row.raw?.nativeId));const previousPhase=(()=>{try{return JSON.parse(previousSignal?.phase??'null');}catch{return null;}})();const info=infoOf(row,game,meta,{penaltyPhase:previousPhase==='penalties'});if(Array.isArray(row.raw?.eventTimeline))info.events=row.raw.eventTimeline;await onInfo(info);
  if(entry&&info.hasOpenOdds!==undefined)entry.pricesSuspended=info.hasOpenOdds===false;
  const old=quotes.get(row.match_id)??new Map(),key=r=>r.marketKey+'|'+r.line+'|'+r.outcomeKey,present=new Set(rows.map(key));
  if(complete)for(const[k,r]of old)if((complete===true||isBoardOddsRow({market_name:r.marketName,period:r.period}))&&!present.has(k))rows.push({...r,price:null,suspended:true});
  for(const r of rows)old.set(key(r),r);quotes.set(row.match_id,old);if(rows.length)await onOdds(rows);
  return row;
 }
 async function suspend(entry){
  if(entry.pricesSuspended===true)return;entry.pricesSuspended=true;
  await onInfo({matchId:entry.row.match_id,hasOpenOdds:false});
  const old=quotes.get(entry.row.match_id),rows=[...(old?.values()??[])].map(r=>({...r,suspended:true}));
  for(const r of rows)old.set(r.marketKey+'|'+r.line+'|'+r.outcomeKey,r);
  if(rows.length)await onOdds(rows);
 }
 function transition(id,entry){
  if(!transitions.has(id))transitions.set(id,{at:now(),next:0,failures:0});
  entry.transitionAt??=now();
 }
 const liveIds=()=>[...games.entries()].filter(([,e])=>e.live&&e.row.status!=='ended'&&now()-Math.max(e.seenAt??0,e.verifiedAt??0)<retentionMs).map(([id])=>id);
 async function metadata(){
  if(stopped||state.paused)return;
  const [teams,live,pre]=await Promise.all([request(META+'sport/getheader/teams/en'),request(META+'sport/getlivemarkets/en'),request(META+'prematch/getprematchmarketsbysport/en/,1,')]);
  if(stopped||state.paused)return;
  for(const t of teams??[])if(Number(t.Sport)===1)meta.teams.set(Number(t.ID),t);
  for(const s of live.StatusNames??[])meta.statuses.set(s.it,s.nm);for(const s of live.PositionNames??[])meta.positions.set(s.it,s.nm);
  // The full-game definition is richer than the global names dictionary.
  // A periodic metadata refresh must not replace its contract qualifiers.
  for(const m of live.MarketNames??[])if(!meta.liveMarkets.has(Number(m.it)))meta.liveMarkets.set(Number(m.it),{ID:Number(m.it),Name:m.nm});
  const definitions=Array.isArray(pre)?pre[0]:pre?.['1'];if(!definitions||Object.keys(definitions).length<10)throw Error('Full Zizobet market dictionary unavailable');
  for(const[id,m]of Object.entries(definitions))meta.preMarkets.set(Number(id),m);
  catalogAt=now();
  // The unscoped LIVE dictionary above is only for parsing quote titles.
  // Never archive all of it: it contains market IDs from other sports.
  archiveMarketDefinitions();
 }
 async function liveList(){
  if(stopped||state.paused)return;
  const startedAt=++revision,data=await request(CACHE+'live/headerformobilenew/en');if(!Array.isArray(data?.Games))throw Error('Invalid Zizobet live header');
  if(stopped||state.paused)return;
  for(const t of data.Teams??[])meta.teams.set(Number(t.ID),t);for(const r of data.Regions??[])meta.regions.set(Number(r.ID),r);for(const c of data.Championats??[])meta.champs.set(Number(c.ID),c);for(const m of data.mk??[])meta.liveMarkets.set(Number(m.ID),m);
  let footballDefinitionsChanged=false;
  const rows=[];
  // Do not put the entire fixture catalogue behind the global serial work queue.
  // A slow DB write for one fixture must not delay LIVE promotion for every other
  // fixture in the same header response. Each match still uses publish()'s
  // revision guard, while bounded parallelism protects the database.
  const processHeaderGame=async g=>{
   if(Number(g.Sport)!==1)return;
   const r=rankCompetitionRow(rowOf(g,meta,true));if(!r)return;
   if(rememberFootballLiveMarkets(g.hprs))footballDefinitionsChanged=true;
   const id=Number(g.ID),previous=games.get(id);
   const statusId=Number(g.EventStatus??g.MatchStatusID);
   const statusName=meta.statuses.get('1_'+statusId)??'';
   const priorSignal=headerEventSignals.get(id);
   let priorFeedStatus=null;
   try{priorFeedStatus=JSON.parse(priorSignal?.feedStatus??'null');}catch{}
   const effectiveStatusName=statusName||priorFeedStatus||'';
   r.status=isFinalZizobetMatch(g,effectiveStatusName)?'ended':'live';rows.push(r);
   if(previous?.live&&(previous.row.status==='ended'||startedAt<(versions.get(r.match_id)??0)))return;
   if(Array.isArray(previous?.row?.raw?.eventTimeline))r.raw={...r.raw,eventTimeline:previous.row.raw.eventTimeline};
   const hadLive=previous?.live;
   if(historyEnabled&&!hadLive){historyBootstrapIds.add(id);historyBootstrapNextAt.set(id,0);}
   // For a newly discovered live fixture, wait for its immediate full detail
   // snapshot before archiving the first Dashboard baseline. The lightweight
   // header may not include every counter yet. If history archiving is disabled,
   // preserve the ordinary header-observation behavior.
   if(!historyEnabled||hadLive&&!historyBootstrapIds.has(id))observeHeaderEvents(id,r,g);
   const entry=previous??{};entry.row=r;entry.raw={...entry.raw,...g};entry.live=true;
   entry.seenAt=now();delete entry.transitionAt;transitions.delete(id);games.set(id,entry);
   if(hadLive&&fullObserved.has(id)&&r.status!=='ended'){
    const open=entry.pricesSuspended!==true&&infoOf(r,g,meta).hasOpenOdds!==false&&r.status!=='ended';
    await publish(r,open?g:{...g,LiveBetStatus:false},
     oddsOf(r,mainQuotes(g.hprs,true),meta,true,open),
     {complete:'board',startedAt});
    return;
   }
   await publish(r,g,oddsOf(r,g.hprs,meta,true,
    infoOf(r,g,meta).hasOpenOdds!==false&&r.status!=='ended'),
    {complete:!hadLive,startedAt:hadLive?startedAt:++revision});
  };
  const headerGames=(data.Games??[]).filter(g=>Number(g.Sport)===1);
  const headerConcurrency=Math.max(1,Math.min(24,
   Math.trunc(Number(process.env.ZIZO_HEADER_PUBLISH_CONCURRENCY)||12)));
  for(let i=0;i<headerGames.length;i+=headerConcurrency){
   const results=await Promise.allSettled(headerGames.slice(i,i+headerConcurrency).map(processHeaderGame));
   for(const result of results)if(result.status==='rejected')
    state.lastError=result.reason?.message??'Zizobet header fixture publish failed';
  }
  const present=new Set(headerGames.map(g=>Number(g.ID)));
  const stale=[];
  for(const[id,e]of games)if(e.live&&!present.has(id)&&e.row.status!=='ended'){
   if(now()-Math.max(e.seenAt??0,e.verifiedAt??0)>=retentionMs)continue;
   if(now()-(fullObserved.get(id)??-Infinity)>30000)stale.push(e);
   dirty.add('live/gamenew/'+id);
  }
  await Promise.allSettled(stale.map(suspend));
  state.live=liveIds().length;await onCycle?.(state);
  mqtt?.setLiveIds(liveIds());
  if(footballDefinitionsChanged)archiveMarketDefinitions();
  // Full live snapshots carry verified corners/cards and the event timeline.
    const liveRefreshMs=Math.max(30000,Number(process.env.ZIZO_LIVE_REFRESH_MS)||60000);
    for(const r of rows)if(focused.get(Number(r.raw.nativeId))>now()&&now()-(fullObserved.get(Number(r.raw.nativeId))??0)>=liveRefreshMs)dirty.add('live/gamenew/'+r.raw.nativeId);
 }
 let pendingPre=[];
 async function prematchList(){
  if(stopped||state.paused)return;
  const data=await request(META+'sport/getheader/en');const sport=data?.EN?.Sports?.['1'];if(!sport)throw Error('Invalid Zizobet prematch header');
  if(stopped||state.paused)return;
  const raw=[];
  for(const region of Object.values(sport.Regions??{})){meta.regions.set(Number(region.ID),region);for(const champ of Object.values(region.Champs??{})){meta.champs.set(Number(champ.ID),champ);for(const g of Object.values(champ.GameSmallItems??{})){if(Number(g.ID)<=0)continue;raw.push({...g,Region:g.Region??g.region??region.ID,Champ:g.Champ??g.ch??champ.ID,Team1:g.t1,Team2:g.t2});}}}
  const present=new Set(raw.map(g=>Number(g.ID))),prepared=raw.map(g=>({g,row:rankCompetitionRow(rowOf(g,meta,false))})).filter(x=>x.row&&!games.get(Number(x.g.ID))?.live);
  // Preflight information from the provider's FULL PREMATCH catalog, not just
  // the fixtures published on the betting board. This callback is lightweight
  // and cannot write odds or cause synchronous external API requests.
  for(const item of prepared)try{onFixtureDiscovered(item.row);}catch(error){
   console.warn('[zizobet] prematch information watch:',error?.message);
  }
  const selected=new Set(selectRows(prepared.map(x=>x.row)).map(r=>r.match_id));
  await queue(async()=>{for(const {g,row}of prepared){if(!selected.has(row.match_id)||games.get(Number(g.ID))?.live)continue;transitions.delete(Number(g.ID));games.set(Number(g.ID),{row,raw:g,live:false});await onMatch(row);}
   for(const[id,e]of games)if(!e.live&&!selected.has(e.row.match_id)){
    // Actual removal may be the small gap between the two provider catalogs.
    // An admin-filtered fixture still present in prematch is closed normally.
    const start=Date.parse(e.row.start_at),nearKickoff=Number.isFinite(start)&&now()>=start-120000&&now()-start<retentionMs;
    if(!present.has(id)&&(nearKickoff||transitions.has(id))){transition(id,e);if(now()-e.transitionAt<transitionGraceMs){await suspend(e);continue;}}
    if(e.row.status!=='closed'){e.row={...e.row,status:'closed'};await publish(e.row,{...e.raw,s:1},[],{complete:true});}
   }
   state.received=raw.length;state.kept=selected.size+(state.live??0);state.cycles++;state.syncedAt=new Date(now()).toISOString();await onCycle?.(state);});
  pendingPre=[...selected].filter(id=>!quotes.has(id)).map(id=>id-OFFSET);
 }
 async function refreshPrematchBoard(ids){
  ids=[...new Set(ids.map(Number))].filter(id=>games.has(id)&&!games.get(id).live);
  if(!ids.length)return;
  const startedAt=++revision,result=await request(META+'prematch/getprematchgameall/en/319/?games=,'+ids.join(',')),list=decode(result?.game);
  if(!Array.isArray(list))throw Error('Invalid prematch board response');
  const wanted=new Set(ids);
  await queue(async()=>{for(const game of list){const id=Number(game.id),entry=games.get(id);if(!wanted.has(id)||!entry||entry.live)continue;
   const quotes=[];for(const[mid,values]of Object.entries(game.ev??{}))for(const[key,value]of Object.entries(values??{}))quotes.push({...value,id:key,mid});
   rememberFootballPrematchMarkets(quotes);
   await publish(entry.row,game,oddsOf(entry.row,mainQuotes(quotes,false),meta,false,infoOf(entry.row,game,meta).hasOpenOdds!==false),{complete:'board',startedAt});
  }});
 }
 async function refresh(id,{probeLive=false,full=false,historyOnly=false}={}){
  if(stopped||state.paused)return;
  if(inflight.has(Number(id))){await inflight.get(Number(id));if(full&&now()-(fullObserved.get(Number(id))??-Infinity)>=3000)return refresh(id,{probeLive,full});return;}
  const task=(async()=>{
   const startedAt=++revision;
   // Pending tickets need the complete incident snapshot, not every quote.
   const needsTicketEvidence=[...await getWatchedIds()].some(value=>Number(value)-OFFSET===Number(id));
   full=full||focused.get(Number(id))>now();
   if(full)focusAttemptAt.set(Number(id),now());
   let entry=games.get(Number(id)),recovered;
   if(!entry){recovered=await request(CACHE+'live/gamenew/'+Number(id));if(Number(recovered?.Match?.GameID)!==Number(id))throw Error('Pending result snapshot unavailable');const candidate=rowOf(recovered.Match,meta,true),row=rankCompetitionRow(candidate,{allowUnlisted:needsTicketEvidence});if(!row)throw Error('Pending match is outside the configured competition list');entry=games.get(Number(id))??{row,raw:recovered.Match,live:true};games.set(Number(id),entry);}
   if(entry&&!entry.live&&!probeLive&&!full)return refreshPrematchBoard([Number(id)]);
   if(!entry.live&&probeLive){
    const candidate=await request(CACHE+'live/gamenew/'+Number(id));
    if(Number(candidate?.Match?.GameID)!==Number(id)||!Array.isArray(candidate?.gmk)||!Number.isFinite(Number(candidate.Match.EventStatus))||Number(candidate.Match.EventStatus)<=0)throw Error('Live transition not confirmed');
    recovered=candidate;
   }
   if(entry.live||recovered){const data=recovered??await request(CACHE+'live/gamenew/'+Number(id));if(!data?.Match)throw Error('Missing live game snapshot');
    // Ended/suspended fixtures may have no market grid yet still provide goals,
    // corners and cards. Record that history without touching existing odds.
    if(!Array.isArray(data.gmk))historyOnly=true;if(Number(data.Match.GameID)!==Number(id))throw Error('Zizobet live identity mismatch');for(const m of data.mk??[])meta.liveMarkets.set(Number(m.ID),m);
    // A full quote grid belongs to this already-verified football fixture.
    // Intersect it with the global dictionary before admitting IDs to admin.
    if(Array.isArray(data.gmk)&&rememberFootballLiveMarkets(data.gmk))archiveMarketDefinitions();
    const statusId=Number(data.Match.EventStatus??data.Match.MatchStatusID);
    const statusName=meta.statuses.get('1_'+statusId)??'';
    if(!shouldProcessFinalHistoryDetail(entry.row.status,data.Match,statusName))return;
    const eventRows=zizobetStatisticsEventRows(data);
    const game={...entry.raw,...data.Match,...(Array.isArray(eventRows)?{TimeLines:eventRows}:{})};
    const awaitingPenalty=isAwaitingZizobetPenalty(statusName);
    const row={...entry.row,service:'LIVE',status:awaitingPenalty?'live':
     (entry.row.status==='ended'||isFinalZizobetMatch(game,statusName)?'ended':'live')};
    // One upstream response has one observation time, even when it feeds
    // both the all-match archive and the ticket recovery reader.
    const sampledAt=new Date();
    let archiveFactsPersisted=false;
    const ended=row.status==='ended'||isFinalZizobetMatch(data.Match,statusName);
    let finishedAttempts=0,finalAge=0;
    if(historyEnabled&&ended){
     if(!historyFtStartedAt.has(Number(id)))historyFtStartedAt.set(Number(id),now());
     finishedAttempts=(historyFtAttempts.get(Number(id))??0)+1;
     historyFtAttempts.set(Number(id),finishedAttempts);
     finalAge=now()-(historyFtStartedAt.get(Number(id))??now());
    }
    // The independently retained sports archive covers EVERY live fixture,
    // not only fixtures with accepted bets. Never persist gmk/odds.
    if(historyEnabled){
     try{
      const recorded=await archiveHistory(row.match_id,{Match:data.Match,
       ...(Array.isArray(eventRows)?{TimeLines:eventRows}:{})},row,
       {observedAt:sampledAt});
      archiveFactsPersisted=Array.isArray(recorded?.verifiedKinds)&&recorded.verifiedKinds.length>0;
      const confirmed=Array.isArray(recorded?.confirmedKinds)?recorded.confirmedKinds:[];
      const previousConfirmed=historyConfirmedKinds.get(Number(id))??[];
      const newlyConfirmed=newlyConfirmedHistoryKinds(previousConfirmed,confirmed);
      historyConfirmedKinds.set(Number(id),confirmed);
      if(confirmed.length){
       const confirmedTimeline=providerTimeline(Number(id),eventRows,data.Match)??[];
       const confirmedSet=new Set(confirmed);
       const confirmedEvents=confirmedTimeline.filter(event=>{
        const kind=event.type==='yellow_card'||event.type==='red_card'||event.type==='card'
         ?'card':event.type;
        return confirmedSet.has(kind);
       });
       try{Promise.resolve(onHistoryConfirmed({matchId:Number(id),kinds:confirmed,
         newlyConfirmed, timelineChanged:recorded?.timelineChanged===true,
         events:confirmedEvents,needsTicketEvidence,observedAt:sampledAt}))
        .catch(error=>console.warn('[zizobet] confirmed history callback',row.match_id,error?.message));}
       catch(error){console.warn('[zizobet] confirmed history callback',row.match_id,error?.message);}
      }
      const interval=Math.max(30000,Number(process.env.ZIZO_HISTORY_REFRESH_MS)||60000);
      const mismatchKinds=timelineCounterMismatches({Match:data.Match,
       ...(Array.isArray(eventRows)?{TimeLines:eventRows}:{})});
      let nextDelay=interval;
      if(mismatchKinds.length){
       const attempts=(historyMismatchAttempts.get(Number(id))??0)+1;
       historyMismatchAttempts.set(Number(id),attempts);
       nextDelay=ended?postFinalHistoryRetryDelay(finalAge,interval,attempts):liveTimelineRetryDelay(attempts,interval);
      }else historyMismatchAttempts.delete(Number(id));
      historyPollAt.set(Number(id),now()+(ended?
       Math.min(postFinalHistoryRetryDelay(finalAge,interval,finishedAttempts),nextDelay):nextDelay));
     }catch(error){
      if(ended){
       const interval=Math.max(30000,Number(process.env.ZIZO_HISTORY_REFRESH_MS)||60000);
       const attempts=(historyMismatchAttempts.get(Number(id))??0)+1;
     historyMismatchAttempts.set(Number(id),attempts);
     historyPollAt.set(Number(id),now()+postFinalHistoryRetryDelay(finalAge,interval,attempts));
      }
      console.warn('[zizobet] match history',row.match_id,error?.message);
     }
    }
    if(autoStart&&(full||needsTicketEvidence))
     void collectEventEvidence(row,{...data,Match:game},{
       observedAt:sampledAt,factsPersisted:archiveFactsPersisted
     }).catch(()=>{});
    await queue(async()=>{const published=await publish(row,game,historyOnly?[]:normalizeQuotes(row,full?data.gmk:mainQuotes(data.gmk,true),true,infoOf(row,game,meta).hasOpenOdds!==false&&row.status!=='ended',{full}),{complete:historyOnly?false:full,startedAt});if(startedAt>=(versions.get(row.match_id)??0)){observeHeaderEvents(Number(id),row,game,{updateSignal:true,triggerRefresh:false});historyBootstrapIds.delete(Number(id));historyBootstrapNextAt.delete(Number(id));const promoted=!entry.live;entry.live=true;entry.row=published??row;entry.raw=game;entry.verifiedAt=now();transitions.delete(Number(id));delete entry.transitionAt;if(full&&!historyOnly&&Array.isArray(data.gmk))fullObserved.set(Number(id),now());if(promoted){const ids=liveIds();state.live=ids.length;mqtt?.setLiveIds(ids);await onCycle?.(state);}}});
   }else{const result=await request(META+'prematch/getprematchgamefull/319/'+Number(id));const g=decode(result?.game);if(Number(g?.id)!==Number(id))throw Error('Zizobet prematch identity mismatch');
    const quotes=[];for(const[mid,list]of Object.entries(g.ev??{}))for(const[id,q]of Object.entries(list??{}))quotes.push({...q,id,mid});
    rememberFootballPrematchMarkets(quotes);
    const disabled=new Set((Array.isArray(result.disableMarkets)?result.disableMarkets:[]).map(Number));
    await queue(async()=>{const current=games.get(Number(id));if(current?.live||transitions.has(Number(id)))return;await publish(current?.row??entry.row,g,normalizeQuotes(current?.row??entry.row,(full?quotes:mainQuotes(quotes,false)).filter(q=>!disabled.has(Number(q.mid??q.marketId??q.market_id))),false,infoOf(current?.row??entry.row,g,meta).hasOpenOdds!==false,{full}),{complete:full,startedAt});if(full)fullObserved.set(Number(id),now());});
   }
  })().finally(()=>inflight.delete(Number(id)));inflight.set(Number(id),task);return task;
 }
 let flushing=false;
 async function flush(){
  if(stopped||state.paused||flushing)return;
  const generation=++flushGeneration;
  flushing=true;flushingStartedAt=now();flushProgressAt=flushingStartedAt;
  try{
  const topics=[...dirty];dirty.clear();
  for(const[topic,run]of[['live/headerformobilenew/en',liveList],['prematch/markets',metadata],['prematch/header',prematchList]])if(topics.includes(topic)){try{await run();}catch(e){state.lastError=e.message;dirty.add(topic);}finally{flushProgressAt=now();}}
  if(topics.includes('prematch/games'))try{const data=await request(CACHE+'prematch/games');for(const r of data?.UpdateList??[])if(games.has(Number(r.GameId))&&!games.get(Number(r.GameId)).live)pendingPre.push(Number(r.GameId));for(const value of data?.DeleteList??[]){const id=Number(value?.GameId??value),e=games.get(id);if(e&&!e.live){transition(id,e);await queue(()=>suspend(e));dirty.add('live/headerformobilenew/en');}}}catch(e){state.lastError=e.message;dirty.add('prematch/games');}
  const ids=new Set(topics.filter(t=>/^live\/gamenew\/\d+$/.test(t)).map(t=>Number(t.split('/').at(-1))));
  // A score/statistics change from the lightweight header requests its full
  // TimeLines snapshot in this same flush instead of waiting for history polling.
  const urgentTimelineIds=new Set();
  for(const id of eventRefreshIds){
   if(!games.get(id)?.live){eventRefreshIds.delete(id);continue;}
   urgentTimelineIds.add(id);ids.add(id);eventRefreshIds.delete(id);
  }
  for(const[id,until]of focused){
   if(until<now()){focused.delete(id);focusAttemptAt.delete(id);}
   else if(now()-Math.max(fullObserved.get(id)??0,focusAttemptAt.get(id)??0)>=
     Math.max(15000,Number(process.env.ZIZO_FOCUSED_REFRESH_MS)||30000))ids.add(id);
  }
  const watched=new Set();for(const id of await getWatchedIds())if(isZizoId(id)){
    const native=Number(id)-OFFSET;watched.add(native);
    // One pending ticket must not cause full odds/timeline downloads every 3s.
    if(now()-(watchedSnapshotAt.get(native)??-Infinity)>=15000){ids.add(native);watchedSnapshotAt.set(native,now());}
  }
  for(const native of watchedSnapshotAt.keys())if(!watched.has(native))watchedSnapshotAt.delete(native);
  // Bounded round-robin history polls: every active fixture eventually gets
  // its own Zizobet TimeLines detail, even when nobody opens it or bets on it.
  // An archive-only request never fetches/parses the full market grid for storage.
  const historyOnlyIds=new Set(urgentTimelineIds);
  if(historyEnabled){
   const interval=Math.max(30000,Number(process.env.ZIZO_HISTORY_REFRESH_MS)||60000);
   const batch=Math.max(1,Math.min(8,Number(process.env.ZIZO_HISTORY_PER_FLUSH)||4));
   // Bootstrap and round-robin history details share one per-flush budget.
   const bootstrapLimit=Math.max(1,Math.min(8,batch,Number(process.env.ZIZO_HISTORY_BOOTSTRAP_PER_FLUSH)||4));
   const bootstrapDue=[...historyBootstrapIds].filter(id=>games.get(id)?.live&&
     now()>=(historyBootstrapNextAt.get(id)??0)).slice(0,bootstrapLimit);
   for(const id of bootstrapDue){
    const alreadyScheduled=ids.has(id);
    ids.add(id);
    if(!alreadyScheduled)historyOnlyIds.add(id);
    historyBootstrapNextAt.set(id,now()+15000);
    historyPollAt.set(id,now()+interval);
   }
   const due=[...games.entries()].filter(([id,e])=>e.live&&
    (e.row.status!=='ended'||
     now()-(historyFtStartedAt.get(id)??now())<POST_FINAL_HISTORY_GRACE_MS)&&
    now()-Math.max(e.seenAt??0,e.verifiedAt??0)<retentionMs&&
    now()>=(historyPollAt.get(id)??0))
    .sort((a,b)=>(historyPollAt.get(a[0])??0)-(historyPollAt.get(b[0])??0));
   const remainingHistoryBudget=Math.max(0,batch-bootstrapDue.length);
   for(const [id] of due.slice(0,remainingHistoryBudget)){
    historyPollAt.set(id,now()+interval);
    if(!ids.has(id)){ids.add(id);historyOnlyIds.add(id);}
   }
   if(historyPollAt.size>10000)for(const id of historyPollAt.keys())if(!games.has(id)){
    historyPollAt.delete(id);historyFtStartedAt.delete(id);historyFtAttempts.delete(id);historyConfirmedKinds.delete(id);historyMismatchAttempts.delete(id);historyBootstrapIds.delete(id);historyBootstrapNextAt.delete(id);
   }
  }
  for(const[id,t]of transitions){if(now()-t.at>=retentionMs){transitions.delete(id);continue;}if(t.next<=now())ids.add(id);}
  const pending=[...new Set(pendingPre.splice(0,160))],board=[];
  for(const id of pending){if(focused.get(id)>now()||watched.has(id))ids.add(id);else if(games.has(id)&&!games.get(id).live)board.push(id);}
  const batches=[];for(let i=0;i<board.length;i+=80)batches.push(board.slice(i,i+80));
  const loaded=await Promise.allSettled(batches.map(refreshPrematchBoard));flushProgressAt=now();for(let i=0;i<loaded.length;i++)if(loaded[i].status==='rejected'){pendingPre.push(...batches[i]);state.lastError=loaded[i].reason?.message??'Prematch board refresh failed';}

    const batchSize=Math.min(20,Math.max(1,Number(process.env.ZIZO_SNAPSHOT_CONCURRENCY)||8)),all=[...ids];for(let i=0;i<all.length;i+=batchSize){if(stopped||state.paused)break;const batch=all.slice(i,i+batchSize),results=await Promise.allSettled(batch.map(id=>refresh(id,{probeLive:transitions.has(id)||watched.has(id),historyOnly:historyOnlyIds.has(id)})));flushProgressAt=now();for(let j=0;j<results.length;j++)if(results[j].status==='rejected'){state.lastError=results[j].reason?.message??'Snapshot refresh failed';if(historyOnlyIds.has(batch[j]))historyPollAt.set(batch[j],now()+3000);const t=transitions.get(batch[j]);if(t){t.failures++;t.next=now()+Math.min(300000,15000*2**Math.min(t.failures-1,5));}}}
 }catch(e){state.lastError=e.message;}finally{
  if(generation===flushGeneration){flushing=false;flushingStartedAt=0;flushProgressAt=0;}
 }}
 async function tick(){
  if(stopped||state.paused||state.running)return;
  const generation=++tickGeneration;
  state.running=true;tickStartedAt=now();tickProgressAt=tickStartedAt;state.lastError=null;
  try{
   if(!catalogAt||now()-catalogAt>600000)try{await metadata();}catch(e){state.lastError=e.message;}
   for(const run of[liveList,prematchList]){
    if(stopped||state.paused)break;
    try{await run();}catch(e){state.lastError=e.message;}
   }
   if(!stopped&&!state.paused)await flush();
  }catch(e){state.lastError=e.message;}
  finally{if(generation===tickGeneration){state.running=false;tickStartedAt=0;tickProgressAt=0;}}
 }
  function watchdog(){
   if(stopped||state.paused)return;
   const at=now();
   if(at-lastWatchdogAt<60000)return;
   const lastSync=state.syncedAt?new Date(state.syncedAt).getTime():0;
   const decision=evaluateZizobetWatchdog({now:at,running:state.running,tickStartedAt,
    tickProgressAt,flushing,flushStartedAt:flushingStartedAt,flushProgressAt,lastSyncAt:lastSync});
   if(decision.action==='none')return;
   lastWatchdogAt=at;
   if(decision.action==='wait-for-inflight'){
    state.lastError=decision.flushStalled?'ZIZOBET_FLUSH_WATCHDOG_STALLED':'ZIZOBET_TICK_WATCHDOG_STALLED';
    console.warn('[zizobet] watchdog detected a stalled in-flight task; waiting for it to settle before retrying',{
     code:state.lastError,flushIdleMs:decision.flushIdleMs,tickIdleMs:decision.tickIdleMs,
     activeRequests:inflight.size
    });
    return;
   }
   state.watchdogRecoveries++;
   state.lastWatchdogRecoveryAt=new Date(at).toISOString();
   state.lastError='ZIZOBET_SYNC_WATCHDOG_RECOVERY';
   console.warn('[zizobet] watchdog recovery',state.lastError);
   dirty.add('live/headerformobilenew/en');
   dirty.add('prematch/markets');
   dirty.add('prematch/header');
   // Restart only an idle loop. Never clear a busy flag or invalidate the
   // generation of an HTTP/DB task that may still be running.
   void tick();
  }
 mqtt=connectMqtt({onInvalidate:topic=>dirty.add(topic),onStatus:s=>{state.socket=s;onStatus?.({...s,provider:'ZIZOBET'});}});
 let timers=[];
 const armTimers=()=>{if(autoStart&&!timers.length){const headerRefreshMs=Math.max(5000,Number(process.env.ZIZO_LIVE_HEADER_REFRESH_MS)||5000);timers=[setInterval(()=>void flush(),3000),setInterval(()=>void tick(),60000),setInterval(()=>{dirty.add('live/headerformobilenew/en');},headerRefreshMs),setInterval(watchdog,15000)];}};
 const stopTimers=()=>{timers.forEach(clearInterval);timers=[];};
 armTimers();if(autoStart)void tick();
 return{state,tick,fullMarketsReady(id){const native=Number(id)-OFFSET;return isZizoId(id)&&fullObserved.has(native);},async focus(id){if(!isZizoId(id))return;const native=Number(id)-OFFSET;focused.set(native,now()+300000);if(now()-(fullObserved.get(native)??0)<3000)return;return refresh(native,{probeLive:transitions.has(native),full:true});},pause(){if(state.paused)return false;state.paused=true;state.pauses++;stopTimers();mqtt.pause();return true;},resume(){if(!state.paused)return false;state.paused=false;state.resumes++;armTimers();mqtt.resume();dirty.add('live/headerformobilenew/en');void tick();return true;},stop(){stopped=true;state.paused=true;stopTimers();mqtt.stop();},isPaused:()=>state.paused,async drain(){await Promise.allSettled([...inflight.values()]);await work;}};
}
