import {createHash} from 'node:crypto';
import {pool} from '../db.mjs';
import {canonicalZizobetEventId} from './canonical-event-id.mjs';

export const ZIZOBET_DASHBOARD_OBSERVATION_SQL=String.raw`
create table if not exists app_zizobet_dashboard_observation (
 id bigserial primary key,
 match_id bigint not null,
 observation_key text not null unique,
 kind text not null check(kind in ('goal','corner','card','foul')),
 team text not null check(team in ('home','away')),
 card_color text check(card_color in ('yellow','red')),
 observed_at timestamptz not null,
 observed_clock_minute integer,
 observed_clock_second integer,
 before_count integer not null,
 after_count integer not null,
 counter_ordinal integer not null,
 event_minute integer,
 event_seconds integer,
 provider_event_id text,
 player_name text,
 status text not null default 'provisional' check(status in
  ('provisional','timeline-confirmed','confirmed-by-stable-dashboard','confirmed-by-final-result','reversed','conflict','manual-review')),
 confirmation_source text,
 correction jsonb,
 payload jsonb not null default '{}',
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
alter table app_zizobet_dashboard_observation add column if not exists observation_type text not null default 'event';
alter table app_zizobet_dashboard_observation add column if not exists phase text;
alter table app_zizobet_dashboard_observation add column if not exists display_minute integer;
alter table app_zizobet_dashboard_observation add column if not exists minute_source text not null default 'zizobet_dashboard';
alter table app_zizobet_dashboard_observation add column if not exists retracted_at timestamptz;
alter table app_zizobet_dashboard_observation add column if not exists retraction_reason text;
alter table app_zizobet_dashboard_observation add column if not exists stable_snapshot_count integer not null default 0;
alter table app_zizobet_dashboard_observation add column if not exists canonical_event_id text;
alter table app_zizobet_dashboard_observation add column if not exists primary_source text not null default 'zizobet-dashboard';
alter table app_zizobet_dashboard_observation add column if not exists final_confirmation text;
alter table app_zizobet_dashboard_observation add column if not exists final_confirmed_at timestamptz;
update app_zizobet_dashboard_observation
 set primary_source='zizobet-timeline'
 where minute_source='zizobet_timeline' and primary_source='zizobet-dashboard';
update app_zizobet_dashboard_observation
 set canonical_event_id='zizobet:'||match_id||':'||kind||':'||team||':'||
   coalesce(card_color,'none')||':'||counter_ordinal
 where observation_type='event' and canonical_event_id is null;
update app_zizobet_dashboard_observation
 set final_confirmation=confirmation_source
 where status='confirmed-by-final-result' and final_confirmation is null;
create index if not exists app_zizobet_dashboard_observation_canonical_idx
 on app_zizobet_dashboard_observation(match_id,canonical_event_id)
 where canonical_event_id is not null;
alter table app_zizobet_dashboard_observation drop constraint if exists app_zizobet_dashboard_observation_kind_check;
alter table app_zizobet_dashboard_observation add constraint app_zizobet_dashboard_observation_kind_check
 check(kind in ('goal','corner','card','foul'));
alter table app_zizobet_dashboard_observation drop constraint if exists app_zizobet_dashboard_observation_status_check;
alter table app_zizobet_dashboard_observation add constraint app_zizobet_dashboard_observation_status_check
 check(status in ('provisional','timeline-confirmed','confirmed-by-stable-dashboard',
  'confirmed-by-final-result','reversed','conflict','manual-review'));
create table if not exists app_zizobet_dashboard_snapshot (
 id bigserial primary key,
 match_id bigint not null,
 snapshot_key text not null unique,
 observed_at timestamptz not null,
 observed_clock_minute integer,
 observed_clock_second integer,
 phase text,
 finished boolean not null default false,
 score_home integer,
 score_away integer,
 corners_home integer,
 corners_away integer,
 yellow_home integer,
 yellow_away integer,
 red_home integer,
 red_away integer,
 payload jsonb not null default '{}',
 created_at timestamptz not null default now()
);
alter table app_zizobet_dashboard_snapshot add column if not exists fouls_home integer;
alter table app_zizobet_dashboard_snapshot add column if not exists fouls_away integer;
create index if not exists app_zizobet_dashboard_snapshot_match_idx
 on app_zizobet_dashboard_snapshot(match_id,observed_at desc,id desc);
create index if not exists app_zizobet_dashboard_observation_match_idx
 on app_zizobet_dashboard_observation(match_id,observed_at,id);
create index if not exists app_zizobet_dashboard_observation_pending_idx
 on app_zizobet_dashboard_observation(match_id,kind,status,counter_ordinal);
`;

const hash=value=>createHash('sha256').update(String(value)).digest('hex');
const validPair=value=>value&&['home','away'].every(side=>
 value[side]!==null&&value[side]!==undefined&&value[side]!==''&&
  Number.isSafeInteger(Number(value[side]))&&Number(value[side])>=0);
const asInt=value=>value==null||value===''||!Number.isSafeInteger(Number(value))||Number(value)<0?null:Number(value);
const kindForChange=change=>{
 const kind=String(change?.kind??'').toLowerCase();
 if(['goal','corner','card','foul'].includes(kind))return kind;
 return null;
};
const cardColorForChange=change=>{
 const color=String(change?.cardColor??'').toLowerCase();
 return ['yellow','red'].includes(color)?color:null;
};

function dashboardFrame(payload){
 const score=validPair(payload.score)?{home:Number(payload.score.home),away:Number(payload.score.away)}:null;
 const corner=validPair(payload.counters?.corner)?{home:Number(payload.counters.corner.home),away:Number(payload.counters.corner.away)}:null;
 const card=validPair(payload.counters?.card)?{home:Number(payload.counters.card.home),away:Number(payload.counters.card.away)}:null;
 const yellow=validPair(payload.counters?.yellow)?{home:Number(payload.counters.yellow.home),away:Number(payload.counters.yellow.away)}:null;
 const red=validPair(payload.counters?.red)?{home:Number(payload.counters.red.home),away:Number(payload.counters.red.away)}:null;
 const foul=validPair(payload.counters?.foul)?{home:Number(payload.counters.foul.home),away:Number(payload.counters.foul.away)}:null;
 const minute=asInt(payload.observedClock?.minute);
 const second=asInt(payload.observedClock?.second);
 return {
  source:'zizobet-dashboard',
  clock:minute==null?null:minute+(second==null?0:second/60),
  observedClock:{minute,second},
  phase:['first','second','extra_time','extra_time_1','extra_time_2','penalties'].includes(payload.phase)?payload.phase:null,
  correctionRevision:asInt(payload.correctionRevision)??0,
  counts:{
   goal:score?score.home+score.away:null,
   corner:corner?corner.home+corner.away:null,
   card:card?card.home+card.away:null
  },
  teams:{
   ...(score?{goal:score}:{}),
   ...(corner?{corner}:{}),
   ...(card?{card}:{}),
   ...(yellow?{yellowCard:yellow}:{}),
   ...(red?{redCard:red}:{})
  },
  cardColorsVerified:Boolean(yellow&&red),
  events:[],coverage:{},ended:payload.finished===true,
  eventListAvailable:false,rawTimelineTruncated:false,
  dashboardObservation:true
 };
}

