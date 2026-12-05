import crypto from 'node:crypto';
import {gradeMultiCornerFacts} from './multi-corners.mjs';
import {gradeCornerComparisonFacts} from './corner-comparisons.mjs';
import {gradeCardComparisonFacts} from './card-comparisons.mjs';
import {gradeHandicapContract,gradeHalfCornerHandicapFacts} from './handicap-contracts.mjs';
import {gradePlayerOrdinalScorerFacts} from './player-ordinal-scorer.mjs';
import {gradePlayerGoalSpecial} from './player-goal-specials.mjs';
import {gradeHalfExactFacts} from './half-exact-markets.mjs';
import {gradeHalfCombination} from './half-combinations.mjs';
import {gradePeriodGoalTotal} from './period-goal-totals.mjs';
import {canonicalZizobetEventId} from './canonical-event-id.mjs';
import {marketEvidenceRequirement} from './market-evidence-requirements.mjs';
/**
 * Persistent PRIMARY-feed football incidents. Provider IDs and player names are
 * preserved verbatim. Only an incident list reconciled with the same provider's
 * counters may replace the current active facts. Missing evidence never deletes
 * previously verified facts or grades a losing selection.
 */
export const MATCH_EVENT_FACT_SQL = String.raw`
create table if not exists app_match_event_fact (
 match_id bigint not null,
 provider text not null,
 provider_event_id text not null,
 kind text not null check (kind in ('goal','corner','card','foul')),
 team text not null check (team in ('home','away')),
 minute integer not null check (minute between 0 and 130),
 seconds numeric(12,3),
 sequence integer,
 player_id text,
 player_name text,
 card_color text check(card_color in ('yellow','red') or card_color is null),
 own_goal boolean,
 aiscore_player_id text,
 aiscore_player_name text,
 aiscore_verified boolean not null default false,
 supplemental_player_name text,
 supplemental_actor_provider text,
 supplemental_verified boolean not null default false,
 phase text,
 active boolean not null default true,
 observed_at timestamptz not null default now(),
 primary key(match_id,provider,provider_event_id,kind)
);
alter table app_match_event_fact add column if not exists sequence integer;
alter table app_match_event_fact add column if not exists card_color text;
alter table app_match_event_fact add column if not exists own_goal boolean;
alter table app_match_event_fact add column if not exists penalty boolean;
alter table app_match_event_fact add column if not exists player_team text;
alter table app_match_event_fact add column if not exists assist_player_id text;
alter table app_match_event_fact add column if not exists assist_player_name text;
alter table app_match_event_fact add column if not exists dashboard_observation_id bigint;
alter table app_match_event_fact add column if not exists counter_ordinal integer;
alter table app_match_event_fact add column if not exists minute_source text;
alter table app_match_event_fact add column if not exists source_clock_minute integer;
alter table app_match_event_fact add column if not exists source_clock_second integer;
alter table app_match_event_fact add column if not exists aiscore_player_id text;
alter table app_match_event_fact add column if not exists aiscore_player_name text;
alter table app_match_event_fact add column if not exists aiscore_verified boolean not null default false;
 -- Retire legacy actor-source columns in existing databases.
 alter table app_match_event_fact drop column if exists fotmob_player_name;
 alter table app_match_event_fact drop column if exists fotmob_verified;
alter table app_match_event_fact add column if not exists supplemental_player_name text;
alter table app_match_event_fact add column if not exists supplemental_actor_provider text;
alter table app_match_event_fact add column if not exists supplemental_verified boolean not null default false;
alter table app_match_event_fact add column if not exists supplemental_own_goal boolean;
alter table app_match_event_fact add column if not exists supplemental_penalty boolean;
alter table app_match_event_fact add column if not exists supplemental_method_provider text;
alter table app_match_event_fact add column if not exists supplemental_method_verified boolean not null default false;
alter table app_match_event_fact add column if not exists supplemental_method_conflict boolean not null default false;
alter table app_match_event_fact add column if not exists canonical_event_id text;
create index if not exists app_match_event_fact_canonical_idx
 on app_match_event_fact(match_id,canonical_event_id)
 where canonical_event_id is not null;
with ranked as (
 select ctid,row_number() over(
   partition by match_id,kind,team,coalesce(card_color,'')
   order by minute,seconds nulls last,sequence nulls last,provider_event_id
 ) as ordinal,match_id,kind,team,card_color
 from app_match_event_fact
 where provider='zizobet' and canonical_event_id is null and active=true
)
update app_match_event_fact f
 set counter_ordinal=r.ordinal,
     canonical_event_id='zizobet:'||r.match_id||':'||r.kind||':'||r.team||':'||
       coalesce(r.card_color,'none')||':'||r.ordinal
 from ranked r where f.ctid=r.ctid;
create index if not exists app_match_event_fact_lookup
 on app_match_event_fact(match_id,provider,kind,active,minute,seconds);
create table if not exists app_match_event_source_state (
 match_id bigint not null,
 provider text not null,
 timeline_available boolean not null default false,
 timeline_complete boolean not null default false,
 timeline_truncated boolean not null default false,
 reconciled_kinds text[] not null default '{}',
 observed_at timestamptz not null default now(),
 primary key(match_id,provider)
);
create table if not exists app_match_event_coverage (
 match_id bigint not null,
 provider text not null,
 kind text not null,
 through_minute numeric(10,4) not null,
 count_home integer not null,
 count_away integer not null,
 complete boolean not null default false,
 observed_at timestamptz not null default now(),
 primary key(match_id,provider,kind)
);
alter table app_match_event_coverage add column if not exists card_colors_verified boolean not null default false;
alter table app_match_event_coverage add column if not exists sample_signature text;
alter table app_match_event_coverage add column if not exists sample_first_seen_at timestamptz;
alter table app_match_event_coverage add column if not exists confirmed_at timestamptz;
alter table app_match_event_coverage add column if not exists dashboard_count_home integer;
alter table app_match_event_coverage add column if not exists dashboard_count_away integer;
alter table app_match_event_coverage add column if not exists dashboard_yellow_home integer;
alter table app_match_event_coverage add column if not exists dashboard_yellow_away integer;
alter table app_match_event_coverage add column if not exists dashboard_red_home integer;
alter table app_match_event_coverage add column if not exists dashboard_red_away integer;
alter table app_match_event_coverage add column if not exists dashboard_count_complete boolean not null default false;
alter table app_match_event_coverage add column if not exists dashboard_count_confirmed_at timestamptz;
insert into app_match_event_source_state(match_id,provider,timeline_available,timeline_complete,timeline_truncated,reconciled_kinds,observed_at)
 select match_id,'zizobet',true,bool_or(complete),false,array_agg(distinct kind),max(observed_at)
 from app_match_event_coverage where provider='zizobet' group by match_id
 on conflict(match_id,provider) do nothing;
`;
const validKind = new Set(['goal','corner','card','foul','offside']);
// Offside rows are display/coverage facts only; this table intentionally stores no offside financial facts.
const persistedFactKinds = new Set(['goal','corner','card','foul']);
const validSide = new Set(['home','away']);
// A complete, fixture-matched historical timeline may fill a missing Zizobet event chronology.
const HISTORICAL_TIMED_EVENT_PROVIDERS = new Set(['apifootball','sportapi','goalapi','bsd','worldcup26','livescore','cloudbet','winbeast-feedconstruct']);
/**
 * A newer contradictory Zizobet counter/timeline suspends a previous proof.
 * Keep the last good incident rows for audit, but never sell their old
 * confirmed coverage as proof of the currently observed count. Recovery
 * must supply two new matching provider samples, even after process restart.
 * An absent timeline with unchanged counters does not invalidate coverage.
 */
