import {createHash} from 'node:crypto';
import {pool} from '../db.mjs';
const HISTORICAL_TIMED_EVENT_PROVIDERS=new Set(['apifootball','sportapi','goalapi','bsd','worldcup26','livescore','cloudbet','winbeast-feedconstruct']);

const validCount=n=>n!=null&&n!==''&&Number.isSafeInteger(Number(n))&&Number(n)>=0&&Number(n)<=999;
const eventKinds=new Set(['corner','card']);

/**
 * Only a provider's finished, complete minute chronology that reconciles
 * EXACTLY to its own explicit final counters is eligible for a ticket verdict.
 * A bare 8-5 scoreboard is not a list of corners; it never enters this writer.
 */
export function validateHistoricalTimedEvents(payload){
 const source=String(payload?.source??'').toLowerCase();
 const kind=payload?.kind;
 if(!HISTORICAL_TIMED_EVENT_PROVIDERS.has(source)||!eventKinds.has(kind)||
   payload?.final!==true||payload?.complete!==true||payload?.timelineAvailable!==true||
   !Array.isArray(payload?.events)||payload.events.length>999)return null;
 if(source==='winbeast-feedconstruct'&&
    (payload.identityVerified!==true||payload.scoreVerified!==true||
     payload.dualSourceVerified!==true||payload.matchStatus!=='FINISHED'))return null;
 if(!validCount(payload.homeCount)||!validCount(payload.awayCount))return null;
 const home=Number(payload.homeCount),away=Number(payload.awayCount);
 if(payload.events.length!==home+away)return null;
 const facts=[],unique=new Set();
 const extraTimePhases=new Set([
  'et','et1','et2','aet','overtime','extratime',
  'extratimefirsthalf','extratimesecondhalf','extratime1','extratime2'
 ]);
 const regularPhases=new Set([
  'regular','regulartime','ft','fulltime','normal','normaltime',
  'regulation','regulationtime','90','stoppage','stoppagetime','injurytime'
 ]);
 for(const event of payload.events){
  if(event?.type!==kind||!['home','away'].includes(event.team)||
      event.disabled===true||event.cancelled===true||event.canceled===true||
      event.id==null||!String(event.id).trim())return null;
  const time=Number(event.minute);
  const injury=Number(event.injury??0);
  const rawPhase=String(event.phase??'').toLowerCase().trim();
  const phaseKey=rawPhase.replace(/[^a-z0-9]/g,'');
  const isExtra=extraTimePhases.has(phaseKey);
  const isRegular=regularPhases.has(phaseKey);
  const isFirstHalf=/^(?:1$|h1|1h|1st|first|half1)/.test(phaseKey);
  const isSecondHalf=/^(?:2$|h2|2h|2nd|second|half2)/.test(phaseKey);
  // Regular-time stoppage uses 45+N / 90+N. Extra time is accepted only
  // with an explicit extra-time phase, so an unexplained 105/120/130 minute
  // can never be guessed into regulation or extra time.
  if(!Number.isSafeInteger(time)||time<0||time>130||
      !Number.isSafeInteger(injury)||injury<0||injury>30||
      (injury>0&&![45,90,105,120].includes(time))||
      (time>90&&!isExtra&&!isSecondHalf&&!isRegular)||
      (time>105&&!isExtra)||
      (isExtra&&time<=90)||
      (isSecondHalf&&time<46)||
      (isSecondHalf&&time>105)||
      (isFirstHalf&&time>45)||
      (injury>0&&[105,120].includes(time)&&!isExtra)||
      (injury>0&&[45,90].includes(time)&&isExtra)||
      /shootout|penalt/.test(rawPhase)||event.shootout===true)return null;
  if(injury>0&&rawPhase&&(
      time===45&&isSecondHalf||
      time===90&&isFirstHalf||
      [105,120].includes(time)&&!isExtra))return null;
  const absoluteMinute=time+injury;
  if(absoluteMinute>130)return null;
  const phase=injury>0
   ?time===45?'H1':time===90?'H2':'AET'
   :isExtra?'AET':event.phase==null?null:String(event.phase);
  const key=String(event.id);
  if(unique.has(key))return null;
  unique.add(key);
  const seconds=event.seconds==null?null:Number(event.seconds);
  if(seconds!==null&&(!Number.isFinite(seconds)||
      seconds<absoluteMinute*60||seconds>=(absoluteMinute+1)*60))return null;
  // Added-time display minutes contain no sub-minute ordering evidence.
  // Keeping seconds null makes same-minute races conservative and auditable.
  const color=kind==='card'?String(event.cardColor??'').toLowerCase():null;
  if(kind==='card'&&!['yellow','red'].includes(color))return null;
  // Distinct yellow-red second card and dismissal rules need separate
  // official coverage; do not assume a red count includes/excludes it.
  if(kind==='card'&&/second.?yellow|yellow.?red|two.?yellow/i.test(String(event.detail??'')))
   return null;
  const playerId=event.playerId==null||String(event.playerId).trim()===''?
   null:String(event.playerId).trim().slice(0,150);
  const playerName=typeof event.playerName==='string'&&event.playerName.trim()?
   event.playerName.trim().slice(0,200):null;
  facts.push({id:key,kind,team:event.team,minute:absoluteMinute,seconds,
   cardColor:color,phase,
   playerId,playerName});
 }
 if(facts.filter(e=>e.team==='home').length!==home||
    facts.filter(e=>e.team==='away').length!==away)return null;
 const requestedThrough=Number(payload.throughMinute);
 const throughMinute=Number.isSafeInteger(requestedThrough)&&requestedThrough>=91&&requestedThrough<=130
  ?Math.max(requestedThrough,...facts.map(event=>event.minute))
  :Math.max(91,...facts.map(event=>event.minute));
 const signature=createHash('sha256').update(JSON.stringify({source,kind,home,away,throughMinute,facts})).digest('hex');
 return {source,kind,home,away,facts,throughMinute,signature};
}

