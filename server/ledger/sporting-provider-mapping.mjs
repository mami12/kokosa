import {query} from '../db.mjs';
import {
 fetchWinbeastMatchList,fetchFeedConstructMatchList,fetchWinbeastMatch,
 fetchFeedConstructMatch,providerMatchRows,resolveFeedConstructMemberMap
} from '../stats-providers/winbeast-feedconstruct.mjs';
import {uniqueFixture,providerKickoffMs} from '../stats-providers/adapters.mjs';

export const SPORTING_PROVIDER_MAPPING_SQL=String.raw`
create table if not exists app_sporting_provider_mapping (
 match_id bigint primary key,
 winbeast_match_id text not null,
 feedconstruct_match_id text not null,
 mapping jsonb not null,
 verified boolean not null default false,
 verified_at timestamptz,
 created_by uuid,
 updated_at timestamptz not null default now()
);
create index if not exists app_sporting_provider_mapping_verified_idx
 on app_sporting_provider_mapping(verified,updated_at desc);
`;
let schemaFlight=null;
export async function ensureSportingProviderMappingSchema(execute=query){
 if(!schemaFlight)schemaFlight=(async()=>{
  for(const statement of SPORTING_PROVIDER_MAPPING_SQL.split(';').map(value=>value.trim()).filter(Boolean))
   await execute(statement);
 })().catch(error=>{schemaFlight=null;throw error;});
 return schemaFlight;
}
const json=value=>{
 if(typeof value==='string'){try{return JSON.parse(value);}catch{return null;}}
 return value&&typeof value==='object'?value:null;
};
const validId=value=>/^\d+$/.test(String(value??'').trim());
const kickoffOf=value=>providerKickoffMs(value);
const extractStart=match=>match?.start_time??match?.startTime??match?.start_time_utc??
 match?.startTimeUtc??match?.start_at??match?.startAt??match?.start_date??match?.startDate??
 match?.scheduled_start??match?.scheduledStart??match?.scheduled_at??match?.kickoffTime??
 match?.kickoff_time??match?.kickoff??match?.dateTime??match?.date_time??match?.date??match?.start??null;
