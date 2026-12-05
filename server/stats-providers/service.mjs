import {displayTeamStatistics,displayGoalIntervals} from './display-stats.mjs';
import {primaryGoalDisplay} from './primary-goal-display.mjs';
import {enrichPrimaryActors,enrichDashboardActors} from './primary-actor-enrichment.mjs';
import {SUPPLEMENTAL_INCIDENT_SQL,backupIncidents,rawProviderIncidents,storeSupplementalIncidents} from './supplemental-incidents.mjs';
import {teamStatisticsFromRow,verifiedFinalStatistics} from '../match-statistics.mjs';
import {compareFinalStatistics,settlementStatisticFields} from '../ledger/settlement-review.mjs';
import {eventContract,eventSelectionSupported} from '../ledger/event-contract.mjs';
import {recoverLegacyZizobetEventContract} from '../ledger/legacy-zizobet-corner-contract.mjs';
import {isPlayerOfferMarket} from '../market-policy.mjs';
import {supportedContract} from '../ledger/event-evidence.mjs';
import {canonical,uniqueFixture,teamsMatch,goalCapabilities,normalizeBsd,normalizeApiFootball,normalizeSportApi,normalizeWorld,normalizeGoalApi} from './adapters.mjs';
import {apiFootballTimedIncidents,bsdTimedIncidents,sportApiTimedIncidents,goalApiTimedIncidents} from './historical-incidents.mjs';
import {supplementalRefreshMs,fixtureLive,prematchSoon,sportingFingerprint,rotatingBatch} from './realtime-policy.mjs';
import {liveScoreFixtures,cloudbetFixtures,worldCupScoreboardFixtures,worldCupMetaIsFresh,worldCupLeagueIsAvailable,
 normalizeTriggeredIncidentPayload,incidentFixtureMatches} from './triggered-live-incidents.mjs';
import {
 fetchWinbeastMatch,fetchFeedConstructEvidence,buildDualSourceEvidence,
 buildWinbeastDashboardSnapshot
} from './winbeast-feedconstruct.mjs';
import {
 loadWinbeastFeedConstructMapping,findWinbeastLiveBoardMatch,findWinbeastMatchForFixture
} from '../ledger/sporting-provider-mapping.mjs';
import {persistHalfTimeCandidate} from '../ledger/halftime-results.mjs';
const query=async(...a)=>(await import('../db.mjs')).query(...a);
const specs={bsd:{base:'https://sports.bzzoiro.com/api/v2',env:'BSD_API_KEY',header:'Authorization',prefix:'Token ',day:1000,month:14000},worldcup26:{base:'https://worldcup26.ir',day:500,month:10000,incidentOnly:true},livescore:{base:'https://prod-cdn-public-api.lsmedia1.com',day:500,month:6000,incidentOnly:true},cloudbet:{base:'https://www.cloudbet.com/sports-api/c/v6/sports',env:'CLOUDBET_API_KEY',header:'X-API-Key',optionalEnv:true,day:500,month:6000,incidentOnly:true},sportapi:{base:'https://sportapi.ai/api',env:'SPORTAPI_API_KEY',header:'X-Api-Key',day:2000,month:14000},goalapi:{base:'https://api.goal-api.com/v1',env:'GOALAPI_API_KEY',header:'Authorization',prefix:'Bearer ',day:1000,month:31000},apifootball:{base:'https://v3.football.api-sports.io',env:'APIFOOTBALL_API_KEY',header:'x-apisports-key',day:100,month:3100}};
const refreshMs=10*60*1000;
// Zizobet owns fixture discovery, bookmaker markets and odds only.
// Winbeast + FeedConstruct are the primary sports-evidence pair: FeedConstruct
// supplies the chronology; Winbeast verifies fixture identity, score and state.
// Do not use Zizobet Timeline/Dashboard as event-settlement evidence or fallback.
// The WB/FC dashboard poller is always-on; only final financial persistence is ticket-scoped.
// Legacy providers remain display enrichment only, never chronology or settlement proof.
const supplementalStats=['shotsOnTarget','fouls','shots','possession','corners','goalKicks','yellow','red','cards'];
const requiredStats=['shotsOnTarget','fouls','shots'];
const supplementalSnapshot=values=>Object.fromEntries(supplementalStats
 .filter(field=>values?.[field]!=null).map(field=>[field,values[field]]));