async function syncConfirmedDashboardFacts(client,matchId,{observedAt,clockMinute,clockSecond,finished,counters,phase,finalResult=null}={}){
 let finalStats=finalResult?.statistics;
 if(typeof finalStats==='string'){try{finalStats=JSON.parse(finalStats);}catch{finalStats=null;}}
 const pair=value=>validPair(value)?{home:Number(value.home),away:Number(value.away)}:null;
 const sumPairs=(left,right)=>left&&right?{
  home:left.home+right.home,away:left.away+right.away
 }:null;
 const trustedFinal=finished===true&&String(finalResult?.source??'').toUpperCase()==='ZIZOBET';
 const official={
  goal:trustedFinal?pair({home:finalResult?.home_score,away:finalResult?.away_score}):null,
  corner:trustedFinal?pair({home:finalResult?.corners_home,away:finalResult?.corners_away}):null,
  yellow:trustedFinal?pair(finalStats?.yellow):null,
  red:trustedFinal?pair(finalStats?.red):null,
  foul:trustedFinal?pair(finalStats?.fouls):null
 };
 official.card=trustedFinal
  ?pair({home:finalResult?.cards_home,away:finalResult?.cards_away})??sumPairs(official.yellow,official.red)
  :null;
 const observed={
  goal:pair(counters?.score),corner:pair(counters?.corner),
  yellow:pair(counters?.yellow),red:pair(counters?.red),foul:pair(counters?.foul)
 };
 observed.card=pair(counters?.card)??sumPairs(observed.yellow,observed.red);
 const createFinalCorrection=async(kind,team,color,before,after)=>{
  if(!Number.isSafeInteger(before)||!Number.isSafeInteger(after)||before===after)return;
  const observationKey=hash(['zizobet-final-stats',matchId,kind,team,color??'',before,after].join('|'));
  const detail={
   source:'zizobet-final-stats',observationType:'aggregate_dashboard_correction',
   reason:'final_result_reconciles_missing_or_corrected_dashboard_counter',
   beforeCount:before,afterCount:after,delta:after-before,finalCount:after,
   observedAt:new Date(observedAt).toISOString(),observedClock:{minute:clockMinute,second:clockSecond??null},
   eventTime:null,eventMinute:null,eventSeconds:null,minuteKnown:false,phase:phase??null
  };
  const inserted=await client.query(`insert into app_zizobet_dashboard_observation
   (match_id,observation_key,observation_type,kind,team,card_color,observed_at,
    observed_clock_minute,observed_clock_second,before_count,after_count,counter_ordinal,
    phase,display_minute,event_minute,event_seconds,minute_source,status,canonical_event_id,primary_source,payload)
   values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,
    'zizobet_dashboard',$17,$18,$19,$20::jsonb)
   on conflict(observation_key) do nothing returning id`,[
   matchId,observationKey,'aggregate_dashboard_correction',kind,team,color,observedAt,
   clockMinute,null,before,after,after,phase,clockMinute,null,null,
   'manual-review',null,'zizobet-final-stats',JSON.stringify(detail)
  ]);
  const id=inserted.rows?.[0]?.id;
  if(id==null)return;
  await client.query(`update app_zizobet_dashboard_observation
   set status='confirmed-by-final-result',
    confirmation_source='RESULT_FT+ZIZOBET_FINAL_STATS',
    final_confirmation='RESULT_FT+ZIZOBET_FINAL_STATS',
    final_confirmed_at=coalesce(final_confirmed_at,$2),updated_at=$2
   where id=$1 and status in ('manual-review','confirmed-by-final-result')`,[id,observedAt]);
 };
 for(const kind of ['goal','corner','card','foul']){
  const observedPair=observed[kind],finalPair=official[kind];
  const pairForCoverage=observedPair??finalPair;
  if(!pairForCoverage&&!(kind==='card'&&(official.yellow||official.red)))continue;
  const rows=(await client.query(`select id,kind,team,card_color,observed_at,
    observed_clock_minute,observed_clock_second,counter_ordinal,display_minute,
    minute_source,event_minute,event_seconds,player_name,phase,status,canonical_event_id
   from app_zizobet_dashboard_observation
   where match_id=$1 and observation_type='event' and kind=$2
    and status in ('confirmed-by-stable-dashboard','confirmed-by-final-result','timeline-confirmed')
    and (kind<>'goal' or coalesce(phase,'')<>'penalties')
   order by observed_at,id`,[matchId,kind])).rows;
  for(const row of rows){
   const minute=row.event_minute==null?row.display_minute:Number(row.event_minute);
   if(!Number.isSafeInteger(Number(minute))||Number(minute)<0||Number(minute)>130)continue;
   const seconds=row.event_seconds==null
    ?(row.observed_clock_second==null?null:Number(minute)*60+Number(row.observed_clock_second))
    :Number(row.event_seconds);
   const normalizedPhase=String(row.phase??phase??'').toLowerCase();
   const factPhase=normalizedPhase==='first'?'H1':
    normalizedPhase==='second'?'H2':
    normalizedPhase==='extra_time'?'ET':
    normalizedPhase==='extra_time_1'?'ET1':
    normalizedPhase==='extra_time_2'?'ET2':row.phase??null;
   await client.query(`insert into app_match_event_fact
    (match_id,provider,provider_event_id,kind,team,minute,seconds,sequence,
     player_name,card_color,own_goal,phase,active,dashboard_observation_id,
     counter_ordinal,minute_source,source_clock_minute,source_clock_second,canonical_event_id)
    values($1,'zizobet-dashboard',$2,$3,$4,$5,$6,null,$7,$8,null,$9,true,$10,$11,$12,$13,$14,$15)
    on conflict(match_id,provider,provider_event_id,kind) do update
     set team=excluded.team,minute=excluded.minute,seconds=excluded.seconds,
      player_name=coalesce(excluded.player_name,app_match_event_fact.player_name),
      card_color=excluded.card_color,phase=excluded.phase,active=true,
      counter_ordinal=excluded.counter_ordinal,minute_source=excluded.minute_source,
      source_clock_minute=excluded.source_clock_minute,
      source_clock_second=excluded.source_clock_second,
      canonical_event_id=coalesce(app_match_event_fact.canonical_event_id,excluded.canonical_event_id),
      observed_at=now()`,
    [matchId,'dashboard:'+row.id,kind,row.team,Number(minute),seconds,
     row.player_name??null,row.card_color??null,factPhase,Number(row.id),
     Number(row.counter_ordinal),row.minute_source??'zizobet_dashboard',
     row.observed_clock_minute==null?null:Number(row.observed_clock_minute),
     row.observed_clock_second==null?null:Number(row.observed_clock_second),
     row.canonical_event_id??canonicalZizobetEventId(matchId,kind,row.team,row.card_color,row.counter_ordinal)]);
  }
  const counts=(await client.query(`select
    count(*) filter(where team='home')::int as home,
    count(*) filter(where team='away')::int as away,
    count(*) filter(where card_color='yellow' and team='home')::int as yellow_home,
    count(*) filter(where card_color='yellow' and team='away')::int as yellow_away,
    count(*) filter(where card_color='red' and team='home')::int as red_home,
    count(*) filter(where card_color='red' and team='away')::int as red_away
   from app_match_event_fact where match_id=$1 and provider='zizobet-dashboard'
    and kind=$2 and active=true`,[matchId,kind])).rows[0]??{};
  const eventCounts={home:Number(counts.home??0),away:Number(counts.away??0)};
  if(trustedFinal&&kind!=='card'&&finalPair){
   const baseline=observedPair??eventCounts;
   for(const team of ['home','away'])
    await createFinalCorrection(kind,team,null,baseline[team],finalPair[team]);
  }
  if(trustedFinal&&kind==='card'){
   if(official.yellow||official.red){
    for(const [color,finalColor] of [['yellow',official.yellow],['red',official.red]]){
     if(!finalColor)continue;
     const observedColor=observed[color];
     for(const team of ['home','away']){
      const fallback=Number(color==='yellow'?counts.yellow_home:counts.red_home);
      const fallbackAway=Number(color==='yellow'?counts.yellow_away:counts.red_away);
      const before=observedColor?.[team]??(team==='home'?fallback:fallbackAway);
      await createFinalCorrection('card',team,color,before,finalColor[team]);
     }
    }
   }else if(finalPair){
    const baseline=observed.card??eventCounts;
    for(const team of ['home','away'])
     await createFinalCorrection('card',team,null,baseline[team],finalPair[team]);
   }
  }
  const aggregateRows=(await client.query(`select count(*)::int as n
   from app_zizobet_dashboard_observation
   where match_id=$1 and observation_type='aggregate_dashboard_correction'
    and kind=$2 and status<>'timeline-confirmed'`,[matchId,kind])).rows[0];
  const unresolvedRows=(await client.query(`select count(*)::int as n
   from app_zizobet_dashboard_observation
   where match_id=$1 and observation_type='event' and kind=$2
    and status in ('provisional','conflict','manual-review')`,[matchId,kind])).rows[0];
  const expectedHome=pairForCoverage?Number(pairForCoverage.home):null;
  const expectedAway=pairForCoverage?Number(pairForCoverage.away):null;
  const countsMatch=!!pairForCoverage&&eventCounts.home===expectedHome&&eventCounts.away===expectedAway;
  const noAggregate=Number(aggregateRows?.n??0)===0;
  const noUnresolved=Number(unresolvedRows?.n??0)===0;
  const confirmationSafe=countsMatch&&noAggregate&&noUnresolved;
  const complete=finished===true&&confirmationSafe;
  const colorVerified=kind!=='card'||!!(observed.yellow&&observed.red&&
   Number(counts.yellow_home??0)===observed.yellow.home&&
   Number(counts.yellow_away??0)===observed.yellow.away&&
   Number(counts.red_home??0)===observed.red.home&&
   Number(counts.red_away??0)===observed.red.away);
  const through=clockMinute==null?(finished===true?130:null):Number(clockMinute);
  if(through==null)continue;
  const countPair=finalPair??observedPair;
  const countComplete=trustedFinal&&(kind==='card'?!!(finalPair||official.yellow||official.red):!!finalPair);
  const signature=hash(JSON.stringify({kind,eventCounts,through,complete,colorVerified,
   countPair,countYellow:official.yellow,countRed:official.red,
   ids:rows.map(row=>[row.id,row.event_minute,row.event_seconds,row.status])}));
  await client.query(`insert into app_match_event_coverage
   (match_id,provider,kind,through_minute,count_home,count_away,complete,
    observed_at,confirmed_at,card_colors_verified,sample_signature,sample_first_seen_at,
    dashboard_count_home,dashboard_count_away,dashboard_yellow_home,dashboard_yellow_away,
    dashboard_red_home,dashboard_red_away,dashboard_count_complete,dashboard_count_confirmed_at)
   values($1,'zizobet-dashboard',$2,$3,$4,$5,$6,$7,$8,$9,$10,$7,
    $12,$13,$14,$15,$16,$17,$18,$19)
   on conflict(match_id,provider,kind) do update
    set through_minute=greatest(app_match_event_coverage.through_minute,excluded.through_minute),
     count_home=excluded.count_home,count_away=excluded.count_away,
     complete=excluded.complete,observed_at=excluded.observed_at,
     confirmed_at=case when excluded.complete or $11::boolean then excluded.observed_at else null end,
     card_colors_verified=excluded.card_colors_verified,
     sample_signature=excluded.sample_signature,
     sample_first_seen_at=case when app_match_event_coverage.sample_signature=excluded.sample_signature
      then coalesce(app_match_event_coverage.sample_first_seen_at,excluded.sample_first_seen_at)
      else excluded.sample_first_seen_at end,
     dashboard_count_home=excluded.dashboard_count_home,
     dashboard_count_away=excluded.dashboard_count_away,
     dashboard_yellow_home=excluded.dashboard_yellow_home,
     dashboard_yellow_away=excluded.dashboard_yellow_away,
     dashboard_red_home=excluded.dashboard_red_home,
     dashboard_red_away=excluded.dashboard_red_away,
     dashboard_count_complete=excluded.dashboard_count_complete,
     dashboard_count_confirmed_at=excluded.dashboard_count_confirmed_at`,
   [matchId,kind,through,eventCounts.home,eventCounts.away,complete,observedAt,
    confirmationSafe?observedAt:null,colorVerified,signature,confirmationSafe,
    countPair?.home??null,countPair?.away??null,
    official.yellow?.home??null,official.yellow?.away??null,
    official.red?.home??null,official.red?.away??null,
    countComplete,countComplete?observedAt:null]);
  await client.query(`insert into app_match_event_source_state
   (match_id,provider,timeline_available,timeline_complete,timeline_truncated,reconciled_kinds,observed_at)
   values($1,'zizobet-dashboard',true,$2,$3,array[$4]::text[],$5)
   on conflict(match_id,provider) do update set
    timeline_available=true,timeline_complete=excluded.timeline_complete,
    timeline_truncated=excluded.timeline_truncated,
    reconciled_kinds=(select array_agg(distinct x) from unnest(
     app_match_event_source_state.reconciled_kinds||excluded.reconciled_kinds) x),
    observed_at=excluded.observed_at`,
   [matchId,complete,!countsMatch||!noAggregate||!noUnresolved,kind,observedAt]);
 }
}
export async function archiveZizobetDashboardObservation(payload,{database=pool}={}){
 const matchId=Number(payload?.matchId);
 if(!Number.isSafeInteger(matchId)||matchId<1||payload?.source!=='zizobet-dashboard')
  return {stored:0,snapshots:0,frames:0,reason:'INVALID_OBSERVATION'};
 const observed=new Date(payload.observedAt??Date.now());
 if(!Number.isFinite(observed.getTime()))return {stored:0,snapshots:0,frames:0,reason:'INVALID_OBSERVED_AT'};
 const incomingClockMinute=asInt(payload.observedClock?.minute);
 const incomingClockSecond=asInt(payload.observedClock?.second);
 if(incomingClockMinute!=null&&(incomingClockMinute<0||incomingClockMinute>180)||
    incomingClockMinute==null&&incomingClockSecond!=null||
    incomingClockSecond!=null&&(incomingClockSecond<0||incomingClockSecond>59))
  return {stored:0,snapshots:0,frames:0,reason:'INVALID_OBSERVED_CLOCK'};
 const pair=value=>validPair(value)?{home:Number(value.home),away:Number(value.away)}:null;
 const phaseValue=['first','second','extra_time','extra_time_1','extra_time_2','penalties'].includes(payload.phase)?payload.phase:null;
 const client=await database.connect();
 let stored=0,frames=0,snapshots=0;
 const changes=[];
 try{
  await client.query('begin');
  // Dashboard callbacks are asynchronous. Serialize by match and derive deltas
  // from the last durable snapshot, not process memory, so a restart cannot
  // silently erase the comparison baseline.
  await client.query('select pg_advisory_xact_lock(hashtext($1))',['zizobet-dashboard:'+matchId]);
  const previous=(await client.query(
   'select * from app_zizobet_dashboard_snapshot where match_id=$1 order by observed_at desc,id desc limit 1',
   [matchId])).rows[0]??null;
  if(previous&&observed.getTime()<=new Date(previous.observed_at).getTime()){
   await client.query('commit');
   return {stored:0,snapshots:0,frames:0,changes,stale:true};
  }
  const fromColumns=(home,away)=>asInt(home)!=null&&asInt(away)!=null
   ?{home:Number(home),away:Number(away)}:null;
  const score=pair(payload.score)??fromColumns(previous?.score_home,previous?.score_away);
  const corners=pair(payload.counters?.corner)??fromColumns(previous?.corners_home,previous?.corners_away);
  const yellow=pair(payload.counters?.yellow)??fromColumns(previous?.yellow_home,previous?.yellow_away);
  const red=pair(payload.counters?.red)??fromColumns(previous?.red_home,previous?.red_away);
  const fouls=pair(payload.counters?.foul)??fromColumns(previous?.fouls_home,previous?.fouls_away);
  const clockMinute=incomingClockMinute;
  const clockSecond=incomingClockSecond;
  const phase=phaseValue??previous?.phase??null;
  const finished=payload.finished===true||previous?.finished===true;
  const card=pair(payload.counters?.card)??(yellow&&red?{
   home:yellow.home+red.home,away:yellow.away+red.away
  }:null);
  const snapshotPayload={
   ...payload,score,phase,finished,observedClock:{minute:clockMinute,second:clockSecond},
   counters:{...(payload.counters??{}),...(corners?{corner:corners}:{}),
    ...(yellow?{yellow}:{}),...(red?{red}:{}),...(card?{card}:{}),...(fouls?{foul:fouls}:{})}
  };
  const snapshotKey=hash([matchId,observed.toISOString()].join('|'));
  const snapshotValues=[
   matchId,snapshotKey,observed,clockMinute,clockSecond,phase,finished,
   score?.home??null,score?.away??null,corners?.home??null,corners?.away??null,
   yellow?.home??null,yellow?.away??null,red?.home??null,red?.away??null,
   fouls?.home??null,fouls?.away??null,JSON.stringify(snapshotPayload)
  ];
  const snapshotResult=await client.query('insert into app_zizobet_dashboard_snapshot '+
   '(match_id,snapshot_key,observed_at,observed_clock_minute,observed_clock_second,phase,finished,'+
   'score_home,score_away,corners_home,corners_away,yellow_home,yellow_away,red_home,red_away,fouls_home,fouls_away,payload) '+
   'values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18::jsonb) '+
   'on conflict(snapshot_key) do nothing returning id',snapshotValues);
  snapshots=snapshotResult.rowCount??0;
  if(!snapshots){
   await client.query('commit');
   return {stored:0,snapshots:0,frames:0,changes,duplicate:true};
  }

  const createObservation=async({kind,team,color=null,before,after,observationType='event',
   status='provisional',reason=null})=>{
   const ordinal=after;
   const observationKey=hash([matchId,kind,team,color??'',observationType,before,after,observed.toISOString()].join('|'));
   const canonicalId=observationType==='event'
    ?canonicalZizobetEventId(matchId,kind,team,color,ordinal):null;
   // For a single Dashboard counter increment, its supplied match clock is
   // the event time, not the wall-clock time when Kokosa polled the feed.
   // Aggregate corrections retain only the observed clock: they may represent
   // several incidents and must never receive one fabricated individual time.
   const eventMinute=observationType==='event'?clockMinute:null;
   const eventSeconds=eventMinute==null||clockSecond==null?null:Number(eventMinute)*60+Number(clockSecond);
   const detail={
    source:'zizobet-dashboard',observationType,delta:after-before,
    observedClock:{minute:clockMinute,second:clockSecond},phase,
    ...(eventMinute==null?{}:{eventTime:{minute:eventMinute,second:clockSecond,
     elapsedSeconds:eventSeconds,source:'zizobet-dashboard'}}),
    dashboardStatus:finished?'FT':'LIVE',
    dashboardBefore:{kind,team,color,count:before},
    dashboardAfter:{kind,team,color,count:after},
    ...(reason?{reason}: {})
   };
   const result=await client.query('insert into app_zizobet_dashboard_observation '+
    '(match_id,observation_key,observation_type,kind,team,card_color,observed_at,'+
    'observed_clock_minute,observed_clock_second,before_count,after_count,counter_ordinal,'+
    'phase,display_minute,event_minute,event_seconds,minute_source,status,canonical_event_id,primary_source,payload) '+
    "values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'zizobet_dashboard',$17,$18,$19,$20::jsonb) "+
    'on conflict(observation_key) do nothing returning id',
    [matchId,observationKey,observationType,kind,team,color,observed,clockMinute,
     clockSecond,before,after,ordinal,phase,clockMinute,eventMinute,eventSeconds,status,
     canonicalId,'zizobet-dashboard',JSON.stringify(detail)]);
   stored+=result.rowCount??0;
  };
  const addAggregate=async(kind,team,color,before,after,reason)=>{
   await createObservation({kind,team,color,before,after,
    observationType:'aggregate_dashboard_correction',status:'manual-review',reason});
  };
  const reverse=async(kind,team,color,before,after)=>{
   const correction=JSON.stringify({
    reason:'dashboard_reversal',beforeCount:before,afterCount:after,
    observedAt:observed.toISOString(),observedClock:{minute:clockMinute,second:clockSecond}
   });
   const result=await client.query('update app_zizobet_dashboard_observation '+
    "set status=case when status='provisional' then 'reversed' else 'conflict' end,"+
    "confirmation_source='ZIZOBET_DASHBOARD_CORRECTION',"+
    "final_confirmation=null,final_confirmed_at=null,"+
    "retracted_at=case when status='provisional' then $6::timestamptz else retracted_at end,"+
    "retraction_reason=case when status='provisional' then 'dashboard_reversal' else 'dashboard_reversal_after_confirmation' end,"+
    "correction=coalesce(correction,'[]'::jsonb)||jsonb_build_array($5::jsonb),"+
    'updated_at=$6::timestamptz '+
    "where match_id=$1 and observation_type='event' and kind=$2 and team=$3 "+
    "and coalesce(card_color,'')=coalesce($4,'') "+
    "and counter_ordinal>$7 and status in ('provisional','timeline-confirmed','confirmed-by-stable-dashboard','confirmed-by-final-result') "+
    'returning id',[matchId,kind,team,color,correction,observed,after]);
   stored+=result.rowCount??0;
   if(result.rows?.length)for(const row of result.rows){
    await client.query('update app_match_event_fact set active=false,observed_at=$2 where dashboard_observation_id=$1',
     [row.id,observed]);
   }
   if(!(result.rowCount??0))await addAggregate(kind,team,color,before,after,
    'counter_decreased_without_matching_dashboard_event');
  };
  const confirmStable=async(kind,team,color,currentCount)=>{
   if(!Number.isSafeInteger(currentCount))return;
   // Require five unchanged follow-up snapshots and at least 25 seconds since
   // the first observation before calling a Dashboard delta stable. This gives
   // delayed VAR/stat corrections time to arrive before financial evidence is promoted.
   await client.query(`update app_zizobet_dashboard_observation
    set stable_snapshot_count=stable_snapshot_count+1,
     status=case when stable_snapshot_count+1 >= $7
       and $5::timestamptz-observed_at >= interval '25 seconds'
       then 'confirmed-by-stable-dashboard' else status end,
     confirmation_source=case when stable_snapshot_count+1 >= $7
       and $5::timestamptz-observed_at >= interval '25 seconds'
       then 'ZIZOBET_DASHBOARD_STABLE_SNAPSHOT' else confirmation_source end,
     updated_at=$5
    where match_id=$1 and observation_type='event' and kind=$2 and team=$3
     and coalesce(card_color,'')=coalesce($4,'')
     and counter_ordinal<=$6 and observed_at<$5 and status='provisional'`,
    [matchId,kind,team,color,observed,currentCount,5]);
  };
  const applyDelta=async(kind,team,color,before,after)=>{
   if(!Number.isSafeInteger(before)||!Number.isSafeInteger(after)||before===after)return;
   const delta=after-before;
   if(delta>0)changes.push({kind,team,cardColor:color,beforeCount:before,afterCount:after,delta});
   if(delta===1){
    await createObservation({kind,team,color,before,after});
   }else if(delta>1){
    // The skipped polls may hide several events and their exact order/minutes.
    // Keep one audit correction; never fabricate an individual row per count.
    await addAggregate(kind,team,color,before,after,'dashboard_counter_jump_missing_intermediate_snapshots');
   }else{
    await reverse(kind,team,color,before,after);
   }
  };
  if(previous){
   const oldScore={home:asInt(previous.score_home),away:asInt(previous.score_away)};
   const oldCorners={home:asInt(previous.corners_home),away:asInt(previous.corners_away)};
   const oldYellow={home:asInt(previous.yellow_home),away:asInt(previous.yellow_away)};
   const oldRed={home:asInt(previous.red_home),away:asInt(previous.red_away)};
   const oldFouls={home:asInt(previous.fouls_home),away:asInt(previous.fouls_away)};
   if(score&&(oldScore.home==null||oldScore.away==null)){
    for(const [team,before,after] of [['home',oldScore.home,score.home],['away',oldScore.away,score.away]]){
     if(after>0)await addAggregate('goal',team,null,before??0,after,'dashboard_score_baseline_missing');
    }
   }else if(score){
    const homeDelta=score.home-oldScore.home,awayDelta=score.away-oldScore.away;
    const complex=(homeDelta<0&&awayDelta>0)||(awayDelta<0&&homeDelta>0);
    const multiGoalJump=Math.max(0,homeDelta)+Math.max(0,awayDelta)>1;
    if((complex||multiGoalJump)&&(homeDelta!==0||awayDelta!==0)){
     for(const [team,before,after] of [['home',oldScore.home,score.home],['away',oldScore.away,score.away]]){
      if(before===after)continue;
      if(after>before)changes.push({kind:'goal',team,cardColor:null,beforeCount:before,afterCount:after,delta:after-before});
      await addAggregate('goal',team,null,before,after,complex?'complex_dashboard_score_transition_requires_timeline':'multi_goal_dashboard_jump_requires_timeline');
      const detail=JSON.stringify({reason:'complex_dashboard_score_transition',
       beforeScore:oldScore,afterScore:score,observedAt:observed.toISOString()});
      const conflict=await client.query('update app_zizobet_dashboard_observation '+
       "set status='conflict',confirmation_source='ZIZOBET_DASHBOARD_CORRECTION',"+
       "correction=coalesce(correction,'[]'::jsonb)||jsonb_build_array($3::jsonb),updated_at=$4 "+
       "where match_id=$1 and kind='goal' and team=$2 and observation_type='event' "+
       "and status in ('provisional','confirmed-by-stable-dashboard') returning id",[matchId,team,detail,observed]);
      stored+=conflict.rowCount??0;
      if(conflict.rows?.length)for(const row of conflict.rows)
       await client.query('update app_match_event_fact set active=false,observed_at=$2 where dashboard_observation_id=$1',
        [row.id,observed]);
     }
    }else{
     await applyDelta('goal','home',null,oldScore.home,score.home);
     await applyDelta('goal','away',null,oldScore.away,score.away);
     await confirmStable('goal','home',null,score.home);
     await confirmStable('goal','away',null,score.away);
    }
   }
   for(const [kind,color,beforePair,afterPair] of [
    ['corner',null,oldCorners,corners],['card','yellow',oldYellow,yellow],
    ['card','red',oldRed,red],['foul',null,oldFouls,fouls]
   ]){
    if(!afterPair)continue;
    for(const team of ['home','away']){
     if(!beforePair||beforePair[team]==null){
      if(afterPair[team]>0)await addAggregate(kind,team,color,0,afterPair[team],'dashboard_counter_baseline_missing');
      continue;
     }
     await applyDelta(kind,team,color,beforePair[team],afterPair[team]);
     await confirmStable(kind,team,color,afterPair[team]);
    }
   }
  }else{
   // If the first persisted poll already contains non-zero counters, its
   // individual event minutes are unknowable. Record one aggregate review item.
   for(const [kind,color,value] of [
    ['goal',null,score],['corner',null,corners],['card','yellow',yellow],['card','red',red],['foul',null,fouls]
   ]){
    if(!value)continue;
    for(const team of ['home','away'])if(value[team]>0)
     await addAggregate(kind,team,color,0,value[team],'first_dashboard_snapshot_has_no_zero_baseline');
   }
  }

  const dashboardFinalResult=finished===true?(await client.query(
   "select home_score,away_score,corners_home,corners_away,statistics,source from app_match_result where match_id=$1 and source='ZIZOBET' order by finished_at desc limit 1",
   [matchId])).rows[0]??null:null;
  await syncConfirmedDashboardFacts(client,matchId,{
   observedAt:observed,clockMinute,clockSecond,finished,
   counters:{score,corner:corners,yellow,red,foul:fouls,card},phase,finalResult:dashboardFinalResult
  });

  // Financial verification frames remain restricted to matches with pending
  // tickets. The chronology snapshots above are archived for every live match.
  const watching=(await client.query('select 1 from app_ticket_line l '+
   'join app_ticket t on t.id=l.ticket_id '+
   "where l.match_id=$1 and l.status='PENDING' and t.status='PENDING' limit 1",[matchId])).rowCount>0;
  if(watching){
   const corrections=await client.query('select count(*)::int as revision '+
    'from app_zizobet_dashboard_observation where match_id=$1 and status in (\'reversed\',\'conflict\')',[matchId]);
   const correctionRevision=Number(corrections.rows?.[0]?.revision??0);
   const frame=dashboardFrame({...snapshotPayload,observedClock:{minute:clockMinute,second:clockSecond},
    correctionRevision});
   const fingerprintFrame={...frame};
   delete fingerprintFrame.clock;
   delete fingerprintFrame.observedClock;
   const fingerprint=hash(JSON.stringify(fingerprintFrame));
   const saved=await client.query('insert into app_live_event_frame(match_id,fingerprint,payload,observed_at) '+
    'select $1,$2,$3::jsonb,$4::timestamptz '+
    'where $2 is distinct from (select fingerprint from app_live_event_frame '+
    'where match_id=$1 order by observed_at desc,id desc limit 1) '+
    'or not exists(select 1 from app_live_event_frame where match_id=$1) '+
    'or coalesce((select observed_at from app_live_event_frame where match_id=$1 '+
    'order by observed_at desc,id desc limit 1),\'-infinity\'::timestamptz)<=$4::timestamptz-interval \'45 seconds\'',
    [matchId,fingerprint,JSON.stringify(frame),observed]);
   frames=saved.rowCount??0;
   await client.query('insert into app_live_event_cursor(match_id,last_seen_at) values($1,$2) '+
    'on conflict(match_id) do update set last_seen_at=excluded.last_seen_at '+
    'where app_live_event_cursor.last_seen_at<excluded.last_seen_at',[matchId,observed]);
  }
  await client.query('commit');
  return {stored,snapshots,frames,changes};
 }catch(error){await client.query('rollback').catch(()=>{});throw error;}
 finally{client.release();}
}
/** Correlate Dashboard observations only when the confirmed Timeline reconciles
 * exactly to the latest Dashboard counters for that event kind. This prevents a
 * delayed/pre-VAR Timeline from overwriting newer primary Dashboard state.
 */
