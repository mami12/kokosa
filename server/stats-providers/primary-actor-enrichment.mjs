/** Match actor identities from a separately verified football fixture.
 * This enriches existing PRIMARY incident rows. It never creates a new goal,
 * card, foul, price or settlement result. Ambiguous same-minute events fail closed.
 */
const actorName=v=>typeof v==='string'&&v.trim()?v.trim().slice(0,200):null;
const norm=v=>String(v??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'')
 .toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const kinds=new Set(['goal','card','corner','foul']);
const key=e=>[e.kind??e.type,e.team,Number(e.minute)].join('|');
const missingActor=f=>!actorName(f.player_name)&&
 !(f.aiscore_verified===true&&actorName(f.aiscore_player_name))&&
 !(f.supplemental_verified===true&&actorName(f.supplemental_player_name));

export async function enrichPrimaryActors(matchId,source,primaryFacts,events,{execute}={}){
 const id=Number(matchId);
 if(!Number.isSafeInteger(id)||id<=0||!['apifootball','bsd','goalapi','sportapi','worldcup26'].includes(source)||
    typeof execute!=='function'||!Array.isArray(primaryFacts)||!Array.isArray(events))
  return {updated:0,reason:'UNVERIFIED_FIXTURE_OR_EVIDENCE'};
 const primary=new Map(),candidate=new Map();
 for(const f of primaryFacts){
  if(!kinds.has(f?.kind)||!['home','away'].includes(f.team)||
     !Number.isInteger(Number(f.minute))||!f.provider_event_id)continue;
  const slot=key(f);
  if(primary.has(slot))primary.set(slot,null);
  else primary.set(slot,f);
 }
 for(const e of events){
  if(!kinds.has(e?.kind??e?.type)||!['home','away'].includes(e.team)||
     !Number.isInteger(Number(e.minute))||!actorName(e.playerName??e.player))continue;
  const slot=key(e);
  if(!candidate.has(slot))candidate.set(slot,e);
  else candidate.set(slot,null); // no unique actor for this minute/team/kind
 }
 let updated=0;
 for(const [slot,event] of candidate){
  const f=primary.get(slot);
  if(!f||!event||!missingActor(f)||f.kind==='goal'&&
    (f.own_goal!==false||event.ownGoal===true||event.own===true))continue;
  if(f.kind==='card'&&f.card_color&&event.cardColor&&f.card_color!==event.cardColor)continue;
  const player=actorName(event.playerName??event.player);
  if(!player)continue;
  const result=await execute(
   "update app_match_event_fact set supplemental_player_name=$4,"+
   "supplemental_actor_provider=$5,supplemental_verified=true "+
   "where match_id=$1 and provider='zizobet' and provider_event_id=$2 "+
   "and kind=$3 and active=true and team=$6 and minute=$7 "+
   "and (kind<>'goal' or own_goal=false) "+
   "and (player_name is null or lower(player_name)=lower($4)) "+
   "and (aiscore_verified=false or aiscore_player_name is null or lower(aiscore_player_name)=lower($4)) "+
   "and (supplemental_verified=false or supplemental_player_name is null or lower(supplemental_player_name)=lower($4)) ",
   [id,String(f.provider_event_id),f.kind,player,source,f.team,Number(f.minute)]);
  updated+=Number(result?.rowCount??0);
 }
 return {updated};
}

const eventActor=e=>actorName(e?.playerName??e?.player_name??e?.player);
const dashboardGroup=e=>[e.kind??e.type,e.team,e.cardColor??e.card_color??''].join('|');

/** Enrich already-confirmed Dashboard facts by ordinal, never by provider minute.
 * A secondary fixture must contain the exact same complete team/kind/color group;
 * ambiguous same-minute order is rejected. This writes actor provenance only.
 */
