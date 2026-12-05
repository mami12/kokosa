import {query} from '../db.mjs';
import {getMatchById} from '../matches.mjs';
import {teamsMatch} from '../stats-providers/adapters.mjs';
import {
  fetchWinbeastMatch,fetchFeedConstructEvidence,resolveFeedConstructMemberMap
} from '../stats-providers/winbeast-feedconstruct.mjs';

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
const kickoffOf=value=>Date.parse(value??'');
const extractStart=match=>match?.start_time??match?.startTime??match?.start_date??
 match?.startDate??match?.kickoff??match?.date??null;
const namesOf=match=>({
 home:match?.competitors?.home?.name??match?.homeTeam?.name??match?.home?.name??null,
 away:match?.competitors?.away?.name??match?.awayTeam?.name??match?.away?.name??null
});
const buildMapping=(matchId,winbeastMatchId,feedConstructMatchId,match,winbeast,feedConstruct,memberMap)=>({
 version:1,
 zizobetMatchId:String(matchId),
 winbeastMatchId:String(winbeastMatchId),
 feedConstructMatchId:String(feedConstructMatchId),
 commonMatchUrnId:memberMap.commonMatchUrnId,
 verified:true,
 homeOrientationVerified:true,
 home:{
  zizobet:String(match.home),winbeast:String(winbeast.competitors.home.name),
  feedConstruct:String(memberMap.home.name),
  winbeastCompetitorId:String(winbeast.competitors.home.urn_id),
  feedConstructMemberId:String(memberMap.home.matchMemberId),
  feedConstructTeamId:String(memberMap.home.externalTeamId)
 },
 away:{
  zizobet:String(match.away),winbeast:String(winbeast.competitors.away.name),
  feedConstruct:String(memberMap.away.name),
  winbeastCompetitorId:String(winbeast.competitors.away.urn_id),
  feedConstructMemberId:String(memberMap.away.matchMemberId),
  feedConstructTeamId:String(memberMap.away.externalTeamId)
 },
 kickoff:{
  zizobet:match.start_at??null,
  winbeast:extractStart(winbeast),
  feedConstruct:extractStart(feedConstruct)
 },
 verifiedAt:new Date().toISOString()
});
export async function registerWinbeastFeedConstructMapping(matchId,input,{
 execute=query,loadMatch=getMatchById,request=fetch,actorId=null,
 winbeastHeaders={},feedConstructHeaders={}
}={}){
 const id=Number(matchId),winbeastMatchId=String(input?.winbeastMatchId??'').trim(),
  feedConstructMatchId=String(input?.feedConstructMatchId??'').trim();
 if(!Number.isSafeInteger(id)||id<=0||!validId(winbeastMatchId)||!validId(feedConstructMatchId))
  throw Object.assign(new Error('SPORTING_MAPPING_INVALID_IDS'),{status:400});
 const match=await loadMatch(id);
 if(!match?.home||!match?.away||!Number.isFinite(kickoffOf(match.start_at??match.startAt)))
  throw Object.assign(new Error('SPORTING_MAPPING_ZIZOBET_FIXTURE_NOT_FOUND'),{status:404});
 const [winbeast,feedConstructEvidence]=await Promise.all([
  fetchWinbeastMatch(winbeastMatchId,{request,headers:winbeastHeaders}),
  fetchFeedConstructEvidence(feedConstructMatchId,{request,headers:feedConstructHeaders})
 ]);
 const feedConstruct=feedConstructEvidence.match;
 const memberMap=resolveFeedConstructMemberMap({
  winbeastMatch:winbeast,feedConstructMatch:feedConstruct
 });
 if(!memberMap.verified)
  throw Object.assign(new Error('SPORTING_MAPPING_PROVIDER_IDENTITY_'+memberMap.reason),{status:409});
 const winbeastNames=namesOf(winbeast);
 if(!winbeastNames.home||!winbeastNames.away||
    !teamsMatch(match.home,winbeastNames.home)||!teamsMatch(match.away,winbeastNames.away)||
    !teamsMatch(match.home,memberMap.home.name)||!teamsMatch(match.away,memberMap.away.name))
  throw Object.assign(new Error('SPORTING_MAPPING_TEAM_ORIENTATION_MISMATCH'),{status:409});
 const localKickoff=kickoffOf(match.start_at??match.startAt);
 const winbeastKickoff=kickoffOf(extractStart(winbeast));
 if(Number.isFinite(winbeastKickoff)&&Math.abs(winbeastKickoff-localKickoff)>6*60*60*1000)
  throw Object.assign(new Error('SPORTING_MAPPING_KICKOFF_MISMATCH'),{status:409});
 const mapping=buildMapping(id,winbeastMatchId,feedConstructMatchId,match,winbeast,feedConstruct,memberMap);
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
  [id,winbeastMatchId,feedConstructMatchId,JSON.stringify(mapping),actorId]);
 return result.rows[0]??{match_id:id,...mapping,verified:true};
}
export async function loadWinbeastFeedConstructMapping(matchId,{execute=query,loadMatch=getMatchById}={}){
 const id=Number(matchId);
 if(!Number.isSafeInteger(id)||id<=0)return null;
 await ensureSportingProviderMappingSchema(execute);
 const row=(await execute(
  'select mapping,verified,verified_at from app_sporting_provider_mapping where match_id=$1',[id]
 )).rows[0];
 if(!row||row.verified!==true)return null;
 const mapping=json(row.mapping);
 if(!mapping||mapping.verified!==true||mapping.homeOrientationVerified!==true||
    String(mapping.zizobetMatchId)!==String(id))return null;
 const match=await loadMatch(id);
 if(!match?.home||!match?.away||
    !teamsMatch(match.home,mapping.home?.zizobet)||
    !teamsMatch(match.away,mapping.away?.zizobet))return null;
 return {
  ...mapping,
  winbeastMatchId:String(row.winbeast_match_id??mapping.winbeastMatchId),
  feedConstructMatchId:String(row.feedconstruct_match_id??mapping.feedConstructMatchId),
  verifiedAt:row.verified_at??mapping.verifiedAt
 };
}
export async function deleteWinbeastFeedConstructMapping(matchId,{execute=query}={}){
 const id=Number(matchId);
 if(!Number.isSafeInteger(id)||id<=0)return false;
 await ensureSportingProviderMappingSchema(execute);
 const result=await execute('delete from app_sporting_provider_mapping where match_id=$1 returning match_id',[id]);
 return (result.rowCount??result.rows?.length??0)>0;
}