export async function confirmZizobetDashboardObservationsFromTimeline(matchId,events,{
 database=pool,now=()=>new Date(),confirmedKinds=null
}={}){
 const id=Number(matchId);
 if(!Number.isSafeInteger(id)||id<1||!Array.isArray(events))return {confirmed:0,conflicts:0};
 const normalizeKind=value=>{
  const kind=String(value??'').toLowerCase();
  if(kind==='goal'||kind==='corner'||kind==='foul')return kind;
  if(['yellow_card','red_card','card','yellow','red'].includes(kind))return 'card';
  return null;
 };
 const confirmedSet=new Set((Array.isArray(confirmedKinds)?confirmedKinds:[])
  .map(normalizeKind).filter(Boolean));
 const sorted=[...events].filter(event=>event&&['home','away'].includes(event.team))
  .sort((a,b)=>Number(a.minute??0)-Number(b.minute??0)||
   Number(a.seconds??0)-Number(b.seconds??0)||Number(a.sequence??0)-Number(b.sequence??0));
 const ordinals=new Map(),mapped=[];
 for(const event of sorted){
  const type=String(event.type??event.kind??'').toLowerCase();
  const kind=normalizeKind(type);
  if(!kind)continue;
  const color=kind==='card'?(type==='yellow_card'?'yellow':type==='red_card'?'red':
   ['yellow','red'].includes(String(event.cardColor??event.card_color??'').toLowerCase())
    ?String(event.cardColor??event.card_color).toLowerCase():null):null;
  if(kind==='card'&&!color)continue;
  const key=[kind,event.team,color??''].join('|');
  const ordinal=Number.isSafeInteger(Number(event.counterOrdinal))&&Number(event.counterOrdinal)>0
   ?Number(event.counterOrdinal):(ordinals.get(key)??0)+1;
  ordinals.set(key,Math.max(ordinals.get(key)??0,ordinal));
  const candidateId=event.providerEventId??event.provider_event_id??event.id??null;
  const eventId=candidateId==null||String(candidateId).trim()===''||
   String(candidateId).startsWith('anonymous:')?null:String(candidateId);
  const minute=Number(event.minute);
  if(!Number.isSafeInteger(minute)||minute<0||minute>130)continue;
  const seconds=event.seconds==null?null:Number(event.seconds);
  if(seconds!==null&&(!Number.isFinite(seconds)||seconds<0))continue;
  mapped.push({kind,team:event.team,color,ordinal,eventId,minute,seconds,
   player:typeof event.player==='string'?event.player:
    typeof event.playerName==='string'?event.playerName:
     typeof event.player_name==='string'?event.player_name:null,phase:event.phase??null});
 }
 if(!mapped.length&&!confirmedSet.size)return {confirmed:0,conflicts:0};
 const client=await database.connect();
 let confirmed=0,conflicts=0;
 try{
  await client.query('begin');
  const snapshot=(await client.query(
   'select * from app_zizobet_dashboard_snapshot where match_id=$1 order by observed_at desc,id desc limit 1',
   [id])).rows[0]??null;
  if(!snapshot){
   await client.query('commit');
   return {confirmed:0,conflicts:0,reason:'DASHBOARD_SNAPSHOT_MISSING'};
  }
  let snapshotPayload=snapshot.payload;
  if(typeof snapshotPayload==='string'){try{snapshotPayload=JSON.parse(snapshotPayload);}catch{snapshotPayload={};}}
  const pair=value=>validPair(value)?{home:Number(value.home),away:Number(value.away)}:null;
  const pairs={
   goal:pair(snapshotPayload?.score)??(asInt(snapshot.score_home)!=null&&asInt(snapshot.score_away)!=null?
    {home:Number(snapshot.score_home),away:Number(snapshot.score_away)}:null),
   corner:pair(snapshotPayload?.counters?.corner)??(asInt(snapshot.corners_home)!=null&&asInt(snapshot.corners_away)!=null?
    {home:Number(snapshot.corners_home),away:Number(snapshot.corners_away)}:null),
   yellow:pair(snapshotPayload?.counters?.yellow)??(asInt(snapshot.yellow_home)!=null&&asInt(snapshot.yellow_away)!=null?
    {home:Number(snapshot.yellow_home),away:Number(snapshot.yellow_away)}:null),
   red:pair(snapshotPayload?.counters?.red)??(asInt(snapshot.red_home)!=null&&asInt(snapshot.red_away)!=null?
    {home:Number(snapshot.red_home),away:Number(snapshot.red_away)}:null),
   foul:pair(snapshotPayload?.counters?.foul)??pair({home:snapshot.fouls_home,away:snapshot.fouls_away})??(asInt(snapshot.fouls_home)!=null&&asInt(snapshot.fouls_away)!=null?
    {home:Number(snapshot.fouls_home),away:Number(snapshot.fouls_away)}:null)
  };
  // A category becomes eligible only when every side and every color in the
  // confirmed Timeline has exactly the same count as the current Dashboard.
  // A Timeline event cannot be later than the Dashboard's current match clock;
  // that indicates a stale/misaligned frame and must not replace the clock.
  const dashboardClockMinute=asInt(snapshot.observed_clock_minute);
  const timelineClockIsPlausible=kind=>dashboardClockMinute==null||
   mapped.filter(event=>event.kind===kind).every(event=>event.minute<=dashboardClockMinute+1);
  const eligibleKinds=new Set();
  const kindsToCheck=confirmedSet.size?confirmedSet:new Set(mapped.map(event=>event.kind));
  for(const kind of kindsToCheck){
   if(!timelineClockIsPlausible(kind))continue;
   if(kind==='goal'||kind==='corner'||kind==='foul'){
    const expected=pairs[kind];
    if(!expected)continue;
    const complete=['home','away'].every(team=>{
     const group=mapped.filter(event=>event.kind===kind&&event.team===team);
     const ordinalsForTeam=new Set(group.map(event=>event.ordinal));
     return group.length===expected[team]&&
      Array.from({length:expected[team]},(_,index)=>index+1).every(value=>ordinalsForTeam.has(value))&&
      ordinalsForTeam.size===group.length;
    });
    if(complete)eligibleKinds.add(kind);
   }else if(kind==='card'){
    const complete=['yellow','red'].every(color=>{
     const expected=pairs[color];
     if(!expected)return false;
     return ['home','away'].every(team=>{
      const group=mapped.filter(event=>event.kind==='card'&&event.color===color&&event.team===team);
      const ordinalsForTeam=new Set(group.map(event=>event.ordinal));
      return group.length===expected[team]&&
       Array.from({length:expected[team]},(_,index)=>index+1).every(value=>ordinalsForTeam.has(value))&&
       ordinalsForTeam.size===group.length;
     });
    });
    if(complete)eligibleKinds.add('card');
   }
  }

  // Do not merge a stale or partial Timeline over the Dashboard. Its event rows
  // remain as audit/provisional data until a later complete sample reconciles.
  for(const event of mapped){
   if(!eligibleKinds.has(event.kind))continue;
   const result=await client.query(`update app_zizobet_dashboard_observation
    set status='timeline-confirmed',confirmation_source='ZIZOBET_TIMELINE',
     primary_source='zizobet-timeline',
     -- Once the full Timeline reconciles with Dashboard counters, its event
     -- clock is the precise occurrence time. Keep display_minute as audit context.
     event_minute=$6,
     event_seconds=$7,
     display_minute=coalesce(display_minute,$6),
     minute_source='zizobet_timeline',
     phase=coalesce(phase,$10),provider_event_id=$8,player_name=$9,
     payload=coalesce(payload,'{}'::jsonb)||jsonb_build_object('timelineConfirmation',
      jsonb_build_object('providerEventId',$8,'minute',$6,'seconds',$7,
       'playerName',$9,'phase',$10,'confirmedAt',$11)),
     updated_at=$11
    where id=(select id from app_zizobet_dashboard_observation
     where match_id=$1 and observation_type='event' and kind=$2 and team=$3
      and coalesce(card_color,'')=coalesce($4,'') and counter_ordinal=$5
      and status in ('provisional','confirmed-by-stable-dashboard','confirmed-by-final-result','reversed','conflict')
     order by abs(coalesce(display_minute,observed_clock_minute,$6)-$6),
      abs(coalesce(observed_clock_second,0)-mod(coalesce($7,0),60)),
      observed_at desc,id desc limit 1)
    returning id,status`,[id,event.kind,event.team,event.color,event.ordinal,event.minute,
     event.seconds,event.eventId,event.player,event.phase??null,now()]);
   for(const row of result.rows){
    confirmed++;
    await client.query(
     `update app_match_event_fact f set
       minute=coalesce(o.event_minute,o.display_minute,o.observed_clock_minute,$2),
       seconds=o.event_seconds,
       phase=coalesce(f.phase,$4),
       player_name=coalesce($5,f.player_name),
       minute_source=coalesce(o.minute_source,f.minute_source,'zizobet_timeline'),
       canonical_event_id=coalesce(f.canonical_event_id,$7),
       active=true,observed_at=$6
      from app_zizobet_dashboard_observation o
      where f.dashboard_observation_id=o.id and o.id=$1`,
     [row.id,event.minute,event.seconds,event.phase,event.player,now(),
      canonicalZizobetEventId(id,event.kind,event.team,event.color,event.ordinal)]);
   }
  }

  // Timeline reconciliation also closes old VAR conflicts. An ordinal still
  // present in the fully reconciled list is restored with the Timeline minute;
  // an ordinal above the current Dashboard count remains permanently retracted.
  if(eligibleKinds.size){
   const conflictsToResolve=(await client.query(`select id,kind,team,card_color,counter_ordinal,status
    from app_zizobet_dashboard_observation
    where match_id=$1 and observation_type='event'
     and kind=any($2::text[]) and status in ('reversed','conflict')
    order by id for update`,[id,[...eligibleKinds]])).rows;
   for(const row of conflictsToResolve){
    const color=row.card_color??null;
    const currentPair=row.kind==='goal'?pairs.goal:row.kind==='corner'?pairs.corner:
     row.kind==='foul'?pairs.foul:row.kind==='card'?(color==='yellow'?pairs.yellow:color==='red'?pairs.red:null):null;
    if(!currentPair)continue;
    const count=Number(currentPair[row.team]);
    const ordinal=Number(row.counter_ordinal);
    const match=mapped.find(event=>event.kind===row.kind&&event.team===row.team&&
     (event.color??null)===color&&event.ordinal===ordinal);
    if(match&&ordinal<=count){
     const current=(await client.query(`select id from app_zizobet_dashboard_observation
      where match_id=$1 and observation_type='event' and kind=$2 and team=$3
       and coalesce(card_color,'')=coalesce($4,'') and counter_ordinal=$5
       and status='timeline-confirmed'
      order by observed_at desc,id desc limit 1`,
     [id,row.kind,row.team,color,ordinal])).rows[0];
     // If another, newer Dashboard observation owns this ordinal, this older
     // conflict was the VAR-retracted incident and must stay out of settlement.
     if(current&&Number(current.id)!==Number(row.id)){
      const correction=JSON.stringify({reason:'superseded_by_current_timeline_event',
       currentObservationId:Number(current.id),confirmedAt:new Date(now()).toISOString()});
      const result=await client.query(`update app_zizobet_dashboard_observation
       set status='reversed',confirmation_source='ZIZOBET_TIMELINE_RECONCILIATION',
        final_confirmation=null,final_confirmed_at=null,
        retracted_at=coalesce(retracted_at,$2),retraction_reason='superseded_by_current_timeline_event',
        correction=coalesce(correction,'[]'::jsonb)||jsonb_build_array($3::jsonb),updated_at=$2
       where id=$1 and status in ('reversed','conflict') returning id`,
      [row.id,now(),correction]);
      conflicts+=result.rowCount??0;
      if(result.rowCount)await client.query(
       'update app_match_event_fact set active=false,observed_at=$2 where dashboard_observation_id=$1',
       [row.id,now()]);
     }
    }else if(ordinal>count){
     const correction=JSON.stringify({reason:'confirmed_timeline_reconciles_dashboard_var_reversal',
      currentCounter:count,confirmedAt:new Date(now()).toISOString()});
     const result=await client.query(`update app_zizobet_dashboard_observation
      set status='reversed',confirmation_source='ZIZOBET_TIMELINE_RECONCILIATION',
       final_confirmation=null,final_confirmed_at=null,
       retracted_at=coalesce(retracted_at,$2),retraction_reason='timeline_confirms_dashboard_reversal',
       correction=coalesce(correction,'[]'::jsonb)||jsonb_build_array($3::jsonb),updated_at=$2
      where id=$1 and status in ('reversed','conflict') returning id`,
     [row.id,now(),correction]);
     conflicts+=result.rowCount??0;
     if(result.rowCount)await client.query(
      'update app_match_event_fact set active=false,observed_at=$2 where dashboard_observation_id=$1',
      [row.id,now()]);
    }
   }
  }

  // A skipped Dashboard poll creates aggregate corrections, not guessed events.
  // Only a fully reconciled category can resolve its aggregate counter range.
  const aggregates=(await client.query(`select id,kind,team,card_color,before_count,after_count,
      observed_at,observed_clock_minute,observed_clock_second,phase
     from app_zizobet_dashboard_observation
     where match_id=$1 and observation_type='aggregate_dashboard_correction'
      and status in ('manual-review','confirmed-by-final-result')
     order by observed_at,id for update`,[id])).rows;
  for(const aggregate of aggregates){
   if(!eligibleKinds.has(aggregate.kind))continue;
   const color=aggregate.card_color??null;
   const side=aggregate.team;
   const countPair=aggregate.kind==='goal'?pairs.goal:
    aggregate.kind==='corner'?pairs.corner:
    aggregate.kind==='foul'?pairs.foul:
     aggregate.kind==='card'?(color==='yellow'?pairs.yellow:color==='red'?pairs.red:null):null;
   if(!countPair)continue;
   const expected=Number(countPair[side]);
   const group=mapped.filter(event=>event.kind===aggregate.kind&&event.team===side&&
    (event.color??null)===color);
   const byOrdinal=new Map();
   for(const event of group){
    if(byOrdinal.has(event.ordinal)){byOrdinal.clear();break;}
    byOrdinal.set(event.ordinal,event);
   }
   if(group.length!==expected||byOrdinal.size!==expected||
      Array.from({length:expected},(_,index)=>index+1).some(value=>!byOrdinal.has(value)))continue;
   const before=Number(aggregate.before_count??0),after=Number(aggregate.after_count??aggregate.counter_ordinal);
   const first=before+1;
   if(!Number.isSafeInteger(first)||!Number.isSafeInteger(after)||after<first||after-first>30||
      Array.from({length:after-first+1},(_,index)=>first+index).some(value=>!byOrdinal.has(value)))continue;
   for(let ordinal=first;ordinal<=after;ordinal++){
    const event=byOrdinal.get(ordinal);
    const observationKey=hash(['timeline-range',id,aggregate.id,aggregate.kind,side,color??'',ordinal,event.minute,event.seconds??'',event.eventId??''].join('|'));
    const payload=JSON.stringify({source:'zizobet_timeline',aggregateObservationId:Number(aggregate.id),
     counterOrdinal:ordinal,providerEventId:event.eventId,minute:event.minute,seconds:event.seconds,player:event.player,phase:event.phase});
    const inserted=await client.query(`insert into app_zizobet_dashboard_observation
     (match_id,observation_key,observation_type,kind,team,card_color,observed_at,
      observed_clock_minute,observed_clock_second,before_count,after_count,counter_ordinal,
      phase,display_minute,minute_source,status,event_minute,event_seconds,provider_event_id,
      player_name,confirmation_source,canonical_event_id,primary_source,payload)
     values($1,$2,'event',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,
      'zizobet_timeline','timeline-confirmed',$14,$15,$16,$17,'ZIZOBET_TIMELINE',
      $18,'zizobet-timeline',$19::jsonb)
     on conflict(observation_key) do nothing returning id`,[
     id,observationKey,aggregate.kind,side,color,aggregate.observed_at,
     aggregate.observed_clock_minute,aggregate.observed_clock_second,
     ordinal-1,ordinal,ordinal,event.phase??aggregate.phase,event.minute,
     event.minute,event.seconds,event.eventId,event.player,
     canonicalZizobetEventId(id,aggregate.kind,side,color,ordinal),payload
    ]);
    confirmed+=inserted.rowCount??0;
   }
   await client.query(`update app_zizobet_dashboard_observation
    set status='timeline-confirmed',confirmation_source='ZIZOBET_TIMELINE_RANGE',
     correction=coalesce(correction,'[]'::jsonb)||jsonb_build_array($2::jsonb),updated_at=$3
    where id=$1 and status='manual-review'`,[aggregate.id,JSON.stringify({
     reason:'aggregate_counter_range_reconciled_to_complete_zizobet_timeline',
     firstOrdinal:first,lastOrdinal:after,confirmedAt:new Date(now()).toISOString()
    }),now()]);
  }

  const confirmedAt=now();
  const dashboardFinalResult=snapshot.finished===true?(await client.query(
   "select home_score,away_score,corners_home,corners_away,statistics,source from app_match_result where match_id=$1 and source='ZIZOBET' order by finished_at desc limit 1",
   [id])).rows[0]??null:null;
  await syncConfirmedDashboardFacts(client,id,{
   observedAt:confirmedAt,clockMinute:asInt(snapshot.observed_clock_minute),
   clockSecond:asInt(snapshot.observed_clock_second),finished:snapshot.finished===true,counters:{
    score:pairs.goal,corner:pairs.corner,yellow:pairs.yellow,red:pairs.red,
    foul:pairs.foul
   },phase:snapshot.phase,finalResult:dashboardFinalResult
  });
  await client.query('commit');
  return {confirmed,conflicts};
 }catch(error){await client.query('rollback').catch(()=>{});throw error;}
 finally{client.release();}
}