export async function enrichDashboardActors(matchId,source,dashboardFacts,events,{execute}={}){
 const id=Number(matchId),providers=new Set(['bsd','apifootball','sportapi','goalapi','worldcup26','livescore','cloudbet']);
 if(!Number.isSafeInteger(id)||id<=0||!providers.has(String(source).toLowerCase())||
    typeof execute!=='function'||!Array.isArray(dashboardFacts)||!Array.isArray(events))
  return {updated:0,reason:'UNVERIFIED_FIXTURE_OR_EVIDENCE'};
 const factsByGroup=new Map(),eventsByGroup=new Map();
 for(const fact of dashboardFacts){
  if(!['goal','card'].includes(fact?.kind)||!['home','away'].includes(fact.team)||
     !Number.isSafeInteger(Number(fact.counter_ordinal??fact.counterOrdinal))||
     Number(fact.counter_ordinal??fact.counterOrdinal)<1||
     fact.active===false)continue;
  if(fact.kind==='card'&&!['yellow','red'].includes(fact.card_color))continue;
  const key=dashboardGroup(fact);
  if(!factsByGroup.has(key))factsByGroup.set(key,[]);
  factsByGroup.get(key).push(fact);
 }
 for(const event of events){
  const kind=event?.kind??event?.type;
  if(!['goal','card'].includes(kind)||!['home','away'].includes(event.team))continue;
  if(kind==='card'&&!['yellow','red'].includes(event.cardColor??event.card_color))continue;
  const minute=Number(event.minute);
  if(!Number.isSafeInteger(minute)||minute<0||minute>130)continue;
  const seconds=event.seconds==null?null:Number(event.seconds);
  if(seconds!==null&&(!Number.isFinite(seconds)||seconds<0))continue;
  const ownGoal=typeof event.ownGoal==='boolean'?event.ownGoal:
   typeof event.own==='boolean'?event.own:null;
  const penalty=typeof event.penalty==='boolean'?event.penalty:null;
  const row={...event,kind,minute,seconds,actor:eventActor(event),ownGoal,penalty,
   cardColor:event.cardColor??event.card_color??null,
   sourceOrder:Number.isSafeInteger(Number(event.sourceOrder))?Number(event.sourceOrder):0};
  const key=dashboardGroup(row);
  if(!eventsByGroup.has(key))eventsByGroup.set(key,[]);
  eventsByGroup.get(key).push(row);
 }
 let updated=0,methodUpdated=0;
 for(const [key,facts] of factsByGroup){
  const candidates=eventsByGroup.get(key)??[];
  if(!facts.length||candidates.length!==facts.length)continue;
  facts.sort((a,b)=>Number(a.counter_ordinal??a.counterOrdinal)-Number(b.counter_ordinal??b.counterOrdinal));
  if(facts.some((fact,index)=>Number(fact.counter_ordinal??fact.counterOrdinal)!==index+1))continue;
  candidates.sort((a,b)=>a.minute-b.minute||
    (a.seconds==null?Infinity:a.seconds)-(b.seconds==null?Infinity:b.seconds)||
    a.sourceOrder-b.sourceOrder);
  // Two events with the same minute and no distinct seconds cannot safely be
  // assigned actors by ordinal. A secondary feed's row order alone is not proof.
  let ambiguous=false;
  for(let i=1;i<candidates.length;i++){
   const previous=candidates[i-1],current=candidates[i];
   if(previous.minute===current.minute&&
      (previous.seconds==null||current.seconds==null||previous.seconds===current.seconds)){
    ambiguous=true;break;
   }
  }
  if(ambiguous)continue;
  for(let index=0;index<facts.length;index++){
   const fact=facts[index],candidate=candidates[index];
   // Keep authoritative actor rows in the ordinal map, but never issue an
   // enrichment write for them or replace a prior supplement.
   // Goal method metadata is attached as a separately sourced hint. It is
   // never written into the Zizobet-owned own_goal/penalty columns.
   if(fact.kind==='goal'&&fact.canonical_event_id&&
      typeof candidate.ownGoal==='boolean'&&typeof candidate.penalty==='boolean'&&
      fact.supplemental_method_verified!==true){
    const methodResult=await execute(`update app_match_event_fact
     set supplemental_own_goal=$3,supplemental_penalty=$4,
      supplemental_method_provider=$5,supplemental_method_verified=true,
      supplemental_method_conflict=
       (own_goal is not null and own_goal is distinct from $3) or
       (penalty is not null and penalty is distinct from $4),
      observed_at=now()
     where match_id=$1 and canonical_event_id=$2 and kind='goal'
      and provider in ('zizobet','zizobet-dashboard') and active=true
      and (coalesce(supplemental_method_verified,false)=false
       or supplemental_method_provider=$5)`,
    [id,String(fact.canonical_event_id),candidate.ownGoal,candidate.penalty,String(source).toLowerCase()]);
    const methodChanged=Number(methodResult?.rowCount??0);
    if(methodChanged){
     methodUpdated+=methodChanged;
     if(fact.dashboard_observation_id){
      await execute(`update app_zizobet_dashboard_observation
       set payload=coalesce(payload,'{}'::jsonb)||jsonb_build_object(
        'supplementalOwnGoal',$2::boolean,'supplementalPenalty',$3::boolean,
        'supplementalMethodProvider',$4::text),updated_at=now()
       where id=$1`,
      [Number(fact.dashboard_observation_id),candidate.ownGoal,candidate.penalty,String(source).toLowerCase()]);
     }
    }
   }
   if(!candidate.actor||candidate.ownGoal===true||!fact.dashboard_observation_id||fact.player_name||
      fact.supplemental_verified===true||actorName(fact.supplemental_player_name))continue;
   const result=await execute(`update app_match_event_fact
    set supplemental_player_name=$7,supplemental_actor_provider=$8,
     supplemental_verified=true,observed_at=now()
    where match_id=$1 and provider='zizobet-dashboard'
     and dashboard_observation_id=$2 and kind=$3 and team=$4
     and card_color is not distinct from $5 and counter_ordinal=$6
     and active=true and player_name is null
     and coalesce(supplemental_verified,false)=false
     and supplemental_player_name is null`,
   [id,Number(fact.dashboard_observation_id),fact.kind,fact.team,
    fact.card_color??null,index+1,candidate.actor,String(source).toLowerCase()]);
   const changed=Number(result?.rowCount??0);
   if(!changed)continue;
   updated+=changed;
   await execute(`update app_zizobet_dashboard_observation o
    set payload=coalesce(o.payload,'{}'::jsonb)||jsonb_build_object(
      'supplementalActorName',$2::text,'supplementalActorProvider',$3::text),
      updated_at=now()
    where o.id=$1 and o.player_name is null`,
   [Number(fact.dashboard_observation_id),candidate.actor,String(source).toLowerCase()]);
  }
 }
 return {updated,methodUpdated};
}
