/**
 * Source-labelled event archive for active-ticket fixtures. Partial timelines
 * remain advisory; only complete, independently reconciled evidence is promoted
 * to the settlement ledger. Zizobet remains the primary event source.
 */
import {createHash} from 'node:crypto';
import {teamsMatch} from './adapters.mjs';

export const SUPPLEMENTAL_INCIDENT_SQL=String.raw`
create table if not exists app_supplemental_match_incident (
 match_id bigint not null,
 provider text not null,
 provider_fixture_id text not null,
 provider_event_id text not null,
 kind text not null check(kind in ('goal','corner','card','foul','shot')),
 team text check(team in ('home','away')),
 minute integer check(minute between 0 and 130),
 added_minute integer check(added_minute between 0 and 30),
 seconds numeric(12,3),
 source_order integer,
 player_id text,
 player_name text,
 card_color text,
 on_target boolean,
 raw jsonb not null,
 active boolean not null default true,
 observed_at timestamptz not null default now(),
 primary key(match_id,provider,provider_event_id,kind)
);
alter table app_supplemental_match_incident add column if not exists active boolean not null default true;
alter table app_supplemental_match_incident add column if not exists phase text;
alter table app_supplemental_match_incident add column if not exists own_goal boolean;
alter table app_supplemental_match_incident add column if not exists penalty boolean;
create index if not exists app_supplemental_match_incident_lookup
 on app_supplemental_match_incident(match_id,kind,minute,added_minute);
create table if not exists app_supplemental_match_snapshot (
 match_id bigint not null,
 provider text not null,
 provider_fixture_id text not null,
 payload_hash text not null,
 payload jsonb not null,
 observed_at timestamptz not null default now(),
 primary key(match_id,provider,payload_hash)
);
`;
const kinds=new Set(['goal','corner','card','foul','shot']);
const providers=new Set(['aiscore','apifootball','sportapi','goalapi','bsd','worldcup26','livescore','cloudbet']);
const count=v=>v!==null&&v!==undefined&&v!==''&&Number.isSafeInteger(Number(v))&&Number(v)>=0?Number(v):null;
const nameOf=v=>typeof v==='string'&&v.trim()?v.trim().slice(0,200):null;
const minutes=value=>{
 const raw=value&&typeof value==='object'
  ?value.display??value.label??value.text??
   (value.elapsed!=null?String(value.elapsed)+(value.extra!=null&&Number(value.extra)>0?'+'+value.extra:''):
    value.minute??value.min)
  :value;
 const match=String(raw??'').replace(/[\u200e\u200f\u202a-\u202e]/g,'').trim()
  .match(/^(\d{1,3})(?:\s*\+\s*(\d{1,2}))?(?:['’])?$/);
 if(!match)return {minute:null,addedMinute:null};
 const minute=Number(match[1]),addedMinute=Number(match[2]??0);
 return minute<=130&&addedMinute<=30?{minute,addedMinute}:{minute:null,addedMinute:null};
};
const eventId=(provider,kind,source,raw)=>{
 const id=raw?.eventId??raw?.event_id??raw?.id??null;
 return id!=null&&String(id).trim()?String(id).slice(0,180):
  'hash:'+createHash('sha256').update(JSON.stringify({provider,kind,source,raw})).digest('hex');
};
const identity=raw=>({
 playerId:raw?.player?.id??raw?.playerId??raw?.player_id??null,
 playerName:nameOf(raw?.player?.name??raw?.playerName??raw?.player_name??
   raw?.playerName??raw?.fullName??raw?.nameStr??raw?.player_name)
});
/** Normalize an independently fixture-matched backup. No invented minutes,
 * actor IDs, foul incidents, or shot-on-target indicators from totals.
 */
/** Only explicitly timed FOUL/SHOT native incidents. Never manufacture an
 * event minute or player name from aggregate team statistics.
 */
export function rawProviderIncidents(provider,raw=[]){
 if(!Array.isArray(raw))return [];
 const source=String(provider).toLowerCase();
 return raw.flatMap((e,i)=>{
  const label=String(e?.kind_name??e?.event_type??e?.type??e?.kind??'')
   .trim().toLowerCase().replace(/[_-]+/g,' ');
  const kind=/^(?:foul|foul committed)$/.test(label)?'foul':
    /^(?:shot|shot on target|shot on goal|shot off target|attempt saved)$/.test(label)?'shot':null;
  if(!kind||e?.cancelled===true||e?.disabled===true)return [];
  const team=e?.side==='home'||e?.side==='away'?e.side:
   e?.team_side==='home'||e?.team_side==='away'?e.team_side:
   e?.is_home===true||e?.isHome===true?'home':
   e?.is_home===false||e?.isHome===false?'away':null;
  const clock=minutes(e.minute??e.time?.elapsed??e.time??e.min);
  const injury=count(e.injury_time??e.added_time??e.minAdded??e.time?.extra);
  const onTarget=kind==='shot'?typeof e.isOnTarget==='boolean'?e.isOnTarget:
   typeof e.on_target==='boolean'?e.on_target:/on (?:target|goal)|attempt saved/.test(label)?true:
   /off target/.test(label)?false:null:null;
  return [{kind,team,minute:clock.minute,
   addedMinute:injury!==null&&injury<=30?injury:clock.addedMinute,
   ...identity(e),providerEventId:eventId(source,kind,i,e),
   sourceOrder:Number.isSafeInteger(Number(e.seq))?Number(e.seq):i,
   cardColor:null,onTarget,raw:e}];
 });
}
export function backupIncidents(evidence={}){
 const rows=[...(evidence.events??[]),...(evidence.cornerEvents??[]),
  ...(evidence.cardEvents??[]),...(evidence.foulEvents??[]),
  ...(evidence.shotEvents??[]),...(evidence.otherIncidents??[])];
 return rows.flatMap((e,i)=>{
  const type=String(e?.type??e?.kind??'').toLowerCase();
  const kind=type==='goal'?'goal':type==='corner'?'corner':
   type==='card'?'card':type==='foul'?'foul':
   type==='shot'||type==='shot_on_target'?'shot':null;
  if(!kind||e?.disabled===true||e?.cancelled===true||
     e?.shootout===true||e?.team!=='home'&&e?.team!=='away')return [];
  const minute=count(e.minute),injury=count(e.addedMinute??e.injury??0);
  return [{
   kind,team:e.team,minute:minute!==null&&minute<=130?minute:null,
   addedMinute:injury!==null&&injury<=30?injury:null,
   ownGoal:kind==='goal'
    ?typeof e.own==='boolean'?e.own:
     typeof e.ownGoal==='boolean'?e.ownGoal:null:null,
   penalty:kind==='goal'&&typeof e.penalty==='boolean'?e.penalty:null,
   playerId:e.playerId??e.player_id??null,
   playerName:nameOf(e.player??e.playerName),
   providerEventId:eventId('backup',kind,i,e),cardColor:e.cardColor??null,
   onTarget:typeof e.onTarget==='boolean'?e.onTarget:null,
   seconds:e.seconds!=null&&Number.isFinite(Number(e.seconds))?Number(e.seconds):null,
   sourceOrder:Number.isSafeInteger(Number(e.sourceOrder))?Number(e.sourceOrder):i,raw:e
  }];
 });
}
export async function storeSupplementalIncidents(matchId,provider,fixtureId,rows,{execute,payload=null,completeKinds=[]}={}){
 const id=Number(matchId),source=String(provider).toLowerCase();
 if(!Number.isSafeInteger(id)||id<=0||!providers.has(source)||
  fixtureId==null||!String(fixtureId).trim()||typeof execute!=='function'||!Array.isArray(rows))
  return {stored:0,reason:'SOURCE_FIXTURE_UNVERIFIED'};
 const normalized=rows.filter(row=>kinds.has(row?.kind)&&
  row.providerEventId!=null&&String(row.providerEventId).trim()!==''&&
  (row.team==null||['home','away'].includes(row.team))&&
  (row.minute==null||Number.isSafeInteger(row.minute)&&row.minute>=0&&row.minute<=130)&&
  (row.addedMinute==null||Number.isSafeInteger(row.addedMinute)&&row.addedMinute>=0&&row.addedMinute<=30))
  .slice(0,1500).map(row=>({
   provider_event_id:String(row.providerEventId).slice(0,180),
   kind:row.kind,team:row.team??null,minute:row.minute??null,
   added_minute:row.addedMinute??null,seconds:row.seconds??null,
   source_order:row.sourceOrder??null,
   player_id:row.playerId==null?null:String(row.playerId).slice(0,200),
   player_name:nameOf(row.playerName),
   card_color:row.cardColor??null,on_target:row.onTarget??null,
   phase:row.phase??null,own_goal:row.ownGoal??null,penalty:row.penalty??null,
   raw:row.raw??{}
  }));
 // PostgreSQL cannot update the same ON CONFLICT key twice in one INSERT.
 // Providers occasionally repeat an incident in a single timeline response;
 // collapse those copies before sending the batch while keeping the richest
 // available representation of that provider event.
 const identityFields=['team','minute','added_minute','seconds','source_order',
  'player_id','player_name','card_color','on_target','phase','own_goal','penalty'];
 const completeness=row=>identityFields.filter(field=>row[field]!=null).length;
 const uniqueByIdentity=new Map();
 for(const row of normalized){
  const key=JSON.stringify([row.provider_event_id,row.kind]);
  const previous=uniqueByIdentity.get(key);
  if(!previous){uniqueByIdentity.set(key,row);continue;}
  const preferred=completeness(row)>=completeness(previous)?row:previous;
  const fallback=preferred===row?previous:row;
  const merged={...fallback,...preferred};
  for(const field of identityFields)merged[field]=preferred[field]??fallback[field]??null;
  merged.raw=preferred.raw??fallback.raw??{};
  uniqueByIdentity.set(key,merged);
 }
 const valid=[...uniqueByIdentity.values()];
 // Retire old source rows only when the provider's event list independently
 // reconciles with the explicit team counters. Partial corner lists are kept
 // as advisory rows and never treated as zero or as settlement proof.
 const certifiedKinds=[...new Set(completeKinds)].filter(kind=>kinds.has(kind));
 if(certifiedKinds.length){
  const ids=valid.filter(row=>certifiedKinds.includes(row.kind)).map(row=>row.provider_event_id);
  // Preserve corrections for audit, but do not keep withdrawn source events active.
  await execute("update app_supplemental_match_incident set active=false,observed_at=now() "+
   "where match_id=$1 and provider=$2 and provider_fixture_id=$3 and kind=any($4::text[]) "+
   "and not(provider_event_id=any($5::text[]))",[id,source,String(fixtureId),certifiedKinds,ids]);
 }
 if(valid.length){
  await execute(`insert into app_supplemental_match_incident
    (match_id,provider,provider_fixture_id,provider_event_id,kind,team,minute,
      added_minute,seconds,source_order,player_id,player_name,card_color,on_target,phase,own_goal,penalty,raw)
    select $1,$2,$3,x.provider_event_id,x.kind,x.team,x.minute,x.added_minute,
      x.seconds,x.source_order,x.player_id,x.player_name,x.card_color,x.on_target,x.phase,x.own_goal,x.penalty,x.raw
    from jsonb_to_recordset($4::jsonb) as x(
      provider_event_id text,kind text,team text,minute integer,added_minute integer,
      seconds numeric,source_order integer,player_id text,player_name text,
      card_color text,on_target boolean,phase text,own_goal boolean,penalty boolean,raw jsonb)
    on conflict(match_id,provider,provider_event_id,kind) do update set
     team=excluded.team,minute=excluded.minute,
     added_minute=excluded.added_minute,seconds=excluded.seconds,
     source_order=excluded.source_order,player_id=excluded.player_id,
     player_name=excluded.player_name,card_color=excluded.card_color,
     on_target=excluded.on_target,phase=excluded.phase,own_goal=excluded.own_goal,
     penalty=excluded.penalty,raw=excluded.raw,active=true,observed_at=now()`,
   [id,source,String(fixtureId),JSON.stringify(valid)]);
 }
 if(payload!=null){
  const json=JSON.stringify(payload);
  const hash=createHash('sha256').update(json).digest('hex');
  await execute(`insert into app_supplemental_match_snapshot
    (match_id,provider,provider_fixture_id,payload_hash,payload)
    values($1,$2,$3,$4,$5::jsonb)
    on conflict(match_id,provider,payload_hash) do nothing`,
   [id,source,String(fixtureId),hash,json]);
 }
 return {stored:valid.length};
}