export async function persistHistoricalTimedEvents(matchId,payload,{database=pool}={}){
 const id=Number(matchId),data=validateHistoricalTimedEvents(payload);
 if(!Number.isSafeInteger(id)||id<=0||!data)
   return {stored:false,reason:'NO_VERIFIED_TIMED_EVENTS'};
 if(data.source!=='winbeast-feedconstruct')
   return {stored:false,reason:'SPORTING_SOURCE_REQUIRED'};
 const client=await database.connect();
 try{
  await client.query('begin');
  const final=(await client.query(`select home_score,away_score,corners_home,corners_away,cards_home,cards_away,source
     from app_match_result where match_id=$1 for update`,[id])).rows[0];
  if(!final||final.home_score==null||final.away_score==null||
     !['WINBEAST_FEEDCONSTRUCT','ADMIN'].includes(String(final.source??'').toUpperCase())){
   await client.query('rollback');return {stored:false,reason:'FT_NOT_RECORDED_OR_NOT_PRIMARY'};
  }
  // Timed incidents must belong to the explicitly mapped Kokosa fixture.
  // The Winbeast result and FeedConstruct event set must match the durable FT score.
  if(payload.homeScore!=null&&Number(payload.homeScore)!==Number(final.home_score)||
     payload.awayScore!=null&&Number(payload.awayScore)!==Number(final.away_score)){
   await client.query('rollback');return {stored:false,reason:'SCORE_CONFLICT'};
  }
  const field=data.kind==='corner'?'corners':'cards';
  const primaryHome=final[field+'_home'],primaryAway=final[field+'_away'];
  // The persisted Winbeast + FeedConstruct FT counters are the final authority.
  // A missing or conflicting side cannot be backfilled from another provider.
  if(primaryHome!=null&&Number(primaryHome)!==data.home||
     primaryAway!=null&&Number(primaryAway)!==data.away){
   await client.query('rollback');return {stored:false,reason:'TOTAL_CONFLICT'};
  }
  const previous=(await client.query(
   'select sample_signature from app_match_event_coverage where match_id=$1 and provider=$2 and kind=$3 for update',
   [id,data.source,data.kind])).rows[0];
  if(previous?.sample_signature===data.signature){
   await client.query('rollback');
   return {stored:false,reason:'ALREADY_VERIFIED'};
  }
  const now=new Date();
  // A valid later provider snapshot may correct an earlier incident minute,
  // actor, colour or event identity while preserving the same final totals.
  // Retire the old active set first, then atomically activate the replacement.
  // The enclosing match-result row lock serializes writers for this fixture.
  if(previous)await client.query(`update app_match_event_fact
    set active=false,observed_at=$4::timestamptz
    where match_id=$1 and provider=$2 and kind=$3 and active=true`,
    [id,data.source,data.kind,now]);
  for(const f of data.facts)await client.query(`insert into app_match_event_fact
     (match_id,provider,provider_event_id,kind,team,minute,seconds,card_color,phase,
      player_id,player_name,active,observed_at)
     values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,true,$12::timestamptz)
     on conflict(match_id,provider,provider_event_id,kind) do update set
      team=excluded.team,minute=excluded.minute,seconds=excluded.seconds,
      card_color=excluded.card_color,phase=excluded.phase,
      player_id=excluded.player_id,player_name=excluded.player_name,
      active=true,observed_at=excluded.observed_at`,
     [id,data.source,f.id,data.kind,f.team,f.minute,f.seconds,f.cardColor,f.phase,
      f.playerId,f.playerName,now]);
  const saved=await client.query(`insert into app_match_event_coverage
     (match_id,provider,kind,through_minute,count_home,count_away,
      complete,observed_at,confirmed_at,card_colors_verified,sample_signature,sample_first_seen_at)
     values($1,$2,$3,$4,$5,$6,true,$7,$7,$8,$9,$7)
     on conflict(match_id,provider,kind) do update set
      through_minute=excluded.through_minute,count_home=excluded.count_home,
      count_away=excluded.count_away,complete=true,observed_at=excluded.observed_at,
      confirmed_at=excluded.confirmed_at,card_colors_verified=excluded.card_colors_verified,
      sample_signature=excluded.sample_signature,sample_first_seen_at=excluded.sample_first_seen_at
     where app_match_event_coverage.sample_signature is distinct from excluded.sample_signature
     returning sample_signature`,
     [id,data.source,data.kind,data.throughMinute,data.home,data.away,now,data.kind==='card',data.signature]);
  if(saved.rowCount!==1){
   await client.query('rollback');return {stored:false,reason:'CONCURRENT_UPDATE'};
  }
  // Clear only gaps consisting ENTIRELY of this verified event type.
  // A mixed goal+corner gap must not erase an unresolved card/corner type.
  await client.query(`update app_live_event_recovery
      set status='RESOLVED_HISTORICAL_RECONCILED',resolved_at=now()
      where match_id=$1 and status='AWAITING_BACKUP_API'
      and event_types <@ ARRAY[$2]::text[]`,[id,data.kind]);
  await client.query('commit');
  return {stored:true,updated:!!previous,...(previous?{reason:'TIMELINE_UPDATED'}:{}),source:data.source,kind:data.kind,events:data.facts.length};
 }catch(error){
  await client.query('rollback').catch(()=>{});
  throw error;
 }finally{client.release();}
}