/** Final score/stat counters may confirm that a provisional event existed, but
 * they never invent its minute, scorer or event ID. Conflicts stay held. */
export async function reconcileZizobetDashboardFinalObservations({database=pool}={}){
 const client=await database.connect();
 let confirmed=0,conflicts=0,examined=0;
 try{
  const {rows}=await client.query(`select o.match_id,o.id,o.kind,o.team,o.card_color,o.counter_ordinal,o.observation_type,o.after_count,
    r.home_score,r.away_score,r.corners_home,r.corners_away,r.cards_home,r.cards_away,
    r.statistics,r.source,
    p.source as penalty_source,p.base_home_score,p.base_away_score,
    p.home_score as penalty_home_score,p.away_score as penalty_away_score
   from app_zizobet_dashboard_observation o
   join app_match_result r on r.match_id=o.match_id and r.source='ZIZOBET'
   left join app_match_penalty_result p on p.match_id=o.match_id
   where o.status in ('provisional','confirmed-by-stable-dashboard','confirmed-by-final-result','manual-review')
   order by o.match_id,o.id`);
  await client.query('begin');
  for(const row of rows){
   examined++;
   let stats=row.statistics;
   if(typeof stats==='string'){try{stats=JSON.parse(stats);}catch{stats=null;}}
   const side=row.team;
   let finalCount=null;
   if(row.kind==='goal')finalCount=asInt(side==='home'?row.home_score:row.away_score);
   if(row.kind==='corner')finalCount=asInt(side==='home'?row.corners_home:row.corners_away);
   if(row.kind==='card'){
    if(row.card_color==='yellow')finalCount=asInt(stats?.yellow?.[side]);
    else if(row.card_color==='red')finalCount=asInt(stats?.red?.[side]);
    else finalCount=asInt(side==='home'?row.cards_home:row.cards_away) ??
     (asInt(stats?.yellow?.[side])!=null&&asInt(stats?.red?.[side])!=null
      ?asInt(stats.yellow[side])+asInt(stats.red[side]):null);
   }
   if(row.kind==='foul')finalCount=asInt(stats?.fouls?.[side]);
   if(finalCount==null)continue;
   const ordinal=Number(row.counter_ordinal??row.after_count);
   const penaltyBase=asInt(row.team==='home'?row.base_home_score:row.base_away_score);
   const penaltyGoals=asInt(row.team==='home'?row.penalty_home_score:row.penalty_away_score);
   const isShootoutGoal=row.kind==='goal'&&row.observation_type==='event'&&
    String(row.penalty_source??'').toUpperCase()==='ZIZOBET'&&
    penaltyBase!=null&&penaltyGoals!=null&&penaltyGoals>0&&
    Number.isSafeInteger(ordinal)&&ordinal>penaltyBase&&ordinal<=penaltyBase+penaltyGoals;
   if(isShootoutGoal){
    const changed=await client.query(`update app_zizobet_dashboard_observation
      set phase='penalties',status='confirmed-by-stable-dashboard',
       confirmation_source='ZIZOBET_DASHBOARD_PENALTY_RESULT',
       final_confirmation='ZIZOBET_DASHBOARD_PENALTY_RESULT',
       final_confirmed_at=coalesce(final_confirmed_at,now()),updated_at=now()
      where id=$1 and observation_type='event' and kind='goal'`,[row.id]);
    const updated=changed.rowCount??0;
    confirmed+=updated;
    if(updated)await client.query(
     'update app_match_event_fact set active=false,observed_at=now() where dashboard_observation_id=$1',
     [row.id]);
    await client.query(`update app_match_event_coverage set complete=false,confirmed_at=null,
      dashboard_count_complete=false,dashboard_count_confirmed_at=null
     where match_id=$1 and provider='zizobet-dashboard' and kind='goal'`,[Number(row.match_id)]);
    continue;
   }
   if(ordinal<=finalCount){
    const result=await client.query(`update app_zizobet_dashboard_observation
      set status='confirmed-by-final-result',
       confirmation_source='RESULT_FT+ZIZOBET_FINAL_STATS',
       final_confirmation='RESULT_FT+ZIZOBET_FINAL_STATS',
       final_confirmed_at=coalesce(final_confirmed_at,now()),updated_at=now()
      where id=$1 and status in ('provisional','confirmed-by-stable-dashboard','confirmed-by-final-result','manual-review')`,[row.id]);
    confirmed+=result.rowCount??0;
   }else{
    const result=await client.query(`update app_zizobet_dashboard_observation
       set status='conflict',confirmation_source='RESULT_FT_DASHBOARD_MISMATCH',
        final_confirmation=null,final_confirmed_at=null,updated_at=now() where id=$1 and status in ('provisional','confirmed-by-stable-dashboard','manual-review')
        returning id`,[row.id]);
     conflicts+=result.rowCount??0;
     if(result.rows?.length)await client.query(
      'update app_match_event_fact set active=false,observed_at=now() where dashboard_observation_id=$1',[row.id]);
   }
  }
  const snapshotFinalResults=(await client.query(`select distinct on(s.match_id)
     s.match_id,r.home_score,r.away_score,r.corners_home,r.corners_away,r.statistics,r.source,
     p.source as penalty_source,p.base_home_score,p.base_away_score,
     p.home_score as penalty_home_score,p.away_score as penalty_away_score
    from app_zizobet_dashboard_snapshot s
    join app_match_result r on r.match_id=s.match_id and r.source='ZIZOBET'
    left join app_match_penalty_result p on p.match_id=s.match_id
    where s.finished=true and r.finished_at>now()-interval '24 hours'
    order by s.match_id,s.observed_at desc,s.id desc`)).rows;
  const finalResultsByMatch=new Map(snapshotFinalResults.map(row=>[Number(row.match_id),row]));
  const matchIds=[...new Set([
   ...rows.map(row=>Number(row.match_id)),...snapshotFinalResults.map(row=>Number(row.match_id))
  ])];
  for(const matchId of matchIds){
   const snapshot=(await client.query(
    'select * from app_zizobet_dashboard_snapshot where match_id=$1 order by observed_at desc,id desc limit 1',
    [matchId])).rows[0];
   if(!snapshot)continue;
   let snapshotPayload=snapshot.payload;
   if(typeof snapshotPayload==='string'){try{snapshotPayload=JSON.parse(snapshotPayload);}catch{snapshotPayload={};}}
   const pair=value=>validPair(value)?{home:Number(value.home),away:Number(value.away)}:null;
   const dashboardFinalResult=finalResultsByMatch.get(matchId)??null;
   const dashboardScore=pair(snapshotPayload?.score)??pair({
    home:snapshot.score_home,away:snapshot.score_away
   });
   const regularScore=dashboardFinalResult?{
    home:asInt(dashboardFinalResult.home_score),away:asInt(dashboardFinalResult.away_score)
   }:null;
   const snapshotScoreIsShootout=String(dashboardFinalResult?.penalty_source??'').toUpperCase()==='ZIZOBET'&&
    dashboardScore&&regularScore&&
    (dashboardScore.home!==regularScore.home||dashboardScore.away!==regularScore.away);
   await syncConfirmedDashboardFacts(client,matchId,{
    observedAt:snapshot.observed_at,clockMinute:asInt(snapshot.observed_clock_minute),
    clockSecond:asInt(snapshot.observed_clock_second),finished:true,counters:{
     score:snapshotScoreIsShootout?null:dashboardScore,corner:pair(snapshotPayload?.counters?.corner)??pair({home:snapshot.corners_home,away:snapshot.corners_away}),
     yellow:pair(snapshotPayload?.counters?.yellow)??pair({home:snapshot.yellow_home,away:snapshot.yellow_away}),red:pair(snapshotPayload?.counters?.red)??pair({home:snapshot.red_home,away:snapshot.red_away}),
     foul:pair(snapshotPayload?.counters?.foul)
    },phase:snapshotScoreIsShootout?'penalties':snapshot.phase,finalResult:dashboardFinalResult
   });
  }
  await client.query('commit');
  return {examined,confirmed,conflicts};
 }catch(error){await client.query('rollback').catch(()=>{});throw error;}
 finally{client.release();}
}