const commonMatchId=value=>{
 const match=String(value??'').trim().match(/^(?:bc:match:)?(\d+)$/);
 return match?.[1]??null;
};
const teamNames=match=>{
 const competitors=match?.competitors??match?.participants??match?.teams??match?.competitorList??match?.competitor_list;
 const list=Array.isArray(competitors)?competitors:[];
 const home=competitors?.home??competitors?.homeTeam??competitors?.home_team??
  match?.homeCompetitor??match?.home_competitor??match?.homeTeam??match?.home_team??
  list.find(item=>['home','1','local'].includes(String(item?.homeAway??item?.home_away??item?.side??item?.position??item?.type??'').toLowerCase()));
 const away=competitors?.away??competitors?.awayTeam??competitors?.away_team??
  match?.awayCompetitor??match?.away_competitor??match?.awayTeam??match?.away_team??
  list.find(item=>['away','2','visitor'].includes(String(item?.homeAway??item?.home_away??item?.side??item?.position??item?.type??'').toLowerCase()));
 return {
  home:home?.name??home?.team?.name??home?.competitor?.name??match?.homeTeamName??
   match?.home_team_name??match?.homeName??match?.home_name??match?.home?.name??match?.home,
  away:away?.name??away?.team?.name??away?.competitor?.name??match?.awayTeamName??
   match?.away_team_name??match?.awayName??match?.away_name??match?.away?.name??match?.away
 };
};
const normalizeWinbeastCandidate=match=>{
 const teams=teamNames(match);
 return {
  id:match?.id??match?.matchId??match?.match_id,
  home:teams.home,away:teams.away,start:extractStart(match),raw:match
 };
};
const buildMapping=(matchId,winbeastMatchId,feedConstructMatchId,winbeast,feedConstruct,memberMap)=>({
 version:3,
 kokosaMatchId:String(matchId),
 winbeastMatchId:String(winbeastMatchId),
 feedConstructMatchId:String(feedConstructMatchId),
 commonMatchUrnId:memberMap.commonMatchUrnId,
 verified:true,
 homeOrientationVerified:true,
 mappingMethod:'AUTOMATIC_SHARED_MATCH_URN',
 home:{
  winbeast:String(winbeast.competitors.home.name),
  feedConstruct:String(memberMap.home.name),
  winbeastCompetitorId:String(winbeast.competitors.home.urn_id),
  feedConstructMemberId:String(memberMap.home.matchMemberId),
  feedConstructTeamId:String(memberMap.home.externalTeamId)
 },
 away:{
  winbeast:String(winbeast.competitors.away.name),
  feedConstruct:String(memberMap.away.name),
  winbeastCompetitorId:String(winbeast.competitors.away.urn_id),
  feedConstructMemberId:String(memberMap.away.matchMemberId),
  feedConstructTeamId:String(memberMap.away.externalTeamId)
 },
 kickoff:{
  winbeast:extractStart(winbeast),
  feedConstruct:extractStart(feedConstruct)
 },
 verifiedAt:new Date().toISOString()
});
async function persistMapping(matchId,winbeastMatchId,feedConstructMatchId,winbeast,feedConstruct,{
 execute=query,actorId=null
}={}){
 const memberMap=resolveFeedConstructMemberMap({winbeastMatch:winbeast,feedConstructMatch:feedConstruct});
 if(!memberMap.verified)
  throw Object.assign(new Error('SPORTING_MAPPING_PROVIDER_IDENTITY_'+memberMap.reason),{status:409});
 const winbeastKickoff=kickoffOf(extractStart(winbeast));
 const feedConstructKickoff=kickoffOf(extractStart(feedConstruct));
 if(Number.isFinite(winbeastKickoff)&&Number.isFinite(feedConstructKickoff)&&
    Math.abs(winbeastKickoff-feedConstructKickoff)>6*60*60*1000)
  throw Object.assign(new Error('SPORTING_MAPPING_PROVIDER_KICKOFF_MISMATCH'),{status:409});
 const mapping=buildMapping(matchId,winbeastMatchId,feedConstructMatchId,winbeast,feedConstruct,memberMap);
 await ensureSportingProviderMappingSchema(execute);
 const result=await execute(`insert into app_sporting_provider_mapping
  (match_id,winbeast_match_id,feedconstruct_match_id,mapping,verified,verified_at,created_by,updated_at)
  values($1,$2,$3,$4::jsonb,true,now(),$5,now())
  on conflict(match_id) do update set
   winbeast_match_id=excluded.winbeast_match_id,
   feedconstruct_match_id=excluded.feedconstruct_match_id,
   mapping=excluded.mapping,verified=true,verified_at=now(),
   created_by=coalesce(excluded.created_by,app_sporting_provider_mapping.created_by),
   updated_at=now()
  returning match_id,winbeast_match_id,feedconstruct_match_id,mapping,verified,verified_at`,
  [Number(matchId),String(winbeastMatchId),String(feedConstructMatchId),JSON.stringify(mapping),actorId]);
 return result.rows[0]??{match_id:Number(matchId),...mapping,verified:true};
}

/** Explicit ID registration remains an internal helper for tests and controlled recovery. */
export async function registerWinbeastFeedConstructMapping(matchId,input,{
 execute=query,request=fetch,actorId=null,winbeastHeaders={},feedConstructHeaders={}
}={}){
 const id=Number(matchId),winbeastMatchId=String(input?.winbeastMatchId??'').trim(),
  feedConstructMatchId=String(input?.feedConstructMatchId??'').trim();
 if(!Number.isSafeInteger(id)||id<=0||!validId(winbeastMatchId)||!validId(feedConstructMatchId))
  throw Object.assign(new Error('SPORTING_MAPPING_INVALID_IDS'),{status:400});
 const [winbeast,feedConstruct]=await Promise.all([
  fetchWinbeastMatch(winbeastMatchId,{request,headers:winbeastHeaders}),
  fetchFeedConstructMatch(feedConstructMatchId,{request,headers:feedConstructHeaders})
 ]);
 return persistMapping(id,winbeastMatchId,feedConstructMatchId,winbeast,feedConstruct,{execute,actorId});
}