export async function invalidateContradictedEventCoverage(matchId,frame,execute,observedAt=new Date()){
 if(frame?.source!=='zizobet'||typeof execute!=='function')return 0;
 const clock=Number.isFinite(frame.clock)?frame.clock:frame.ended===true?130:null;
 if(clock===null)return 0;
 const observed=new Date(observedAt);
 if(!Number.isFinite(observed.getTime()))return 0;
 let invalidated=0;
 for(const kind of validKind){
  const counts=frame.teams?.[kind];
  if(!counts||!['home','away'].every(s=>Number.isSafeInteger(counts[s])&&counts[s]>=0))continue;
  if(!frame.rawTimelineTruncated&&frame.coverage?.[kind+'Through']!=null)continue;
  const timelineDisagrees=frame.eventListAvailable===true;
  const result=await execute(
   "update app_match_event_coverage set confirmed_at=null,sample_signature=null,"+
   "sample_first_seen_at=null where match_id=$1 and provider='zizobet' and kind=$2 "+
   "and confirmed_at is not null and observed_at<$5::timestamptz and through_minute<=$6 "+
   "and (count_home<>$3 or count_away<>$4 or $7::boolean) returning kind",
   [matchId,kind,counts.home,counts.away,observed,clock,timelineDisagrees]);
  invalidated+=result.rowCount??result.rows?.length??0;
 }
 return invalidated;
}
/** Called INSIDE the existing live-frame SQL transaction. */
export async function persistVerifiedEventFacts(matchId, frame, execute, observedAt=new Date()) {
 const observed=new Date(observedAt);
 if(!Number.isFinite(observed.getTime()))throw new Error('Invalid event observation timestamp');
 if(frame?.source!=='zizobet'||!Array.isArray(frame.events))return 0;
 let stored=0;
 for(const kind of persistedFactKinds){
  const through=Number(frame.coverage?.[kind+'Through']);
  if(frame.coverage?.[kind+'Through']==null||!Number.isFinite(through)||through<0||through>130)continue;
  const counts=frame.teams?.[kind];
  if(!counts||!['home','away'].every(side=>Number.isSafeInteger(counts[side])&&counts[side]>=0))continue;
  const relevant=frame.events.filter(event=>event.type===kind);
  if(relevant.some(event=>!validSide.has(event.team)||!Number.isInteger(event.minute)||
      event.minute<0||event.minute>130||event.id==null||String(event.id)===''||
      (event.seconds!=null&&(!Number.isFinite(event.seconds)||event.seconds<0))))continue;
  // Only compare complete provider event lists with its own live counters.
  if(relevant.filter(e=>e.team==='home').length!==counts.home||
     relevant.filter(e=>e.team==='away').length!==counts.away)continue;
  // Drop out-of-order or stale samples; they cannot rewrite accepted facts.
  const earlier=await execute(`select through_minute,complete,sample_signature,sample_first_seen_at,confirmed_at
     from app_match_event_coverage where match_id=$1 and provider='zizobet' and kind=$2 for update`,
     [matchId,kind]);
  const previous=earlier.rows[0];
  if(previous&&(Number(previous.through_minute)>through||
    (previous.complete===true&&frame.ended!==true)))continue;
  const identifiers=relevant.map(e=>String(e.id));
  if(new Set(identifiers).size!==identifiers.length)continue;
  // An advancing clock is harmless; corrected incident identity/time is not.
  const signature=crypto.createHash('sha256').update(JSON.stringify({
   kind,home:counts.home,away:counts.away,ended:frame.ended===true,
   colorVerified:kind==='card'&&frame.cardColorsVerified===true,
   events:relevant.map(e=>[String(e.id),e.team,e.minute,e.seconds??null,e.sequence??null,e.cardColor??null,e.ownGoal??null,e.playerId??null,e.player??null])
     .sort((a,b)=>a[0].localeCompare(b[0]))
  })).digest('hex');
  const ordinalCounts=new Map();
  const orderedRelevant=[...relevant].sort((a,b)=>Number(a.minute)-Number(b.minute)||
   Number(a.seconds??0)-Number(b.seconds??0)||
   Number(a.sequence??0)-Number(b.sequence??0));
  const facts=orderedRelevant.map(e=>{
   const cardColor=kind==='card'?e.cardColor??e.card_color??null:null;
   const ordinalKey=[e.team,cardColor??''].join('|');
   const counterOrdinal=(ordinalCounts.get(ordinalKey)??0)+1;
   ordinalCounts.set(ordinalKey,counterOrdinal);
   return {
    id:String(e.id),team:e.team,minute:e.minute,seconds:e.seconds??null,
    sequence:Number.isSafeInteger(e.sequence)?e.sequence:null,
    playerId:e.playerId==null?null:String(e.playerId),
    playerName:typeof e.player==='string'?e.player:null,
    ownGoal:typeof e.ownGoal==='boolean'?e.ownGoal:null,
    cardColor,phase:e.phase??null,counterOrdinal,
    canonicalEventId:canonicalZizobetEventId(matchId,kind,e.team,cardColor,counterOrdinal)
   };
  });
  // The source event set is content-addressed. A second identical poll
  // MUST advance evidence confirmation but MUST NOT rewrite every incident.
  // This matters with hundreds of fixtures and a small PostgreSQL server.
  if(previous?.sample_signature!==signature){
  // A correction may remove/replace a provider event, but the raw live-frame
  // archive remains intact. Changes are atomic with coverage and the new frame.
  await execute(`update app_match_event_fact set active=false,observed_at=now()
     where match_id=$1 and provider='zizobet' and kind=$2 and active=true
     and not(provider_event_id=any($3::text[]))`,[matchId,kind,identifiers]);
  if(facts.length)await execute(`insert into app_match_event_fact
    (match_id,provider,provider_event_id,kind,team,minute,seconds,sequence,player_id,
     player_name,card_color,own_goal,phase,active,counter_ordinal,canonical_event_id,minute_source)
    select $1,'zizobet',f.id,$2,f.team,f.minute,f.seconds,f.sequence,f.player_id,
     f.player_name,f.card_color,f.own_goal,f.phase,true,f.counter_ordinal,f.canonical_event_id,'zizobet_timeline'
    from jsonb_to_recordset($3::jsonb)
     as f(id text,team text,minute integer,seconds numeric,sequence integer,player_id text,
       player_name text,card_color text,own_goal boolean,phase text,counter_ordinal integer,
       canonical_event_id text)
    on conflict(match_id,provider,provider_event_id,kind) do update
    set team=excluded.team,minute=excluded.minute,seconds=excluded.seconds,sequence=excluded.sequence,
        player_id=excluded.player_id,player_name=excluded.player_name,
        card_color=excluded.card_color,own_goal=excluded.own_goal,
        aiscore_verified=case when app_match_event_fact.team=excluded.team
          and app_match_event_fact.minute=excluded.minute
          and (excluded.player_name is null or app_match_event_fact.aiscore_player_name is null
               or lower(excluded.player_name)=lower(app_match_event_fact.aiscore_player_name))
          then app_match_event_fact.aiscore_verified else false end,
        aiscore_player_name=case when app_match_event_fact.team=excluded.team
          and app_match_event_fact.minute=excluded.minute
          and (excluded.player_name is null or app_match_event_fact.aiscore_player_name is null
               or lower(excluded.player_name)=lower(app_match_event_fact.aiscore_player_name))
          then app_match_event_fact.aiscore_player_name else null end,
        aiscore_player_id=case when app_match_event_fact.team=excluded.team
          and app_match_event_fact.minute=excluded.minute
          and (excluded.player_name is null or app_match_event_fact.aiscore_player_name is null
               or lower(excluded.player_name)=lower(app_match_event_fact.aiscore_player_name))
          then app_match_event_fact.aiscore_player_id else null end,
        supplemental_verified=case when app_match_event_fact.team=excluded.team
          and app_match_event_fact.minute=excluded.minute
          and (excluded.kind<>'goal' or excluded.own_goal=false)
          and (excluded.player_name is null or app_match_event_fact.supplemental_player_name is null
               or lower(excluded.player_name)=lower(app_match_event_fact.supplemental_player_name))
          then app_match_event_fact.supplemental_verified else false end,
        supplemental_player_name=case when app_match_event_fact.team=excluded.team
          and app_match_event_fact.minute=excluded.minute
          and (excluded.kind<>'goal' or excluded.own_goal=false)
          and (excluded.player_name is null or app_match_event_fact.supplemental_player_name is null
               or lower(excluded.player_name)=lower(app_match_event_fact.supplemental_player_name))
          then app_match_event_fact.supplemental_player_name else null end,
        supplemental_actor_provider=case when app_match_event_fact.team=excluded.team
          and app_match_event_fact.minute=excluded.minute
          and (excluded.kind<>'goal' or excluded.own_goal=false)
          and (excluded.player_name is null or app_match_event_fact.supplemental_player_name is null
               or lower(excluded.player_name)=lower(app_match_event_fact.supplemental_player_name))
          then app_match_event_fact.supplemental_actor_provider else null end,
        phase=excluded.phase,counter_ordinal=excluded.counter_ordinal,
        canonical_event_id=excluded.canonical_event_id,minute_source=excluded.minute_source,
        active=true,observed_at=now()`,
   [matchId,kind,JSON.stringify(facts.map(f=>({
    id:f.id,team:f.team,minute:f.minute,seconds:f.seconds,sequence:f.sequence,player_id:f.playerId,
    player_name:f.playerName,card_color:f.cardColor,own_goal:f.ownGoal,phase:f.phase,
    counter_ordinal:f.counterOrdinal,canonical_event_id:f.canonicalEventId})))]);
  }
  await execute(`insert into app_match_event_coverage
    (match_id,provider,kind,through_minute,count_home,count_away,complete,
     sample_signature,sample_first_seen_at,confirmed_at,observed_at,card_colors_verified)
    values ($1,'zizobet',$2,$3,$4,$5,$6,$7,$8::timestamptz,
     case when $6::boolean then $8::timestamptz else null end,$8::timestamptz,$9::boolean)
    on conflict(match_id,provider,kind) do update
    set through_minute=excluded.through_minute,count_home=excluded.count_home,
        count_away=excluded.count_away,complete=excluded.complete,
        card_colors_verified=excluded.card_colors_verified,
        sample_signature=excluded.sample_signature,
        sample_first_seen_at=case
          when app_match_event_coverage.sample_signature=excluded.sample_signature
          then coalesce(app_match_event_coverage.sample_first_seen_at,excluded.sample_first_seen_at)
          else excluded.sample_first_seen_at end,
        confirmed_at=case
          -- One complete FT frame with counters reconciled to its own full
          -- timeline is enough. Live frames still need a stable second poll.
          when excluded.complete=true then excluded.observed_at
          when app_match_event_coverage.sample_signature=excluded.sample_signature
            and app_match_event_coverage.sample_first_seen_at is not null
            and (app_match_event_coverage.confirmed_at is not null or
              excluded.observed_at-app_match_event_coverage.sample_first_seen_at>=interval '5 seconds')
          then coalesce(app_match_event_coverage.confirmed_at,excluded.observed_at)
          else null end,
        observed_at=excluded.observed_at
    where excluded.through_minute>=app_match_event_coverage.through_minute
       or excluded.complete=true`,
   [matchId,kind,through,counts.home,counts.away,frame.ended===true,signature,observed,
    kind==='card'&&frame.cardColorsVerified===true]);
  stored+=facts.length;
 }
 return stored;
}
export const SUPPORTED_FACT_KINDS=new Set(['window','sequence','race','last-event','over','under','exact','atLeast','range','team-total-goals','interval-result','interval-leader','window-total','nth-time','lead-up','team-nth-time','window-first-event','window-parity','interval-handicap','player-goal','player-ordinal-goal','player-goal-special','player-card','half-combo','period-goal-total','half-first-event','half-last-event','half-race','half-next-event','half-parity','half-exact-count','multi-corners','corner-comparison','card-comparison','score-handicap','half-total']);
/** A complete, independently reconciled match-corner timeline is required
 * before first-half "First Corner / None" can be decided. Unlabelled stoppage
 * and minute-45+ events cannot be assigned to a half from the minute alone.
 * A clear corner before minute 45 CAN still prove the first team, provided
 * same-minute incidents have an unambiguous order.
 */
export function gradeFirstHalfCornerFacts(contract,facts,{complete=false}={}){
 if(!complete||contract?.kind!=='half-first-event'||contract?.event!=='corner'||
    contract?.half!==1||!['home','away','none'].includes(contract?.side)||
    !Array.isArray(facts))return null;
 const first=[],uncertain=[];
 const firstLabels=new Set(['1','h1','1h','1sthalf','firsthalf','half1','firstperiod','1stperiod','period1']);
 const secondLabels=new Set(['2','h2','2h','2ndhalf','secondhalf','half2','secondperiod','2ndperiod','period2']);
 for(const item of facts){
  const minute=Number(item?.minute),seconds=item?.seconds==null?null:Number(item.seconds);
  if(!Number.isSafeInteger(minute)||minute<0||minute>130||
     (seconds!==null&&(!Number.isFinite(seconds)||seconds<0))||
     !['home','away'].includes(item?.team))return null;
  const phase=String(item?.phase??'').toLowerCase().replace(/[^a-z0-9]/g,'');
  let which=null;
  if(firstLabels.has(phase)){
   if(minute>75)return null;
   which='first';
  }else if(secondLabels.has(phase)){
   if(minute<45)return null;
   which='second';
  }else if(phase){
   // Unknown phases include possible extra-time / penalty periods. An
   // absolute-looking minute does not authorize assigning those to 1H.
   return null;
  }else which=minute<45?'first':minute>45&&minute<=90?'second':'unknown';
  const event={minute,seconds,team:item.team};
  if(which==='first')first.push(event);
  else if(which==='unknown')uncertain.push(event);
 }
 if(!first.length){
  if(uncertain.length)return null;
  return contract.side==='none'?'WON':'LOST';
 }
 // One proven 1H corner is enough to disprove NONE, even when its
 // exact position relative to another same-minute corner is unclear.
 if(contract.side==='none')return 'LOST';
 first.sort((a,b)=>a.minute-b.minute||
   (a.seconds!=null&&b.seconds!=null?a.seconds-b.seconds:0));
 const leader=first[0];
 if(uncertain.some(e=>e.minute<=leader.minute))return null;
 for(const contender of first.slice(1)){
  if(contender.minute!==leader.minute)break;
  if(leader.seconds==null||contender.seconds==null||
     leader.seconds===contender.seconds||contender.seconds<leader.seconds)return null;
 }
 return contract.side===(leader.team)?'WON':'LOST';
}

/** Exact half ordering for race/first/last markets. An unlabelled 45+
 * incident could be first-half stoppage or second-half play, so never
 * allocate it to a period by guessing. Event lists must already reconcile
 * against the provider's complete final counters.
 */
export function gradeHalfEventFacts(contract,facts,{complete=false}={}){
 if(!complete||!['half-race','half-first-event','half-last-event','half-next-event'].includes(contract?.kind)||
    ![1,2].includes(contract.half)||!['goal','corner','card'].includes(contract.event)||
    !['home','away','none'].includes(contract.side)||!Array.isArray(facts))return null;
 if(['half-race','half-next-event'].includes(contract.kind)&&(!Number.isSafeInteger(contract.target)||
    contract.target<1||contract.target>100))return null;
 if(contract.kind==='half-next-event'&&(
    contract.event!=='goal'||contract.half!==1||
    !Number.isSafeInteger(contract.baseline?.home)||contract.baseline.home<0||
    !Number.isSafeInteger(contract.baseline?.away)||contract.baseline.away<0||
    contract.target!==contract.baseline.home+contract.baseline.away+1))return null;
 const first=new Set(['1','h1','1h','1sthalf','firsthalf','half1','firstperiod','1stperiod','period1']);
 const second=new Set(['2','h2','2h','2ndhalf','secondhalf','half2','secondperiod','2ndperiod','period2']);
 const events=[];
 for(const item of facts){
  const minute=Number(item?.minute),seconds=item?.seconds==null?null:Number(item.seconds);
  if(!Number.isSafeInteger(minute)||minute<0||minute>130||
     (seconds!==null&&(!Number.isFinite(seconds)||seconds<0))||
     !['home','away'].includes(item?.team))return null;
  const phase=String(item.phase??'').toLowerCase().replace(/[^a-z0-9]/g,'');
  let period;
  if(first.has(phase)){if(minute>75)return null;period=1;}
  else if(second.has(phase)){if(minute<45)return null;period=2;}
  else if(phase)return null;
  else if(minute<45)period=1;
  else if(minute>45&&minute<=90)period=2;
  else return null;
  if(period===contract.half)events.push({minute,seconds,team:item.team});
 }
 // Same minute without distinct second-level timestamps has unknown order
 // between opposing teams; never use a provider's arbitrary array order.
 events.sort((a,b)=>a.minute-b.minute||
   (a.seconds!=null&&b.seconds!=null?a.seconds-b.seconds:0));
 for(let i=1;i<events.length;i++){
  const a=events[i-1],b=events[i];
  if(a.minute===b.minute&&(a.seconds==null||b.seconds==null||
      a.seconds===b.seconds)&&a.team!==b.team)return null;
 }
 const decided=winner=>winner===contract.side?'WON':'LOST';
 const noEvent=()=>contract.noneOffered===true?
   (contract.side==='none'?'WON':'LOST'):'VOID';
 if(contract.kind==='half-first-event'||contract.kind==='half-last-event'){
  if(!events.length)return noEvent();
  const winner=(contract.kind==='half-first-event'?events[0]:events.at(-1)).team;
  return decided(winner);
 }
 if(contract.kind==='half-next-event'){
  const baseline=contract.baseline.home+contract.baseline.away;
  if(events.length<baseline)return null; // provider correction: accepted history disappeared
  const next=events[contract.target-1];
  return next?decided(next.team):noEvent();
 }
 const counts={home:0,away:0};
 for(const event of events){
  counts[event.team]++;
  if(counts[event.team]===contract.target)return decided(event.team);
 }
 return noEvent();
}
/** A 1H or 2H corner odd/even bet is graded only from a FULL timeline
 * with explicit phase for 45+ incidents. Retakes are deduplicated at ingestion.
 * Missing phase is not an excuse to classify second-half incidents by minute.
 */