/**
 * Convert only an explicitly identified, finished Zizobet shootout snapshot
 * into a separate penalty result. The ordinary match score must independently
 * match the saved pre-shootout baseline; no timeline inference is used.
 */
const dashboardScorePair=value=>{
 if(Array.isArray(value)&&value.length>=2){
  const home=asInt(value[0]),away=asInt(value[1]);
  return home==null||away==null?null:{home,away};
 }
 return validPair(value)?{home:Number(value.home),away:Number(value.away)}:null;
};
const isAwaitingPenaltyStatus=value=>/await(?:ing)?\s+penalt(?:y|ies)/i.test(String(value??''));
const parsePayload=value=>{
 if(typeof value==='string'){try{return JSON.parse(value);}catch{return null;}}
 return value&&typeof value==='object'?value:null;
};
const confirmedDashboardStatuses=new Set([
 'confirmed-by-stable-dashboard','confirmed-by-final-result','timeline-confirmed'
]);

export function dashboardPenaltyResultCandidate(snapshot,finalResult=null){
 if(!snapshot||snapshot.finished!==true||
    String(snapshot.phase??'').toLowerCase()!=='penalties')return null;
 const payload=parsePayload(snapshot.payload);
 if(!payload||payload.finished!==true||String(payload.phase??'').toLowerCase()!=='penalties')return null;
 if(isAwaitingPenaltyStatus(payload.feedStatus??payload.dashboardStatus))return null;
 const shootout=dashboardScorePair(payload.penaltyScore);
 const baseline=dashboardScorePair(payload.penaltyBaseScore);
 if(!shootout||!baseline||shootout.home===shootout.away||
    shootout.home>30||shootout.away>30)return null;
 if(finalResult){
  const source=String(finalResult.source??'').toUpperCase();
  if(source==='ADMIN')return null;
  const regular={home:asInt(finalResult.home_score),away:asInt(finalResult.away_score)};
  const combined={home:baseline.home+shootout.home,away:baseline.away+shootout.away};
  const matchesBaseline=regular.home===baseline.home&&regular.away===baseline.away;
  const matchesShootoutBoard=regular.home===combined.home&&regular.away===combined.away;
  if(regular.home==null||regular.away==null||
     (!matchesBaseline&&!matchesShootoutBoard))return null;
 }
 const homeTeam=String(finalResult?.home_team??payload.homeTeam??'').trim();
 const awayTeam=String(finalResult?.away_team??payload.awayTeam??'').trim();
 if(!homeTeam||!awayTeam||homeTeam===awayTeam)return null;
 return {homeTeam,awayTeam,homeScore:shootout.home,awayScore:shootout.away,
  baseHomeScore:baseline.home,baseAwayScore:baseline.away,
  source:'ZIZOBET',recovery:'explicit-penalty-phase',
  recordedAt:snapshot.observed_at};
}