let winbeastListCache={expiresAt:0,payload:null,flight:null};
async function winbeastMatchList({request=fetch,winbeastHeaders={},now=Date.now}={}){
 if(winbeastListCache.expiresAt>now()&&winbeastListCache.payload)
  return winbeastListCache.payload;
 if(winbeastListCache.flight)return winbeastListCache.flight;
 const flight=fetchWinbeastMatchList({request,headers:winbeastHeaders}).then(payload=>{
  winbeastListCache={expiresAt:now()+10000,payload,flight:null};
  return payload;
 }).catch(error=>{
  winbeastListCache={expiresAt:0,payload:null,flight:null};
  throw error;
 });
 winbeastListCache.flight=flight;
 return flight;
}
const markLiveBoardFixture=match=>match?{
 ...match,
 // The request is explicitly filtered with match_status=1 for live football.
 // Normalize provider status codes so status=1 is not mistaken for UNKNOWN.
 status:'LIVE',
 _winbeastStatusCode:match.status??null,
 _winbeastLiveList:true
}:null;
export async function findWinbeastLiveBoardMatch(providerMatchId,options={}){
 const id=String(providerMatchId??'').trim();
 if(!validId(id))return null;
 const payload=await winbeastMatchList(options);
 const match=providerMatchRows(payload).find(candidate=>
  String(candidate?.id??candidate?.matchId??candidate?.match_id??'')===id)??null;
 return markLiveBoardFixture(match);
}
/** Find the unique Winbeast fixture independently of FeedConstruct mapping.
 * This is the dashboard path: both teams, their home/away order and kickoff
 * must match. FeedConstruct identity is not required to display Winbeast facts.
 */
export async function findWinbeastMatchForFixture(row,options={}){
 if(!row?.home||!row?.away||!Number.isFinite(Date.parse(row.start_at??row.startAt??'')))return null;
 const payload=await winbeastMatchList(options);
 const candidates=providerMatchRows(payload).map(normalizeWinbeastCandidate)
  .filter(candidate=>validId(candidate.id)&&candidate.home&&candidate.away&&candidate.start);
 const match=uniqueFixture(row,candidates,{maxKickoffDifferenceMs:6*60*60*1000})?.raw??null;
 return markLiveBoardFixture(match);
}
async function discoverAndPersist(matchId,row,{
 execute=query,request=fetch,winbeastHeaders={},feedConstructHeaders={},now=Date.now
}={}){
 if(!row?.home||!row?.away||!Number.isFinite(Date.parse(row.start_at??row.startAt??'')))return null;
 const winbeastList=await winbeastMatchList({request,winbeastHeaders,now});
 const winbeastCandidates=providerMatchRows(winbeastList).map(normalizeWinbeastCandidate)
  .filter(candidate=>candidate.id!=null&&candidate.home&&candidate.away&&candidate.start);
 const selectedWinbeast=uniqueFixture(row,winbeastCandidates,{maxKickoffDifferenceMs:6*60*60*1000});
 if(!selectedWinbeast)return null;
 const winbeastId=String(selectedWinbeast.id);
 // The filtered live list already carries the shared match URN and
 // competitor IDs. Prefer that payload because the individual Winbeast
 // detail endpoint can intermittently time out for otherwise live fixtures.
 let winbeast=selectedWinbeast.raw;
 const hasWinbeastIdentity=winbeast?.urn_id&&
  winbeast?.competitors?.home?.urn_id&&winbeast?.competitors?.away?.urn_id&&
  winbeast?.competitors?.home?.name&&winbeast?.competitors?.away?.name;
 if(!hasWinbeastIdentity)
  winbeast=await fetchWinbeastMatch(winbeastId,{request,headers:winbeastHeaders});
 const commonId=commonMatchId(winbeast?.urn_id??winbeast?.urnId);
 if(!commonId)return null;
 const kickoff=kickoffOf(extractStart(winbeast));
 // FeedConstruct filters this lookup by the shared external match ID. Its
 // response includes match members/results, so a second detail request is
 // unnecessary when the list response is complete.
 const feedConstructMatches=await fetchFeedConstructMatchList(commonId,{
  request,headers:feedConstructHeaders
 });
 const feedCandidates=providerMatchRows(feedConstructMatches).filter(match=>{
  const id=match?.id??match?.matchId??match?.match_id;
  const externalId=commonMatchId(match?.externalId??match?.external_id??match?.externalMatchId);
  const candidateKickoff=kickoffOf(extractStart(match));
  return id!=null&&validId(id)&&externalId===commonId&&
   (!Number.isFinite(candidateKickoff)||!Number.isFinite(kickoff)||
    Math.abs(candidateKickoff-kickoff)<=6*60*60*1000);
 });
 if(feedCandidates.length!==1)return null;
 const feedConstructId=String(feedCandidates[0].id??feedCandidates[0].matchId??feedCandidates[0].match_id);
 // The filtered lookup may return only the fixture identity. Fetch the
 // validated detail record for matchMembers, matchResults and home/away proof.
 const feedConstruct=await fetchFeedConstructMatch(feedConstructId,{request,headers:feedConstructHeaders});
 return persistMapping(matchId,winbeastId,feedConstructId,winbeast,feedConstruct,{execute});
}