export function gradeHalfParityFacts(contract,facts,{complete=false}={}){
 if(!complete||contract?.kind!=='half-parity'||contract.event!=='corner'||
    ![1,2].includes(contract.half)||!['odd','even'].includes(contract.choice)||
    contract.side!=null&&!['home','away'].includes(contract.side)||
    !Array.isArray(facts))return null;
 const first=new Set(['1','h1','1h','1sthalf','firsthalf','half1','firstperiod','1stperiod','period1']);
 const second=new Set(['2','h2','2h','2ndhalf','secondhalf','half2','secondperiod','2ndperiod','period2']);
 let count=0;
 for(const e of facts){
  const minute=Number(e?.minute),seconds=e?.seconds==null?null:Number(e.seconds);
  if(!Number.isSafeInteger(minute)||minute<0||minute>130||
     seconds!==null&&(!Number.isFinite(seconds)||seconds<0)||
     !['home','away'].includes(e?.team))return null;
  const raw=String(e?.phase??'').toLowerCase().replace(/[^a-z0-9]/g,'');
  let phase;
  if(first.has(raw)){if(minute>75)return null;phase=1;}
  else if(second.has(raw)){if(minute<45)return null;phase=2;}
  else if(raw)return null;
  else if(minute<45)phase=1;
  else if(minute>45&&minute<=90)phase=2;
  else return null;
  if(phase===contract.half&&(contract.side==null||e.team===contract.side))count++;
 }
 return (count%2===(contract.choice==='even'?0:1))?'WON':'LOST';
}
/** Period-sensitive totals require the FULL reconciled event chronology.
 * 45+/90+ incidents belong to the recorded half, not a numeric <=45/<=90
 * cutoff. An unlabelled minute >=45 is ambiguous (it can be 45+ injury
 * time), so an ambiguous phase remains PENDING rather than paying wrongly.
 */
export function gradeHalfTotalFacts(contract,facts,{complete=false,cardColorsVerified=false}={}){
 if(!complete||contract?.kind!=='half-total'||
    !['corner','card'].includes(contract.event)||![1,2].includes(contract.half)||
    !['over','under'].includes(contract.choice)||
    (contract.side!=null&&!['home','away'].includes(contract.side))||
    !Number.isFinite(contract.threshold)||contract.threshold<0||
    !Number.isInteger(contract.threshold*2)||!Array.isArray(facts))return null;
 if(contract.cardColor!=null&&(contract.event!=='card'||
    !['yellow','red'].includes(contract.cardColor)||!cardColorsVerified))return null;
 const first=new Set(['1','h1','1h','1sthalf','firsthalf','half1','firstperiod','1stperiod','period1']);
 const second=new Set(['2','h2','2h','2ndhalf','secondhalf','half2','secondperiod','2ndperiod','period2']);
 let count=0;
 for(const fact of facts){
  const minute=Number(fact?.minute);
  const seconds=fact?.seconds==null?null:Number(fact.seconds);
  if(!Number.isSafeInteger(minute)||minute<0||minute>130||
     (seconds!==null&&(!Number.isFinite(seconds)||seconds<0))||
     !['home','away'].includes(fact?.team))return null;
  const rawPhase=String(fact?.phase??'').trim();
  const phase=rawPhase.toLowerCase().replace(/[^a-z0-9]/g,'');
  let half;
  if(first.has(phase)||/^45\d{1,2}$/.test(phase)||/^45\s*\+\s*\d*$/i.test(rawPhase)){
   if(minute>75)return null;half=1;
  }
  else if(second.has(phase)||/^90\d{1,2}$/.test(phase)||/^90\s*\+\s*\d*$/i.test(rawPhase)){
   if(minute<45)return null;half=2;
  }
  else if(phase)return null; // unknown phase, extra-time, penalties, etc
  else if(minute<45)half=1;
  else if(minute>45&&minute<=90)half=2;
  else return null; // minute 45 without a phase can be 1H stoppage or 2H start
  if(half!==contract.half||contract.side!=null&&fact.team!==contract.side)continue;
  if(contract.cardColor){
   if(fact.card_color!=null&&!['yellow','red'].includes(fact.card_color))return null;
   if(fact.card_color===contract.cardColor)count++;
   else if(fact.card_color==null)return null;
  }else count++;
 }
 if(count===contract.threshold&&Number.isInteger(contract.threshold))return 'VOID';
 return (contract.choice==='over'?count>contract.threshold:count<contract.threshold)?'WON':'LOST';
}
/**
 * PostgreSQL counts the accepted, verified incidents. Returns null when the
 * accepted structured contract, ordering or coverage cannot prove an answer.
 * Do not infer a loss from an absent row or an incomplete timeline.
 */

