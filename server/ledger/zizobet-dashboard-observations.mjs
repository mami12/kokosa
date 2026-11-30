import {createHash} from 'node:crypto';
import {pool} from '../db.mjs';

export const ZIZOBET_DASHBOARD_OBSERVATION_SQL=String.raw`
create table if not exists app_zizobet_dashboard_observation (
 id bigserial primary key,
 match_id bigint not null,
 observation_key text not null unique,
 kind text not null check(kind in ('goal','corner','card')),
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
  ('provisional','timeline-confirmed','confirmed-by-final-result','reversed','conflict','manual-review')),
 confirmation_source text,
 correction jsonb,
 payload jsonb not null default '{}',
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
create index if not exists app_zizobet_dashboard_observation_match_idx
 on app_zizobet_dashboard_observation(match_id,observed_at,id);
create index if not exists app_zizobet_dashboard_observation_pending_idx
 on app_zizobet_dashboard_observation(match_id,kind,status,counter_ordinal);
`;

const hash=value=>createHash('sha256').update(String(value)).digest('hex');
const validPair=value=>value&&['home','away'].every(side=>
 Number.isSafeInteger(Number(value[side]))&&Number(value[side])>=0);
const asInt=value=>value==null||value===''||!Number.isSafeInteger(Number(value))||Number(value)<0?null:Number(value);
const kindForChange=change=>{
 const kind=String(change?.kind??'').toLowerCase();
 if(['goal','corner','card'].includes(kind))return kind;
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
 const minute=asInt(payload.observedClock?.minute);
 const second=asInt(payload.observedClock?.second);
 return {
  source:'zizobet-dashboard',
  clock:minute==null?null:minute+(second==null?0:second/60),
  observedClock:{minute,second},
  phase:payload.phase==='first'||payload.phase==='second'?payload.phase:null,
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
  cardColorsVerified:Boolean(yellow||red),
  events:[],coverage:{},ended:payload.finished===true,
  eventListAvailable:false,rawTimelineTruncated:false,
  dashboardObservation:true
 };
}