/**
 * Legacy snapshots may have recorded the shootout scoreboard as ordinary H2
 * goals before the provider phase label was corrected. Recover only when every
 * pending shootout ticket froze "Awaiting Penalty" and the regular score, and
 * the complete per-team Dashboard goal ordinals exactly bridge that baseline
 * to the final Dashboard score with no aggregate correction or unconfirmed row.
 */
export function dashboardPenaltyResultFromConfirmedObservations(snapshot,placements=[],observations=[],finalResult=null){
 if(!snapshot||snapshot.finished!==true||String(snapshot.phase??'').toLowerCase()==='penalties')return null;
 const payload=parsePayload(snapshot.payload);
 if(!payload||payload.finished!==true)return null;
 if(finalResult&&String(finalResult.source??'').toUpperCase()==='ADMIN')return null;
 if(!Array.isArray(placements)||!placements.length||
    placements.some(item=>!item||!item.placement_snapshot||!item.placed_at))return null;
 const parsed=placements.map(item=>({
  ...item,placement_snapshot:parsePayload(item.placement_snapshot)
 }));
 if(parsed.some(item=>!item.placement_snapshot||
   !/await(?:ing)?\s+penalt(?:y|ies)/i.test(String(item.placement_snapshot.feedPhase??''))))return null;
 const baselines=parsed.map(item=>dashboardScorePair({
  home:item.placement_snapshot.scoreHome??item.placement_snapshot.counters?.goal?.home,
  away:item.placement_snapshot.scoreAway??item.placement_snapshot.counters?.goal?.away
 }));
 if(baselines.some(value=>!value))return null;
 const baseline=baselines[0];
 if(baselines.some(value=>value.home!==baseline.home||value.away!==baseline.away))return null;
 if(isAwaitingPenaltyStatus(payload.feedStatus??payload.dashboardStatus))return null;
 const finalScore=dashboardScorePair(payload.score);
 if(!finalScore||finalScore.home<baseline.home||finalScore.away<baseline.away)return null;
 const shootout={home:finalScore.home-baseline.home,away:finalScore.away-baseline.away};
 if(shootout.home===shootout.away||shootout.home>30||shootout.away>30)return null;
 if(finalResult){
  const existing=dashboardScorePair({home:finalResult.home_score,away:finalResult.away_score});
  const matchesBaseline=existing?.home===baseline.home&&existing?.away===baseline.away;
  const matchesShootoutBoard=existing?.home===finalScore.home&&existing?.away===finalScore.away;
  if(!matchesBaseline&&!matchesShootoutBoard)return null;
 }
 const homeTeam=String(finalResult?.home_team??parsed[0].home_team_name??payload.homeTeam??'').trim();
 const awayTeam=String(finalResult?.away_team??parsed[0].away_team_name??payload.awayTeam??'').trim();
 if(!homeTeam||!awayTeam||homeTeam===awayTeam)return null;
 const placementTimes=parsed.map(item=>new Date(item.placed_at).getTime());
 const earliestPlacement=Math.min(...placementTimes),latestPlacement=Math.max(...placementTimes);
 const snapshotTime=new Date(snapshot.observed_at).getTime();
 if(!Number.isFinite(earliestPlacement)||!Number.isFinite(latestPlacement)||
    !Number.isFinite(snapshotTime)||snapshotTime<latestPlacement)return null;
 const goalRows=(Array.isArray(observations)?observations:[]).filter(row=>row?.kind==='goal');
 if(goalRows.some(row=>row.observation_type==='aggregate_dashboard_correction'&&
    new Date(row.observed_at).getTime()>=earliestPlacement))return null;
 for(const [team,expected] of [['home',shootout.home],['away',shootout.away]]){
  const start=baseline[team],end=finalScore[team];
  const relevant=goalRows.filter(row=>row.team===team&&
    Number(row.counter_ordinal)>start&&Number(row.counter_ordinal)<=end);
  if(relevant.some(row=>row.observation_type!=='event'||
      !confirmedDashboardStatuses.has(String(row.status))||
      row.retracted_at!=null||!Number.isFinite(new Date(row.observed_at).getTime())||
      new Date(row.observed_at).getTime()>snapshotTime))return null;
  const ordinals=relevant.map(row=>Number(row.counter_ordinal)).sort((a,b)=>a-b);
  const wanted=Array.from({length:expected},(_,index)=>start+index+1);
  if(ordinals.length!==wanted.length||ordinals.some((value,index)=>value!==wanted[index]))return null;
 }
 // No confirmed or provisional Dashboard goal may sit beyond the final score.
 if(goalRows.some(row=>Number(row.counter_ordinal)>
    (row.team==='home'?finalScore.home:row.team==='away'?finalScore.away:0)))return null;
 return {homeTeam,awayTeam,homeScore:shootout.home,awayScore:shootout.away,
  baseHomeScore:baseline.home,baseAwayScore:baseline.away,
  source:'ZIZOBET',recovery:'awaiting-penalty-plus-confirmed-dashboard-ordinals',
  recordedAt:snapshot.observed_at};
}