export function gradeOfficialCornerPeriodContract(contract,result){
 const kind=contract?.kind,event=contract?.event;
 const eligible=(
  event==='corner'&&(
   ['half-total','half-exact-count','half-parity','corner-comparison'].includes(kind)||
   kind==='score-handicap'&&[1,2].includes(contract.half)
  )
 )||(
  ['card','foul'].includes(event)&&
   ['half-total','half-exact-count','half-parity'].includes(kind)
 )||(
  ['card','foul'].includes(event)&&kind==='score-handicap'&&[1,2].includes(contract.half)
 );
 if(!eligible)return undefined;
 if(String(result?.source??'').toUpperCase()!=='ZIZOBET')return undefined;
 const stats=typeof result.statistics==='string'?(()=>{
  try{return JSON.parse(result.statistics);}catch{return null;}
 })():result.statistics;
 if(!stats)return undefined;
 const read=value=>{
  if(value?.home==null||value?.away==null)return null;
  const home=Number(value.home),away=Number(value.away);
  return Number.isSafeInteger(home)&&home>=0&&Number.isSafeInteger(away)&&away>=0
   ?{home,away}:null;
 };
 const readPeriod=(periodName)=>{
  const period=stats.periods?.[periodName];
  if(!period||period._evidence?.confirmed!==true||
     !['ZIZOBET','ZIZOBET_DASHBOARD','ZIZOBET_FT_MINUS_VERIFIED_HT'].includes(
       String(period._evidence.source??'').toUpperCase()))return null;
  if(periodName==='secondHalf'&&period._evidence.source!=='ZIZOBET_FT_MINUS_VERIFIED_HT')return null;
  const field=event==='corner'?'corners':event==='foul'?'fouls':
   event==='card'?(contract.cardColor==='yellow'?'yellow':
    contract.cardColor==='red'?'red':'cards'):null;
  if(!field)return null;
  let value=read(period[field]);
  if(!value&&event==='card'&&!contract.cardColor){
   const yellow=read(period.yellow),red=read(period.red);
   if(yellow&&red)value={home:yellow.home+red.home,away:yellow.away+red.away};
  }
  return value;
 };
 const firstLegacy=event==='corner'?read(stats.cornerPeriods?.firstHalf):null;
 const secondLegacy=event==='corner'?read(stats.cornerPeriods?.secondHalf):null;
 const fullLegacy=event==='corner'?read(stats.cornerPeriods?.fullTime):null;
 let first=firstLegacy,second=secondLegacy,full=fullLegacy;
 if(!first||!second||!full){
  const firstProof=stats.periods?.firstHalf?._evidence;
  const secondProof=stats.periods?.secondHalf?._evidence;
  // No period aggregate is not a contradiction. Fall back to verified event
  // chronology. A present, incomplete Dashboard proof is never treated as zero.
  if(!firstProof||!secondProof)return undefined;
  first=readPeriod('firstHalf');
  second=readPeriod('secondHalf');
  if(event==='corner')full=read(result.corners_home!=null||result.corners_away!=null
    ?{home:result.corners_home,away:result.corners_away}:stats.corners);
  else if(event==='foul')full=read(stats.fouls);
  else if(contract.cardColor==='yellow')full=read(stats.yellow);
  else if(contract.cardColor==='red')full=read(stats.red);
  else {
   full=read(result.cards_home!=null||result.cards_away!=null
    ?{home:result.cards_home,away:result.cards_away}:stats.cards);
   if(!full){
    const yellow=read(stats.yellow),red=read(stats.red);
    if(yellow&&red)full={home:yellow.home+red.home,away:yellow.away+red.away};
   }
  }
 }
 if(!first||!second||!full||
    first.home+second.home!==full.home||first.away+second.away!==full.away)return null;
 if(event==='corner'&&(
    result.corners_home!=null&&Number(result.corners_home)!==full.home||
    result.corners_away!=null&&Number(result.corners_away)!==full.away))return null;
 if(event==='card'&&contract.cardColor==null&&(
    result.cards_home!=null&&Number(result.cards_home)!==full.home||
    result.cards_away!=null&&Number(result.cards_away)!==full.away))return null;
 const half=contract.half===1?first:contract.half===2?second:null;
 if(kind==='score-handicap'){
  if(!half)return null;
  const fields=event==='corner'?{corners_home:half.home,corners_away:half.away}:
   event==='card'?{cards_home:half.home,cards_away:half.away}:
   {fouls_home:half.home,fouls_away:half.away};
  return gradeHandicapContract({...contract,half:0},fields);
 }
 if(kind==='corner-comparison'){
  const winner=pair=>pair.home>pair.away?'home':pair.away>pair.home?'away':'none';
  if(contract.mode==='full-result'){
   if(!['home','away','none'].includes(contract.side))return null;
   const side=winner(full);
   return side==='none'&&contract.drawOffered!==true?'VOID':side===contract.side?'WON':'LOST';
  }
  if(contract.mode==='period-result'){
   if(!half||!['home','away','none'].includes(contract.side))return null;
   const side=winner(half);
   return side==='none'&&contract.drawOffered!==true?'VOID':side===contract.side?'WON':'LOST';
  }
  if(contract.mode==='half-full-result'){
   if(!['home','away','none'].includes(contract.halfSide)||
      !['home','away','none'].includes(contract.fullSide))return null;
   return winner(first)===contract.halfSide&&winner(full)===contract.fullSide?'WON':'LOST';
  }
  if(contract.mode==='most-half'){
   if(![0,1,2].includes(contract.choice)||
      contract.scope!=null&&!['home','away'].includes(contract.scope))return null;
   const count=pair=>contract.scope?pair[contract.scope]:pair.home+pair.away;
   const a=count(first),b=count(second),selected=a>b?1:b>a?2:0;
   return selected===contract.choice?'WON':'LOST';
  }
  if(contract.mode==='wins-both'){
   if(!['home','away','none'].includes(contract.side))return null;
   const home=first.home>first.away&&second.home>second.away;
   const away=first.away>first.home&&second.away>second.home;
   const selected=home?'home':away?'away':'none';
   return selected===contract.side?'WON':'LOST';
  }
  return null;
 }
 if(kind==='half-total'){
  if(!half||!['over','under'].includes(contract.choice)||
     !Number.isFinite(contract.threshold)||contract.threshold<0||
     !Number.isInteger(contract.threshold*2)||
     contract.side!=null&&!['home','away'].includes(contract.side))return null;
  const count=contract.side?half[contract.side]:half.home+half.away;
  if(count===contract.threshold&&Number.isInteger(contract.threshold))return 'VOID';
  return (contract.choice==='over'?count>contract.threshold:count<contract.threshold)?'WON':'LOST';
 }
 if(kind==='half-exact-count'){
  if(!half||contract.side!=null&&!['home','away'].includes(contract.side))return null;
  const count=contract.side?half[contract.side]:half.home+half.away;
  if(contract.choice==='exact'&&Number.isSafeInteger(contract.target)&&contract.target>=0)
   return count===contract.target?'WON':'LOST';
  if(contract.choice==='atLeast'&&Number.isSafeInteger(contract.target)&&contract.target>=0)
   return count>=contract.target?'WON':'LOST';
  if(contract.choice==='range'&&Number.isSafeInteger(contract.min)&&
     Number.isSafeInteger(contract.max)&&contract.min>=0&&contract.max>=contract.min)
   return count>=contract.min&&count<=contract.max?'WON':'LOST';
  return null;
 }
 if(kind==='half-parity'){
  if(!half||!['odd','even'].includes(contract.choice)||
     contract.side!=null&&!['home','away'].includes(contract.side))return null;
  const count=contract.side?half[contract.side]:half.home+half.away;
  return (count%2===1?'odd':'even')===contract.choice?'WON':'LOST';
 }
 return null;
}
const DASHBOARD_FINAL_COUNT_KINDS=new Set(['over','under','exact','atLeast','range','team-total-goals']);
export async function gradeDashboardFinalCount(line,result,{execute,canonicalState=null}={}){
 // The Dashboard final counters cover the full fixture, including extra time.
 // Once ET is explicit, regular-time totals must use the 90-minute projection
 // or a verified regular-time event chronology, never these combined counters.
 if(canonicalState?.periodScopes?.extraTimeDetected===true)return null;
 const c=line?.live_contract;
 const requirement=marketEvidenceRequirement(line);
 if(requirement.type!=='final-counter'||requirement.scope!=='full_time'||
    !c||!DASHBOARD_FINAL_COUNT_KINDS.has(c.kind)||!['goal','corner','card','foul'].includes(c.event)||
    !result||String(result.source??'').toUpperCase()!=='ZIZOBET'||(!canonicalState&&typeof execute!=='function'))return null;
 let proof=null;
 if(canonicalState){
  const saved=canonicalState.evidence?.eventCoverage?.[`zizobet-dashboard:${c.event}`];
  if(saved)proof={
   dashboard_count_home:saved.dashboardCountHome,dashboard_count_away:saved.dashboardCountAway,
   dashboard_yellow_home:saved.dashboardYellowHome,dashboard_yellow_away:saved.dashboardYellowAway,
   dashboard_red_home:saved.dashboardRedHome,dashboard_red_away:saved.dashboardRedAway,
   dashboard_count_complete:saved.dashboardCountComplete,
   dashboard_count_confirmed_at:saved.dashboardCountConfirmedAt
  };
 }else{
  const {rows}=await execute(`select dashboard_count_home,dashboard_count_away,
   dashboard_yellow_home,dashboard_yellow_away,dashboard_red_home,dashboard_red_away,
   dashboard_count_complete,dashboard_count_confirmed_at
  from app_match_event_coverage
  where match_id=$1 and provider='zizobet-dashboard' and kind=$2`,[line.match_id,c.event]);
  proof=rows?.[0]??null;
 }
 if(!proof||proof.dashboard_count_complete!==true||proof.dashboard_count_confirmed_at==null)return null;
 let stats=result.statistics;
 if(typeof stats==='string'){try{stats=JSON.parse(stats);}catch{return null;}}
 const whole=value=>value!=null&&Number.isSafeInteger(Number(value))&&Number(value)>=0?Number(value):null;
 let official=null;
 if(c.event==='goal'){
  const home=whole(result.home_score),away=whole(result.away_score);
  if(home!==null&&away!==null)official={home,away};
 }else if(c.event==='corner'){
  const home=whole(result.corners_home),away=whole(result.corners_away);
  if(home!==null&&away!==null)official={home,away};
 }else if(c.event==='foul'){
  const home=whole(stats?.fouls?.home),away=whole(stats?.fouls?.away);
  if(home!==null&&away!==null)official={home,away};
 }else if(c.event==='card'){
  const yh=whole(stats?.yellow?.home),ya=whole(stats?.yellow?.away);
  const rh=whole(stats?.red?.home),ra=whole(stats?.red?.away);
  if(c.cardColor==='yellow'&&yh!==null&&ya!==null)official={home:yh,away:ya};
  else if(c.cardColor==='red'&&rh!==null&&ra!==null)official={home:rh,away:ra};
  else if(c.cardColor==null){
   const home=whole(result.cards_home),away=whole(result.cards_away);
   if(home!==null&&away!==null)official={home,away};
   else if([yh,ya,rh,ra].every(value=>value!==null))
    official={home:yh+rh,away:ya+ra};
  }
 }
 if(!official)return null;
 let dashboard;
 if(c.event==='card'&&c.cardColor==='yellow')dashboard={
  home:whole(proof.dashboard_yellow_home),away:whole(proof.dashboard_yellow_away)};
 else if(c.event==='card'&&c.cardColor==='red')dashboard={
  home:whole(proof.dashboard_red_home),away:whole(proof.dashboard_red_away)};
 else dashboard={home:whole(proof.dashboard_count_home),away:whole(proof.dashboard_count_away)};
 if(dashboard.home===null||dashboard.away===null||
    dashboard.home!==official.home||dashboard.away!==official.away)return null;
 const count=c.side==='home'?dashboard.home:c.side==='away'?dashboard.away:dashboard.home+dashboard.away;
 const decision=truth=>truth?'WON':'LOST';
 if(c.kind==='over'||c.kind==='under'||c.kind==='team-total-goals'){
  const target=Number(c.threshold??c.target);
  if(!Number.isFinite(target))return null;
  const choice=c.kind==='team-total-goals'?(c.choice??'over'):c.kind;
  if(!['over','under'].includes(choice))return null;
  if(count>target)return choice==='over'?'WON':'LOST';
  if(count===target&&Number.isInteger(target))return 'VOID';
  return choice==='under'?'WON':'LOST';
 }
 if(c.kind==='exact'){
  if(!Number.isInteger(c.target)||c.target<0)return null;
  if(count>c.target)return 'LOST';
  return decision(count===c.target);
 }
 if(c.kind==='atLeast'){
  if(!Number.isInteger(c.target)||c.target<0)return null;
  return decision(count>=c.target);
 }
 if(c.kind==='range'){
  if(!Number.isInteger(c.min)||!Number.isInteger(c.max)||c.min<0||c.max<c.min)return null;
  return decision(count>=c.min&&count<=c.max);
 }
 return null;
}
async function gradeSingleEventProvider(line,result,{execute,provider='zizobet'}={}){
 if(provider!=='zizobet'&&provider!=='zizobet-dashboard'&&!HISTORICAL_TIMED_EVENT_PROVIDERS.has(provider))return null;
 const c=line?.live_contract;
 if(!c||!SUPPORTED_FACT_KINDS.has(c.kind)||!validKind.has(c.event)||typeof execute!=='function')return null;
 const periodCornerResult=gradeOfficialCornerPeriodContract(c,result);
 if(periodCornerResult!==undefined)return periodCornerResult;
 const normalTimeOnly=c.normalTimeOnly!==false&&c.event!=null;
 const {rows}=await execute(`with covered as (
   select through_minute,count_home,count_away,complete,observed_at,confirmed_at,card_colors_verified from app_match_event_coverage
   where match_id=$1 and provider=$16::text and kind=$2
 ), raw_events as (
   select f.*,
     case
       when regexp_replace(lower(coalesce(f.phase,'')),'[^a-z0-9]','','g') in
        ('1','h1','1h','1sthalf','firsthalf','half1','firstperiod','1stperiod','period1') and f.minute>45 then 45
       when regexp_replace(lower(coalesce(f.phase,'')),'[^a-z0-9]','','g') ~ '^45[0-9]{1,2}$' and f.minute>45 then 45
       when regexp_replace(lower(coalesce(f.phase,'')),'[^a-z0-9]','','g') in
        ('2','h2','2h','2ndhalf','secondhalf','half2','secondperiod','2ndperiod','period2') and f.minute>90 then 90
       when regexp_replace(lower(coalesce(f.phase,'')),'[^a-z0-9]','','g') ~ '^90[0-9]{1,2}$' and f.minute>90 then 90
       when regexp_replace(lower(coalesce(f.phase,'')),'[^a-z0-9]','','g') in
        ('regular','regulartime','ft','fulltime','normal','normaltime','regulation','regulationtime',
         '90','stoppage','stoppagetime','injurytime') and f.minute>90 then 90
       else f.minute end as contract_minute,
     (regexp_replace(lower(coalesce(f.phase,'')),'[^a-z0-9]','','g') in
       ('1','h1','1h','1sthalf','firsthalf','half1','firstperiod','1stperiod','period1',
        '2','h2','2h','2ndhalf','secondhalf','half2','secondperiod','2ndperiod','period2',
        'regular','regulartime','ft','fulltime','normal','normaltime','regulation','regulationtime',
        '90','stoppage','stoppagetime','injurytime')
       or regexp_replace(lower(coalesce(f.phase,'')),'[^a-z0-9]','','g') ~ '^45[0-9]{1,2}$'
       or regexp_replace(lower(coalesce(f.phase,'')),'[^a-z0-9]','','g') ~ '^90[0-9]{1,2}$'
       or (nullif(trim(coalesce(f.phase,'')),'') is null and f.minute<=90)) as normal_time,
     case
       when regexp_replace(lower(coalesce(f.phase,'')),'[^a-z0-9]','','g') in
        ('1','h1','1h','1sthalf','firsthalf','half1','firstperiod','1stperiod','period1') then 1
       when regexp_replace(lower(coalesce(f.phase,'')),'[^a-z0-9]','','g') in
        ('2','h2','2h','2ndhalf','secondhalf','half2','secondperiod','2ndperiod','period2') then 2
       when regexp_replace(lower(coalesce(f.phase,'')),'[^a-z0-9]','','g') ~ '^45[0-9]{1,2}$' then 1
       when regexp_replace(lower(coalesce(f.phase,'')),'[^a-z0-9]','','g') ~ '^90[0-9]{1,2}$' then 2
       when regexp_replace(lower(coalesce(f.phase,'')),'[^a-z0-9]','','g') in
        ('regular','regulartime','ft','fulltime','normal','normaltime','regulation','regulationtime',
         '90','stoppage','stoppagetime','injurytime') then case when f.minute<=45 then 1 else 2 end
       when nullif(trim(coalesce(f.phase,'')),'') is null and f.minute<45 then 1
       when nullif(trim(coalesce(f.phase,'')),'') is null and f.minute=45 then 1.5
       when nullif(trim(coalesce(f.phase,'')),'') is null and f.minute>45 and f.minute<=90 then 2
       when regexp_replace(lower(coalesce(f.phase,'')),'[^a-z0-9]','','g') in
        ('et','extratime','aet','overtime','extratimefirsthalf','extratimesecondhalf') then 3
       else 4
     end as phase_order
   from app_match_event_fact f
   where f.match_id=$1 and f.provider=$16::text and f.kind=$2 and f.active
 ), ordered as (
   select raw_events.*,
     row_number() over(order by phase_order,coalesce(seconds,minute*60),minute,coalesce(sequence,2147483647),provider_event_id) as ordinal,
     row_number() over(partition by team order by phase_order,coalesce(seconds,minute*60),minute,coalesce(sequence,2147483647),provider_event_id) as team_ordinal,
     case when sequence is not null then 1 else count(*) over(partition by phase_order,coalesce(seconds,minute*60)) end as same_time
   from raw_events
 ), normal_ordered as (
   select * from ordered where normal_time
 ), aggregate as (
   select count(*)::int as total,
    count(*) filter(where team='home')::int as home,
    count(*) filter(where team='away')::int as away,
    (select count(*)::int from normal_ordered where team='home') as normal_home,
    (select count(*)::int from normal_ordered where team='away') as normal_away,
    bool_or((minute=45 and nullif(trim(coalesce(phase,'')),'') is null) or
      (minute>90 and not normal_time and (nullif(trim(coalesce(phase,'')),'') is null or regexp_replace(lower(coalesce(phase,'')),'[^a-z0-9]','','g') not in ('et','extratime','aet','overtime','extratimefirsthalf','extratimesecondhalf')))) as phase_ambiguous,
    count(*) filter(where card_color=$15::text)::int as color_total,
    count(*) filter(where team='home' and card_color=$15::text)::int as color_home,
    count(*) filter(where team='away' and card_color=$15::text)::int as color_away,
    -- Fixed 10-20 minute markets use inclusive provider minutes.
    -- Rolling windows and clock-formatted score intervals instead use seconds.
    count(*) filter(where (
        ($10::boolean=true and coalesce(seconds,minute*60)>$11::numeric
         and coalesce(seconds,minute*60)<=$12::numeric)
        or ($10::boolean=false and ($3::numeric is null or contract_minute >= $3)
         and ($4::numeric is null or contract_minute <= $4)))
      and ($5::text is null or team=$5)
      and ($17::boolean=false or (team='home' and team_ordinal>$18::int)
       or (team='away' and team_ordinal>$19::int))
      and ($20::boolean=false or normal_time)
      and ($21::int is null or phase_order=$21::int))::int as window_count,
    count(*) filter(where (
        ($10::boolean=true and coalesce(seconds,minute*60)>$11::numeric
         and coalesce(seconds,minute*60)<=$12::numeric)
        or ($10::boolean=false and ($3::numeric is null or contract_minute >= $3)
         and ($4::numeric is null or contract_minute <= $4)))
      and ($5::text is null or team=$5)
      and card_color=$15::text
      and ($17::boolean=false or (team='home' and team_ordinal>$18::int)
       or (team='away' and team_ordinal>$19::int))
      and ($20::boolean=false or normal_time)
      and ($21::int is null or phase_order=$21::int))::int as color_window_count,
    count(*) filter(where (
      ($13::boolean=true and coalesce(seconds,minute*60)>=$11::numeric
       and coalesce(seconds,minute*60)<$12::numeric)
      or ($14::boolean=true and contract_minute>=$3::numeric and contract_minute<=$4::numeric))
      and team='home' and ($17::boolean=false or team_ordinal>$18::int)
      and ($20::boolean=false or normal_time)
      and ($21::int is null or phase_order=$21::int))::int as window_home,
    count(*) filter(where (
      ($13::boolean=true and coalesce(seconds,minute*60)>=$11::numeric
       and coalesce(seconds,minute*60)<$12::numeric)
      or ($14::boolean=true and contract_minute>=$3::numeric and contract_minute<=$4::numeric))
      and team='away' and ($17::boolean=false or team_ordinal>$19::int)
      and ($20::boolean=false or normal_time)
      and ($21::int is null or phase_order=$21::int))::int as window_away,
    bool_or($10::boolean=true and seconds is null
      and (minute=floor($11::numeric/60) or minute=floor($12::numeric/60))) as rolling_boundary_uncertain,
    count(*) filter(where (own_goal=false or (own_goal is null and aiscore_verified=true))
     and (($6::text is not null and (
       (player_id is not null and player_id=$6) or
       (aiscore_verified=true and aiscore_player_id is not null and aiscore_player_id=$6)))
      or ($6::text is null and (
       (player_name is not null and lower(player_name)=lower($7)) or
       (aiscore_verified=true and aiscore_player_name is not null
         and lower(aiscore_player_name)=lower($7)) or
       (own_goal=false and supplemental_verified=true and supplemental_player_name is not null
         and lower(supplemental_player_name)=lower($7))))))::int as player_goals,
    bool_or(same_time>1) as ambiguous_order,
    bool_or(seconds is null) as minute_only
   from ordered
 )
 select a.*,c.through_minute,c.count_home,c.count_away,c.complete,c.observed_at,c.confirmed_at,c.card_colors_verified,
  -- Each valid writer has its own timestamp. Do NOT use greatest() here:
  -- the watched gap cursor may be updated after the archive proof but
  -- before the next settlement pass, and must not hide valid evidence.
  (select last_seen_at from app_live_event_cursor where match_id=$1) as second_poll_at,
  (select evidence_observed_at from app_zizobet_match_history where match_id=$1) as archive_poll_at,
  exists(select 1 from app_live_event_recovery g
    where g.match_id=$1 and g.status='AWAITING_BACKUP_API' and $9::uuid=any(g.line_ids)
      and $16::text='zizobet') as open_recovery_gap,
   (select team from ordered where ordinal=(select max(ordinal) from ordered)) as last_team,
   (select same_time from ordered where ordinal=(select max(ordinal) from ordered)) as last_same_time,
   (select team from normal_ordered where ordinal=(select max(ordinal) from normal_ordered)) as normal_last_team,
   (select same_time from normal_ordered where ordinal=(select max(ordinal) from normal_ordered)) as normal_last_same_time,
   (select bool_or(same_time>1) from normal_ordered) as normal_ambiguous_order,
   (select team from ordered where ordinal=$8 and ($20::boolean=false or normal_time)) as nth_team,
   (select contract_minute from ordered where ordinal=$8 and ($20::boolean=false or normal_time)) as nth_minute,
   (select same_time from ordered where ordinal=$8 and ($20::boolean=false or normal_time)) as nth_same_time,
   (select contract_minute from ordered where team=$5::text and team_ordinal=$8 and ($20::boolean=false or normal_time)) as team_nth_minute,
   (select same_time from ordered where team=$5::text and team_ordinal=$8 and ($20::boolean=false or normal_time)) as team_nth_same_time,
   (select team from ordered where contract_minute>=$3::numeric and contract_minute<=$4::numeric
     and ($17::boolean=false or (team='home' and team_ordinal>$18::int) or (team='away' and team_ordinal>$19::int))
     and ($20::boolean=false or normal_time) order by ordinal limit 1) as window_first_team,
   (select contract_minute from ordered where contract_minute>=$3::numeric and contract_minute<=$4::numeric
     and ($17::boolean=false or (team='home' and team_ordinal>$18::int) or (team='away' and team_ordinal>$19::int))
     and ($20::boolean=false or normal_time) order by ordinal limit 1) as window_first_minute,
   (select same_time from ordered where contract_minute>=$3::numeric and contract_minute<=$4::numeric
     and ($17::boolean=false or (team='home' and team_ordinal>$18::int) or (team='away' and team_ordinal>$19::int))
     and ($20::boolean=false or normal_time) order by ordinal limit 1) as window_first_same_time,
   (select max((home_count-$18::int)-(away_count-$19::int)) from (
     select ordinal,team,team_ordinal,
       count(*) filter(where team='home') over(order by ordinal) as home_count,
       count(*) filter(where team='away') over(order by ordinal) as away_count
     from normal_ordered
   ) lead where (team='home' and team_ordinal>$18::int) or (team='away' and team_ordinal>$19::int)) as max_home_lead_since_entry,
   (select max((away_count-$19::int)-(home_count-$18::int)) from (
     select ordinal,team,team_ordinal,
       count(*) filter(where team='home') over(order by ordinal) as home_count,
       count(*) filter(where team='away') over(order by ordinal) as away_count
     from normal_ordered
   ) lead where (team='home' and team_ordinal>$18::int) or (team='away' and team_ordinal>$19::int)) as max_away_lead_since_entry,
   (select bool_or(same_time>1 and ((team='home' and team_ordinal>$18::int) or (team='away' and team_ordinal>$19::int))) from normal_ordered) as ambiguous_order_since_entry,
   (select min(ordinal) from (
     select ordinal,team,count(*) over(partition by team order by ordinal) as team_number
     from ordered where ($20::boolean=false or normal_time)
   ) race where team_number=$8 and team='home') as race_home,
   (select min(ordinal) from (
     select ordinal,team,count(*) over(partition by team order by ordinal) as team_number
     from ordered where ($20::boolean=false or normal_time)
   ) race where team_number=$8 and team='away') as race_away,
   (select coalesce(seconds,minute*60) from ordered where ordinal=(
     select min(ordinal) from (
       select ordinal,team,count(*) over(partition by team order by ordinal) as team_number
       from ordered where ($20::boolean=false or normal_time)
     ) race where team_number=$8 and team='home'
   )) as race_home_time,
   (select coalesce(seconds,minute*60) from ordered where ordinal=(
     select min(ordinal) from (
       select ordinal,team,count(*) over(partition by team order by ordinal) as team_number
       from ordered where ($20::boolean=false or normal_time)
     ) race where team_number=$8 and team='away'
   )) as race_away_time
 from aggregate a left join covered c on true`,
 [line.match_id,c.event,
  c.kind==='interval-result'?(c.stoppageEnd?c.from:c.fromSeconds/60):c.from??null,
  c.kind==='interval-result'?(c.stoppageEnd?c.to:(c.toExclusiveSeconds-1)/60):c.to??null,
  c.side??null,c.playerId??null,c.playerName??null,c.target??1,line.id,
  c.kind==='window'&&c.startExclusive===true,
  c.kind==='interval-result'?c.fromSeconds:c.kind==='window'?c.from*60:null,
  c.kind==='interval-result'?c.toExclusiveSeconds:c.kind==='window'?c.to*60:null,
  c.kind==='interval-result'&&c.stoppageEnd!==true,
  c.kind==='interval-leader'||c.stoppageEnd===true,c.cardColor??null,provider,
  c.entryBaseline!=null,c.entryBaseline?.home??0,c.entryBaseline?.away??0,normalTimeOnly,
  c.phaseScoped===true?Number(c.half):null]);
 const data=rows[0];
 if(!data||data.through_minute==null||data.open_recovery_gap===true)return null;
 // A partial/corrected frame must not silently reclassify a missing event.
 if(Number(data.home)!==Number(data.count_home)||
    Number(data.away)!==Number(data.count_away))return null;
 // After provider corrections, the accepted counters cannot exceed the
 // present complete chronology. Hold the ticket for review if they do.
 if(c.entryBaseline!=null&&(
    !Number.isSafeInteger(c.entryBaseline.home)||c.entryBaseline.home<0||
    !Number.isSafeInteger(c.entryBaseline.away)||c.entryBaseline.away<0||
    c.entryBaseline.home>Number(data.count_home)||
    c.entryBaseline.away>Number(data.count_away)))return null;
 const stats=typeof result?.statistics==='string'?(()=>{
  try{return JSON.parse(result.statistics);}catch{return null;}
 })():result?.statistics;
 const totalFor=kind=>kind==='goal'?[result?.home_score,result?.away_score]:
   kind==='corner'?[result?.corners_home,result?.corners_away]:
   kind==='card'?[result?.cards_home,result?.cards_away]:
   kind==='foul'?[stats?.fouls?.home,stats?.fouls?.away]:
   kind==='offside'?[stats?.offsides?.home,stats?.offsides?.away]:[null,null];
 const expectedTotals=totalFor(c.event);
 const finalCounts=expectedTotals.every(x=>x!=null&&Number.isSafeInteger(Number(x))&&Number(x)>=0);
 // Zizobet timelines must match their own FT counters. A historical source
 // must match any available Zizobet counters exactly; if those are missing,
 // its own complete and fixture-validated timeline supplies the counts.
 const providerCountsMatch=finalCounts
  ? Number(data.home)===Number(expectedTotals[0])&&Number(data.away)===Number(expectedTotals[1])
  // A verified complete FT frame already reconciled its event rows to the
  // same provider's own counters during ingestion. Do not require those
  // counters to be copied a second time into app_match_result.
  : data.complete===true;
 const full=!!(result&&data.complete===true&&providerCountsMatch);
 const matchFinished=!!(result&&data.complete===true);
 const normalFull=normalTimeOnly?matchFinished:full;
 // Only the confirmed Zizobet timeline and its own second-poll/archive
 // cursor can authorize a settlement decision.
 if(data.confirmed_at==null||data.observed_at==null)return null;
 const confirmed=new Date(data.confirmed_at).getTime();
 const stored=new Date(data.observed_at).getTime();
 if(![confirmed,stored].every(Number.isFinite)||confirmed>stored)return null;
 if(provider==='zizobet'){
  const watcher=data.second_poll_at==null?NaN:new Date(data.second_poll_at).getTime();
  const archive=data.archive_poll_at==null?NaN:new Date(data.archive_poll_at).getTime();
  if(stored!==watcher&&stored!==archive)return null;
 }
 if(c.cardColor!=null&&
   (c.event!=='card'||!['yellow','red'].includes(c.cardColor)||
    data.card_colors_verified!==true))return null;
 const through=Number(data.through_minute);
 const decision=truth=>truth?'WON':'LOST';
 // Half-time is a valid end of the FIRST-HALF event scope, but only once
 // a separately confirmed Zizobet HT score exists AND the chronological
 // coverage has been reconfirmed by another primary poll at/after that HT.
 // The entire match is still unfinished: 2H/FT contracts remain untouched.
 let firstHalfComplete=false;
 if(!full&&provider==='winbeast-feedconstruct'&&c.half===1&&Number.isFinite(through)&&through>=45){
  const ht=(await execute(
   "select h.confirmed_at from app_match_half_result h where h.match_id=$1 and h.source='WINBEAST_FEEDCONSTRUCT' and h.confirmed_at is not null and h.evidence->>'source'='winbeast-feedconstruct'",
   [line.match_id])).rows[0];
  const at=ht?.confirmed_at==null?NaN:new Date(ht.confirmed_at).getTime();
  firstHalfComplete=Number.isFinite(at)&&stored>=at;
 }
 const completedScope=full||firstHalfComplete;
 if(c.kind==='score-handicap'&&c.event==='corner'&&c.half){
  if(!completedScope)return null;
  const {rows:facts}=await execute(`select minute,seconds,team,phase
    from app_match_event_fact where match_id=$1 and provider=$2
      and kind='corner' and active=true`,[line.match_id,provider]);
  return gradeHalfCornerHandicapFacts(c,facts,{complete:true});
 }
 if(c.kind==='corner-comparison'){
  if(!full||c.event!=='corner')return null;
  const {rows:facts}=await execute(`select minute,seconds,team,phase
    from app_match_event_fact where match_id=$1 and provider=$2
      and kind='corner' and active=true`,[line.match_id,provider]);
  return gradeCornerComparisonFacts(c,facts,{complete:true});
 }
 if(c.kind==='card-comparison'){
  if(c.event!=='card'||data.phase_ambiguous===true||
     !(c.half===1?completedScope:normalFull))return null;
  // Normal card markets use the official regulation-time counters. Do not
  // compare the full event archive (which may also contain ET/shootout cards)
  // with the 90-minute Dashboard result.
  const normalHome=Number(data.normal_home),normalAway=Number(data.normal_away);
  if(![normalHome,normalAway].every(Number.isSafeInteger))return null;
  const officialHome=Number(result?.cards_home),officialAway=Number(result?.cards_away);
  if(c.half===1&&firstHalfComplete&&
     (result?.cards_home==null||result?.cards_away==null)){
   // At the verified HT boundary, no official FT result exists yet. The
   // complete first-half chronology must equal the coverage counters.
   if(normalHome!==Number(data.count_home)||normalAway!==Number(data.count_away))return null;
  }else{
   if(![officialHome,officialAway].every(Number.isSafeInteger)||
      normalHome!==officialHome||normalAway!==officialAway)return null;
  }
  const {rows:facts}=await execute(`select minute,seconds,team,phase,card_color
    from app_match_event_fact where match_id=$1 and provider=$2
      and kind='card' and active=true`,[line.match_id,provider]);
  return gradeCardComparisonFacts(c,facts,{complete:true,cardColorsVerified:data.card_colors_verified===true});
 }
 if(c.kind==='multi-corners'){
  if(!full||c.event!=='corner')return null;
  const {rows:facts}=await execute(`select minute,seconds,team,phase
    from app_match_event_fact where match_id=$1 and provider=$2
      and kind='corner' and active=true`,[line.match_id,provider]);
  return gradeMultiCornerFacts(c,facts,{complete:true});
 }
 if(c.kind==='half-parity'){
  if(!completedScope||c.event!=='corner')return null;
  const {rows:facts}=await execute(`select minute,seconds,team,phase
    from app_match_event_fact where match_id=$1 and provider=$2
      and kind='corner' and active=true`,[line.match_id,provider]);
  return gradeHalfParityFacts(c,facts,{complete:true});
 }
 if(c.kind==='half-exact-count'){
  if(!completedScope||!['corner','card'].includes(c.event))return null;
  const {rows:facts}=await execute(`select minute,seconds,team,phase,card_color
    from app_match_event_fact
    where match_id=$1 and provider=$2 and kind=$3 and active=true`,
    [line.match_id,provider,c.event]);
  return gradeHalfExactFacts(c,facts,{complete:true,
    cardColorsVerified:data.card_colors_verified===true});
 }
 if(c.kind==='half-total'){
  if(!completedScope||!['corner','card'].includes(c.event))return null;
  const {rows:facts}=await execute(`select minute,seconds,team,phase,card_color
    from app_match_event_fact
    where match_id=$1 and provider=$2 and kind=$3 and active=true`,
    [line.match_id,provider,c.event]);
  return gradeHalfTotalFacts(c,facts,{complete:true,
    cardColorsVerified:data.card_colors_verified===true});
 }
 if(['half-first-event','half-last-event','half-race','half-next-event'].includes(c.kind)){
  if(!completedScope||!['goal','corner','card'].includes(c.event))return null;
  const events=(await execute(`select minute,seconds,team,phase
    from app_match_event_fact where match_id=$1 and provider=$2
      and kind=$3 and active=true`,[line.match_id,provider,c.event])).rows;
  // Historical 1H first-corner contracts preserve their existing
  // proven three-way "None" settlement semantics.
  if(c.kind==='half-first-event'&&c.event==='corner'&&c.half===1&&
     c.noneOffered===undefined)
    return gradeFirstHalfCornerFacts(c,events,{complete:true});
  return gradeHalfEventFacts(c,events,{complete:true});
 }
 if(c.kind==='lead-up'){
  const base=c.entryBaseline??c.baseline;
  if(c.event!=='goal'||!Number.isInteger(c.target)||c.target<1||
     !base||!Number.isSafeInteger(base.home)||!Number.isSafeInteger(base.away)||
     base.home<0||base.away<0||!['home','away','draw'].includes(c.side))return null;
  const nh=Number(data.normal_home),na=Number(data.normal_away);
  if(!Number.isSafeInteger(nh)||!Number.isSafeInteger(na)||nh<base.home||na<base.away)return null;
  if(c.side==='draw')return normalFull&&data.phase_ambiguous!==true?decision(nh===na):null;
  const afterHome=nh-base.home,afterAway=na-base.away;
  const currentLead=c.side==='home'?afterHome-afterAway:afterAway-afterHome;
  if(currentLead>=c.target)return 'WON';
  const maximum=Number(c.side==='home'?data.max_home_lead_since_entry:data.max_away_lead_since_entry);
  if(Number.isFinite(maximum)&&maximum>=c.target){
   if(data.ambiguous_order_since_entry===true)return null;
   return 'WON';
  }
  if(!normalFull||data.phase_ambiguous===true||data.ambiguous_order_since_entry===true)return null;
  return 'LOST';
 }
 if(c.kind==='window-first-event'){
  const closesAt=Math.floor(Number(c.to))+1;
  if(!Number.isFinite(closesAt)||!['home','away','none'].includes(c.side))return null;
  if(data.window_first_team!=null){
   if(Number(data.window_first_same_time)>1)return null;
   return c.side==='none'?'LOST':data.window_first_team===c.side?'WON':'LOST';
  }
  if(normalTimeOnly&&c.to>=90&&data.phase_ambiguous===true)return null;
  return normalFull||through>=closesAt?(c.side==='none'?'WON':'LOST'):null;
 }
 if(c.kind==='window-parity'){
  const closesAt=Math.floor(Number(c.to))+1;
  if(c.event!=='corner'||!['odd','even'].includes(c.choice)||
     !Number.isInteger(c.from)||!Number.isInteger(c.to)||c.from<0||c.to<c.from)return null;
  if(!normalFull&&through<closesAt)return null;
  if(normalTimeOnly&&c.to>=90&&data.phase_ambiguous===true)return null;
  const found=Number(data.window_count);
  if(!Number.isSafeInteger(found)||found<0)return null;
  return (found%2===1?'odd':'even')===c.choice?'WON':'LOST';
 }
 if(c.kind==='interval-handicap'){
  const closesAt=Math.floor(Number(c.to))+1;
  if(c.event!=='corner'||!Number.isFinite(c.handicap)||
     !['home','away','none'].includes(c.side)||!Number.isFinite(closesAt)||
     (!normalFull&&through<closesAt))return null;
  if(normalTimeOnly&&c.to>=90&&data.phase_ambiguous===true)return null;
  const h=Number(data.window_home),a=Number(data.window_away);
  if(!Number.isSafeInteger(h)||!Number.isSafeInteger(a))return null;
  const signed=c.side==='home'?h+c.handicap-a:a+c.handicap-h;
  if(c.threeWay===true){
   if(c.side==='none')return signed===0?'WON':'LOST';
   return c.side==='home'?decision(signed>0):decision(signed<0);
  }
  if(signed===0)return 'VOID';
  return c.side==='home'?decision(signed>0):decision(signed<0);
 }
 if(c.kind==='team-nth-time'){
  if(!Number.isInteger(c.target)||c.target<1||!['home','away'].includes(c.side)||
     !Number.isInteger(c.from)||!Number.isInteger(c.to))return null;
  if(data.team_nth_minute!=null){
   if(Number(data.team_nth_same_time)>1)return null;
   const minute=Number(data.team_nth_minute),inside=minute>=c.from&&minute<=c.to;
   return c.choice==='none'?decision(!inside):decision(inside);
  }
  if(normalFull||through>c.to){
   if(normalTimeOnly&&c.to>=90&&data.phase_ambiguous===true)return null;
   return c.choice==='none'?'WON':'LOST';
  }
  return null;
 }
 const scopeEnded=full||(Number.isFinite(c.to)&&through>Number(c.to));
 const count=Number(c.cardColor?(c.side==='home'?data.color_home:c.side==='away'?data.color_away:data.color_total):
   (c.side==='home'?data.home:c.side==='away'?data.away:data.total));
 const expected=Number(c.target??c.threshold);
 if(c.kind==='window'){
  // A proven event decides YES immediately and NO as lost; a verified
  // absence cannot win until the full quoted time window is complete.
  const closesAt=c.startExclusive===true?Number(c.to):Math.floor(Number(c.to))+1;
  if(!Number.isFinite(closesAt)||typeof c.choice!=='boolean')return null;
  // A rolling exact-second market cannot be judged from minute-only boundary
  // incidents. Hold for the provider's precise timestamp.
  if(c.startExclusive===true&&data.rolling_boundary_uncertain===true)return null;
  const num=Number(c.cardColor?data.color_window_count:data.window_count);
  if(num>0)return decision(c.choice);
  if(normalTimeOnly&&c.to>=90&&data.phase_ambiguous===true)return null;
  const closed=c.stoppageEnd?(c.half===1?completedScope:normalFull):
   (normalFull||through>=closesAt);
  return closed?decision(!c.choice):null;
 }
 if(c.kind==='interval-result'){
  const closed=c.stoppageEnd?(c.half===1?completedScope:normalFull):
   (normalFull||through*60>=c.toExclusiveSeconds);
  if(!Number.isSafeInteger(c.toExclusiveSeconds)||!closed||
     normalTimeOnly&&c.to>=90&&data.phase_ambiguous===true)return null;
  const h=Number(data.window_home),a=Number(data.window_away);
  return decision((h>a?'home':a>h?'away':'none')===c.side);
 }
 if(c.kind==='interval-leader'){
  const closesAt=Math.floor(Number(c.to))+1;
  if(!Number.isFinite(closesAt)||(!normalFull&&through<closesAt)||
     !['home','away','none'].includes(c.side)||
     normalTimeOnly&&c.to>=90&&data.phase_ambiguous===true)return null;
  const h=Number(data.window_home),a=Number(data.window_away);
  return decision((h>a?'home':a>h?'away':'none')===c.side);
 }
 if(c.kind==='window-total'){
  const closesAt=Math.floor(Number(c.to))+1;
  if(!Number.isFinite(closesAt))return null;
  const found=Number(c.cardColor?data.color_window_count:data.window_count);
  const closed=c.stoppageEnd?(c.half===1?completedScope:normalFull):
   (normalFull||through>=closesAt);
  if(normalTimeOnly&&c.to>=90&&data.phase_ambiguous===true)return null;
  if(c.choice==='over'||c.choice==='under'){
   if(!Number.isFinite(c.threshold)||!Number.isInteger(c.threshold*2))return null;
   // Once the accepted-event count crosses the line it can only increase.
   // Over is already WON; Under is already LOST.
   if(found>c.threshold)return c.choice==='over'?'WON':'LOST';
   if(!closed)return null;
   if(found===c.threshold&&Number.isInteger(c.threshold))return 'VOID';
   return c.choice==='over'?'LOST':'WON';
  }
  if(c.choice==='exact'&&Number.isInteger(c.target)){
   if(found>c.target)return 'LOST';
   return closed?decision(found===c.target):null;
  }
  if(c.choice==='atLeast'&&Number.isInteger(c.target)){
   if(found>=c.target)return 'WON';
   return closed?'LOST':null;
  }
  if(c.choice==='range'&&Number.isSafeInteger(c.min)&&Number.isSafeInteger(c.max)&&
     c.min>=0&&c.max>=c.min){
   if(!Number.isSafeInteger(found)||found<0)return null;
   if(found>c.max)return 'LOST';
   return closed?decision(found>=c.min):null;
  }
  return null;
 }
 if(c.kind==='nth-time'){
  if(!Number.isInteger(c.target)||c.target<1)return null;
  if(data.nth_team!=null){
   if(Number(data.nth_same_time)>1)return null;
   // A fixed "Who scores goal N in minutes A-B" three-way quote uses
   // Neither when goal N is outside THAT window. General goal-N time
   // markets without a window still mean "no Nth goal before FT".
   if(c.choice==='none'&&Number.isInteger(c.from)&&Number.isInteger(c.to))
    return decision(!(Number(data.nth_minute)>=c.from&&Number(data.nth_minute)<=c.to));
   if(c.choice==='none')return 'LOST';
   if(!Number.isInteger(c.from)||!Number.isInteger(c.to))return null;
   const inside=Number(data.nth_minute)>=c.from&&Number(data.nth_minute)<=c.to;
   if(c.choice==='team-window')
     return ['home','away'].includes(c.side)?decision(inside&&data.nth_team===c.side):null;
   if(c.choice!=='range')return null;
   return decision(inside);
  }
  // A confirmed Nth goal is positive evidence even for a prematch ticket:
  // once that goal is observed outside the quoted band, the selected team
  // has already lost. Only a missing Nth goal needs full-time proof for a
  // prematch ticket because the fixture may not have started at acceptance.
  const isPrematch = (line?.accepted_contract?.acceptedLiveSnapshot == null && c.entryBaseline == null && line?.accepted_contract != null);
  if(isPrematch && !normalFull) return null;
  // No positive evidence yet — wait for coverage window to elapse before
  // declaring LOST (goal N did not happen within range).
  const scopeClosed=normalFull||(Number.isInteger(c.to)&&through>c.to);
  if(!scopeClosed||normalTimeOnly&&c.to>=90&&data.phase_ambiguous===true)return null;
  return c.choice==='none'?'WON':'LOST';
 }
 if(c.kind==='last-event'){
  if(!normalFull||data.phase_ambiguous===true||!['home','away','none'].includes(c.side))return null;
  const lastTeam=normalTimeOnly?data.normal_last_team:data.last_team;
  const lastSameTime=normalTimeOnly?data.normal_last_same_time:data.last_same_time;
  if(lastTeam!=null){
   if(Number(lastSameTime)>1)return null;
   return decision(lastTeam===c.side);
  }
  return c.noneOffered===true?(c.side==='none'?'WON':'LOST'):'VOID';
 }
 if(c.kind==='sequence'){
  if(data.nth_team!=null){
   if(Number(data.nth_same_time)>1)return null;
   return decision(data.nth_team===c.side);
  }
  if(!normalFull||data.phase_ambiguous===true)return null;
  if(c.event==='goal')return c.noneOffered===true&&c.side==='none'?'WON':'LOST';
  return c.noneOffered===true?(c.side==='none'?'WON':'LOST'):'VOID';
 }
 if(c.kind==='race'){
  if(data.phase_ambiguous===true)return null;
  if(!Number.isInteger(c.target)||c.target<1||
     !['home','away','none'].includes(c.side))return null;
  const h=data.race_home_time==null?null:Number(data.race_home_time);
  const a=data.race_away_time==null?null:Number(data.race_away_time);
  // The quoted third selection is a real outcome, not a refundable push:
  // neither side reached X => None wins after confirmed FT completeness.
  // A reached threshold proves None lost without knowing which side was first.
  if(c.side==='none'){
   if(h!==null||a!==null)return 'LOST';
   return normalFull&&data.phase_ambiguous!==true&&c.noneOffered===true?'WON':null;
  }
  if(h===null&&a===null)return normalFull&&data.phase_ambiguous!==true?(c.noneOffered===true?'LOST':'VOID'):null;
  // Simultaneous or minute-only indistinguishable milestones require review.
  if(h!==null&&a!==null&&h===a)return null;
  return decision(c.side===(h!==null&&(a===null||h<a)?'home':'away'));
 }
 if(c.kind==='player-goal-special'){
  // Proven positive 2+/3+ and already-exceeded totals can settle before FT
  // from reconfirmed primary scorer facts. An UNDER/no/exact that still
  // depends on future events stays PENDING until the relevant scope ends.
  if(c.event!=='goal'||(!full&&provider!=='winbeast-feedconstruct'))return null;
  const {rows:facts}=await execute(`select minute,seconds,team,phase,player_id,
    player_name,aiscore_player_id,aiscore_player_name,aiscore_verified,
    supplemental_player_name,
    supplemental_verified,own_goal
    from app_match_event_fact where match_id=$1 and provider=$2
      and kind='goal' and active=true`,[line.match_id,provider]);
  return gradePlayerGoalSpecial(c,facts,{complete:full});
 }
 if(c.kind==='player-ordinal-goal'){
  // FIRST scorer becomes irreversible when the verified first eligible
  // scorer is known. LAST scorer and "none won" still require FT.
  if(c.event!=='goal'||(!full&&(provider!=='winbeast-feedconstruct'||c.position!=='first')))return null;
  const {rows:facts}=await execute(`select minute,seconds,team,player_id,
    player_name,aiscore_player_id,aiscore_player_name,aiscore_verified,
    supplemental_player_name,
    supplemental_verified,own_goal
    from app_match_event_fact where match_id=$1 and provider=$2
      and kind='goal' and active=true`,[line.match_id,provider]);
  const result=gradePlayerOrdinalScorerFacts(c,facts,{complete:true});
  if(!full)return c.choice==='none'?(result==='LOST'?'LOST':null):
    result==='WON'?'WON':null;
  return result;
 }
 if(c.kind==='player-card'){
  if(typeof c.choice!=='boolean'||(!c.playerName&&!c.playerId))return null;
  if(c.cardColor&&data.card_colors_verified!==true)return null;
  const person=v=>{
   const raw=String(v??'').trim();
   const pieces=raw.includes(',')?raw.split(',').map(x=>x.trim()).reverse():[raw];
   return pieces.join(' ').normalize('NFD').replace(/[\u0300-\u036f]/g,'')
     .toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
  };
  const expected=person(c.playerName);
  const {rows:actors}=await execute(
    "select player_id,player_name,card_color,supplemental_player_name,supplemental_verified from app_match_event_fact "+
    "where match_id=$1 and provider=$2 and kind='card' and active=true",
    [line.match_id,provider]);
  const booked=actors.some(actor=>
    (!c.cardColor||actor.card_color===c.cardColor)&&
    (c.playerId!=null&&actor.player_id!=null?
      String(c.playerId)===String(actor.player_id):
      !!expected&&(person(actor.player_name)===expected||
       actor.supplemental_verified===true&&person(actor.supplemental_player_name)===expected)));
  if(booked)return c.choice?'WON':'LOST';
  // Absent bookings do not prove that the named player entered the pitch.
  // The non-participation/void rule still needs verified lineup facts.
  return null;
 }
 if(c.kind==='player-goal'){
  if((!c.playerName&&!c.playerId)||typeof c.choice!=='boolean')return null;
  // A verified scorer proves YES/NO immediately; absence does not prove
  // participation, an own goal, or a losing player proposition.
  if(Number(data.player_goals)>0)return c.choice?'WON':'LOST';
  // A missing scorer name does not prove a player played or failed to score.
  // Require verified player participation before a negative settlement.
  return null;
 }
 if(c.kind==='team-total-goals'){
  if(!Number.isFinite(c.threshold)||!['over','under'].includes(c.choice))return null;
  if(count>c.threshold)return c.choice==='over'?'WON':'LOST';
  if(!full)return null;
  if(count===c.threshold&&Number.isInteger(c.threshold))return 'VOID';
  return c.choice==='under'?'WON':'LOST';
 }
 if(c.kind==='over'||c.kind==='under'){
  if(!Number.isFinite(expected))return null;
  if(count>expected)return c.kind==='over'?'WON':'LOST';
  if(!full)return null;
  if(count===expected&&Number.isInteger(expected))return 'VOID';
  return c.kind==='under'?'WON':'LOST';
 }
 if(c.kind==='atLeast'){
  if(!Number.isInteger(c.target))return null;
  if(count>=c.target)return 'WON';
  return full?'LOST':null;
 }
 if(c.kind==='exact'){
  if(!Number.isInteger(c.target))return null;
  if(count>c.target)return 'LOST';
  return full?decision(count===c.target):null;
 }
 if(c.kind==='range'&&Number.isFinite(c.min)&&Number.isFinite(c.max)){
  if(count>c.max)return 'LOST';
  return full?decision(count>=c.min&&count<=c.max):null;
 }
 return null;
}