/** Store Dashboard deltas as an audit trail, never as fabricated provider incidents. */
export async function archiveZizobetDashboardObservation(payload,{database=pool}={}){
 const matchId=Number(payload?.matchId);
 if(!Number.isSafeInteger(matchId)||matchId<1||payload?.source!=='zizobet-dashboard')
  return {stored:0,frames:0,reason:'INVALID_OBSERVATION'};
 const observed=new Date(payload.observedAt??Date.now());
 if(!Number.isFinite(observed.getTime()))return {stored:0,frames:0,reason:'INVALID_OBSERVED_AT'};
 const clockMinute=asInt(payload.observedClock?.minute);
 const clockSecond=asInt(payload.observedClock?.second);
 if(clockMinute!=null&&(clockMinute<0||clockMinute>180)||
    clockMinute==null&&clockSecond!=null||
    clockSecond!=null&&(clockSecond<0||clockSecond>59))
  return {stored:0,frames:0,reason:'INVALID_OBSERVED_CLOCK'};
 const changes=Array.isArray(payload.changes)?payload.changes:[];
 const client=await database.connect();
 let stored=0,frames=0;
 try{
  await client.query('begin');
  for(const change of changes){
   const kind=kindForChange(change),team=change?.team==='home'||change?.team==='away'?change.team:null;
   const color=kind==='card'?cardColorForChange(change):null;
   const before=asInt(change?.beforeCount),after=asInt(change?.afterCount);
   if(!kind||!team||before==null||after==null||before===after||
      kind==='card'&&!color)continue;
   if(after>before){
    for(let ordinal=before+1;ordinal<=after;ordinal++){
     const observationKey=hash([matchId,kind,team,color??'',before,ordinal,observed.toISOString()].join('|'));
     const values=[matchId,observationKey,kind,team,color,observed,clockMinute,clockSecond,
      ordinal-1,ordinal,ordinal,JSON.stringify({source:'zizobet-dashboard',delta:1,
       observedClock:{minute:clockMinute,second:clockSecond},dashboardStatus:payload.finished===true?'FT':'LIVE'})];
     const result=await client.query(`insert into app_zizobet_dashboard_observation
      (match_id,observation_key,kind,team,card_color,observed_at,observed_clock_minute,
       observed_clock_second,before_count,after_count,counter_ordinal,payload)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb)
      on conflict(observation_key) do nothing returning id`,values);
     stored+=result.rowCount??0;
    }
   }else{
    // A decreasing Dashboard counter is a correction (for example a VAR goal
    // reversal). Keep the old observation and explicitly revoke its provisional
    // authority; a Timeline-confirmed event becomes a conflict for manual review.
    const result=await client.query(`update app_zizobet_dashboard_observation
      set status=case when status='provisional' then 'reversed' else 'conflict' end,
       confirmation_source='ZIZOBET_DASHBOARD_CORRECTION',
       correction=coalesce(correction,'[]'::jsonb)||jsonb_build_array($5::jsonb),
       updated_at=$6::timestamptz
      where match_id=$1 and kind=$2 and team=$3
       and coalesce(card_color,'')=coalesce($4,'')
       and counter_ordinal>$7 and status in ('provisional','timeline-confirmed','confirmed-by-final-result')
      returning id`,[matchId,kind,team,color,JSON.stringify({
        beforeCount:before,afterCount:after,observedAt:observed.toISOString(),
        observedClock:{minute:clockMinute,second:clockSecond}
       }),observed,after]);
    stored+=result.rowCount??0;
   }
  }

  // A watched bet needs independently timestamped Dashboard polls even when
  // counters are unchanged. That lets the settlement gate verify the same
  // candidate over five minutes without manufacturing extra events.
  const watching=(await client.query(`select 1 from app_ticket_line l
   join app_ticket t on t.id=l.ticket_id
   where l.match_id=$1 and l.status='PENDING' and t.status='PENDING' limit 1`,[matchId])).rowCount>0;
  if(watching){
   const corrections=await client.query(`select count(*)::int as revision
    from app_zizobet_dashboard_observation
    where match_id=$1 and status in ('reversed','conflict')`,[matchId]);
   const correctionRevision=Number(corrections.rows?.[0]?.revision??0);
   const frame=dashboardFrame({...payload,observedClock:{minute:clockMinute,second:clockSecond},
    correctionRevision});
   // Hash only material evidence. Clock ticks are sampled at the settlement
   // recheck cadence (50s), while a counter, phase or VAR change is archived
   // immediately. This avoids one database row for every 1-second clock tick.
   const fingerprintFrame={...frame};
   delete fingerprintFrame.clock;
   delete fingerprintFrame.observedClock;
   const fingerprint=hash(JSON.stringify(fingerprintFrame));
   const saved=await client.query(`insert into app_live_event_frame(match_id,fingerprint,payload,observed_at)
    select $1,$2,$3::jsonb,$4::timestamptz
    where $2 is distinct from (
      select fingerprint from app_live_event_frame
      where match_id=$1 order by observed_at desc,id desc limit 1
    ) or not exists(select 1 from app_live_event_frame where match_id=$1)
      or coalesce((select observed_at from app_live_event_frame
       where match_id=$1 order by observed_at desc,id desc limit 1),
       '-infinity'::timestamptz)<=$4::timestamptz-interval '45 seconds'`,[matchId,fingerprint,JSON.stringify(frame),observed]);
   frames=saved.rowCount??0;
   await client.query(`insert into app_live_event_cursor(match_id,last_seen_at) values($1,$2)
    on conflict(match_id) do update set last_seen_at=excluded.last_seen_at
    where app_live_event_cursor.last_seen_at<excluded.last_seen_at`,[matchId,observed]);
  }
  await client.query('commit');
  return {stored,frames};
 }catch(error){await client.query('rollback').catch(()=>{});throw error;}
 finally{client.release();}
}