const finalDashboardCounters=payloadValue=>{
 const payload=parsePayload(payloadValue)??{},counters=payload.counters??{};
 const pair=dashboardScorePair;
 const corner=pair(counters.corner),yellow=pair(counters.yellow),red=pair(counters.red);
 let cards=pair(counters.card);
 if(!cards&&yellow&&red)cards={
  home:yellow.home+red.home,away:yellow.away+red.away
 };
 const fouls=pair(counters.foul);
 const statistics={
  ...(corner?{corners:corner}:{}),
  ...(yellow?{yellow}:{}),
  ...(red?{red}:{}),
  ...(cards?{cards}:{}),
  ...(fouls?{fouls}:{})
 };
 return {
  cornersHome:corner?.home??null,cornersAway:corner?.away??null,
  cardsHome:cards?.home??null,cardsAway:cards?.away??null,
  statistics
 };
};

/**
 * Dashboard is the primary result source for completed shootouts. Prefer the
 * explicitly identified penalty phase. A narrow legacy recovery handles rows
 * archived as H2 only when all pending selections explicitly froze Awaiting
 * Penalty and their regular-score baseline matches complete stable ordinals.
 */
export async function reconcileZizobetDashboardPenaltyResults({database=pool}={}){
 const rows=(await database.query(`select distinct on(s.match_id)
    s.match_id,s.observed_at,s.finished,s.phase,s.payload,
    r.home_team,r.away_team,r.home_score,r.away_score,r.source as result_source,
    r.finished_at,r.settled_at
   from app_zizobet_dashboard_snapshot s
   left join app_match_result r on r.match_id=s.match_id
   where s.finished=true
    and exists(select 1 from app_ticket_line l join app_ticket t on t.id=l.ticket_id
      where l.match_id=s.match_id and l.status='PENDING' and t.status='PENDING')
   order by s.match_id,s.observed_at desc,s.id desc`)).rows;
 let examined=0,stored=0,refused=0,regularResultsCreated=0,legacyRecovered=0;
 for(const row of rows){
  examined++;
  const currentResult=row.result_source?{
   home_team:row.home_team,away_team:row.away_team,home_score:row.home_score,
   away_score:row.away_score,source:row.result_source,finished_at:row.finished_at,
   settled_at:row.settled_at
  }:null;
  if(currentResult?.settled_at!=null||String(currentResult?.source??'').toUpperCase()==='ADMIN'){
   refused++;continue;
  }
  let candidate=dashboardPenaltyResultCandidate(row,currentResult);
  if(!candidate){
   const placements=(await database.query(`select t.placed_at,
      l.accepted_contract->'acceptedLiveSnapshot' as placement_snapshot,
      l.accepted_contract->>'homeTeamName' as home_team_name,
      l.accepted_contract->>'awayTeamName' as away_team_name
     from app_ticket_line l join app_ticket t on t.id=l.ticket_id
     where l.match_id=$1 and l.status='PENDING' and t.status='PENDING'
      and lower(l.market_name) like '%penalty shootout%'
     order by t.placed_at,l.id`,[Number(row.match_id)])).rows;
   const observations=(await database.query(`select observation_type,kind,team,counter_ordinal,
      status,observed_at,retracted_at
     from app_zizobet_dashboard_observation
     where match_id=$1 and kind='goal'
     order by observed_at,id`,[Number(row.match_id)])).rows;
   candidate=dashboardPenaltyResultFromConfirmedObservations(row,placements,observations,currentResult);
   if(candidate)legacyRecovered++;
  }
  if(!candidate){refused++;continue;}
  // A prior unverified result may contain the combined shootout scoreboard.
  // Replace it only with the proved normal-time baseline, never an ADMIN result.
  const counters=finalDashboardCounters(row.payload);
  const result=await database.query(`insert into app_match_result
    (match_id,home_team,away_team,home_score,away_score,
     corners_home,corners_away,cards_home,cards_away,statistics,source,finished_at)
   values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,'ZIZOBET',$11)
   on conflict(match_id) do update set
    home_team=excluded.home_team,away_team=excluded.away_team,
    home_score=excluded.home_score,away_score=excluded.away_score,
    corners_home=coalesce(excluded.corners_home,app_match_result.corners_home),
    corners_away=coalesce(excluded.corners_away,app_match_result.corners_away),
    cards_home=coalesce(excluded.cards_home,app_match_result.cards_home),
    cards_away=coalesce(excluded.cards_away,app_match_result.cards_away),
    statistics=coalesce(app_match_result.statistics,'{}'::jsonb)||excluded.statistics,
    source='ZIZOBET',finished_at=coalesce(app_match_result.finished_at,excluded.finished_at)
   where app_match_result.source in ('ZIZOBET','FEED','RECOVERY','UNVERIFIED_LEGACY')
    and app_match_result.settled_at is null
   returning match_id`,[
    Number(row.match_id),candidate.homeTeam,candidate.awayTeam,
    candidate.baseHomeScore,candidate.baseAwayScore,
    counters.cornersHome,counters.cornersAway,counters.cardsHome,counters.cardsAway,
    JSON.stringify(counters.statistics),candidate.recordedAt
   ]);
  if(!result.rowCount){refused++;continue;}
  const verified=(await database.query(
   'select home_team,away_team,home_score,away_score,source,settled_at from app_match_result where match_id=$1',
   [Number(row.match_id)]
  )).rows[0]??null;
  if(!verified||String(verified.source).toUpperCase()!=='ZIZOBET'||
     Number(verified.home_score)!==candidate.baseHomeScore||
     Number(verified.away_score)!==candidate.baseAwayScore||verified.settled_at!=null){
   refused++;continue;
  }
  const penalty=await database.query(`insert into app_match_penalty_result
    (match_id,home_team,away_team,home_score,away_score,source,actor_id,reason,recorded_at,base_home_score,base_away_score)
   values($1,$2,$3,$4,$5,'ZIZOBET',null,$6,$7,$8,$9)
   on conflict(match_id) do update set
    home_team=excluded.home_team,away_team=excluded.away_team,
    home_score=excluded.home_score,away_score=excluded.away_score,
    source='ZIZOBET',actor_id=null,reason=excluded.reason,
    base_home_score=excluded.base_home_score,base_away_score=excluded.base_away_score,
    recorded_at=case
     when (app_match_penalty_result.home_team,app_match_penalty_result.away_team,
       app_match_penalty_result.home_score,app_match_penalty_result.away_score,
       app_match_penalty_result.base_home_score,app_match_penalty_result.base_away_score)
       is distinct from
       (excluded.home_team,excluded.away_team,excluded.home_score,excluded.away_score,
        excluded.base_home_score,excluded.base_away_score)
     then excluded.recorded_at else app_match_penalty_result.recorded_at end
   where app_match_penalty_result.source<>'ADMIN'
   returning match_id`,[
    Number(row.match_id),candidate.homeTeam,candidate.awayTeam,
    candidate.homeScore,candidate.awayScore,
    `Verified from Zizobet Dashboard (${candidate.recovery}); regular score ${candidate.baseHomeScore}-${candidate.baseAwayScore}`,
    candidate.recordedAt,candidate.baseHomeScore,candidate.baseAwayScore
   ]);
  stored+=penalty.rowCount??0;
  if(!currentResult||String(currentResult.source).toUpperCase()!=='ZIZOBET')regularResultsCreated++;
 }
 return {examined,stored,refused,regularResultsCreated,legacyRecovered};
}