/**
 * Reconstruct a missing HT score only from one provider's complete, confirmed
 * goal timeline whose per-team totals reconcile to the authoritative FT score.
 * Only verified Winbeast + FeedConstruct goal facts are eligible.
 * Zizobet and unrelated supplemental feeds never reconstruct HT scores.
 */
export async function loadVerifiedHalfTimeScore(matchId,result,{execute}={}){
 const id=Number(matchId);
 const whole=value=>value!=null&&value!==''&&Number.isSafeInteger(Number(value))&&Number(value)>=0?Number(value):null;
 const finalHome=whole(result?.home_score),finalAway=whole(result?.away_score);
 if(!Number.isSafeInteger(id)||id<=0||finalHome===null||finalAway===null||
    typeof execute!=='function')return null;
 const stored=(await execute(`select home_team,away_team,half_home_score,half_away_score,
    source,confirmed_at,first_seen_at,evidence
   from app_match_half_result
   where match_id=$1 and source='WINBEAST_FEEDCONSTRUCT'
    and confirmed_at is not null`,[id])).rows[0];
 if(stored){
  const home=whole(stored.half_home_score),away=whole(stored.half_away_score);
  let evidence=stored.evidence;
  if(typeof evidence==='string'){try{evidence=JSON.parse(evidence);}catch{evidence={};}}
  const source=String(stored.source??'').toUpperCase();
   const winbeastFeedConstructProof=source==='WINBEAST_FEEDCONSTRUCT'&&
   evidence?.source==='winbeast-feedconstruct'&&evidence?.identityVerified===true;
  if(home!==null&&away!==null&&home<=finalHome&&away<=finalAway&&winbeastFeedConstructProof)
   return {home,away,source,confirmedAt:stored.confirmed_at,
    firstSeenAt:stored.first_seen_at,evidence:evidence??{}};
 }
 const {rows}=await execute(`select c.provider,c.count_home,c.count_away,c.complete,c.confirmed_at,
    f.provider_event_id,f.team,f.minute,f.phase
   from app_match_event_coverage c
   left join app_match_event_fact f on f.match_id=c.match_id and f.provider=c.provider
    and f.kind=c.kind and f.active=true
   where c.match_id=$1 and c.kind='goal'
    and c.provider=any($2::text[]) and c.complete=true and c.confirmed_at is not null
   order by case c.provider when 'winbeast-feedconstruct' then 0 else 1 end,
    f.minute,f.seconds nulls last,f.provider_event_id`,[
    id,['winbeast-feedconstruct']
   ]);
 const groups=new Map();
 for(const row of rows){
  const provider=String(row.provider??'').toLowerCase();
  if(!groups.has(provider))groups.set(provider,{
   countHome:Number(row.count_home),countAway:Number(row.count_away),events:[]
  });
  if(row.provider_event_id!=null)groups.get(provider).events.push(row);
 }
 const valid=[];
 const firstPhases=new Set(['1','h1','1h','1sthalf','firsthalf','half1','firstperiod','1stperiod','period1']);
 const secondPhases=new Set(['2','h2','2h','2ndhalf','secondhalf','half2','secondperiod','2ndperiod','period2']);
 const regularPhases=new Set(['regular','regulartime','ft','fulltime','normal','normaltime',
  'regulation','regulationtime','90','stoppage','stoppagetime','injurytime']);
 for(const [provider,group] of groups){
  const events=group.events;
  if(group.countHome!==finalHome||group.countAway!==finalAway||
     events.length!==finalHome+finalAway||
     events.filter(event=>event.team==='home').length!==finalHome||
     events.filter(event=>event.team==='away').length!==finalAway||
     events.some(event=>!['home','away'].includes(event.team))||
     new Set(events.map(event=>String(event.provider_event_id))).size!==events.length)continue;
  let home=0,away=0,usable=true;
  for(const event of events){
   const minute=Number(event.minute);
   const phase=String(event.phase??'').toLowerCase().replace(/[^a-z0-9]/g,'');
   let half=null;
   if(!Number.isSafeInteger(minute)||minute<0||minute>130||
      /extra|shootout|penalt/.test(phase)){usable=false;break;}
   if(firstPhases.has(phase))half=1;
   else if(secondPhases.has(phase))half=2;
   else if(regularPhases.has(phase)){
    if(minute<=45)half=1;
    else if(minute<=105)half=2;
    else {usable=false;break;}
   }else if(!phase){
    if(minute<45)half=1;
    else if(minute>45&&minute<=90)half=2;
    else {usable=false;break;}
   }else {usable=false;break;}
   if(half===1){
    if(event.team==='home')home++;else away++;
   }
  }
  if(usable)valid.push({provider,home,away});
 }
 const primary=valid.find(item=>item.provider==='winbeast-feedconstruct');
 if(primary)return {home:primary.home,away:primary.away,source:'WINBEAST_FEEDCONSTRUCT_EVENT_TIMELINE'};
 return null;
}