const jsonObject=value=>{
 if(value&&typeof value==='object'&&!Array.isArray(value))return value;
 if(typeof value==='string'){try{const parsed=JSON.parse(value);return parsed&&typeof parsed==='object'?parsed:{};}catch{}}
 return {};
};
// Final historical recovery must discover event kinds from BOTH frozen live
// contracts and legacy accepted Zizobet quotes. The settlement grader already
// reconstructs these old contracts; statistics recovery must do the same or
// it never asks a historical source for the missing chronology.
const timelineRequiredContractKinds=new Set([
 'sequence','race','last-event','window','window-total','interval-result','interval-leader',
 'nth-time','team-nth-time','window-first-event','lead-up','half-first-event',
 'half-last-event','half-race','half-next-event','half-parity','half-exact-count',
 'half-total','corner-comparison','card-comparison','interval-handicap','multi-corners'
]);
export function primaryTimelineIsComplete(state){
 return state?.timeline_available===true&&state?.timeline_complete===true&&state?.timeline_truncated!==true;
}
export function hasTimelineDependentContracts(rows=[]){
 return (Array.isArray(rows)?rows:[]).some(row=>
  timelineRequiredContractKinds.has(String(row.contract_kind??row.live_contract?.kind??'')));
}
export function requiresHistoricalTimelineRecovery(rows=[],state=null){
 return hasTimelineDependentContracts(rows)&&state?.timeline_available===true&&
  !primaryTimelineIsComplete(state);
}
export function pendingHistoricalEventRows(rows=[]){
 const result=[];
 for(const line of Array.isArray(rows)?rows:[]){
  const saved=jsonObject(line.live_contract);
  const accepted=jsonObject(line.accepted_contract);
  const current={...line,live_contract:Object.keys(saved).length?saved:null,
   accepted_contract:Object.keys(accepted).length?accepted:null};
  const contract=current.live_contract??recoverLegacyZizobetEventContract(current);
  if(!contract||!['goal','corner','card'].includes(String(contract.event??''))||
     /^player-/i.test(String(contract.kind??'')))continue;
  result.push({...line,event:contract.event,kind:contract.event,
   contract_kind:contract.kind??'',card_color:contract.cardColor??contract.card_color??line.card_color??'',
   live_contract:contract});
 }
 return result;
}
const finished=row=>row.final===true||[row.status,row.service,row.feed_status].some(value=>/^(?:ft|full.?time|finished|ended|cancelled|canceled|after (?:match|penalt(?:y|ies)))(?:\b|$)/i.test(String(value??'')));
const live=row=>!finished(row)&&String(row.service??row.status).toUpperCase()==='LIVE';
export function worldCupLeagueForRow(row,configuredLeagues=process.env.WORLDCUP26_LEAGUES){
 const country=canonical(row?.category_name??row?.country_name);
 const competition=canonical(row?.tournament_name??row?.competition??row?.league_name);
 const rules=[
  {league:'eng.1',country:'england',names:['premierleague','englishpremierleague']},
  {league:'esp.1',country:'spain',names:[
   'laliga','laligaeasports','laligasantander','primeradivision','spanishprimera'
  ]},
  {league:'ita.1',country:'italy',names:['seriea']},
  {league:'ger.1',country:'germany',names:['bundesliga']},
  {league:'fra.1',country:'france',names:['ligue1']},
  {league:'por.1',country:'portugal',names:['primeiraliga','ligaportugal','ligaportugalbetclic']}
 ];
 const match=rules.find(rule=>country.includes(rule.country)&&rule.names.includes(competition));
 if(!match)return null;
 const allowed=String(configuredLeagues??'eng.1,esp.1,ita.1,ger.1,fra.1,por.1')
  .split(',').map(value=>value.trim()).filter(Boolean);
 return allowed.includes(match.league)?match.league:null;
}
export const providerUrls=Object.fromEntries(Object.entries(specs).map(([k,v])=>[k,v.base]));
export const ticketIncidentEndpoints=Object.freeze({
 livescore:{
  live:'https://prod-cdn-mev-api.lsmedia1.com/api/v2/live/soccer/1?direction=down&locale=en',
  scoreboard:'/v1/api/app/scoreboard/soccer/{eventId}?locale=en',
  incidents:'/v1/api/app/incidents/soccer/{eventId}?locale=en',
  statistics:'/v1/api/app/statistics/soccer/{eventId}'
 },
 cloudbet:{
  live:'/events?live=true&locale=en&sports=soccer',
  details:'/events/{eventId}?entities=all&locale=en'
 },
 worldcup26:{
  meta:'/get/soccer/meta',
  fixtures:'/get/soccer/{league}/fixtures?status=all',
  scoreboard:'/get/soccer/{league}/scoreboard?dates={yyyymmdd}',
  plays:'/get/soccer/{league}/events/{eventId}/plays?pageIndex={page}&pageSize=100'
 }
});
export function createStatsService({runQuery=query,env=process.env,request=fetch,now=Date.now,setTimeoutFn=setTimeout,clearTimeoutFn=clearTimeout,saveEvidence,persistGoalFacts,persistTimedFacts,storeVerifiedResult,loadMatch,loadSnapshots,getWatchIds,getEventWatchIds,getLiveMatchRows,loadSportingProviderMapping=loadWinbeastFeedConstructMapping,findWinbeastDashboardMatch=findWinbeastMatchForFixture,fetchFeedConstructTimeline=fetchFeedConstructEvidence}={}){
 let initFlight,busy=false,active=0;let sportingEvidencePublisher=async()=>{};const offers=new Map(),inflight=new Map();
 const viewed=new Map(),observed=new Map(),urgent=new Set();
 const realtime=()=>env.STATS_REALTIME_ENABLED!=='false';
 const refreshFor=row=>supplementalRefreshMs(row,env,now());
 const fastPollBatch=()=>Math.min(8,Math.max(1,Number(env.STATS_REALTIME_BATCH)||4));
 const observeMatch=row=>{
  if(!enabled()||!realtime()||!row)return false;
  const id=String(row.match_id??row.id??'');
  if(!/^\d+$/.test(id)||(!fixtureLive(row)&&!prematchSoon(row,now(),env)))return false;
  const old=observed.get(id);
  // Lightweight Zizobet board rows may omit score/stats. Preserve the most
  // recent explicit fact; otherwise header/detail alternation looks like a
  // new goal every 15 seconds and pounds the secondary APIs.
  const combined=old?{...old.row,...row,
   raw:{...(old.row.raw??{}),...(row.raw??{})},
   home_score:row.home_score??old.row.home_score,
   away_score:row.away_score??old.row.away_score,
   stats:row.stats??old.row.stats}:row;
  const fingerprint=sportingFingerprint(combined);
  const changed=old!=null&&old.fingerprint!==fingerprint;
  observed.delete(id);observed.set(id,{row:combined,fingerprint,at:now()});
  if(changed){urgent.add(id);displayCache.delete(id);}
  if(observed.size>1000){const first=observed.keys().next().value;observed.delete(first);urgent.delete(first);}
  return changed;
 };
 const activeObserved=()=>{
  for(const[id,entry] of observed)if(now()-entry.at>900000||(!fixtureLive(entry.row)&&!prematchSoon(entry.row,now(),env))){observed.delete(id);urgent.delete(id);}
  return [...observed.keys()];
 };
 const displayCache=new Map(),displayFlights=new Map();let displayActive=0;const displayWaiters=[];
 const displayTtl=refreshMs;
 const health={lastRunAt:null,lastError:null,providers:{}};
 const enabled=()=>env.STATS_PROVIDERS_ENABLED!=='false';
 const sportingEnabled=()=>env.WINBEAST_FEEDCONSTRUCT_ENABLED!=='false';
 const betWatchIds=async()=>new Set([...(getWatchIds?await getWatchIds():(await runQuery("select distinct l.match_id from app_ticket_line l join app_ticket t on t.id=l.ticket_id where l.status='PENDING' and t.status='PENDING' order by l.match_id")).rows.map(row=>row.match_id))].map(String));
 // Only pending tickets and explicitly opened match details may spend
 // supplementary API requests. Observing a Zizobet live header is not user
 // interest; otherwise hundreds of unbet fixtures trigger remote work.
 const watchIds=async()=>{
  const ids=await betWatchIds();
  // External stats providers are strictly ticket-scoped.
  viewed.clear();
  if(realtime())activeObserved(); // prune observation cache; never auto-watch it
  return ids;
 };
 const watched=async id=>(await watchIds()).has(String(id));
 const incidentTimers=new Map(),incidentPending=new Map(),incidentFlights=new Map();
 let incidentActive=0;
 const incidentDebounceMs=()=>{
  const value=Number(env.STATS_INCIDENT_DEBOUNCE_MS);
  return Number.isFinite(value)?Math.max(0,Math.min(60000,value)):10000;
 };
 const activeTicketForMatch=async id=>{
  const values=await betWatchIds();
  return values.has(String(id));
 };
 const dashboardIncidentChanges=async payload=>{
  const validChange=change=>
   ['goal','corner','card'].includes(String(change?.kind??'').toLowerCase())&&
   change?.beforeCount!=null&&change?.afterCount!=null&&
   Number.isSafeInteger(Number(change.beforeCount))&&Number.isSafeInteger(Number(change.afterCount))&&
   Number(change.afterCount)>Number(change.beforeCount);
  const explicit=Array.isArray(payload?.changes)?payload.changes.filter(validChange):[];
  // The feed's in-memory comparison is authoritative while it has a baseline.
  // Consult the persisted Dashboard archive only for the first frame after a
  // process restart (or for older callers that do not provide explicit deltas).
  const needsPersistedBaseline=payload?.baselineMissing===true||!Array.isArray(payload?.changes);
  if(!needsPersistedBaseline)return explicit;
  const id=Number(payload?.matchId);
  if(!Number.isSafeInteger(id)||id<=0)return explicit;
  const at=payload?.observedAt??new Date(now()).toISOString();
  let previous=null;
  try{
   previous=(await runQuery(
    'select observed_at,score_home,score_away,corners_home,corners_away,yellow_home,yellow_away,red_home,red_away '+
    'from app_zizobet_dashboard_snapshot where match_id=$1 and observed_at<$2::timestamptz '+
    'order by observed_at desc,id desc limit 1',[id,at])).rows[0]??null;
  }catch{
   // Older/local deployments may not have the archive table yet. The live
   // in-memory delta path remains usable; only the optional restart fallback is lost.
   previous=null;
  }
  if(!previous)return explicit;
  const persisted=[],push=(kind,team,before,after,cardColor=null)=>{
   const a=Number(before),b=Number(after);
   if(Number.isSafeInteger(a)&&a>=0&&Number.isSafeInteger(b)&&b>a)
    persisted.push({kind,team,beforeCount:a,afterCount:b,delta:b-a,cardColor});
  };
  const pair=(value,side)=>value&&value[side]!=null?Number(value[side]):null;
  for(const team of ['home','away']){
   push('goal',team,team==='home'?previous.score_home:previous.score_away,pair(payload?.score,team));
   push('corner',team,team==='home'?previous.corners_home:previous.corners_away,pair(payload?.counters?.corner,team));
   for(const [field,color] of [['yellow','yellow'],['red','red']])
    push('card',team,team==='home'?previous[field+'_home']:previous[field+'_away'],pair(payload?.counters?.[field],team),color);
  }
  // Prefer the feed's in-memory delta for a counter already represented there;
  // use the archived baseline only to recover counters missing from that frame
  // (for example, the first poll after a process restart).
  const represented=new Set(explicit.map(change=>String(change.kind)+'|'+String(change.team)));
  return [...explicit,...persisted.filter(change=>!represented.has(String(change.kind)+'|'+String(change.team)))];
 };
 const providerStoredFixture=async(matchId,provider)=>{
  try{
   const row=(await runQuery(
    'select provider_fixture_id,payload from app_supplemental_match_snapshot '+
    'where match_id=$1 and provider=$2 order by observed_at desc limit 1',[Number(matchId),provider])).rows[0];
   if(!row)return null;
   let payload=row.payload;if(typeof payload==='string'){try{payload=JSON.parse(payload);}catch{payload={};}}
   const fixture=payload?.fixture;
   if(!fixture||String(fixture.id)!==String(row.provider_fixture_id))return null;
   return {...fixture,id:String(row.provider_fixture_id),provider};
  }catch{return null;}
 };
 const uniqueIncidentFixture=(row,candidates)=>{
  const matches=(Array.isArray(candidates)?candidates:[]).filter(candidate=>incidentFixtureMatches(row,candidate));
  return matches.length===1?matches[0]:null;
 };
 const rememberIncidentSource=async(matchId,provider,fixture,evidence)=>{
  const stored=await storeSupplementalIncidents(matchId,provider,fixture.id,evidence.events,{
   execute:runQuery,payload:evidence.payload,completeKinds:evidence.completeKinds
  });
  health.providers[provider]={...(health.providers[provider]??{}),
   lastSuccessAt:new Date(now()).toISOString(),lastError:null,
   lastTicketIncidentAt:new Date(now()).toISOString(),
   lastTicketIncidentKinds:[...new Set(evidence.events.map(event=>event.kind))],
   lastTicketIncidentRows:Number(stored?.stored??0),sourceFixtureId:String(fixture.id)
  };
  return stored;
 };
 const markTicketIncidentAttempt=(provider,row,kinds)=>{
  health.providers[provider]={...(health.providers[provider]??{}),
   lastTicketIncidentAttemptAt:new Date(now()).toISOString(),
   lastTicketIncidentMatchId:String(row.match_id),
   lastTicketIncidentTriggerKinds:[...new Set(kinds)].sort()
  };
 };
 const incidentErrorCode=(prefix,error)=>{
  const message=String(error?.message??'');
  return /^(?:STATS|LIVESCORE|CLOUDBET)_[A-Z0-9_]+$/.test(message)
   ?message:prefix+'_REQUEST_FAILED';
 };
 const liveScoreFixtureFor=async row=>{
  let fixture=await providerStoredFixture(row.match_id,'livescore');
  if(fixture&&incidentFixtureMatches(row,fixture))return fixture;
  const liveUrl=ticketIncidentEndpoints.livescore.live;
  const payload=await api('livescore',liveUrl,10000);
  return uniqueIncidentFixture(row,liveScoreFixtures(payload));
 };
 const liveScoreDetail=async path=>api('livescore',path,0);
 const collectLiveScoreIncident=async(row,triggerKinds=[])=>{
  markTicketIncidentAttempt('livescore',row,triggerKinds);
  try{
   const fixture=await liveScoreFixtureFor(row);
   if(!fixture){
    health.providers.livescore={...(health.providers.livescore??{}),lastError:'LIVESCORE_FIXTURE_NOT_FOUND'};
    return null;
   }
   const id=encodeURIComponent(String(fixture.id));
   const settled=await Promise.allSettled([
    liveScoreDetail('/v1/api/app/scoreboard/soccer/'+id+'?locale=en'),
    liveScoreDetail('/v1/api/app/incidents/soccer/'+id+'?locale=en'),
    liveScoreDetail('/v1/api/app/statistics/soccer/'+id)
   ]);
   const [scoreboard,incidents,statistics]=settled.map(item=>item.status==='fulfilled'?item.value:null);
   if(!scoreboard&&!incidents&&!statistics)throw Error('LIVESCORE_DETAILS_UNAVAILABLE');
   const board=scoreboard?.Event??scoreboard?.event??scoreboard?.data?.Event??scoreboard?.data??scoreboard;
   const incident=incidents?.data??incidents;
   const detail={...(board&&typeof board==='object'?board:{}),
    Incs:incident?.Incs??incident?.incs??incident?.Event?.Incs??incident?.event?.Incs??
      board?.Incs??board?.incs??board?.Event?.Incs??board?.event?.Incs,
    incidentPayload:incident,scoreboardPayload:scoreboard};
   const detailCandidates=board?liveScoreFixtures({Stages:[{Events:[board]}]}):[];
   if(detailCandidates.length){
    const matched=uniqueIncidentFixture(row,detailCandidates);
    if(!matched||String(matched.id)!==String(fixture.id))throw Error('LIVESCORE_DETAIL_IDENTITY_MISMATCH');
   }else if(String(board?.Eid??board?.id??'')&&String(board?.Eid??board?.id??'')!==String(fixture.id)){
    throw Error('LIVESCORE_DETAIL_ID_MISMATCH');
   }
   const evidence=normalizeTriggeredIncidentPayload('livescore',fixture,detail,statistics);
   evidence.payload.requestErrors=settled.map((item,index)=>item.status==='rejected'
    ?['scoreboard','incidents','statistics'][index]+':'+String(item.reason?.message??'unavailable'):null).filter(Boolean);
   evidence.payload.trigger={matchId:Number(row.match_id),observedAt:new Date(now()).toISOString()};
   await rememberIncidentSource(row.match_id,'livescore',fixture,evidence);
   return evidence;
  }catch(error){
   health.providers.livescore={...(health.providers.livescore??{}),
    lastError:incidentErrorCode('LIVESCORE',error)};
   return null;
  }
 };
 const cloudbetFixtureFor=async row=>{
  let fixture=await providerStoredFixture(row.match_id,'cloudbet');
  if(fixture&&incidentFixtureMatches(row,fixture))return fixture;
  const payload=await api('cloudbet',ticketIncidentEndpoints.cloudbet.live,10000);
  return uniqueIncidentFixture(row,cloudbetFixtures(payload));
 };
 const collectCloudbetIncident=async(row,triggerKinds=[])=>{
  markTicketIncidentAttempt('cloudbet',row,triggerKinds);
  try{
   const fixture=await cloudbetFixtureFor(row);
   if(!fixture){
    health.providers.cloudbet={...(health.providers.cloudbet??{}),lastError:'CLOUDBET_FIXTURE_NOT_FOUND'};
    return null;
   }
   const detail=await api('cloudbet',ticketIncidentEndpoints.cloudbet.details.replace('{eventId}',encodeURIComponent(String(fixture.id))),0);
   const detailFixtures=cloudbetFixtures(detail);
   if(detailFixtures.length){
    const matched=uniqueIncidentFixture(row,detailFixtures);
    if(!matched||String(matched.id)!==String(fixture.id))throw Error('CLOUDBET_DETAIL_IDENTITY_MISMATCH');
   }else{
    const detailId=String(detail?.id??detail?.event?.id??detail?.data?.id??'');
    if(detailId&&detailId!==String(fixture.id))throw Error('CLOUDBET_DETAIL_ID_MISMATCH');
   }
   const evidence=normalizeTriggeredIncidentPayload('cloudbet',fixture,detail);
   evidence.payload.trigger={matchId:Number(row.match_id),observedAt:new Date(now()).toISOString()};
   await rememberIncidentSource(row.match_id,'cloudbet',fixture,evidence);
   return evidence;
  }catch(error){
   health.providers.cloudbet={...(health.providers.cloudbet??{}),
    lastError:incidentErrorCode('CLOUDBET',error)};
   return null;
  }
 };
 const collectWorldCupIncident=async row=>{
  try{
   // worldcup26 is a historical gap-recovery source only. Never mix its
   // snapshots into an in-play comparison.
   if(!finished(row))return null;
   const league=worldCupLeagueForRow(row,env.WORLDCUP26_LEAGUES);if(!league)return null;
   const meta=await api('worldcup26',ticketIncidentEndpoints.worldcup26.meta,60000);
   if(!worldCupMetaIsFresh(meta,now(),5*60*1000)||!worldCupLeagueIsAvailable(meta,league)){
    health.providers.worldcup26={...(health.providers.worldcup26??{}),lastError:'WORLDCUP26_META_STALE_OR_UNVERIFIED'};
    return null;
   }
   const kickoff=Date.parse(row.start_at??row.startAt??'');
   if(!Number.isFinite(kickoff))return null;
   const day=new Date(kickoff).toISOString().slice(0,10).replaceAll('-','');
   const scoreboard=await api('worldcup26',ticketIncidentEndpoints.worldcup26.scoreboard.replace('{league}',league).replace('{yyyymmdd}',day),0);
   let fixture=uniqueIncidentFixture(row,worldCupScoreboardFixtures(scoreboard,league));
   // The dated scoreboard is primary. If it omits a finished fixture, use
   // the exact all-status fixtures endpoint before giving up.
   if(!fixture){
    const allFixtures=await api('worldcup26',
     ticketIncidentEndpoints.worldcup26.fixtures.replace('{league}',league),0);
    fixture=uniqueIncidentFixture(row,worldCupScoreboardFixtures(allFixtures,league));
   }
   if(!fixture)return null;
   const pages=[];
   for(let pageIndex=1;pageIndex<=25;pageIndex++){
    const page=await api('worldcup26',ticketIncidentEndpoints.worldcup26.plays.replace('{league}',league).replace('{eventId}',encodeURIComponent(fixture.id)).replace('{page}',String(pageIndex)),0);
    pages.push(...(page.items??[]));
    if(Number(pageIndex)>=Number(page.pageCount??1))break;
   }
   const event=worldCupScoreboardFixtures(scoreboard,league).find(item=>String(item.id)===String(fixture.id));
   const statsPayload={statistics:[]};
   const comp=scoreboard?.events?.find(item=>String(item.id)===String(fixture.id))?.competitions?.[0];
   const participants=comp?.competitors??[];
   const statNames=new Map();
   for(const [side,participant] of [['home',participants.find(item=>item.homeAway==='home')],
       ['away',participants.find(item=>item.homeAway==='away')]])
    for(const stat of participant?.statistics??[]){
     const key=String(stat.name??stat.abbreviation??'').trim();if(!key)continue;
     const entry=statNames.get(key.toLowerCase())??{name:key};
     entry[side]=stat.displayValue??stat.value??null;statNames.set(key.toLowerCase(),entry);
    }
   statsPayload.statistics=[...statNames.values()];
   const detail={events:pages,score:event?.raw?.score??null,
    phase:event?.raw?.status?.type?.description??null};
   const evidence=normalizeTriggeredIncidentPayload('worldcup26',fixture,detail,statsPayload);
   evidence.payload.meta=meta;evidence.payload.scoreboard=scoreboard;
   evidence.payload.trigger={matchId:Number(row.match_id),observedAt:new Date(now()).toISOString()};
   await rememberIncidentSource(row.match_id,'worldcup26',fixture,evidence);
   return evidence;
  }catch(error){
   health.providers.worldcup26={...(health.providers.worldcup26??{}),
    lastError:/^STATS_[A-Z_0-9]+$/.test(String(error?.message))?error.message:
     String(error?.message??'').startsWith('WORLDCUP26_')?String(error.message):'STATS_UNAVAILABLE'};
   return null;
  }
 };
 const collectTicketTriggeredIncidentSources=async(row,job)=>{
  if(!(await activeTicketForMatch(row.match_id)))return {skipped:'NO_ACTIVE_TICKET'};
  const kinds=[...new Set(job.kinds??[])].filter(kind=>['goal','corner','card'].includes(kind));
  if(!kinds.length)return {skipped:'NO_SUPPORTED_DASHBOARD_INCIDENT'};
  // Dashboard changes are wake-up signals only. No Zizobet, LiveScore,
  // Cloudbet or WorldCup26 event rows can become settlement evidence.
  const evidence=await pollWinbeastFeedConstructEvidence(row,{force:true});
  return {
   sources:evidence?.finalReady?1:0,
   missing:evidence?.status==='MATCH'?[]:kinds,
   triggeredProviders:['winbeast-feedconstruct'],
   triggerKinds:kinds,
   status:evidence?.status??'UNAVAILABLE'
  };
 };
 const scheduleIncidentRetry=id=>{
  if(incidentTimers.has(id))return;
  const timer=setTimeoutFn(()=>void dispatchIncidentJob(id),Math.max(1000,incidentDebounceMs()));
  timer?.unref?.();
  incidentTimers.set(id,timer);
 };
 const dispatchIncidentJob=async id=>{
  const job=incidentPending.get(id);if(!job)return;
  // The callback's timer has fired. Remove its handle so an in-flight/capacity
  // retry can schedule a real replacement rather than seeing a stale handle.
  incidentTimers.delete(id);
  if(incidentFlights.has(id)||incidentActive>=2){
   scheduleIncidentRetry(id);return;
  }
  // Reserve this match/concurrency slot before the first await. Another
  // Dashboard delta can arrive while DB initialization or ticket recheck runs.
  incidentPending.delete(id);incidentTimers.delete(id);
  incidentActive++;
  const flight=(async()=>{
   if(!(await activeTicketForMatch(id)))return;
   await init();
   if(!(await activeTicketForMatch(id)))return;
   let row=await loadMatch?.(Number(id));
   if(!row)row=(await loadSnapshots?.([Number(id)]))?.[0];
   if(!row?.home||!row?.away||!Number.isFinite(Date.parse(row.start_at??row.startAt??'')))return;
   await collectTicketTriggeredIncidentSources(row,job);
  })().catch(()=>{
   health.providers.ticketIncidents={...(health.providers.ticketIncidents??{}),
    lastError:'TICKET_INCIDENT_BACKUP_FAILED',lastFailedMatchId:String(id)};
  }).finally(()=>{incidentFlights.delete(id);incidentActive=Math.max(0,incidentActive-1);});
  incidentFlights.set(id,flight);
  return flight;
 };
 const observeDashboardIncident=async()=>({scheduled:false,reason:'ZIZOBET_NOT_A_SPORTING_EVIDENCE_SOURCE'});;

 const init=()=>initFlight??=(async()=>{
  await runQuery('create table if not exists app_stats_cache(cache_key text primary key,payload jsonb not null,updated_at timestamptz not null default now())');
  await runQuery('create table if not exists app_stats_usage(provider text not null,period text not null,calls int not null,primary key(provider,period))');
  await runQuery('create table if not exists app_live_event_frame (id bigserial primary key,match_id bigint not null,fingerprint text not null,payload jsonb not null,observed_at timestamptz not null default now())');
  await runQuery('create index if not exists app_live_event_frame_latest_idx on app_live_event_frame(match_id,observed_at desc)');
  await runQuery('create table if not exists app_live_event_cursor (match_id bigint primary key,last_seen_at timestamptz not null)');
  // The embedded local PostgreSQL adapter prepares every query; it rejects
  // multi-command prepared statements. Create the tables one at a time.
  for(const statement of SUPPLEMENTAL_INCIDENT_SQL.split(';').map(s=>s.trim()).filter(Boolean))
   await runQuery(statement);
 })().catch(e=>{initFlight=null;throw e;});
 const read=async key=>(await runQuery('select payload from app_stats_cache where cache_key=$1',[key])).rows[0]?.payload;
 const write=async(key,payload)=>runQuery('insert into app_stats_cache(cache_key,payload) values($1,$2::jsonb) on conflict(cache_key) do update set payload=excluded.payload,updated_at=now()',[key,JSON.stringify(payload)]);
 const sportingFlights=new Map();
 const winbeastDetailCache=new Map();
 const fetchWinbeastDetailCached=async id=>{
  const key=String(id);
  const cached=winbeastDetailCache.get(key);
  if(cached&&cached.expiresAt>now()){
   if(cached.error)throw cached.error;
   return cached.promise;
  }
  const entry={expiresAt:0,promise:null,error:null};
  entry.promise=fetchWinbeastMatch(key,{request}).then(match=>{
   entry.expiresAt=now()+8000;
   return match;
  }).catch(error=>{
   entry.error=error;
   entry.expiresAt=now()+15000;
   throw error;
  });
  winbeastDetailCache.set(key,entry);
  return entry.promise;
 };
 const sportingRefreshMs=()=>Math.max(5000,Math.min(120000,Number(env.WINBEAST_FEEDCONSTRUCT_REFRESH_MS)||15000));
 const sportingFinalWaitMs=()=>Math.max(300000,Number(env.WINBEAST_FEEDCONSTRUCT_FINAL_WAIT_MS)||300000);
 const sportingSignature=evidence=>JSON.stringify({
  score:evidence.score,counts:evidence.counts,
  events:(evidence.events??[]).map(event=>[
   event.id,event.type,event.team,event.minute,event.injury??0,event.seconds??null,event.cardColor??null
  ])
 });
 async function pollWinbeastFeedConstructEvidence(row,{force=false}={}){
  if(!sportingEnabled()||!row)return {skipped:'DISABLED'};
  const id=String(row.match_id??row.id??'');
  if(!/^\d+$/.test(id))return {skipped:'INVALID_MATCH_ID'};
  if(sportingFlights.has(id))return sportingFlights.get(id);
  const flight=(async()=>{
   await init();
   const key='winbeast-feedconstruct:'+id;
   const previous=await read(key)??{};
   const currentTime=now();
   if(!force&&Number(previous.nextPollAt)>currentTime)
    return {cached:true,status:previous.evidence?.status??'NO_SNAPSHOT'};
   // These Winbeast and FeedConstruct REST endpoints are public; do not
   // attach widget, websocket or stale API credentials to ordinary HTTP GETs.
   // Start independent Winbeast discovery immediately. FeedConstruct mapping
   // may require another provider request and must never hold up the dashboard.
   const mappingPromise=loadSportingProviderMapping(id,{
    execute:runQuery,loadMatch:async()=>row,request,autoDiscover:request===fetch
   }).then(value=>({value,error:null})).catch(error=>({value:null,error}));
   const boardResults=await Promise.allSettled([
    findWinbeastDashboardMatch(row,{request})
   ]);
   let winbeast=boardResults[0].status==='fulfilled'?boardResults[0].value:null;
   let boardSnapshot=buildWinbeastDashboardSnapshot(winbeast);
   const dashboardSignature=snapshot=>JSON.stringify([
    snapshot?.matchStatus,snapshot?.score,snapshot?.clock,snapshot?.phase,
    snapshot?.phaseLabel,snapshot?.stats
   ]);
   let dashboardPublished=false,publishedDashboardSignature=null;
   const publishWinbeastDashboard=async()=>{
    const hasFacts=Boolean(boardSnapshot.score)||Number.isFinite(boardSnapshot.clock)||
     ['home','away'].some(side=>Object.keys(boardSnapshot.stats?.[side]??{}).length>0);
    if(!winbeast||!['LIVE','FINISHED'].includes(boardSnapshot.matchStatus)||!hasFacts)return;
    const earlyEvidence=buildDualSourceEvidence({
     mappingVerified:true,winbeast,feedConstruct:null
    });
    earlyEvidence.kokosaMatchId=Number(id);
    earlyEvidence.mappingConfigured=false;
    earlyEvidence.observedAt=new Date(currentTime).toISOString();
    earlyEvidence.providerMatchIds={
     winbeast:String(winbeast.id??winbeast.matchId??winbeast.match_id??'')||null,
     feedConstruct:null
    };
    try{
     await sportingEvidencePublisher(row,earlyEvidence,{
      newEvents:[],previousEvidence:previous.evidence??null,changed:false
     });
     dashboardPublished=true;
     publishedDashboardSignature=dashboardSignature(boardSnapshot);
    }catch(error){
     health.providers.winbeastFeedConstruct={
      ...(health.providers.winbeastFeedConstruct??{}),
      dashboardPublishError:/^SPORTING_[A-Z0-9_]+$/.test(String(error?.message??''))?
       String(error.message):'WINBEAST_DASHBOARD_PUBLISH_FAILED'
     };
    }
   };
   // Publish score, clock and Winbeast statistics before awaiting mapping or timeline.
   await publishWinbeastDashboard();
   const mappingState=await mappingPromise;
   const mapping=mappingState.value;
   const mappingError=mappingState.error;
   // A persisted provider ID remains a safe fallback if team/kickoff discovery
   // was temporarily unavailable in the public list.
   if(!winbeast&&mapping?.winbeastMatchId){
    try{winbeast=await findWinbeastLiveBoardMatch(mapping.winbeastMatchId,{request});}
    catch(error){health.providers.winbeastFeedConstruct={
     ...(health.providers.winbeastFeedConstruct??{}),
     dashboardLookupError:/^WINBEAST_[A-Z0-9_]+$/.test(String(error?.message??''))?
      String(error.message):'WINBEAST_MATCH_LOOKUP_FAILED'
    };}
    boardSnapshot=buildWinbeastDashboardSnapshot(winbeast);
    await publishWinbeastDashboard();
   }
   const winbeastMatchId=String(mapping?.winbeastMatchId??winbeast?.id??winbeast?.matchId??winbeast?.match_id??'').trim();
   // Use Winbeast /matches/{id} only to fill missing Winbeast clock, score or
   // statistics. This fallback never borrows anything from FeedConstruct.
   if(!winbeast||boardSnapshot.clock==null||!boardSnapshot.score||!boardSnapshot.stats){
    try{
     if(!winbeastMatchId)throw new Error('WINBEAST_MATCH_ID_UNAVAILABLE');
     const detail=await fetchWinbeastDetailCached(winbeastMatchId);
     const detailSnapshot=buildWinbeastDashboardSnapshot(detail);
     const improvesDashboard=!winbeast||
      boardSnapshot.clock==null&&detailSnapshot.clock!=null||
      !boardSnapshot.score&&detailSnapshot.score||
      !boardSnapshot.stats&&detailSnapshot.stats;
     if(improvesDashboard){
      if(!winbeast){
       winbeast=detail;
      }else{
       const detailStats=jsonObject(detail?.statistics);
       const boardStats=jsonObject(winbeast?.statistics);
       winbeast={
        ...detail,...winbeast,
        statistics:{
         ...detailStats,...boardStats,
         clock:boardStats.clock??detailStats.clock,
         total_score:boardStats.total_score??detailStats.total_score,
         home:boardStats.home??detailStats.home,
         away:boardStats.away??detailStats.away
        }
       };
      }
      boardSnapshot=buildWinbeastDashboardSnapshot(winbeast);
      await publishWinbeastDashboard();
     }
    }catch(error){
     if(!winbeast)throw error;
     health.providers.winbeastFeedConstruct={
      ...(health.providers.winbeastFeedConstruct??{}),
      dashboardDetailFallbackError:/^WINBEAST_[A-Z0-9_]+$/.test(String(error?.message??''))?
       String(error.message):'WINBEAST_DETAIL_FALLBACK_FAILED'
     };
    }
   }
   if(!winbeast)throw Object.assign(new Error('WINBEAST_LIVE_BOARD_MATCH_MISSING'),{
    providerSource:'WINBEAST_MATCH_LIST',providerEndpoint:'/api/v2/matches'
   });
   let timelineResult={status:'fulfilled',value:null};
   if(mapping){
    [timelineResult]=await Promise.allSettled([
     fetchFeedConstructTimeline(mapping.feedConstructMatchId,{request})
    ]);
   }
   const feedConstruct=timelineResult.status==='fulfilled'?timelineResult.value:null;
   const feedConstructError=timelineResult.status==='rejected'?timelineResult.reason:mappingError;
   const mappedMember=(side)=>({
    matchMemberId:String(mapping?.[side]?.feedConstructMemberId??''),
    teamId:String(mapping?.[side]?.feedConstructTeamId??''),
    externalTeamId:String(mapping?.[side]?.feedConstructTeamId??''),
    name:String(mapping?.[side]?.feedConstruct??''),
    side
   });
   const mappedHome=mappedMember('home'),mappedAway=mappedMember('away');
   const feedConstructMemberMap={
    verified:Boolean(mappedHome.matchMemberId&&mappedAway.matchMemberId&&
     mappedHome.name&&mappedAway.name&&mapping?.commonMatchUrnId),
    commonMatchUrnId:mapping?.commonMatchUrnId??null,
    home:mappedHome,away:mappedAway,
    byMatchMemberId:{
     [mappedHome.matchMemberId]:mappedHome,
     [mappedAway.matchMemberId]:mappedAway
    }
   };
   const evidence=buildDualSourceEvidence({
    mappingVerified:true,winbeast,feedConstruct,
    feedConstructMemberMap:feedConstructMemberMap.verified?feedConstructMemberMap:undefined
   });
   evidence.kokosaMatchId=Number(id);
   evidence.providerMatchIds={
    winbeast:String(mapping?.winbeastMatchId??winbeastMatchId??'')||null,
    feedConstruct:mapping?.feedConstructMatchId?String(mapping.feedConstructMatchId):null
   };
   evidence.mappingConfigured=Boolean(mapping);
   evidence.mapping=mapping??null;
   evidence.observedAt=new Date(currentTime).toISOString();
   const signature=sportingSignature(evidence);
   const liveRevision=previous.liveSignature===signature
    ?Number(previous.liveCorrectionRevision??1)
    :Math.max(1,Number(previous.liveCorrectionRevision??0)+1);
   // Publish the live chronology for display even when its event list is
   // temporarily incomplete. The frame carries timelineComplete=false, so
   // the verified-live settlement gate cannot use it for a payout.
   const dashboardHasFacts=Boolean(evidence.dashboard?.score)||
    Number.isFinite(evidence.dashboard?.clock)||
    ['home','away'].some(side=>Object.keys(evidence.dashboard?.stats?.[side]??{}).length>0);
   const canPublishDashboard=['LIVE','FINISHED'].includes(evidence.dashboard?.matchStatus)&&dashboardHasFacts;
   const canPublishLive=evidence.matchStatus==='LIVE'&&
    evidence.mappingVerified===true&&evidence.winbeastScoreVerified===true&&
    (Number.isFinite(evidence.clock)||(evidence.events??[]).length>0);
   // A verified second-half/half-time provider phase closes the first-half
   // betting scope. Reconstruct HT only from FeedConstruct goals with explicit
   // period IDs; never infer the cutoff from a final score or a minute alone.
   const providerPhaseText=[
    winbeast.stage,winbeast.statusName,winbeast.status?.name,winbeast.status?.description,
    winbeast.statistics?.clock?.period,winbeast.statistics?.clock?.stage
   ].filter(Boolean).join(' ').toLowerCase();
   const explicitHalfTime=/\b(?:half[\s-]*time|halftime|interval|half[\s-]*break)\b/.test(providerPhaseText);
   const secondHalfStarted=evidence.phase==='second'||
    /\b(?:half[\s-]*2|2nd[\s-]*half|second[\s-]*half|2h)\b/.test(providerPhaseText);
   if(canPublishLive&&evidence.timelineComplete===true&&(explicitHalfTime||secondHalfStarted)){
    const goals=(evidence.events??[]).filter(event=>event.type==='goal');
    const knownGoalPhases=goals.every(event=>
     event.phase==='first-half'||event.phase==='second-half');
    const firstGoals=goals.filter(event=>event.phase==='first-half');
    const secondGoals=goals.filter(event=>event.phase==='second-half');
    const phaseScoreMatches=knownGoalPhases&&
     firstGoals.length+secondGoals.length===goals.length&&
     firstGoals.filter(event=>event.team==='home').length+
      secondGoals.filter(event=>event.team==='home').length===Number(evidence.score.home)&&
     firstGoals.filter(event=>event.team==='away').length+
      secondGoals.filter(event=>event.team==='away').length===Number(evidence.score.away);
    if(phaseScoreMatches){
     const firstEvents=(evidence.events??[]).filter(event=>
      event.phase==='first-half'&&['corner','card'].includes(event.type));
     const count=(type,team,color=null)=>firstEvents.filter(event=>
      event.type===type&&event.team===team&&(color==null||event.cardColor===color)).length;
     const hasYellowRed=firstEvents.some(event=>event.type==='yellow_red'||event.yellowRedCard===true);
     const cardEvents=firstEvents.filter(event=>event.type==='card');
     const cardsReconciled=!hasYellowRed&&cardEvents.every(event=>
      ['yellow','red'].includes(String(event.cardColor??'')));
     const yellow={home:count('card','home','yellow'),away:count('card','away','yellow')};
     const red={home:count('card','home','red'),away:count('card','away','red')};
     const statistics={
      corners:{home:count('corner','home'),away:count('corner','away')},
      ...(cardsReconciled?{
       yellow,red,cards:{home:yellow.home+red.home,away:yellow.away+red.away}
      }:{})
     };
     const halfHome=firstGoals.filter(event=>event.team==='home').length;
     const halfAway=firstGoals.filter(event=>event.team==='away').length;
     const halfEvidence={
      source:'winbeast-feedconstruct',identityVerified:true,scoreVerified:true,
      timelineComplete:true,cardsReconciled,hasYellowRed,halfTimeBoundary:explicitHalfTime?'EXPLICIT_PROVIDER_HALFTIME':'SECOND_HALF_STARTED',
      providerMatchIds:evidence.providerMatchIds,
      commonMatchUrnId:mapping?.commonMatchUrnId,
      eventIds:firstGoals.map(event=>String(event.id)),
      observedAt:evidence.observedAt
     };
     const candidate={
      source:'WINBEAST_FEEDCONSTRUCT',matchId:Number(id),
      homeTeam:String(row.home),awayTeam:String(row.away),
      home:halfHome,away:halfAway,statistics,
      observedAt:evidence.observedAt,firstSeenAt:evidence.observedAt,
      signature:JSON.stringify([id,halfHome,halfAway,statistics,halfEvidence.eventIds]),
      evidence:halfEvidence
     };
     await persistHalfTimeCandidate(candidate,{execute:runQuery});
    }
   }
   if(canPublishLive){
    const cardRows=(evidence.events??[]).filter(event=>event.type==='card');
    const cardColorsVerified=!evidence.hasYellowRed&&
     cardRows.every(event=>['yellow','red'].includes(String(event.cardColor??'')));
    const frame={
     source:'winbeast-feedconstruct',
     matchId:Number(id),
     mappingVerified:true,scoreVerified:true,
     timelineComplete:evidence.timelineComplete===true,
     clock:Number.isFinite(evidence.clock)?Number(evidence.clock):null,phase:evidence.phase??null,
     ended:false,observedAt:evidence.observedAt,
     correctionRevision:liveRevision,
     teams:{
      goal:evidence.score,
      corner:evidence.counts?.corner??null,
      card:evidence.counts?.card??null,
      yellowCard:evidence.counts?.yellow??null,
      redCard:evidence.counts?.red??null
     },
     counts:{goal:evidence.score,corner:evidence.counts?.corner??null,
      card:evidence.counts?.card??null},
     cardColorsVerified,
     hasYellowRed:evidence.hasYellowRed===true,
     yellowRedCardManualReview:evidence.hasYellowRed===true,
     coverage:evidence.timelineComplete===true&&Number.isFinite(evidence.clock)?{
      goalThrough:Number(evidence.clock),
      cornerThrough:Number(evidence.clock),
      cardThrough:Number(evidence.clock)
     }:{},
     events:(evidence.events??[]).map(event=>({
      id:String(event.id),type:event.type,team:event.team,
      minute:event.minute==null?null:Number(event.minute),injury:Number(event.injury??0),
      seconds:event.seconds==null?null:Number(event.seconds),
      sequence:event.sequence??null,cardColor:event.cardColor??null,
      phase:event.phase??null,player:event.player??null,
      yellowRedCard:event.yellowRedCard===true
     }))
    };
    await runQuery(
     'insert into app_live_event_frame(match_id,fingerprint,payload,observed_at) values($1,$2,$3::jsonb,$4::timestamptz)',
     [Number(id),signature,JSON.stringify(frame),evidence.observedAt]
    );
    await runQuery(
     'insert into app_live_event_cursor(match_id,last_seen_at) values($1,$2::timestamptz) '+
     'on conflict(match_id) do update set last_seen_at=excluded.last_seen_at',
     [Number(id),evidence.observedAt]
    );
   }
   const isFinal=evidence.matchStatus==='FINISHED'&&
    evidence.status==='MATCH'&&evidence.settlementEligible===true;
   const sameFinal=isFinal&&previous.finalSignature===signature;
   const firstFinalAt=isFinal
    ?(sameFinal?Number(previous.finalFirstSeenAt)||currentTime:currentTime):null;
   const cache={
    mappingConfigured:Boolean(mapping),
    mappingVerified:evidence.mappingVerified===true,
    evidence,
    liveSignature:signature,
    liveCorrectionRevision:liveRevision,
    status:evidence.status,
    matchStatus:evidence.matchStatus,
    observedAt:evidence.observedAt,
    lastPollAt:currentTime,
    nextPollAt:currentTime+(isFinal?60000:sportingRefreshMs()),
    finalSignature:isFinal?signature:null,
    finalFirstSeenAt:firstFinalAt,
    committedSignature:previous.committedSignature??null,
    committedAt:previous.committedAt??null
   };
   await write(key,cache);
   // Publish verified Winbeast score/status and FeedConstruct chronology to
   // the live match store. Zizobet remains fixture/market/odds only.
   const finalDashboardSignature=dashboardSignature(evidence.dashboard);
   const shouldPublishDashboard=canPublishDashboard&&
    (!dashboardPublished||publishedDashboardSignature!==finalDashboardSignature||
     evidence.feedConstructAvailable===true);
   if(shouldPublishDashboard){
    const priorEvents=Array.isArray(previous.evidence?.events)?previous.evidence.events:null;
    const priorIds=new Set((priorEvents??[]).map(event=>String(event.id??'')));
    const newEvents=priorEvents?(evidence.events??[]).filter(event=>
     event.id!=null&&!priorIds.has(String(event.id))):[];
    try{await sportingEvidencePublisher(row,evidence,{newEvents,previousEvidence:previous.evidence??null,
     changed:previous.liveSignature!==signature});dashboardPublished=true;publishedDashboardSignature=finalDashboardSignature;}
    catch(error){health.providers.winbeastFeedConstruct={
     ...(health.providers.winbeastFeedConstruct??{}),
     publishError:/^SPORTING_[A-Z0-9_]+$/.test(String(error?.message??''))?
      String(error.message):'SPORTING_EVIDENCE_PUBLISH_FAILED'
    };}
   }
   health.providers.winbeastFeedConstruct={
    ...(health.providers.winbeastFeedConstruct??{}),
    lastRequestAt:evidence.observedAt,lastSuccessAt:evidence.observedAt,
    lastError:null,lastMatchId:id,status:evidence.status,
    dashboardSource:'WINBEAST_LIVE_MATCH_LIST',
    dashboardClockAvailable:Number.isFinite(evidence.dashboard?.clock),
    dashboardClockRaw:boardSnapshot?.clock??null,
    dashboardScore:evidence.dashboard?.score??null,
    timelineSource:'FEEDCONSTRUCT',
    timelineAvailable:timelineResult.status==='fulfilled',
    timelineLastError:feedConstructError?
     (/^(?:SPORTING|FEEDCONSTRUCT)_[A-Z0-9_]+$/.test(String(feedConstructError?.message??''))?
      String(feedConstructError.message):'FEEDCONSTRUCT_TIMELINE_UNAVAILABLE'):null,
    eventCount:Array.isArray(evidence.events)?evidence.events.length:0,
    mappingVerified:evidence.mappingVerified===true,
    mappingConfigured:Boolean(mapping),
    winbeastStats:evidence.dashboard?.stats??null,
    timelineAvailable:Boolean(mapping)&&timelineResult.status==='fulfilled'
   };
   if(!isFinal||currentTime-firstFinalAt<sportingFinalWaitMs()||
      previous.committedSignature===signature)return {status:evidence.status,events:evidence.events?.length??0,finalReady:false};
   // Publish sporting facts for every monitored LIVE fixture; persist final
   // financial evidence only when this match has a pending ticket.
   if(!(await activeTicketForMatch(id)))return {status:evidence.status,finalReady:false,reason:'NO_ACTIVE_TICKET'};
   if(typeof saveEvidence!=='function'||typeof storeVerifiedResult!=='function')
    return {status:evidence.status,finalReady:false,reason:'FINAL_WRITERS_UNAVAILABLE'};
   // Winbeast verifies the final score/status and the common fixture identity;
   // FeedConstruct supplies the complete clocked chronology. If Winbeast also
   // returns an event list, buildDualSourceEvidence has already compared it.
   // No Zizobet data participates in this verification.
   evidence.cardsReconciled=evidence.cardColorsVerified===true&&evidence.hasYellowRed!==true;
   evidence.verification={
    providers:['WINBEAST','FEEDCONSTRUCT'],
    identityVerified:evidence.fixtureIdentityVerified===true,
    scoreVerified:evidence.scoreVerified===true,
    finalStatusVerified:evidence.matchStatus==='FINISHED',
    timelineVerified:evidence.timelineComplete===true,
    winbeastTimelineCompared:evidence.timeline?.status==='MATCH'
   };
   const savedEvidence=await saveEvidence(Number(id),evidence);
   if(!savedEvidence)return {status:evidence.status,finalReady:false,reason:'EVIDENCE_NOT_STORED'};
   cache.evidence=evidence;
   cache.cardsReconciled=evidence.cardsReconciled;
   cache.verification=evidence.verification;
   await write(key,cache);
   const storedResult=await storeVerifiedResult(Number(id),evidence);
   if(!storedResult?.recorded)return {status:evidence.status,finalReady:false,reason:storedResult?.reason??'FINAL_RESULT_NOT_STORED'};
   const sourcePayload={
    source:'winbeast-feedconstruct',complete:true,final:true,
    identityVerified:true,scoreVerified:true,dualSourceVerified:true,matchStatus:'FINISHED',
    homeScore:evidence.score.home,awayScore:evidence.score.away,
    events:(evidence.events??[]).filter(event=>event.type==='goal').map(event=>({
     id:event.id,type:'goal',team:event.team,minute:event.minute,
     injury:event.injury??0,seconds:event.seconds==null?null:
      (Number(event.minute)+Number(event.injury??0))*60+Number(event.seconds),phase:event.phase,
     player:event.player??null,own:event.ownGoal??null
    })),
    goalsAvailable:true
   };
   if(typeof persistGoalFacts==='function')
    await persistGoalFacts(Number(id),sourcePayload);
   if(typeof persistTimedFacts==='function'){
    const throughMinute=Math.max(91,...(evidence.events??[]).map(event=>
     Number(event.minute??0)+Number(event.injury??0)));
    const base={
     source:'winbeast-feedconstruct',final:true,complete:true,
     timelineAvailable:true,identityVerified:true,scoreVerified:true,
     matchStatus:'FINISHED',dualSourceVerified:true,
     homeScore:evidence.score.home,awayScore:evidence.score.away,
     throughMinute,events:[]
    };
    for(const kind of ['corner','card']){
     if(kind==='card'&&(!evidence.cardsReconciled||evidence.hasYellowRed))continue;
     const pair=kind==='corner'?evidence.counts?.corner:evidence.counts?.card;
     if(!pair)continue;
     const events=(evidence.events??[]).filter(event=>event.type===kind).map(event=>({
      id:event.id,type:kind,team:event.team,minute:event.minute,
      injury:event.injury??0,seconds:event.seconds==null?null:
       (Number(event.minute)+Number(event.injury??0))*60+Number(event.seconds),
      phase:event.phase,cardColor:event.cardColor??null,
      playerName:event.player??null,
      detail:event.manualReviewReason??null
     }));
     await persistTimedFacts(Number(id),{
      ...base,kind,homeCount:pair.home,awayCount:pair.away,events
     });
    }
   }
   // A yellow-red dismissal is a terminal manual-review state. Other
   // card mismatches/incomplete timelines are retried on later provider polls
   // so goals/corners can settle without freezing an unresolved card market.
   const terminalReconciliation=evidence.cardsReconciled===true||evidence.hasYellowRed===true;
   if(terminalReconciliation){
    cache.committedSignature=signature;
    cache.committedAt=currentTime;
   }
   await write(key,cache);
   health.providers.winbeastFeedConstruct={
    ...(health.providers.winbeastFeedConstruct??{}),
    lastFinalVerifiedAt:new Date(currentTime).toISOString(),
    lastFinalEventCount:evidence.events?.length??0,
    lastVerificationAt:new Date(currentTime).toISOString(),
    lastVerificationProviders:['WINBEAST','FEEDCONSTRUCT'],
    cardsReconciled:evidence.cardsReconciled
   };
   return {status:'MATCH',events:evidence.events?.length??0,finalReady:true};
  })().catch(error=>{
   const providerState=health.providers.winbeastFeedConstruct??{};
   health.providers.winbeastFeedConstruct={
    ...providerState,
    lastError:/^(?:SPORTING|WINBEAST|FEEDCONSTRUCT)_[A-Z0-9_]+$/.test(String(error?.message??''))
     ?String(error.message):'WINBEAST_FEEDCONSTRUCT_POLL_FAILED',
    lastFailedMatchId:id,
    lastFailedSource:String(error?.providerSource??'UNKNOWN'),
    lastFailedEndpoint:String(error?.providerEndpoint??''),
    lastHttpStatus:Number.isFinite(Number(error?.httpStatus))?Number(error.httpStatus):null,
    lastProviderMessage:String(error?.providerMessage??'').slice(0,240)||null
   };
   return {status:'ERROR',error:health.providers.winbeastFeedConstruct.lastError};
  }).finally(()=>sportingFlights.delete(id));
  sportingFlights.set(id,flight);
  return flight;
 }
 const providerOrder=async kind=>{
  const providers=Object.keys(specs).filter(key=>!specs[key].incidentOnly&&(!specs[key].env||env[specs[key].env]));
  const r=await runQuery(`insert into app_stats_cache(cache_key,payload) values($1,'{"cursor":1}'::jsonb)
   on conflict(cache_key) do update set payload=jsonb_build_object('cursor',coalesce((app_stats_cache.payload->>'cursor')::bigint,0)+1),updated_at=now() returning payload`,['rotation:'+kind]);
  const start=(Number(r.rows[0].payload.cursor)-1)%providers.length;
  return [...providers.slice(start),...providers.slice(0,start)];
 };
 const reserve=async(provider,period,limit)=>{
  const r=await runQuery('insert into app_stats_usage(provider,period,calls) values($1,$2,1) on conflict(provider,period) do update set calls=app_stats_usage.calls+1 where app_stats_usage.calls<$3 returning calls',[provider,period,limit]);
  if(!r.rows.length)throw Error('STATS_QUOTA');
 };
 const httpFlights=new Map();
 function api(provider,path,ttl=0){
  const key=provider+'|'+ttl+'|'+path;
  if(httpFlights.has(key))return httpFlights.get(key);
  const flight=performApi(provider,path,ttl).finally(()=>httpFlights.delete(key));httpFlights.set(key,flight);return flight;
 }
 async function performApi(provider,path,ttl=0){
  const s=specs[provider];if(s.env&&!s.optionalEnv&&!env[s.env])throw Error('STATS_NOT_CONFIGURED');
  const key='http:'+provider+':'+path,cached=ttl?await read(key):null;
  if(cached&&now()-cached.at<ttl)return cached.data;
  const blocked=await read('blocked:'+provider);if(blocked?.until>now())throw Error('STATS_PAUSED');
  const date=new Date(now()).toISOString(),cap=(suffix,fallback)=>{
   const value=env[provider.toUpperCase()+'_'+suffix],number=Number(value);
   return value!=null&&String(value).trim()!==''&&Number.isFinite(number)?Math.min(fallback,Math.max(0,Math.floor(number))):fallback;
  };
  const dayEnd=Date.parse(date.slice(0,10)+'T00:00:00Z')+86400000,monthEnd=Date.UTC(Number(date.slice(0,4)),Number(date.slice(5,7)),1);
  const limits=[{period:date.slice(0,10),limit:cap('DAY_LIMIT',s.day),until:dayEnd},{period:date.slice(0,7),limit:cap('MONTH_LIMIT',s.month),until:monthEnd}];
  const usage=(await runQuery('select period,calls from app_stats_usage where provider=$1 and period=any($2::text[])',[provider,limits.map(x=>x.period)])).rows;
  const exhausted=limits.filter(x=>x.limit===0||Number(usage.find(u=>u.period===x.period)?.calls??0)>=x.limit);
  if(exhausted.length){await write('blocked:'+provider,{until:Math.max(...exhausted.map(x=>x.until))});throw Error('STATS_QUOTA');}
  // Reserve before sending: errors/timeouts count too, including after restarts.
  for(const limit of limits){try{await reserve(provider,limit.period,limit.limit);}catch(e){if(e.message==='STATS_QUOTA')await write('blocked:'+provider,{until:limit.until});throw e;}}
  const headers=s.header&&env[s.env]?{[s.header]:(s.prefix??'')+env[s.env]}:{};
  health.providers[provider]={...(health.providers[provider]??{}),lastRequestAt:new Date(now()).toISOString()};
  const target=String(path),url=target.startsWith('http://')||target.startsWith('https://')?target:s.base+target;
  const r=await request(url,{headers:{Accept:'application/json','User-Agent':'Mozilla/5.0 KokosaStats/1.0',...headers},signal:AbortSignal.timeout(12000)});
  const headersOf=name=>r.headers?.get(name),resetAt=value=>{const n=Number(value);return value!=null&&Number.isFinite(n)&&n>0?n*1000:0;};
  let until=0;
  for(const [remaining,reset,fallback] of [['X-RateLimit-Remaining','X-RateLimit-Reset',dayEnd],['X-RateLimit-Month-Remaining','X-RateLimit-Month-Reset',monthEnd],['x-ratelimit-requests-remaining','x-ratelimit-requests-reset',dayEnd]]){
   const value=headersOf(remaining);if(value!=null&&value.trim()!==''&&Number(value)===0)until=Math.max(until,resetAt(headersOf(reset))||fallback);
  }
  if(!r.ok&&[401,402,403,429].includes(r.status)){
   const retry=headersOf('Retry-After'),seconds=Number(retry);
   const retryAt=retry!=null&&(Number.isFinite(seconds)&&seconds>=0)?now()+seconds*1000:Date.parse(retry);
   until=Math.max(until,Number.isFinite(retryAt)&&retryAt>now()?retryAt:now()+(r.status===429?3600000:86400000));
  }
  if(until>now())await write('blocked:'+provider,{until});
  if(!r.ok)throw Error('STATS_HTTP_'+r.status);
  const data=await r.json();if(data.success===false||(data.errors&&Object.keys(data.errors).length))throw Error('STATS_PROVIDER_ERROR');
  health.providers[provider]={...(health.providers[provider]??{}),lastSuccessAt:new Date(now()).toISOString(),lastError:null};
  if(ttl)await write(key,{at:now(),data});return data;
 }
 async function discover(provider,row){
  const day=new Date(row.start_at??row.startAt).toISOString().slice(0,10);let list=[];
  if(provider==='bsd'){
   for(let offset=0;offset<2000;offset+=200){
    const d=await api(provider,`/events/?date_from=${day}&date_to=${day}&limit=200&offset=${offset}`,3600000);
    if(!Array.isArray(d.results))throw Error('STATS_INVALID_RESPONSE');
    list.push(...d.results.map(x=>({id:x.id,home:x.home_team?.name??x.home_team,away:x.away_team?.name??x.away_team,start:x.event_date??x.kickoff??x.kickoff_time??x.date,competition:x.competition?.name??x.league?.name??x.tournament?.name??x.competition_name??x.league_name,country:x.country?.name??x.league?.country?.name??x.country_name,raw:x})));
    if(!d.next)return uniqueFixture(row,list);
   }throw Error('STATS_INCOMPLETE_PAGES');
  }else if(provider==='sportapi'){
   const d=await api(provider,'/fixtures/date/'+day,3600000);list=(d.data??[]).map(x=>({id:x.id,home:x.home_team?.name??x.home_team?.displayName??x.home_team,away:x.away_team?.name??x.away_team?.displayName??x.away_team,start:x.kickoff_utc??x.kickoff??x.date,competition:x.league?.name??x.competition?.name??x.tournament?.name,country:x.country?.name??x.league?.country?.name,raw:x}));
  }else if(provider==='goalapi'){
   for(let offset=0;offset<1000;offset+=100){
    const d=await api(provider,'/fixtures/date/'+day+'?limit=100&offset='+offset,3600000);
    if(d.success!==true||!Array.isArray(d.data))throw Error('STATS_INVALID_RESPONSE');
    list.push(...d.data.map(x=>({id:x.id,home:x.homeTeam?.name??x.homeTeamName,away:x.awayTeam?.name??x.awayTeamName,start:x.kickoffUtc,competition:x.competition?.name??x.league?.name??x.tournament?.name,country:x.country?.name??x.league?.country?.name,raw:x})));
    if(!d.pagination?.hasMore)return uniqueFixture(row,list);
   }
   throw Error('STATS_INCOMPLETE_PAGES');
  }else if(provider==='apifootball'){
    // Finished fixtures may retain service=LIVE in the bookmaker catalog.
    // Use the dated archive after FT; the provider's live list drops them.
    const isLive = live(row);
    const path = isLive ? '/fixtures?live=all' : '/fixtures?date='+day;
    const d=await api(provider,path,isLive ? 60000 : 3600000);
    list=(d.response??[]).map(x=>({id:x.fixture.id,home:x.teams.home.name,away:x.teams.away.name,start:x.fixture.date,competition:x.league?.name,country:x.league?.country,raw:x}));
   }else{
   for(const league of String(env.WORLDCUP26_LEAGUES??'eng.1,esp.1,ita.1,ger.1,fra.1,por.1').split(',').filter(x=>/^[a-z0-9.]+$/.test(x))){
    const d=await api(provider,`/get/soccer/${league}/scoreboard?dates=${day.replaceAll('-','')}`,displayTtl);
    for(const x of d.events??[]){const c=x.competitions?.[0],t=c?.competitors??[];list.push({id:x.id,home:t.find(t=>t.homeAway==='home')?.team?.displayName,away:t.find(t=>t.homeAway==='away')?.team?.displayName,start:x.date,competition:c?.name??c?.shortName,country:c?.area?.name??c?.country?.name,league,raw:x});}
   }
  }
  return uniqueFixture(row,list);
 }
 async function collect(provider,m,ttl=0,options={}){
  const get=path=>api(provider,path,ttl);
  if(provider==='bsd'){
   const f=await get(`/events/${m.id}/`),availability=await get(`/events/${m.id}/availability/`);
   const inc=await get(`/events/${m.id}/incidents/`),stats=await get(`/events/${m.id}/stats/`),lineups=await get(`/events/${m.id}/lineups/`);
   let commentary=null;
   if(options.includeCommentary===true){
    try{commentary=await get(`/events/${m.id}/commentary/`);}
    catch{commentary={has_play_by_play:false,commentary:null};}
   }
   return {...normalizeBsd(f,inc,stats,lineups,availability),...bsdTimedIncidents(inc.incidents,commentary,availability),
     otherIncidents:rawProviderIncidents(provider,inc.incidents),sourcePayload:{incidents:inc,commentary,statistics:stats}};
  }
  if(provider==='goalapi'){
   const detail=await get('/fixtures/'+m.id),e=await get('/fixtures/'+m.id+'/events'),l=await get('/fixtures/'+m.id+'/lineups');
   if(!detail.success||String(detail.data?.id)!==String(m.id)||!e.success||!Array.isArray(e.data)||!l.success)throw Error('STATS_INVALID_RESPONSE');
   if((e.count!=null&&e.count!==e.data.length)||e.pagination?.hasMore)throw Error('STATS_INCOMPLETE_PAGES');
   return {...normalizeGoalApi(detail.data,e.data,l.data??{}),...goalApiTimedIncidents(e.data),
     otherIncidents:rawProviderIncidents(provider,e.data),sourcePayload:{incidents:e.data}};
  }
  if(provider==='apifootball'){
   const f=(await get('/fixtures?id='+m.id)).response?.[0];if(!f)throw Error('STATS_NO_FIXTURE');
   const e=await get('/fixtures/events?fixture='+m.id),l=await get('/fixtures/lineups?fixture='+m.id);
   return {...normalizeApiFootball(f,e.response??[],l.response??[]),...apiFootballTimedIncidents(e.response??[],f),
     otherIncidents:rawProviderIncidents(provider,e.response),sourcePayload:{incidents:e.response}};
  }
  if(provider==='sportapi'){
   const f=(await get('/fixtures/'+m.id)).fixture,e=await get(`/fixtures/${m.id}/events`),l=await get(`/fixtures/${m.id}/lineups`);
   if(!f)throw Error('STATS_NO_FIXTURE');return {...normalizeSportApi(f,e.data??[],l),...sportApiTimedIncidents(e.data??[]),
     otherIncidents:rawProviderIncidents(provider,e.data),sourcePayload:{incidents:e.data}};
  }
  const d=await get(`/get/soccer/${m.league}/scoreboard?dates=${String(m.start).slice(0,10).replaceAll('-','')}`),f=d.events?.find(x=>String(x.id)===String(m.id));if(!f)throw Error('STATS_NO_FIXTURE');
  const plays=[];for(let pageIndex=1;pageIndex<=25;pageIndex++){
   const p=await get(`/get/soccer/${m.league}/events/${m.id}/plays?pageIndex=${pageIndex}&pageSize=100`);plays.push(...(p.items??[]));
   if(pageIndex>=p.pageCount)return {...normalizeWorld(f,plays),
     otherIncidents:rawProviderIncidents(provider,plays),sourcePayload:{plays}};
  }throw Error('STATS_INCOMPLETE_PAGES');
 }
 // Backup incidents are kept in their own provenance namespace. Only
 // recorded FT results and independently fetched same-provider counters can
 // certify a complete supplementary chronology.
 async function update(row,pending=false){
  if(!enabled()||!row)return;const id=String(row.match_id??row.id);
  if(inflight.has(id))return inflight.get(id);
  if(active>=2)return;active++;
  const flight=(async()=>{
   if(!(await watched(id)))return;
   await init();let state=await read('match:'+id)??{mapping:{},attempts:0};
   const result=(await runQuery('select home_score,away_score from app_match_result where match_id=$1',[Number(id)])).rows[0];
   const final=!!result||finished(row);if(!final&&!live(row)&&!(realtime()&&prematchSoon(row,now(),env)))return;
   const contracts=pending?(await runQuery("select market_name from app_ticket_line where match_id=$1 and status='PENDING'",[Number(id)])).rows:[];
   const requiredMethods=[...new Set(contracts.map(eventContract).map(c=>c.method).filter(Boolean))],needsAssists=contracts.some(c=>/assist/i.test(c.market_name));
   const fingerprint=[canonical(row.home),canonical(row.away),Date.parse(row.start_at??row.startAt)].join('|');
   if(state.identity&&state.identity!==fingerprint){state={mapping:{},attempts:0};offers.delete(id);}
   const schedule=pending?'next':'preflightNext';
   if(!final&&state[schedule]>now()+refreshFor(row))state[schedule]=now();
   if(state[schedule]>now()&&!(pending&&final&&state.final!==true)){if(state.offer&&state.expires>now())offers.set(id,state);return;}
   state.final=final;state.identity=fingerprint;state[schedule]=now()+(pending?(final?[180000,900000,3600000,21600000][Math.min(state.attempts++,3)]:refreshFor(row)):refreshFor(row));state.expires=now()+2400000;state.offer=null;
   for(const provider of pending?await providerOrder('evidence'):['bsd']){
    if(!pending&&provider!=='bsd')continue;
    if(specs[provider].env&&!env[specs[provider].env])continue;
    try{
     let m=state.mapping[provider];if(!m){m=await discover(provider,row);if(!m)continue;state.mapping[provider]=m;}
     if(!pending&&provider!=='bsd')continue;
     if(!pending){
      // Legacy explicit coverage checks are restricted to matches with active bets.
      if(provider!=='bsd')continue;
      const a=await api(provider,`/events/${m.id}/availability/`,refreshFor(row)),l=await api(provider,`/events/${m.id}/lineups/`,refreshFor(row));
      const players=Object.values(l.lineups??{}).flatMap(t=>t.players??[]).flatMap(p=>[p.name,p.short_name]).filter(Boolean);
      if(a.available?.incidents===true&&l.lineup_status==='confirmed'&&players.length>=22){state.offer={goals:true,methods:a.available?.shotmap===true,methodFields:{header:a.available?.shotmap===true,leftFoot:a.available?.shotmap===true,rightFoot:a.available?.shotmap===true,own:true,penalty:true},assists:true,players};break;}
      continue;
     }
     const evidence=await collect(provider,m,final?0:refreshFor(row)),cap=goalCapabilities(evidence);
     evidence.providerFixtureId=m.id;evidence.observedAt=new Date(now()).toISOString();
     state.offer={...cap,players:(evidence.participants??[]).filter(x=>x.played).flatMap(x=>[x.name,...(x.aliases??[])])};
     if(!final&&cap.goals&&requiredMethods.every(k=>cap.methodFields?.[k]===true)&&(!needsAssists||cap.assists))break;
    }catch(e){health.providers[provider]={...(health.providers[provider]??{}),lastError:/^STATS_[A-Z_0-9]+$/.test(e.message)?e.message:'STATS_UNAVAILABLE'};/* Provider failures are never zero goals. No credentials or raw responses in logs. */}
   }
   await write('match:'+id,state);offers.set(id,state);if(offers.size>3000)offers.delete(offers.keys().next().value);
  })().finally(()=>{inflight.delete(id);active--;});inflight.set(id,flight);return flight;
 }
 const identityOf=row=>[canonical(row.home),canonical(row.away),Date.parse(row.start_at??row.startAt)].join('|');
 async function finalFixture(provider,m,statisticsPayload){
  if(provider==='bsd')return (await api(provider,`/events/${m.id}/`)).status==='finished';
  if(provider==='goalapi'){const f=await api(provider,'/fixtures/'+m.id);return f.success===true&&String(f.data?.id)===String(m.id)&&f.data.matchStatus==='FINISHED';}
  if(provider==='apifootball')return (await api(provider,'/fixtures?id='+m.id)).response?.[0]?.fixture?.status?.short==='FT';
  if(provider==='sportapi')return (await api(provider,'/fixtures/'+m.id)).fixture?.status==='FT';
  const d=statisticsPayload??await api(provider,`/get/soccer/${m.league}/scoreboard?dates=${String(m.start).slice(0,10).replaceAll('-','')}`);
  return d.events?.find(x=>String(x.id)===String(m.id))?.competitions?.[0]?.status?.type?.completed===true;
 }
 async function warmStatistics(row){
  if(!enabled()||!row)return;
  // Detail-triggered enrichment is ticket-scoped. The public live-board loop
  // independently polls every LIVE fixture, including matches with no tickets.
  const ticketActive=await watched(row.match_id??row.id);
  if(ticketActive&&sportingEnabled())await pollWinbeastFeedConstructEvidence(row);
  const displayEligible=live(row)||finished(row)||
   viewed.has(String(row.match_id??row.id))||
   realtime()&&prematchSoon(row,now(),env);
  if(!displayEligible)return;
  let final=finished(row);
  const primary={},id=String(row.match_id??row.id),identity=identityOf(row),localTtl=refreshFor(row);
  const dataTtl=urgent.has(id)?0:localTtl;
  const cached=displayCache.get(id);
  const statsReady=(entry,fields=requiredStats)=>fields.every(field=>['home','away'].every(side=>entry.values[field]?.[side]!=null));
  // Check the durable FT archive before reusing a live timer: the catalogue
  // can still say LIVE after the final result has already been verified.
  if(displayFlights.has(id))return displayFlights.get(id);
  const slot=displayActive<2?(displayActive++,null):new Promise(resolve=>displayWaiters.push(resolve));
  const flight=(async()=>{
   if(slot)await slot;
   if(!(await watched(id)))return;
   const result=(await runQuery('select * from app_match_result where match_id=$1',[Number(id)])).rows[0];
   if(result)final=true;
   const pendingMarkets=final?(await runQuery("select distinct l.market_name from app_ticket_line l join app_ticket t on t.id=l.ticket_id where l.match_id=$1 and l.status='PENDING' and t.status='PENDING'",[Number(id)])).rows:[];
   const settlementFields=[...new Set(pendingMarkets.flatMap(line=>settlementStatisticFields(line)))];
   // Some accepted aggregate-stat titles are not yet present in the current
   // bookmaker market dictionary. A pending ticket still requires final stats
   // verification; do not silently skip the provider pass when its catalog lags.
   const pendingAggregateStatisticMarket=pendingMarkets.some(line=>
    /(?:total|team|home|away|over|under)[^a-z]*(?:corner|card|shots?|fouls?|possession|offsides?)|(?:corner|card|shots?|fouls?|possession|offsides?)[^a-z]*(?:total|over|under|team)/i.test(String(line.market_name??'')));
   // Create the event-fact/coverage tables before querying final coverage.
   await init();
   let pendingEventRows=[];
   if(final){
    try{
     const pendingEventCandidates=(await runQuery(
      "select l.market_name,l.live_contract,l.accepted_contract,l.market_key,"+
      "l.outcome_key,l.outcome_name,l.line,l.period "+
      "from app_ticket_line l join app_ticket t on t.id=l.ticket_id "+
      "where l.match_id=$1 and l.status='PENDING' and t.status='PENDING' "+
      "and (l.live_contract is not null or l.accepted_contract is not null)",[Number(id)])).rows;
     pendingEventRows=pendingHistoricalEventRows(pendingEventCandidates)
      .filter(line=>!isPlayerOfferMarket(line));
    }catch(error){
     // Older test/import schemas may not yet contain frozen native contracts.
     // They simply have no native event-timeline fallback candidates.
     if(String(error?.code??'')!=='42703')throw error;
    }
   }
   const pendingEventKinds=[...new Set(pendingEventRows.map(row=>String(row.kind)))];
   const statsPayload=typeof result?.statistics==='string'?(()=>{try{return JSON.parse(result.statistics);}catch{return {};}})():result?.statistics??{};
   const statReviewRow=pendingEventKinds.length?(await runQuery(
    'select payload from app_stat_review where match_id=$1',[Number(id)])).rows[0]:null;
   const statReview=typeof statReviewRow?.payload==='string'?(()=>{try{return JSON.parse(statReviewRow.payload);}catch{return {};}})():statReviewRow?.payload??{};
   const validCount=value=>value!=null&&value!==''&&Number.isSafeInteger(Number(value))&&Number(value)>=0;
   const pairForEvent=kind=>{
    if(kind==='goal')return {home:validCount(result?.home_score)?Number(result.home_score):null,
    away:validCount(result?.away_score)?Number(result.away_score):null};
    const field=kind==='corner'?'corners':'cards';
    let home=kind==='corner'?result?.corners_home:result?.cards_home;
    let away=kind==='corner'?result?.corners_away:result?.cards_away;
    home??=statsPayload[field]?.home??statReview.consensus?.[field]?.home;
    away??=statsPayload[field]?.away??statReview.consensus?.[field]?.away;
    if(kind==='card'&&(!validCount(home)||!validCount(away))){
     const yellow=statsPayload.yellow??statReview.consensus?.yellow;
     const red=statsPayload.red??statReview.consensus?.red;
     if(validCount(yellow?.home)&&validCount(yellow?.away)&&validCount(red?.home)&&validCount(red?.away)){
      home=Number(yellow.home)+Number(red.home);away=Number(yellow.away)+Number(red.away);
     }
    }
    return {home:validCount(home)?Number(home):null,away:validCount(away)?Number(away):null};
   };
   let finalTimelineNeeds=[];
   if(pendingEventKinds.length){
    const coverageRows=(await runQuery(
     "select provider,kind,count_home,count_away,complete,confirmed_at,card_colors_verified "+
     "from app_match_event_coverage where match_id=$1 and provider='winbeast-feedconstruct' and kind=any($2::text[])",[Number(id),pendingEventKinds])).rows;
    const sourceStateRows=hasTimelineDependentContracts(pendingEventRows)
     ?(await runQuery(
       "select timeline_available,timeline_complete,timeline_truncated "+
       "from app_match_event_source_state where match_id=$1 and provider='winbeast-feedconstruct'",[Number(id)])).rows
     :[];
    const primaryTimelineState=sourceStateRows[0]??null;
    const forceHistoricalTimeline=requiresHistoricalTimelineRecovery(pendingEventRows,primaryTimelineState);
    finalTimelineNeeds=pendingEventKinds.filter(kind=>{
     const totals=pairForEvent(kind);
     const colorRequired=kind==='card'&&pendingEventRows.some(row=>
      row.kind==='card'&&(/yellow|red/i.test(String(row.market_name??''))||['yellow','red'].includes(String(row.card_color).toLowerCase())));
     return !coverageRows.some(row=>{
      if(row.kind!==kind||row.complete!==true||row.confirmed_at==null)return false;
      // A partial/truncated primary chronology cannot satisfy sequence,
      // window, first/last or period markets merely because the final counts match.
      if(row.provider==='winbeast-feedconstruct'&&forceHistoricalTimeline&&
         pendingEventRows.some(line=>line.kind===kind&&timelineRequiredContractKinds.has(
          String(line.contract_kind??line.live_contract?.kind??''))))return false;
      if(totals.home!=null&&Number(row.count_home)!==totals.home)return false;
      if(totals.away!=null&&Number(row.count_away)!==totals.away)return false;
      if(colorRequired&&row.card_colors_verified!==true)return false;
      return row.provider==='winbeast-feedconstruct';
     });
    });
   }
    // Missing event timelines trigger configured alternative-provider recovery,
    // but only for event types still used by pending tickets.
   const requiredForMatch=[...new Set([...(final?[]:requiredStats),...settlementFields])];
   const matchStatsReady=entry=>statsReady(entry,requiredForMatch);
   const finalReviewNeeded=final&&(settlementFields.length>0||finalTimelineNeeds.length>0);
   const eventKindsKey=JSON.stringify(finalTimelineNeeds.slice().sort());
   const old=cached??await read('display:'+id);
   const requiredKey=[...requiredForMatch].sort().join('|');
   const cachedKey=[...(old?.settlementFields??[])].sort().join('|');
   if(old?.version===6&&old.identity===identity&&old.next>now()&&Number.isFinite(Number(old.at))&&now()-Number(old.at)<localTtl&&!urgent.has(id)&&(!final||old.finalReview&&cachedKey===requiredKey&&old.finalEventKindsKey===eventKindsKey)){displayCache.set(id,old);return;}
   // Start each refresh with new facts. Keeping non-null values froze live totals forever.
   const entry={version:6,identity,values:{},goalIntervals:null,sources:{},at:now()};
   const persistedHistoricalKinds=new Set();
   const persistTimedKind=async(source,kind,homeCount,awayCount,events,timelineAvailable,homeScore,awayScore,throughMinute=91)=>{
    if(!finalTimelineNeeds.includes(kind)||typeof persistTimedFacts!=='function'||timelineAvailable!==true||
       !Array.isArray(events)||!validCount(homeCount)||!validCount(awayCount))return null;
    try{
     const saved=await persistTimedFacts(Number(id),{source,kind,final:true,complete:true,timelineAvailable:true,
      homeCount:Number(homeCount),awayCount:Number(awayCount),homeScore,awayScore,
      throughMinute:Number(throughMinute)||91,events});
     if(saved?.stored===true||saved?.reason==='ALREADY_VERIFIED')persistedHistoricalKinds.add(kind);
     return saved;
    }catch(error){
     console.warn('[historical event fallback]',id,kind,source,String(error?.message??error));
     return null;
    }
   };
   // Only an already persisted Winbeast + FeedConstruct result may seed
   // financial-grade final counters. The Zizobet fixture row is never treated
   // as a score/statistics baseline.
   let archivedStats=result?.statistics??{};
   if(typeof archivedStats==='string'){try{archivedStats=JSON.parse(archivedStats);}catch{archivedStats={};}}
   const archiveSource=String(result?.source??'').toUpperCase();
   const hasVerifiedFinal=['WINBEAST_FEEDCONSTRUCT','ADMIN'].includes(archiveSource);
   const primaryArchive=hasVerifiedFinal?{
    ...archivedStats,
    corners:{home:result?.corners_home??archivedStats.corners?.home??null,
      away:result?.corners_away??archivedStats.corners?.away??null},
    cards:{home:result?.cards_home??archivedStats.cards?.home??null,
      away:result?.cards_away??archivedStats.cards?.away??null}
   }:{};
   // Reuse the latest ticket-scoped FeedConstruct statistics for live display.
   // These are primary sporting-provider values, not Zizobet Dashboard counters.
   const primarySportingCache=await read('winbeast-feedconstruct:'+id);
   const primarySportingStats=primarySportingCache?.evidence?.statistics??{};

   if(primaryArchive.cards?.home==null&&primaryArchive.cards?.away==null&&
      ['home','away'].every(side=>primaryArchive.yellow?.[side]!=null&&primaryArchive.red?.[side]!=null))
    primaryArchive.cards={home:Number(primaryArchive.yellow.home)+Number(primaryArchive.red.home),away:Number(primaryArchive.yellow.away)+Number(primaryArchive.red.away)};
   for(const field of [...supplementalStats,'cards']){
    const value=primaryArchive[field];
    if(value&&['home','away'].some(side=>value[side]!=null&&Number.isFinite(Number(value[side])))){
     entry.values[field]={home:value.home==null?null:Number(value.home),away:value.away==null?null:Number(value.away)};
     if(entry.values[field].home!=null&&entry.values[field].away!=null)
      entry.sources[field]=archiveSource==='ADMIN'?'ADMIN':'winbeast-feedconstruct';
    }
   }
   const primaryStatFields={
    shotsOnTarget:'shotsOnTarget',fouls:'fouls',corners:'corners',
    yellow:'yellowCards',red:'redCards'
   };
   for(const [field,sourceField] of Object.entries(primaryStatFields)){
    const value=primarySportingStats?.home?.[sourceField]!=null||primarySportingStats?.away?.[sourceField]!=null
     ?{home:primarySportingStats?.home?.[sourceField]??null,away:primarySportingStats?.away?.[sourceField]??null}
     :null;
    if(value&&['home','away'].some(side=>value[side]!=null&&Number.isFinite(Number(value[side])))){
     const current=entry.values[field]??{};
     entry.values[field]={home:current.home??(value.home==null?null:Number(value.home)),
      away:current.away??(value.away==null?null:Number(value.away))};
     if(entry.values[field].home!=null&&entry.values[field].away!=null)
      entry.sources[field]='winbeast-feedconstruct';
    }
   }
   if(entry.values.yellow&&entry.values.red&&
      ['home','away'].every(side=>entry.values.yellow[side]!=null&&entry.values.red[side]!=null)&&
      !entry.values.cards){
    entry.values.cards={home:Number(entry.values.yellow.home)+Number(entry.values.red.home),
     away:Number(entry.values.yellow.away)+Number(entry.values.red.away)};
    entry.sources.cards='winbeast-feedconstruct';
   }
   // Event actors are display enrichment only. They are not used as score,
   // chronology or financial verification evidence.
   let primaryFacts=[],primaryGoal=null,primaryActors=[],dashboardActors=[],goalCoverage=null;
   const actorSQL="select provider_event_id,kind,minute,team,card_color,player_name,aiscore_player_name,aiscore_verified,own_goal,supplemental_player_name,supplemental_verified from app_match_event_fact where match_id=$1 and provider='winbeast-feedconstruct' and kind in ('goal','card','foul','corner') and active=true";
   const refreshActors=async()=>{primaryActors=(await runQuery(actorSQL,[Number(id)])).rows;return primaryActors;};
   const dashboardActorSQL="select dashboard_observation_id,kind,minute,team,card_color,counter_ordinal,canonical_event_id,own_goal,penalty,player_name,supplemental_player_name,supplemental_actor_provider,supplemental_verified,supplemental_own_goal,supplemental_penalty,supplemental_method_provider,supplemental_method_verified,supplemental_method_conflict,active from app_match_event_fact where match_id=$1 and provider='zizobet-dashboard' and kind in ('goal','card') and active=true";
   const refreshDashboardActors=async()=>{dashboardActors=(await runQuery(dashboardActorSQL,[Number(id)])).rows;return dashboardActors;};
   const needsDashboardActors=()=>dashboardActors.some(f=>['goal','card'].includes(f.kind)&&
     !f.player_name&&!(f.supplemental_verified&&f.supplemental_player_name));
   const needsDashboardGoalMethods=()=>dashboardActors.some(f=>f.kind==='goal'&&
     f.canonical_event_id&&f.supplemental_method_verified!==true&&
     (typeof f.own_goal!=='boolean'||typeof f.penalty!=='boolean'));
   const needsActors=()=>primaryActors.some(f=>['goal','card','foul'].includes(f.kind)&&
     !f.player_name&&!(f.aiscore_verified&&f.aiscore_player_name)&&
     !(f.supplemental_verified&&f.supplemental_player_name));
   try{
    const coverage=(await runQuery(
      "select through_minute,count_home,count_away,confirmed_at "+
      "from app_match_event_coverage where match_id=$1 and provider='winbeast-feedconstruct' and kind='goal'",
      [Number(id)])).rows[0];
    await refreshActors();
    await refreshDashboardActors();
    if(coverage){
     goalCoverage=coverage;
     primaryFacts=(await runQuery(
       "select provider_event_id,minute,team,phase,player_name,aiscore_player_name,aiscore_verified, "+
       "own_goal,supplemental_player_name,supplemental_verified "+  
       "from app_match_event_fact where match_id=$1 and provider='winbeast-feedconstruct' and kind='goal' and active=true",
       [Number(id)])).rows;
     primaryGoal=primaryGoalDisplay(coverage,primaryFacts,row);
     if(primaryGoal){
      entry.goalIntervals=primaryGoal.goalIntervals;
      entry.scorers=primaryGoal.scorers;
      entry.sources.goals='winbeast-feedconstruct';
     }
    }
   }catch{
    // On new installations the fact table may not exist yet. Never invent
    // Zizobet coverage or block ordinary scoreboard/statistics rendering.
   }
   // Even when Zizobet reports goals but its incident timeline is missing,
   // an opened match still needs a source-labelled scorer history.
   // Enrichment attaches only to a Zizobet incident, never an inferred goal.
   const needsAnyActors=()=>needsActors()||needsDashboardActors()||needsDashboardGoalMethods();
   const observations=[],attempted=[],unavailable={};
   if(final&&result&&hasVerifiedFinal)observations.push({provider:'winbeast-feedconstruct',final:true,observedAt:new Date(now()).toISOString(),values:{...primaryArchive}});
   const state=await read('match:'+id),mapping={...(state?.identity===identity?state.mapping??{}:{}),...(old?.identity===identity?old.mapping??{}:{})};
   // Final statistic providers run only when a pending market needs aggregate
   // statistics. Event-only markets use the dedicated verified timeline recovery
   // below, avoiding unrelated statistics calls and quota consumption.
   const statisticsProviders=(final&&(settlementFields.length>0||pendingAggregateStatisticMarket))||!matchStatsReady(entry)?await providerOrder('statistics'):[];
   for(const provider of statisticsProviders){
    if(!final&&matchStatsReady(entry))break;
    if(specs[provider].env&&!env[specs[provider].env])continue;
    if(final)attempted.push(provider);
    try{
     const m=mapping[provider]??await discover(provider,row);if(!m){if(final)unavailable[provider]='STATS_NO_FIXTURE';continue;}mapping[provider]=m;
     if(final||!matchStatsReady(entry)){
      try{
       const path=provider==='bsd'?'/events/'+m.id+'/stats/':provider==='goalapi'?'/fixtures/'+m.id+'/statistics':provider==='sportapi'?'/fixtures/'+m.id+'/stats':provider==='apifootball'?'/fixtures/statistics?fixture='+m.id:'/get/soccer/'+m.league+'/scoreboard?dates='+String(m.start).slice(0,10).replaceAll('-','');
       const payload=await api(provider,path,final?0:dataTtl),values=displayTeamStatistics(provider,payload,m);
       if(final){if(await finalFixture(provider,m,payload)){
        const observedValues=supplementalSnapshot(values);
        if(values.yellow&&values.red&&['home','away'].every(side=>values.yellow[side]!=null&&values.red[side]!=null))
         observedValues.cards={home:Number(values.yellow.home)+Number(values.red.home),away:Number(values.yellow.away)+Number(values.red.away)};
        observations.push({provider,final:true,values:observedValues,fixtureId:m.id,observedAt:new Date(now()).toISOString()});
       }else unavailable[provider]='STATS_NOT_FINAL';}
       if(!final||observations.some(source=>source.provider===provider&&source.final===true)){
       for(const field of supplementalStats){
        const pair=values[field];if(!pair)continue;
        const current=entry.values[field]??{};
        // Compare secondary values only with verified final-primary facts already in entry.
        // A stale live row must not veto a missing FT statistic.
        if(['home','away'].some(side=>current[side]!=null&&pair[side]!=null&&current[side]!==pair[side]))continue;
        if(current.home==null&&pair.home!=null)current.home=pair.home;
        if(current.away==null&&pair.away!=null)current.away=pair.away;
        entry.values[field]=current;
        if(current.home!=null&&current.away!=null)entry.sources[field]=provider;
       }
       if(values.yellow&&values.red&&['home','away'].every(side=>values.yellow[side]!=null&&values.red[side]!=null)&&entry.values.cards?.home==null&&entry.values.cards?.away==null){
        entry.values.cards={home:Number(values.yellow.home)+Number(values.red.home),away:Number(values.yellow.away)+Number(values.red.away)};entry.sources.cards=provider;
       }
       }
      }catch(e){unavailable[provider]=/^STATS_[A-Z_0-9]+$/.test(e.message)?e.message:'STATS_UNAVAILABLE';health.providers[provider]={...(health.providers[provider]??{}),lastError:unavailable[provider]};}
     }
     if(!final&&matchStatsReady(entry))break;
    }catch(e){unavailable[provider]=/^STATS_[A-Z_0-9]+$/.test(e.message)?e.message:'STATS_UNAVAILABLE';health.providers[provider]={...(health.providers[provider]??{}),lastError:unavailable[provider]};}
   }
    // Historical APIs may enrich display-only football information. They are
   // not a fallback for the Winbeast + FeedConstruct settlement chronology.
   // Only the mapped primary provider pair may publish financial event facts.
   // persistHistoricalTimedEvents rejects partial lists and any conflict with
   // Zizobet's published FT counters or score.
   // No historical API may replace a missing Winbeast + FeedConstruct
   // chronology for financial settlement. Incomplete primary evidence stays pending.
    // Goal actors stay with the primary timeline/AiScore path.
   if(needsAnyActors()){
    try{
     const {footballInformation}=await import('./football-information.mjs');
     await footballInformation.warm(Number(id));
     await refreshActors();
    }catch(error){health.lastError='AISCORE_ACTOR_LOOKUP_UNAVAILABLE';}
   }
   if(needsAnyActors()){
    const fallback=await providerOrder('missing-player-events');
    if(env.BSD_API_KEY)fallback.splice(0,fallback.length,'bsd',...fallback.filter(provider=>provider!=='bsd'));
    for(const provider of fallback){
     try{
      const fixture=mapping[provider]??await discover(provider,row);
      if(!fixture)continue;
      mapping[provider]=fixture;
      const evidence=await collect(provider,fixture,final?0:localTtl);
      const incidents=backupIncidents(evidence);
      if(incidents.length){
       await storeSupplementalIncidents(Number(id),provider,fixture.id,incidents,
         {execute:runQuery,payload:evidence});
       await enrichPrimaryActors(Number(id),provider,primaryActors,incidents,
         {execute:runQuery});
       await refreshActors();
       await enrichDashboardActors(Number(id),provider,dashboardActors,incidents,{execute:runQuery});
       await refreshDashboardActors();
      }
      if(!needsAnyActors())break;
     }catch(error){
      health.providers[provider]={...(health.providers[provider]??{}),
       lastActorError:/^STATS_[A-Z_0-9]+$/.test(String(error?.message))?
       error.message:'STATS_UNAVAILABLE'};
     }
    }
   }
   if(goalCoverage&&primaryGoal?.hasGoals){
    try{
     const {rows:fresh}=await runQuery(
      "select provider_event_id,minute,team,phase,player_name,own_goal,"+
      "aiscore_player_name,aiscore_verified,"+
      "supplemental_player_name,supplemental_verified "+
      "from app_match_event_fact where match_id=$1 and provider='zizobet' "+
      "and kind='goal' and active=true",[Number(id)]);
     const verified=primaryGoalDisplay(goalCoverage,fresh,row);
     if(verified){entry.scorers=verified.scorers;entry.goalIntervals=verified.goalIntervals;}
    }catch(error){health.lastError='GOAL_ACTOR_DISPLAY_UNAVAILABLE';}
   }
   if(final&&settlementFields.length>0){
    try{
     const mappingResult=await runQuery(
      'select aiscore_id,mapping_status from app_football_information_map where match_id=$1',[Number(id)]
     ).catch(error=>{
      // A fresh install may not have the optional AiScore mapping table yet.
      if(String(error?.code??'')==='42P01')return {rows:[]};
      throw error;
     });
     const mapping=mappingResult.rows?.[0];
     // AiScore is eligible only after the exact fixture mapping was confirmed.
     // An absent/unverified mapping is not a failed provider attempt and must
     // not keep an otherwise settled ticket in an endless retry loop.
     if(mapping?.mapping_status==='CONFIRMED'&&mapping.aiscore_id){
      attempted.push('aiscore');
      const {readAiScoreFinalStatistics}=await import('./football-information.mjs');
      const aiScore=await readAiScoreFinalStatistics(Number(id),row,{runQuery,now});
      if(aiScore)observations.push(aiScore);
      else unavailable.aiscore='NO_CONFIRMED_FINAL_STAT_SNAPSHOT';
     }
    }catch(error){
     unavailable.aiscore=/^STATS_[A-Z_0-9]+$/.test(String(error?.message))?error.message:'AISCORE_FINAL_STAT_UNAVAILABLE';
    }
   }
   if(final){const review=compareFinalStatistics(observations,{attempted,unavailable});
    await runQuery('insert into app_stat_review(match_id,payload)values($1,$2::jsonb)on conflict(match_id)do update set payload=excluded.payload,updated_at=now()',[Number(id),JSON.stringify(review)]);
    entry.finalReview=review;
   }
   entry.settlementFields=requiredForMatch;
   entry.finalEventKindsKey=eventKindsKey;
   entry.finalEventReview=true;
   const finalRetryMs=Math.max(15000,Number(env.STATS_FINAL_RETRY_MS)||60000);
   const finalReviewRetry=final&&(!matchStatsReady(entry)||Object.keys(unavailable).length>0||
    finalTimelineNeeds.some(kind=>!persistedHistoricalKinds.has(kind)));
   entry.next=now()+(finalReviewRetry?Math.min(localTtl,finalRetryMs):localTtl);
   entry.at=now();entry.mapping=mapping;
   await write('display:'+id,entry);displayCache.set(id,entry);if(displayCache.size>3000)displayCache.delete(displayCache.keys().next().value);
  })().finally(()=>{displayFlights.delete(id);const next=displayWaiters.shift();if(next)next();else displayActive--;});displayFlights.set(id,flight);return flight;
 }
 function displayStatistics(row){
  const entry=displayCache.get(String(row.match_id??row.id));
  if(!entry?.values||entry.identity!==identityOf(row)||now()-entry.at>refreshFor(row)*2)return row.stats;
  const primary=teamStatisticsFromRow(row),stats={...(row.stats??{})};
  for(const field of supplementalStats){
   const pair=entry.values[field];if(!pair)continue;
   if(['home','away'].some(side=>primary[side]?.[field]!=null&&pair[side]!=null&&primary[side][field]!==pair[side]))continue;
   for(const side of ['home','away']){
    if(primary[side]?.[field]!=null||pair[side]==null)continue;
    const key=String(row.raw?.[side+'Team']?.id??row.raw?.competitors?.[side==='home'?0:1]?.id??side);
    stats[key]={...(primary[side]??{}),...(stats[key]??{}),[field]:pair[side]};
   }
  }
  return stats;
 }
 /** Historical lookup is opt-in and never infers FT from a live clock.
  * Reuse the configured provider identities, verified kickoff matching, quota
  * accounting and HTTP timeouts. No other match's data may grade this fixture.
  */
 async function recoverHistoricalMatch(row,{neededKinds=[],expectedScore=null}={}){
  if(!enabled()||!row?.home||!row?.away||!Number.isFinite(Date.parse(row.start_at??row.startAt)))return null;
  await init();
  let best=null,bestCoverage=-1;
  const requestedKinds=[...new Set(neededKinds??[])];
  const bestByKind=new Map();
  // If archived event kinds are still missing at FT, make one final, strictly
  // active-ticket-scoped request to the configured alternative endpoints.
  if(requestedKinds.length&&expectedScore){
   try{
    await collectTicketTriggeredIncidentSources({
     ...row,final:true,status:'FT',service:'FT',feed_status:'FT'
    },{kinds:requestedKinds});
   }catch(error){
    console.warn('[final alternative-provider refresh]',row.match_id,String(error?.message??error));
   }
  }
  // Reuse already archived LiveScore/Cloudbet/WorldCup26 snapshots first.
  // These were fetched only after a positive Dashboard change on a match with
  // pending tickets; re-validate fixture, FT score, counters and full timeline
  // before promoting any of them into financial event evidence.
  try{
   const stored=(await runQuery(`select distinct on(provider) provider,provider_fixture_id,payload
    from app_supplemental_match_snapshot
    where match_id=$1 and provider=any($2::text[])
    order by provider,observed_at desc`,[Number(row.match_id),['livescore','cloudbet','worldcup26']])).rows;
   for(const saved of stored){
    const provider=String(saved.provider??'').toLowerCase();
    let payload=saved.payload;
    if(typeof payload==='string'){try{payload=JSON.parse(payload);}catch{payload=null;}}
    const rawFixture=payload?.fixture;
    if(!payload||!rawFixture)continue;
    const fixture={...rawFixture,id:String(saved.provider_fixture_id),provider};
    if(!incidentFixtureMatches(row,fixture))continue;
    const recovered=normalizeTriggeredIncidentPayload(provider,fixture,
      payload.detail,payload.statisticsPayload);
    const home=Number(recovered.score?.home),away=Number(recovered.score?.away);
    if(recovered.score?.home==null||recovered.score?.away==null||
       !Number.isSafeInteger(home)||!Number.isSafeInteger(away)||
       expectedScore&&(home!==Number(expectedScore.home)||away!==Number(expectedScore.away)))continue;
    const normalizedEvents=(recovered.events??[]).map(event=>{
     const minute=Number(event.minute),injury=Number(event.addedMinute??0);
     const absoluteMinute=minute+injury;
     let seconds=event.seconds==null?null:Number(event.seconds);
     if(seconds!=null&&seconds>=0&&seconds<60)seconds=absoluteMinute*60+seconds;
     return {...event,id:String(event.providerEventId),type:event.kind,
      minute,injury,seconds,player:event.playerName??null,
      own:event.ownGoal??null,ownGoal:event.ownGoal??null};
    });
    const statistics=recovered.statistics??{};
    const corners=statistics.corners??null,cards=statistics.cards??null;
    const candidate={source:provider,homeScore:home,awayScore:away,
     cornersHome:corners?.home??null,cornersAway:corners?.away??null,
     cardsHome:cards?.home??null,cardsAway:cards?.away??null,
     statistics,evidence:{...recovered,goalsAvailable:recovered.completeKinds?.includes('goal')===true,
      events:normalizedEvents},
     cornerEvents:normalizedEvents.filter(event=>event.type==='corner'),
     cardEvents:normalizedEvents.filter(event=>event.type==='card'),
     cornerTimelineAvailable:recovered.completeKinds?.includes('corner')===true,
     cardTimelineAvailable:recovered.completeKinds?.includes('card')===true,
     timelineThroughMinute:Math.max(91,...normalizedEvents.map(event=>event.minute+event.injury))};
    const coverage=requestedKinds.filter(kind=>recovered.completeKinds?.includes(kind)).length;
    if(coverage>bestCoverage){best=candidate;bestCoverage=coverage;}
    for(const kind of requestedKinds)
     if(recovered.completeKinds?.includes(kind)&&!bestByKind.has(kind))bestByKind.set(kind,candidate);
   }
  }catch(error){
   health.lastError='TRIGGERED_PROVIDER_ARCHIVE_RECOVERY_UNAVAILABLE';
   console.warn('[historical triggered-provider archive]',row.match_id,String(error?.message??error));
  }
  if(requestedKinds.length&&bestByKind.size===requestedKinds.length)
   return {...best,byKind:Object.fromEntries(bestByKind)};
  for(const provider of await providerOrder('historical-result')){
   try{
    const fixture=await discover(provider,row);
    if(!fixture||!(await finalFixture(provider,fixture)))continue;
    const evidence=await collect(provider,fixture,0,{includeCommentary:requestedKinds.some(kind=>kind==='corner'||kind==='card')});
    const validScore=value=>value!=null&&value!==''&&Number.isSafeInteger(Number(value))&&Number(value)>=0&&Number(value)<=99;
    if(evidence.final!==true||evidence.complete!==true||
       !validScore(evidence.homeScore)||!validScore(evidence.awayScore))continue;
    // Historical totals require explicit final team statistics, not
    // inferred zeroes from a missing provider response.
    let values={};
    try{
      const path=provider==='bsd'?'/events/'+fixture.id+'/stats/':
       provider==='goalapi'?'/fixtures/'+fixture.id+'/statistics':
       provider==='sportapi'?'/fixtures/'+fixture.id+'/stats':
       provider==='apifootball'?'/fixtures/statistics?fixture='+fixture.id:
       '/get/soccer/'+fixture.league+'/scoreboard?dates='+String(fixture.start).slice(0,10).replaceAll('-','');
      values=displayTeamStatistics(provider,await api(provider,path,0),fixture);
    }catch{}
    const validPair=field=>{
      const pair=values[field],valid=v=>v!=null&&v!==''&&Number.isSafeInteger(Number(v))&&Number(v)>=0;
      return pair&&valid(pair.home)&&valid(pair.away)?{home:Number(pair.home),away:Number(pair.away)}:null;
    };
    const corners=validPair('corners'),yellow=validPair('yellow'),red=validPair('red');
    const cards=yellow&&red?{home:yellow.home+red.home,away:yellow.away+red.away}:null;
    const statistics=Object.fromEntries(['shots','shotsOnTarget','fouls','possession','goalKicks']
      .map(field=>[field,validPair(field)]).filter(([,pair])=>pair));
    const candidate={source:provider,homeScore:Number(evidence.homeScore),awayScore:Number(evidence.awayScore),
      cornersHome:corners?.home??null,cornersAway:corners?.away??null,
      cardsHome:cards?.home??null,cardsAway:cards?.away??null,statistics,evidence,
      cornerEvents:evidence.cornerEvents??[],cardEvents:evidence.cardEvents??[],
      cornerTimelineAvailable:evidence.cornerTimelineAvailable===true,
      cardTimelineAvailable:evidence.cardTimelineAvailable===true,
      timelineThroughMinute:evidence.timelineThroughMinute??91};
    const matchesTeamCounts=(events,home,away)=>{
      if(!Array.isArray(events)||!Number.isSafeInteger(home)||!Number.isSafeInteger(away)||
         events.length!==home+away||events.some(event=>!['home','away'].includes(event.team)))return false;
      return events.filter(event=>event.team==='home').length===home&&
       events.filter(event=>event.team==='away').length===away;
    };
    const covers=kind=>{
      if(kind==='goal'){
       const goals=(Array.isArray(evidence.events)?evidence.events:[])
        .filter(event=>event.type==='goal'&&!event.shootout);
       return evidence.goalsAvailable===true&&
        matchesTeamCounts(goals,candidate.homeScore,candidate.awayScore);
      }
      const prefix=kind==='corner'?'corner':'card',
       h=candidate[prefix==='corner'?'cornersHome':'cardsHome'],
       a=candidate[prefix==='corner'?'cornersAway':'cardsAway'],
       list=candidate[prefix+'Events'];
      if(candidate[prefix+'TimelineAvailable']!==true||!matchesTeamCounts(list,h,a))return false;
      // The historical card writer requires each incident to carry an explicit
      // colour; do not select a source that can only pass its count check.
      return kind!=='card'||list.every(event=>['yellow','red'].includes(String(event.cardColor??'').toLowerCase()));
    };
    // Independent supplementary results must agree with an already known
    // FT score before their incident list can authorize any ticket status.
    if(expectedScore&&(
      candidate.homeScore!==Number(expectedScore.home)||
      candidate.awayScore!==Number(expectedScore.away)))continue;
    const coverage=requestedKinds.filter(covers).length;
    if(coverage>bestCoverage){best=candidate;bestCoverage=coverage;}
    // Keep the best independently validated source for EACH event kind.
    // A provider that can reconstruct corners but not cards must not block
    // another provider from supplying the missing card chronology.
    for(const kind of requestedKinds)if(!bestByKind.has(kind)&&covers(kind))
      bestByKind.set(kind,candidate);
    if(requestedKinds.length&&bestByKind.size===requestedKinds.length)break;
   }catch(error){
    health.providers[provider]={...(health.providers[provider]??{}),
      lastError:/^STATS_[A-Z_0-9]+$/.test(error.message)?error.message:'STATS_UNAVAILABLE'};
   }
  }
  return best?{...best,byKind:Object.fromEntries(bestByKind)}:null;
 }
 function displayScorers(row){
   const entry=displayCache.get(String(row.match_id??row.id));
   return entry?.identity===identityOf(row)&&now()-entry.at<=refreshFor(row)*2?
     entry.scorers??[]:[];
  }
  function displayGoalIntervalStats(row){
  const entry=displayCache.get(String(row.match_id??row.id));
  return entry?.identity===identityOf(row)&&now()-entry.at<=refreshFor(row)*2?entry.goalIntervals??null:null;
 }
 function warm(row){
  if(row)viewed.set(String(row.match_id??row.id),now()+12*60000);
  // Detail viewers share the same durable ten-minute cache and quota schedule.
  return warmStatistics(row).catch(error=>{
   health.lastError=/^STATS_[A-Z_0-9]+$/.test(String(error?.message))?
    error.message:'STATS_UNAVAILABLE';
  });
 }
 // Settlement must not race the periodic, rotating display-statistics batch.
 // Explicitly warm every finished fixture that still has pending tickets before
 // the ledger grades it. This is bounded and uses the same fixture validation,
 // provider quotas, final-score reconciliation and event writers as normal refresh.
 async function warmFinalPending(){
  if(!enabled())return {examined:0,warmed:0};
  await init();
  const batchSize=Math.min(16,Math.max(1,Number(env.STATS_FINAL_BATCH_SIZE)||6));
  const cursorState=await read('settlement-final-pending-cursor');
  const after=Number(cursorState?.matchId??0);
  const fetchBatch=async cursor=>(await runQuery(
   "select distinct l.match_id from app_ticket_line l join app_ticket t on t.id=l.ticket_id "+
   "where l.status='PENDING' and t.status='PENDING' "+
   "and l.match_id>$1 order by l.match_id limit $2",[cursor,batchSize])).rows;
  // Round-robin by the last processed fixture. If the tail is exhausted,
  // wrap to the oldest pending IDs; the whole queue is never loaded at once.
  let selected=await fetchBatch(Number.isSafeInteger(after)&&after>0?after:0);
  if(!selected.length&&after>0)selected=await fetchBatch(0);
  const ids=selected.map(row=>String(row.match_id));
  if(!ids.length)return {examined:0,warmed:0};
  let next=0,warmed=0;
  const workers=Array.from({length:Math.min(2,ids.length)},async()=>{
   while(next<ids.length){
    const id=ids[next++];
    try{
     const row=await loadMatch?.(Number(id))??(await loadSnapshots?.([Number(id)]))?.[0];
     if(!row)continue;
     viewed.set(id,now()+12*60000);
     await warmStatistics(row);
     warmed++;
    }catch(error){
     health.providers.settlement={...(health.providers.settlement??{}),
      lastError:/^STATS_[A-Z_0-9]+$/.test(String(error?.message))?error.message:'STATS_FINAL_RECOVERY_FAILED'};
    }
   }
  });
  await Promise.all(workers);
  await write('settlement-final-pending-cursor',{
   matchId:Number(ids.at(-1)),updatedAt:new Date(now()).toISOString()
  });
  return {examined:ids.length,warmed,batchLimit:batchSize};
 }
 let cursor=0,priorityCursor=0,sportingBoardCursor=0;
 async function refreshTicketScopedBatch(){
  const ids=await watchIds(),events=new Set([...(getEventWatchIds?await getEventWatchIds():[])].map(String));
  health.watchedMatches=ids.size;health.lastError=null;
  const all=[...ids],prioritized=all.filter(id=>urgent.has(id)||events.has(id));
  const rest=all.filter(id=>!urgent.has(id)&&!events.has(id));
  // Reserve at least one slot for unbet matches, but rotate urgent/pending
  // bets as well so a constant first subset cannot starve other tickets.
  const size=fastPollBatch(),priorityCap=rest.length?Math.max(1,size-1):size;
  const number=Math.min(priorityCap,prioritized.length);
  const important=Array.from({length:number},
   (_,i)=>prioritized[(priorityCursor+i)%prioritized.length]);
  if(prioritized.length)priorityCursor=(priorityCursor+number)%prioritized.length;
  const normalSlots=Math.max(0,size-number);
  const ordinary=Array.from({length:Math.min(normalSlots,rest.length)},
   (_,i)=>rest[(cursor+i)%rest.length]);
  if(rest.length)cursor=(cursor+ordinary.length)%rest.length;
  const selected=realtime()?[...important,...ordinary]:all;
  for(const id of selected){
   try{
    const row=observed.get(id)?.row??await loadMatch?.(Number(id))??(await loadSnapshots?.([Number(id)]))?.[0];
    if(!row)continue;
    if(realtime()&&prematchSoon(row,now(),env)&&!viewed.has(id)&&!events.has(id)){
     // Before kickoff, goal/corner/foul counters do not exist. Only check
     // fixture, player/lineup availability instead of burning five stat APIs.
     await update(row,false);
    }else{
     await warmStatistics(row);
     if(events.has(id)||realtime()&&prematchSoon(row,now(),env))await update(row,events.has(id));
    }
    urgent.delete(id);
   }catch{health.lastError='STATS_UNAVAILABLE';}
  }
 }
 async function refreshPublicLiveBoard(){
  if(typeof getLiveMatchRows!=='function')return;
  try{
   const sourceRows=await getLiveMatchRows();
   const at=now(),lookbackMs=Math.max(60*60*1000,Math.min(8*60*60*1000,
    Number(env.WINBEAST_FEEDCONSTRUCT_RECENT_KICKOFF_MS)||4*60*60*1000));
   const candidates=(Array.isArray(sourceRows)?sourceRows:[]).filter(row=>{
    if(String(row?.feed_status_source??'').toLowerCase()==='winbeast-feedconstruct'&&
       String(row?.feed_status??'').toUpperCase()==='FT')return false;
    const service=String(row?.service??'').toUpperCase();
    if(service==='LIVE')return true;
    const kickoff=Date.parse(row?.start_at??row?.startAt??'');
    return service==='PREMATCH'&&Number.isFinite(kickoff)&&kickoff<=at&&kickoff>=at-lookbackMs;
   });
   const batch=rotatingBatch(candidates,sportingBoardCursor,
    Math.max(1,Math.min(24,Math.trunc(Number(env.WINBEAST_FEEDCONSTRUCT_LIVE_BATCH)||20))));
   sportingBoardCursor=batch.nextCursor;
   const concurrency=Math.max(1,Math.min(8,Math.trunc(Number(env.WINBEAST_FEEDCONSTRUCT_LIVE_CONCURRENCY)||4)));
   let next=0;
   await Promise.all(Array.from({length:Math.min(concurrency,batch.items.length)},async()=>{
    while(next<batch.items.length){
     const row=batch.items[next++];
     try{await pollWinbeastFeedConstructEvidence(row);}
     catch{health.lastError='WINBEAST_FEEDCONSTRUCT_LIVE_POLL_FAILED';}
    }
   }));
   health.providers.winbeastFeedConstruct={...(health.providers.winbeastFeedConstruct??{}),
    boardCandidates:candidates.length,boardBatch:batch.items.length,
    boardMatchIds:batch.items.map(row=>String(row.match_id??row.id)),boardPolledAt:new Date(at).toISOString()};
  }catch{
   health.providers.winbeastFeedConstruct={...(health.providers.winbeastFeedConstruct??{}),
    boardPollError:'LIVE_BOARD_DISCOVERY_FAILED'};
  }
 }
 async function tick(){
  // The primary live dashboard is not a supplementary statistics provider and
  // must not be disabled by STATS_PROVIDERS_ENABLED or by an empty ticket queue.
  if((!enabled()&&!sportingEnabled())||busy)return;
  busy=true;health.lastRunAt=new Date(now()).toISOString();
  try{
   if(enabled()){
    try{await refreshTicketScopedBatch();}
    catch{health.lastError='STATS_UNAVAILABLE';}
   }else health.watchedMatches=0;
   if(sportingEnabled())await refreshPublicLiveBoard();
  }finally{busy=false;}
 }
 return {warm,warmFinalPending,observeMatch,observeDashboardIncident,warmStatistics,displayStatistics,displayGoalIntervalStats,displayScorers,recoverHistoricalMatch,update,tick,enabled,setSportingEvidencePublisher(fn){sportingEvidencePublisher=typeof fn==='function'?fn:async()=>{};},health:()=>({...health,enabled:enabled(),sportingEvidenceEnabled:sportingEnabled(),observedMatches:observed.size,urgentMatches:urgent.size,cachedMatches:offers.size,cachedStatistics:displayCache.size,refreshIntervalMs:realtime()?Number(env.STATS_LIVE_REFRESH_MS)||30000:refreshMs}),allows(id,market){
  if(!enabled())return false;const s=offers.get(String(id));if(!s?.offer||s.expires<=now())return false;
  const name=String(market.market_name??market.name??'');
  if(!supportedContract(market)||!eventSelectionSupported(market))return false;
  const contract=eventContract(market);
  if(/assist/i.test(contract.name)&&!s.offer.assists)return false;
  if(contract.method&&!(s.offer.methodFields?.[contract.method]??s.offer.methods))return false;
  if(!/^player|goalscorer|goal scorer/.test(contract.name))return s.offer.goals&&!!(contract.timing||/^(?:total goals|who scores|first goal|last goal|own goals?|headed goals?|header goals?|penalty goals?)/.test(contract.name));
  const target=contract.player;
  return !!target&&s.offer.goals&&s.offer.players.some(p=>canonical(p)===canonical(target));
 }};
}