export async function listZizobetDashboardObservations(matchId,{database=pool,limit=200}={}){
 const id=Number(matchId);
 if(!Number.isSafeInteger(id)||id<1)return [];
 const cap=Math.max(1,Math.min(500,Math.trunc(Number(limit)||200)));
 const {rows}=await database.query(`select o.id,o.observation_type,o.kind,o.team,o.card_color,o.observed_at,
  o.observed_clock_minute,o.observed_clock_second,o.before_count,o.after_count,o.counter_ordinal,
  o.phase,o.display_minute,o.minute_source,o.event_minute,o.event_seconds,o.retracted_at,o.retraction_reason,
  o.provider_event_id,o.player_name,o.status,o.confirmation_source,o.primary_source,
  o.canonical_event_id,o.final_confirmation,o.final_confirmed_at,
  f.supplemental_own_goal,f.supplemental_penalty,f.supplemental_method_provider,
  f.supplemental_method_verified,f.supplemental_method_conflict
 from app_zizobet_dashboard_observation o
 left join app_match_event_fact f on f.match_id=o.match_id
  and f.provider='zizobet-dashboard' and f.dashboard_observation_id=o.id
  and f.kind=o.kind and f.active=true
 where o.match_id=$1
 order by o.observed_at,o.id limit $2`,[id,cap]);
 return rows.map(row=>({
  id:Number(row.id),observationType:String(row.observation_type??'event'),
  kind:String(row.kind),team:String(row.team),cardColor:row.card_color??null,
  observedAt:row.observed_at,
  observedClockMinute:row.observed_clock_minute==null?null:Number(row.observed_clock_minute),
  observedClockSecond:row.observed_clock_second==null?null:Number(row.observed_clock_second),
  beforeCount:row.before_count==null?null:Number(row.before_count),
  afterCount:row.after_count==null?null:Number(row.after_count),
  counterOrdinal:Number(row.counter_ordinal),phase:row.phase??null,
  displayMinute:row.display_minute==null?null:Number(row.display_minute),
  minuteSource:row.minute_source??null,
  eventMinute:row.event_minute==null?null:Number(row.event_minute),
  eventSeconds:row.event_seconds==null?null:Number(row.event_seconds),
  providerEventId:row.provider_event_id??null,playerName:row.player_name??null,
  retractedAt:row.retracted_at??null,retractionReason:row.retraction_reason??null,
  status:String(row.status),confirmationSource:row.confirmation_source??null,
  primarySource:row.primary_source??null,canonicalEventId:row.canonical_event_id??null,
  finalConfirmation:row.final_confirmation??null,finalConfirmedAt:row.final_confirmed_at??null,
  supplementalOwnGoal:typeof row.supplemental_own_goal==='boolean'?row.supplemental_own_goal:null,
  supplementalPenalty:typeof row.supplemental_penalty==='boolean'?row.supplemental_penalty:null,
  supplementalMethodProvider:row.supplemental_method_provider??null,
  supplementalMethodVerified:row.supplemental_method_verified===true,
  supplementalMethodConflict:row.supplemental_method_conflict===true
 }));
}