export async function loadWinbeastFeedConstructMapping(matchId,{
 execute=query,loadMatch=null,request=fetch,winbeastHeaders={},feedConstructHeaders={},now=Date.now,autoDiscover=true
}={}){
 const id=Number(matchId);
 if(!Number.isSafeInteger(id)||id<=0)return null;
 await ensureSportingProviderMappingSchema(execute);
 const row=(await execute(
  'select mapping,verified,verified_at,winbeast_match_id,feedconstruct_match_id from app_sporting_provider_mapping where match_id=$1',[id]
 )).rows[0];
 if(row?.verified===true){
  const mapping=json(row.mapping);
  if(mapping&&(mapping.version===2||mapping.version===3)&&mapping.verified===true&&
     mapping.homeOrientationVerified===true&&String(mapping.kokosaMatchId)===String(id)&&
     mapping.home?.winbeast&&mapping.home?.feedConstruct&&mapping.away?.winbeast&&
     mapping.away?.feedConstruct&&mapping.commonMatchUrnId){
   return {
    ...mapping,
    winbeastMatchId:String(row.winbeast_match_id??mapping.winbeastMatchId),
    feedConstructMatchId:String(row.feedconstruct_match_id??mapping.feedConstructMatchId),
    verifiedAt:row.verified_at??mapping.verifiedAt
   };
  }
 }
 if(autoDiscover!==true||typeof loadMatch!=='function')return null;
 const flightKey=String(id);
 if(autoDiscoveryFlights.has(flightKey))return autoDiscoveryFlights.get(flightKey);
 const flight=(async()=>{
  const fixture=await loadMatch(id);
  if(!fixture)return null;
  return discoverAndPersist(id,fixture,{execute,request,winbeastHeaders,feedConstructHeaders,now});
 })().finally(()=>autoDiscoveryFlights.delete(flightKey));
 autoDiscoveryFlights.set(flightKey,flight);
 return flight;
}
const autoDiscoveryFlights=new Map();

export async function deleteWinbeastFeedConstructMapping(matchId,{execute=query}={}){
 const id=Number(matchId);
 if(!Number.isSafeInteger(id)||id<=0)return false;
 await ensureSportingProviderMappingSchema(execute);
 const result=await execute('delete from app_sporting_provider_mapping where match_id=$1 returning match_id',[id]);
 return (result.rowCount??result.rows?.length??0)>0;
}