function freezeRelativeNextGoal(line){
 const title=String(line?.market_name??line?.accepted_contract?.providerMarketName??'')
  .split(' · ')[0].toLowerCase().replace(/\s+/g,' ').trim();
 if(!/^(?:next goal|next team to score|goli i radh[eë]s)$/.test(title))return line;
 const contract=line?.live_contract;
 if(!contract||!['sequence','nth-time'].includes(contract.kind)||contract.event!=='goal')return line;
 const snapshot=line?.accepted_contract?.acceptedLiveSnapshot;
 const whole=value=>value!=null&&value!==''&&Number.isSafeInteger(Number(value))&&Number(value)>=0?Number(value):null;
 const home=whole(snapshot?.scoreHome??snapshot?.counters?.goal?.home);
 const away=whole(snapshot?.scoreAway??snapshot?.counters?.goal?.away);
 if(home===null||away===null)return line;
 const target=home+away+1;
 if(contract.target===target)return line;
 return {...line,live_contract:{...contract,target}};
}

/** Keep historical incidents in their own provider rows. A verified primary
 * decision wins; a complete historical FT may fill a genuinely missing
 * primary timeline. Conflicting historical verdicts are never paid.
 */
export async function gradeStoredEventContract(line,result,{execute,canonicalState=null}={}){
 line=freezeRelativeNextGoal(line);
 const contractSource=String(result?.source??'').toUpperCase();
 const frozenContract=line?.live_contract;
 if(frozenContract&&['goal','corner','card'].includes(frozenContract.event)&&
    ['ZIZOBET','FEED','RECOVERY'].includes(contractSource))return null;
 const market=String(line?.market_name??'').trim();
 if(/^full[\s.-]*time[\s:.-]*(?:1up|2up|3up)$/i.test(market)){
  const home=Number(result?.home_score),away=Number(result?.away_score);
  if(!Number.isSafeInteger(home)||home<0||!Number.isSafeInteger(away)||away<0)return null;
  const pick=String(line?.outcome_name??line?.outcome_key??'').trim().toLowerCase();
  const homeName=String(result?.home_team??line?.home_team??'').trim().toLowerCase();
  const awayName=String(result?.away_team??line?.away_team??'').trim().toLowerCase();
  const side=/^(?:1|home|home team)$/.test(pick)||!!homeName&&pick===homeName?'home':
   /^(?:x|draw|tie)$/.test(pick)?'draw':
   /^(?:2|away|away team)$/.test(pick)||!!awayName&&pick===awayName?'away':null;
  if(!side)return null;
  return side==='home'?(home>away?'WON':'LOST'):
   side==='away'?(away>home?'WON':'LOST'):(home===away?'WON':'LOST');
 }
 if(line?.live_contract?.kind==='half-combo')
  return gradeHalfCombination(line.live_contract,result);
 if(line?.live_contract?.kind==='period-goal-total')
  return gradePeriodGoalTotal(line.live_contract,result);
 if(line?.live_contract?.kind==='score-handicap'&&
    !(line.live_contract.event==='corner'&&line.live_contract.half))
  return gradeHandicapContract(line.live_contract,result);
 const c=line?.live_contract;
 const resultSource=String(result?.source??'').toUpperCase();
 if(resultSource==='WINBEAST_FEEDCONSTRUCT'){
  // Only the reconciled Winbeast score + FeedConstruct chronology is accepted.
  // A combined yellow-red dismissal keeps every card selection in manual review.
  if(c?.event==='card'&&result?.event_evidence?.hasYellowRed===true)return null;
  const verified=await gradeSingleEventProvider(line,result,{execute,provider:'winbeast-feedconstruct'});
  if(['WON','LOST','VOID'].includes(verified)){
   result._settlementEventSources??={};
   result._settlementEventSources[c?.event??'event']=['winbeast-feedconstruct'];
  }
  return verified;
 }
 // Zizobet is not an event/score verification source. Its board data may
 // discover matches and offers, but cannot grade a goal/corner/card timeline.
 if(resultSource==='ZIZOBET'||resultSource==='FEED'||resultSource==='RECOVERY')return null;
 if(String(result?.source??'').toUpperCase()!=='WINBEAST_FEEDCONSTRUCT')return null;
 const primary=await gradeSingleEventProvider(line,result,{execute,provider:'winbeast-feedconstruct'});
 if(primary!==null){
  if(result&&c?.event){
   result._settlementEventSources??={};
   result._settlementEventSources[c.event]=['winbeast-feedconstruct'];
  }
  return primary;
 }
 // A present native Zizobet period-corner breakdown is authoritative. If it
 // is malformed or contradicts the final counters, a secondary timeline must
 // not overrule that conflict.
 const resultStats=typeof result?.statistics==='string'?(()=>{
  try{return JSON.parse(result.statistics);}catch{return null;}
 })():result?.statistics;
 const officialPeriodCorner=c?.event==='corner'&&(
  ['half-total','half-exact-count','half-parity','corner-comparison'].includes(c.kind)||
  c.kind==='score-handicap'&&[1,2].includes(c.half));
 if(officialPeriodCorner&&String(result?.source??'').toUpperCase()==='ZIZOBET'&&
    resultStats?.cornerPeriods!=null)return null;
 // Grade the primary Zizobet Timeline first. If it cannot prove this market,
// the bookmaker's own Dashboard chronology is the next authority. Individual
// Dashboard deltas are usable only after a stable follow-up snapshot; the
// contract grader still waits for a closed scope before negative decisions.
const {rows:primaryTimelineState}=await execute(
 "select timeline_available,timeline_complete,timeline_truncated from app_match_event_source_state where match_id=$1 and provider='zizobet'",
 [line.match_id]);
const primaryTimeline=primaryTimelineState[0];
if(c&&['goal','corner','card','foul'].includes(c.event)&&
   !String(c.kind??'').startsWith('player-')&&typeof execute==='function'){
 const dashboardCount=await gradeDashboardFinalCount(line,result,{execute,canonicalState});
 if(['WON','LOST','VOID'].includes(dashboardCount)){
  result._settlementEventSources??={};
  result._settlementEventSources[c.event]=['zizobet-dashboard-final-counters'];
  return dashboardCount;
 }
 const coverage=(await execute(`select complete,confirmed_at
  from app_match_event_coverage
  where match_id=$1 and provider='zizobet-dashboard' and kind=$2`,
  [line.match_id,c.event])).rows[0];
 if(coverage?.confirmed_at!=null){
  const dashboard=await gradeSingleEventProvider(line,result,{execute,provider:'zizobet-dashboard'});
  if(['WON','LOST','VOID'].includes(dashboard)){
   if(result&&c.event){
    result._settlementEventSources??={};
    result._settlementEventSources[c.event]=['zizobet-dashboard'];
   }
   return dashboard;
  }
 }
}
// A merely present primary timeline is not proof of completeness. A truncated
// or unfinished Zizobet list must allow a separately validated historical source
// to fill the missing chronology; otherwise one partial response blocks recovery.
if(primaryTimeline?.timeline_available===true&&
   primaryTimeline?.timeline_complete===true&&primaryTimeline?.timeline_truncated!==true)return null;
 // If Zizobet cannot prove a period/sequence contract from its own event list,
 // the separately verified historical provider timeline may do so. That
 // alternate chronology must independently reconcile to the same FT totals;
 // facts from different providers are never merged.
 // Never combine two different event sequences. A complete secondary-provider
 // timeline may stand in for a missing/incomplete Zizobet chronology only after
 // it is validated against this fixture's final score and any available FT counters.
 const historicalGoalKinds=new Set([
  // Supported non-player goal chronology contracts. Player markets remain
  // excluded by the offer policy and are never enabled by this fallback.
  'sequence','window','interval-result','interval-leader','window-total',
  'window-first-event','last-event','nth-time','team-nth-time','lead-up','race',
  'half-first-event','half-last-event','half-race','half-next-event'
 ]);
 if(!result||!c||typeof execute!=='function'||
    !(['corner','card'].includes(c.event)||
      c.event==='goal'&&historicalGoalKinds.has(c.kind)))return null;
 const review=result?.statistics_review??{};
 const conflictField=c.event==='corner'?'corners':c.event==='card'?'cards':null;
 if(conflictField&&(
    review.conflicts?.[conflictField]||
    c.event==='card'&&c.cardColor&&review.conflicts?.[String(c.cardColor).toLowerCase()]))return null;
 const totals=c.event==='goal'?[result?.home_score,result?.away_score]:
  c.event==='corner'?[result?.corners_home,result?.corners_away]:
   [result?.cards_home,result?.cards_away];
 const validTotal=value=>value!=null&&Number.isSafeInteger(Number(value))&&Number(value)>=0;
 const eligibleProviders=[...HISTORICAL_TIMED_EVENT_PROVIDERS];
 const {rows}=await execute(`select provider from app_match_event_coverage
  where match_id=$1 and kind=$2 and provider=any($3::text[])
    and complete=true and confirmed_at is not null
    and ($4::int is null or count_home=$4)
    and ($5::int is null or count_away=$5)
  order by provider`,
 [line.match_id,c.event,eligibleProviders,
  validTotal(totals[0])?Number(totals[0]):null,
  validTotal(totals[1])?Number(totals[1]):null]);
 const verdicts=[];
 for(const row of rows){
  const provider=String(row.provider);
  const verdict=await gradeSingleEventProvider(line,result,{execute,provider});
  if(['WON','LOST','VOID'].includes(verdict))verdicts.push({provider,status:verdict});
 }
 const unique=[...new Set(verdicts.map(item=>item.status))];
 if(unique.length!==1)return null;
 if(result){
  result._settlementEventSources??={};
  result._settlementEventSources[c.event]=verdicts
   .filter(item=>item.status===unique[0]).map(item=>item.provider);
 }
 return unique[0];
}