/** Correlate provisional Dashboard increments with the real provider Timeline. */
export async function confirmZizobetDashboardObservationsFromTimeline(matchId,events,{database=pool,now=()=>new Date()}={}){
 const id=Number(matchId);
 if(!Number.isSafeInteger(id)||id<1||!Array.isArray(events)||!events.length)return {confirmed:0,conflicts:0};
 const sorted=[...events].filter(event=>event&&['home','away'].includes(event.team))
  .sort((a,b)=>Number(a.minute??0)-Number(b.minute??0)||
   Number(a.seconds??0)-Number(b.seconds??0)||Number(a.sequence??0)-Number(b.sequence??0));
 const ordinals=new Map();
 const mapped=[];
 for(const event of sorted){
  const type=String(event.type??'').toLowerCase();
  const kind=type==='goal'?'goal':type==='corner'?'corner':
   ['yellow_card','red_card','card'].includes(type)?'card':null;
  if(!kind)continue;
  const color=kind==='card'?(type==='yellow_card'?'yellow':type==='red_card'?'red':
   ['yellow','red'].includes(String(event.cardColor??'').toLowerCase())?String(event.cardColor).toLowerCase():null):null;
  if(kind==='card'&&!color)continue;
  const key=[kind,event.team,color??''].join('|');
  const ordinal=Number.isSafeInteger(Number(event.counterOrdinal))&&Number(event.counterOrdinal)>0
   ?Number(event.counterOrdinal):(ordinals.get(key)??0)+1;
  ordinals.set(key,Math.max(ordinals.get(key)??0,ordinal));
  const candidateId=event.providerEventId??event.id??null;
  const eventId=candidateId==null||String(candidateId).trim()===''||
    String(candidateId).startsWith('anonymous:')?null:String(candidateId);
  const minute=Number(event.minute);
  if(!Number.isSafeInteger(minute)||minute<0||minute>130)continue;
  mapped.push({kind,team:event.team,color,ordinal,eventId,minute,
   seconds:event.seconds==null?null:Number(event.seconds),
   player:typeof event.player==='string'?event.player:typeof event.playerName==='string'?event.playerName:null});
 }
 if(!mapped.length)return {confirmed:0,conflicts:0};
 const client=await database.connect();
 let confirmed=0,conflicts=0;
 try{
  await client.query('begin');
  for(const event of mapped){
   const result=await client.query(`update app_zizobet_dashboard_observation
    set status=case when status in ('reversed','conflict') then 'conflict' else 'timeline-confirmed' end,
     confirmation_source='ZIZOBET_TIMELINE',
     event_minute=$6,event_seconds=$7,provider_event_id=$8,player_name=$9,
     updated_at=$10
    where match_id=$1 and kind=$2 and team=$3
     and coalesce(card_color,'')=coalesce($4,'') and counter_ordinal=$5
     and status in ('provisional','confirmed-by-final-result','reversed','conflict')
    returning status`,[id,event.kind,event.team,event.color,event.ordinal,event.minute,
     event.seconds,event.eventId,event.player,now()]);
   for(const row of result.rows){
    if(row.status==='timeline-confirmed')confirmed++;
    else conflicts++;
   }
  }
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
  const {rows}=await client.query(`select o.match_id,o.id,o.kind,o.team,o.card_color,o.counter_ordinal,
    r.home_score,r.away_score,r.corners_home,r.corners_away,r.cards_home,r.cards_away,
    r.statistics,r.source
   from app_zizobet_dashboard_observation o
   join app_match_result r on r.match_id=o.match_id and r.source='ZIZOBET'
   where o.status='provisional'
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
    const field=row.card_color==='yellow'?'yellow':'red';
    finalCount=asInt(stats?.[field]?.[side]);
   }
   if(finalCount==null)continue;
   if(Number(row.counter_ordinal)<=finalCount){
    const result=await client.query(`update app_zizobet_dashboard_observation
      set status='confirmed-by-final-result',
       confirmation_source='RESULT_FT+ZIZOBET_FINAL_STATS',updated_at=now()
      where id=$1 and status='provisional'`,[row.id]);
    confirmed+=result.rowCount??0;
   }else{
    const result=await client.query(`update app_zizobet_dashboard_observation
      set status='conflict',confirmation_source='RESULT_FT_DASHBOARD_MISMATCH',
       updated_at=now() where id=$1 and status='provisional'`,[row.id]);
    conflicts+=result.rowCount??0;
   }
  }
  await client.query('commit');
  return {examined,confirmed,conflicts};
 }catch(error){await client.query('rollback').catch(()=>{});throw error;}
 finally{client.release();}
}

export async function listZizobetDashboardObservations(matchId,{database=pool,limit=200}={}){
 const id=Number(matchId);
 if(!Number.isSafeInteger(id)||id<1)return [];
 const cap=Math.max(1,Math.min(500,Math.trunc(Number(limit)||200)));
 const {rows}=await database.query(`select id,kind,team,card_color,observed_at,
   observed_clock_minute,observed_clock_second,counter_ordinal,event_minute,event_seconds,
   provider_event_id,player_name,status,confirmation_source
  from app_zizobet_dashboard_observation
  where match_id=$1
  order by observed_at,id limit $2`,[id,cap]);
 return rows;
}
