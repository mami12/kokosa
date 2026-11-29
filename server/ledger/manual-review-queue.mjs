import {query} from '../db.mjs';
import {getMatchById} from '../matches.mjs';
import {teamStatisticsFromRow} from '../match-statistics.mjs';
import {eventMarketRequirement} from './event-market-policy.mjs';
import {settlementStatisticFields} from './settlement-review.mjs';
import {isProvenTwoWayTotalPush} from './settler.mjs';

const NOTICE_LIFETIME_MS=48*60*60*1000;
const text=value=>String(value??'').trim();
const nowDate=value=>{const n=new Date(value).getTime();return Number.isFinite(n)?n:0;};
const validWhole=value=>value!=null&&value!==''&&Number.isSafeInteger(Number(value))&&Number(value)>=0
 ?Number(value):null;
const pairFrom=(home,away)=>{
 const h=validWhole(home),a=validWhole(away);
 return h===null||a===null?null:{home:h,away:a};
};
const addPairs=(yellow,red)=>{
 if(!yellow||!red)return null;
 return {home:yellow.home+red.home,away:yellow.away+red.away};
};
async function loadCurrentMatchRows(ids,getMatch){
 const result=new Map();
 // Bound DB-mode reads; in-memory mode remains cheap, but an admin page can
 // contain hundreds of distinct fixtures and must not fan out 2,000 queries.
 for(let offset=0;offset<ids.length;offset+=16){
  const batch=await Promise.all(ids.slice(offset,offset+16).map(async id=>{
   try{return [String(id),await getMatch(id)];}
   catch(error){
    console.warn('[manual review] current match state unavailable:',id,error?.message??error);
    return [String(id),null];
   }
  }));
  for(const [id,row] of batch)result.set(id,row);
 }
 return result;
}
const observedMatchAt=match=>Math.max(
 ...[match?.score_at,match?.clock_at,match?.feed_status_at,match?.updated_at]
  .map(value=>nowDate(value))
);
function currentMatchEvidence(match,archive){
 let details=archive?.details??{};
 if(typeof details==='string'){try{details=JSON.parse(details);}catch{details={};}}
 const archiveAt=nowDate(archive?.observed_at);
 const matchAt=observedMatchAt(match);
 const liveScore=pairFrom(match?.home_score,match?.away_score);
 const liveMinute=match?.match_time_ms!=null&&Number.isFinite(Number(match.match_time_ms))&&Number(match.match_time_ms)>=0
  ?Number(match.match_time_ms)/60000
  :match?.live_minute!=null&&Number.isFinite(Number(match.live_minute))?Number(match.live_minute):null;
 const memoryHasCurrent=!!match&&(liveScore!==null||liveMinute!==null||
  String(match.service??'').toUpperCase()==='LIVE');
 const useMemory=memoryHasCurrent&&(!archiveAt||!matchAt||matchAt>=archiveAt);
 const teams=useMemory?teamStatisticsFromRow(match):{home:null,away:null};
 const archiveScore=pairFrom(details.goals?.home,details.goals?.away);
 const score=useMemory?(liveScore??archiveScore):archiveScore??liveScore;
 const minute=useMemory?(liveMinute??(Number.isFinite(Number(details.clockMinute))?Number(details.clockMinute):null))
  :(Number.isFinite(Number(details.clockMinute))?Number(details.clockMinute):liveMinute);
 const phase=useMemory
  ?(String(match.feed_status??'').trim()&&!/^(?:not started|prematch)$/i.test(String(match.feed_status).trim())
    ?String(match.feed_status).trim():null)
  :(details.phase!=null?String(details.phase):null);
 const service=String(useMemory?match.service??'': '').toUpperCase();
 const feedPhase=String(useMemory?match.feed_status??'':details.phase??'').trim();
 const finished=useMemory
  ?String(match.status??'').toLowerCase()==='ended'||/^(?:ft|full.?time|finished|ended)$/i.test(feedPhase)
  :Number(details.phase)===40;
 const live=useMemory
  ?service==='LIVE'||/^(?:live|1h|2h|first half|second half)$/i.test(feedPhase)
  :!finished&&minute!==null;
 const status=finished?'FINISHED':live?'LIVE':service==='PREMATCH'?'PREMATCH':'UNKNOWN';
 const home=useMemory?teams.home:null,away=useMemory?teams.away:null;
 const corners=useMemory?pairFrom(home?.corners,away?.corners):pairFrom(details.corners?.home,details.corners?.away);
 const yellow=useMemory?pairFrom(home?.yellow,away?.yellow):pairFrom(details.yellowCards?.home,details.yellowCards?.away);
 const red=useMemory?pairFrom(home?.red,away?.red):pairFrom(details.redCards?.home,details.redCards?.away);
 const fouls=useMemory?pairFrom(home?.fouls,away?.fouls):pairFrom(details.fouls?.home,details.fouls?.away);
 const shots=useMemory?pairFrom(home?.shots,away?.shots):pairFrom(details.shots?.home,details.shots?.away);
 const observedAt=useMemory?(match.score_at??match.clock_at??match.feed_status_at??match.updated_at??null)
  :(archive?.observed_at??null);
 if(!score&&minute===null&&!corners&&!yellow&&!red&&!fouls&&!shots&&status==='UNKNOWN')return null;
 return {
  status,scoreHome:score?.home??null,scoreAway:score?.away??null,
  minute,phase:phase??(status==='LIVE'?'LIVE':feedPhase||null),
  counters:{corners,cards:addPairs(yellow,red),yellowCards:yellow,redCards:red,fouls,shots},
  source:useMemory?'ZIZOBET_LIVE_FEED':'ZIZOBET_HISTORY_ARCHIVE',
  observedAt:observedAt?new Date(observedAt).toISOString():null
 };
}

/**
 * FotMob is a second view of the same incident stream, not an instruction to
 * double every Zizobet event in the admin timeline. Match provider copies by
 * event kind, side and absolute minute. Use multiset buckets so two real
 * corners/cards in the same minute are retained as two separate incidents.
 */
export function dedupeFotMobTimelineAgainstPrimary(events=[]){
 if(!Array.isArray(events)||!events.length)return [];
 const keyOf=event=>{
  if(!['goal','corner','card'].includes(String(event?.kind??''))||
     !['home','away'].includes(String(event?.team??'')))return null;
  const minute=Number(event.minute)+Number(event.addedMinute??0);
  return Number.isSafeInteger(minute)&&minute>=0&&minute<=130
   ?String(event.kind)+'|'+String(event.team)+'|'+minute:null;
 };
 const normalizeName=value=>{
  const raw=String(value??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
  // Providers often reverse "Surname, Given" versus "Given Surname".
  return raw.split(/[\s,]+/).map(part=>part.replace(/[^a-z0-9]/g,''))
   .filter(Boolean).sort().join('');
 };
 const eventMinute=event=>Number(event.minute)+Number(event.addedMinute??0);
 const compatible=(primary,backup,adjacentMinute=false)=>{
  if(primary.kind==='card'&&primary.cardColor&&backup.cardColor&&
     String(primary.cardColor).toLowerCase()!==String(backup.cardColor).toLowerCase())return false;
  const left=normalizeName(primary.playerName),right=normalizeName(backup.playerName);
  if(left&&right&&left!==right)return false;
  if(adjacentMinute&&(!left||!right||left!==right))return false;
  const a=primary.seconds==null?NaN:Number(primary.seconds);
  const b=backup.seconds==null?NaN:Number(backup.seconds);
  if(Number.isFinite(a)&&Number.isFinite(b))
   return Math.abs(a-b)<=(adjacentMinute?90:60);
  return !adjacentMinute||Boolean(left&&right&&left===right);
 };
 const buckets=new Map();
 for(const event of events){
  if(String(event?.provider??'').toLowerCase()==='fotmob')continue;
  const key=keyOf(event);if(!key)continue;
  if(!buckets.has(key))buckets.set(key,[]);
  buckets.get(key).push({event,used:false});
 }
 const kept=[];
 for(const event of events){
  if(String(event?.provider??'').toLowerCase()!=='fotmob'){
   kept.push(event);continue;
  }
  const key=keyOf(event);
  if(!key){kept.push(event);continue;}
  const minute=eventMinute(event);
  const bucketsToCheck=[0,-1,1].map(offset=>{
   const value=minute+offset;
   return Number.isSafeInteger(value)?buckets.get(keyOf({...event,minute:value,addedMinute:0})):null;
  }).filter(Boolean);
  let match=null,matchScore=Infinity;
  for(const bucket of bucketsToCheck){
   for(const candidate of bucket){
    const candidateMinute=eventMinute(candidate.event);
    const adjacentMinute=candidateMinute!==minute;
    if(candidate.used||!compatible(candidate.event,event,adjacentMinute))continue;
    const a=candidate.event.seconds==null?NaN:Number(candidate.event.seconds),b=event.seconds==null?NaN:Number(event.seconds);
    const secondDistance=Number.isFinite(a)&&Number.isFinite(b)?Math.abs(a-b):0;
    const score=(adjacentMinute?1000:0)+secondDistance;
    if(score<matchScore){match=candidate;matchScore=score;}
   }
  }
  if(!match){kept.push(event);continue;}
  if(!match){kept.push(event);continue;}
  match.used=true;
  const overlap=Array.isArray(match.event.alsoReportedBy)?match.event.alsoReportedBy:[];
  match.event.alsoReportedBy=[...new Set([...overlap,'fotmob'])];
  if(event.id!=null){
   const ids=Array.isArray(match.event.fotmobEventIds)?match.event.fotmobEventIds:[];
   match.event.fotmobEventIds=[...new Set([...ids,String(event.id)])];
  }
  const overlapMinutes=eventMinute(match.event);
  if(overlapMinutes!==minute)match.event.providerMinuteDifference={fotmob:minute,zizobet:overlapMinutes};
 }
 return kept.sort((a,b)=>Number(a.minute)-Number(b.minute)||
  (a.seconds==null?Infinity:Number(a.seconds))-(b.seconds==null?Infinity:Number(b.seconds))||
  String(a.id??'').localeCompare(String(b.id??'')));
}
/** Why this specific selection should be reviewed, never an automatic decision. */
export function reviewReason(row,now=Date.now()){
 if(row.result_id==null&&row.start_at!=null&&nowDate(row.start_at)>now)return null;
 const market=text(row.market_name);
 // Scoring Type is a goal-method contract. The current Zizobet timeline
 // adapter preserves own-goal hints, but not verified penalty/header/foot data.
 // Keep this explicit reason even when an earlier attempt marked the line VOID.
 if(/\bscoring type\b/i.test(market)&&['PENDING','VOID'].includes(row.line_status))
  return 'MISSING_GOAL_METHOD_EVIDENCE';
 if(row.line_status==='VOID'){
  // A confirmed two-way integer Over/Under push is already a valid settlement,
  // not an API anomaly for the administrator to resolve manually.
  if(isProvenTwoWayTotalPush(row,row))return null;
  return 'VOID_NEEDS_CONFIRMATION';
 }
 if(row.line_status!=='PENDING'||row.ticket_status!=='PENDING')return null;
 // Native offers accepted without a proven settlement rule are visible to
 // staff immediately, even while their match is still LIVE.
 if(row.accepted_contract?.settlementHold||row.settlement_reason==='NATIVE_RULE_REVIEW')
  return 'NATIVE_CONTRACT_REVIEW';
 const review=row.statistics_review;
 if(row.result_id!=null){
  const fields=settlementStatisticFields(row);
  if(fields.some(field=>review?.conflicts?.[field]))return 'CONFLICTING_API_STATISTICS';
  if(eventMarketRequirement(row)||/\b(?:interval|minute|next goal|next corner|race to|early payout)\b/i.test(market))return 'MISSING_EVENT_TIMELINE';
  if(fields.length||/\b(?:half|period)\b/i.test(market))return 'MISSING_MARKET_STATISTICS';
  // Every unresolved final-market selection deserves an admin decision.
  return 'UNRESOLVED_FINAL_SELECTION';
 }
 // A live/prematch market cannot be called invalid merely because it has no FT.
 const status=text(row.feed_status??row.match_status).toLowerCase();
 if(/^(?:live|1h|2h|first half|second half|prematch|scheduled)$/.test(status))return null;
 if(now-nowDate(row.placed_at)<6*60*60*1000)return null;
 return 'MISSING_FINAL_RESULT';
}
export async function manualReviewQueue({runQuery=query,getMatch=getMatchById,limit=150,offset=0,reviewOnly=false,now=Date.now()}={}){
 const cap=Math.min(2000,Math.max(1,Math.trunc(Number(limit)||150)));
 const start=Math.max(0,Math.trunc(Number(offset)||0));
 const scanLimit=Math.min(20000,cap*(reviewOnly?10:1));
 const rows=(await runQuery(`select l.id as line_id,l.ticket_id,l.match_id,l.market_key,l.line,l.outcome_key,
    l.outcome_name,l.market_name,l.match_name,l.status as line_status,l.odds_at_placement,
    l.accepted_contract,l.live_contract,
    l.accepted_contract->'acceptedLiveSnapshot' as placement_snapshot,
    l.accepted_contract->>'homeTeamName' as home_team_name,
    l.accepted_contract->>'awayTeamName' as away_team_name,
    l.settlement_reason,
    t.status as ticket_status,t.placed_at,t.stake,t.original_potential_payout,
    u.username,r.match_id as result_id,r.home_score,r.away_score,r.statistics as final_statistics,r.source as result_source,
    r.half_home_score,r.half_away_score,r.corners_home,r.corners_away,r.cards_home,r.cards_away,
    sr.payload as statistics_review,m.status as match_status,m.feed_status,m.start_at,
    o.status as override_status,n.first_seen_at
    from app_ticket_line l
    join app_ticket t on t.id=l.ticket_id
    left join app_user u on u.id=t.user_id
    left join app_match_result r on r.match_id=l.match_id
    left join app_stat_review sr on sr.match_id=l.match_id
    left join matches m on m.match_id=l.match_id
    left join app_settlement_override o on o.line_id=l.id
    left join app_manual_review_notice n on n.line_id=l.id
    where ((l.status='PENDING' and t.status='PENDING') or l.status='VOID')
      and t.status not in ('CANCELLED','REVERTED','CASHED_OUT')
      and (o.line_id is null or o.status='PENDING')
      and ($3::boolean=false or l.status='VOID' or r.match_id is not null
        or coalesce(l.accepted_contract->>'settlementHold','')<>''
        or (t.placed_at<now()-interval '6 hours' and lower(coalesce(m.status,'')) in ('ended','closed','finished')))
    order by case when l.status='PENDING' then 0 else 1 end,t.placed_at desc,t.id desc,l.id
    limit $1 offset $2`,[scanLimit,start,reviewOnly])).rows;
 const eligible=[];
 for(const row of rows){
  const reason=reviewReason(row,now);
  if(reason)eligible.push({row,reason,requiresReview:true});
  else if(row.line_status==='PENDING'&&row.ticket_status==='PENDING'&&!reviewOnly)
   eligible.push({row,reason:'AWAITING_RESULT',requiresReview:false});
  if(eligible.length>=cap)break;
 }
 // Register unseen notices in one batch. Expanding the review queue must not
 // turn 2,000 tickets into 2,000 sequential database round trips.
 const reviewEligible=eligible.filter(item=>item.requiresReview);
 const missingNoticeIds=reviewEligible.filter(({row})=>!row.first_seen_at).map(({row})=>row.line_id);
 const noticeTimes=new Map(reviewEligible.filter(({row})=>row.first_seen_at)
  .map(({row})=>[String(row.line_id),row.first_seen_at]));
 if(missingNoticeIds.length){
  await runQuery(`insert into app_manual_review_notice(line_id,first_seen_at)
   select unnest($1::uuid[]),$2::timestamptz
   on conflict(line_id) do nothing`,[missingNoticeIds,new Date(now)]);
  const saved=(await runQuery(
   'select line_id,first_seen_at from app_manual_review_notice where line_id=any($1::uuid[])',
   [missingNoticeIds])).rows;
  for(const row of saved)noticeTimes.set(String(row.line_id),row.first_seen_at);
 }
 const items=[];
 for(const {row,reason,requiresReview} of eligible){
  const firstSeenAt=requiresReview?(noticeTimes.get(String(row.line_id))??new Date(now)):null;
  const noticeExpiresAt=firstSeenAt?new Date(nowDate(firstSeenAt)+NOTICE_LIFETIME_MS):null;
  items.push({requiresReview,noticeExpiresAt:noticeExpiresAt?.toISOString()??null,notificationActive:requiresReview&&now<noticeExpiresAt.getTime(),lineId:row.line_id,ticketId:row.ticket_id,matchId:String(row.match_id),
   marketKey:row.market_key,marketLine:row.line??'',marketName:row.market_name,
   matchName:row.match_name,outcomeKey:row.outcome_key,outcomeName:row.outcome_name,
   lineStatus:row.line_status,ticketStatus:row.ticket_status,username:row.username??null,
   placedAt:row.placed_at,stake:row.stake,odds:row.odds_at_placement,
   potentialPayout:row.original_potential_payout,
   finalScore:row.result_id!=null?row.home_score+' - '+row.away_score:null,
   placementSnapshot:row.placement_snapshot??null,
   homeTeamName:row.home_team_name??null,awayTeamName:row.away_team_name??null,
   liveContract:row.live_contract??null,
   finalStatistics:row.final_statistics??null,
   finalCounters:row.result_id!=null?{
    corners:{home:row.corners_home,away:row.corners_away},
    cards:{home:row.cards_home,away:row.cards_away},
    statistics:row.final_statistics??{},source:row.result_source??null
   }:null,
   reason,conflicts:row.statistics_review?.conflicts??null});
 }
 const matchIds=[...new Set(items.map(item=>Number(item.matchId)).filter(id=>Number.isSafeInteger(id)&&id>0))];
 const eventsByMatch=new Map(),coverageByMatch=new Map();
 const [archiveResult,currentMatches]=matchIds.length?await Promise.all([
  runQuery("select match_id,details,observed_at from app_zizobet_match_history where match_id=any($1::bigint[])",[matchIds])
   .catch(error=>{console.warn('[manual review] Zizobet current archive unavailable:',error?.message??error);return {rows:[]};}),
  loadCurrentMatchRows(matchIds,getMatch)
 ]):[{rows:[]},new Map()];
 const archives=new Map((archiveResult.rows??[]).map(row=>{
  let details=row.details??{};
  if(typeof details==='string'){try{details=JSON.parse(details);}catch{details={};}}
  return [String(row.match_id),{details,observed_at:row.observed_at}];
 }));
 for(const item of items){
  item.currentMatch=currentMatchEvidence(currentMatches.get(String(item.matchId)),archives.get(String(item.matchId)));
 }
 if(matchIds.length){
  const eventRows=(await runQuery(`with confirmed as (
    select c.match_id,c.provider as coverage_provider,c.kind as coverage_kind,c.through_minute,c.complete,
      c.confirmed_at,c.count_home,c.count_away,c.card_colors_verified,
      f.provider_event_id,f.kind as event_kind,f.team,f.minute,f.seconds,
      case when f.supplemental_verified then f.supplemental_player_name
        when f.aiscore_verified then f.aiscore_player_name
        when f.fotmob_verified then f.fotmob_player_name
        else f.player_name end as player_name,
      f.card_color,f.own_goal,f.phase,
      row_number() over(partition by c.match_id,c.provider,c.kind
        order by f.minute,f.seconds nulls last,f.provider_event_id) as event_index
    from app_match_event_coverage c
    left join app_match_event_fact f
      on f.match_id=c.match_id and f.provider=c.provider
      and f.kind=c.kind and f.active=true
    where c.match_id=any($1::bigint[]) and c.provider=any($2::text[])
      and c.kind in ('goal','corner','card','foul')
      and (c.provider<>'fotmob' or c.kind in ('corner','card'))
  )
  select * from confirmed where event_index<=250
  order by match_id,coverage_provider,minute,seconds nulls last,provider_event_id`,[matchIds,['zizobet','fotmob']])).rows;
  for(const row of eventRows){
   const id=String(row.match_id),kind=String(row.coverage_kind??''),provider=String(row.coverage_provider??'zizobet');
   if(!coverageByMatch.has(id))coverageByMatch.set(id,new Map());
   const coverageKey=provider+':'+kind;
   if(kind&&!coverageByMatch.get(id).has(coverageKey)){
    coverageByMatch.get(id).set(coverageKey,{
     provider,kind,throughMinute:Number(row.through_minute),complete:row.complete===true,
     confirmed:row.confirmed_at!=null,confirmedAt:row.confirmed_at,
     countHome:Number(row.count_home),countAway:Number(row.count_away),
     cardColorsVerified:row.card_colors_verified===true
    });
   }
   if(row.event_kind&&row.provider_event_id!=null){
    if(!eventsByMatch.has(id))eventsByMatch.set(id,[]);
    eventsByMatch.get(id).push({
     id:String(row.provider_event_id),provider:String(row.coverage_provider??'zizobet'),kind:String(row.event_kind),team:String(row.team),
     minute:Number(row.minute),seconds:row.seconds==null?null:Number(row.seconds),
     playerName:row.player_name??null,cardColor:row.card_color??null,
     ownGoal:row.own_goal??null,phase:row.phase??null,verified:row.confirmed_at!=null
    });
   }
  }
 }
 if(matchIds.length){
  // The raw Zizobet archive is deliberately separate from financial facts.
  // If a timeline fails reconciliation, keep its native incidents visible in
  // Admin as unconfirmed instead of making them disappear from the audit.
  const archivedRows=(await runQuery(`with archived as (
    select z.match_id,z.provider_event_id,z.kind,z.team,z.minute,z.detail,
      row_number() over(partition by z.match_id order by z.minute,
        nullif(z.detail->>'seconds','')::numeric nulls last,z.provider_event_id) as event_index
    from app_zizobet_match_incident z
    where z.match_id=any($1::bigint[]) and z.active=true
      and not exists(
       select 1 from app_match_event_fact f
       join app_match_event_coverage c
        on c.match_id=f.match_id and c.provider=f.provider and c.kind=f.kind
       where f.match_id=z.match_id and f.provider='zizobet'
         and f.provider_event_id=z.provider_event_id and f.kind=z.kind and f.active=true)
   )
   select match_id,provider_event_id,kind,team,minute,detail
   from archived where event_index<=250
   order by match_id,minute,nullif(detail->>'seconds','')::numeric nulls last,provider_event_id`,[matchIds])).rows;
  for(const row of archivedRows){
   const id=String(row.match_id);
   let detail=row.detail??{};
   if(typeof detail==='string'){try{detail=JSON.parse(detail);}catch{detail={};}}
   if(!eventsByMatch.has(id))eventsByMatch.set(id,[]);
   eventsByMatch.get(id).push({
    id:String(row.provider_event_id),provider:'zizobet',kind:String(row.kind),team:String(row.team),
    minute:Number(row.minute),
    seconds:detail.seconds==null?null:Number(detail.seconds),
    minuteLabel:detail.minuteLabel??null,
    playerName:detail.playerName??detail.player??null,
    cardColor:detail.cardColor??null,ownGoal:detail.ownGoal??null,
    phase:detail.phase??null,verified:false
   });
  }
  // FotMob's separate supplemental archive is display-only. Include its timed
  // goal/corner/card rows in Admin even when they are not eligible for grading.
  const supplementalRows=(await runQuery(`select match_id,provider_event_id,kind,team,minute,added_minute,seconds,
      player_name,card_color,raw
     from app_supplemental_match_incident
    where match_id=any($1::bigint[]) and provider='fotmob' and active=true
      and kind=any($2::text[]) and team in ('home','away') and minute is not null
    order by match_id,minute,added_minute nulls first,seconds nulls first,source_order`,
    [matchIds,['goal','corner','card']])).rows;
  for(const row of supplementalRows){
   const id=String(row.match_id),eventId=String(row.provider_event_id);
   if(!eventsByMatch.has(id))eventsByMatch.set(id,[]);
   const events=eventsByMatch.get(id);
   if(events.some(event=>event.provider==='fotmob'&&event.id===eventId))continue;
   const added=Number(row.added_minute)||0;
   let raw=row.raw??{};
   if(typeof raw==='string'){try{raw=JSON.parse(raw);}catch{raw={};}}
   events.push({id:eventId,provider:'fotmob',kind:String(row.kind),team:String(row.team),
    minute:Number(row.minute),addedMinute:added,
    minuteLabel:added>0?`${Number(row.minute)}+${added}`:String(row.minute),
    seconds:row.seconds==null?null:Number(row.seconds),playerName:row.player_name??null,
    cardColor:row.card_color??null,ownGoal:raw?.ownGoal===true||raw?.isOwnGoal===true,verified:false,displayOnly:true});
  }
  for(const [id,events] of eventsByMatch)
   eventsByMatch.set(id,dedupeFotMobTimelineAgainstPrimary(events));
 }
 for(const item of items){
  const id=String(item.matchId);
  item.eventTimeline=eventsByMatch.get(id)??[];
  item.eventCoverage=[...(coverageByMatch.get(id)?.values()??[])];
  if(item.currentMatch){
   const comparisons=[
    {kind:'goal',label:'Golat',live:item.currentMatch.scoreHome==null||item.currentMatch.scoreAway==null?null:
      {home:Number(item.currentMatch.scoreHome),away:Number(item.currentMatch.scoreAway)}},
    {kind:'corner',label:'Kornerat',live:item.currentMatch.counters?.corners??null},
    {kind:'card',label:'Kartona',live:item.currentMatch.counters?.cards??null}
   ];
   item.currentMatch.coverageDiscrepancies=comparisons.flatMap(metric=>{
    const proof=item.eventCoverage.find(entry=>entry.provider==='zizobet'&&entry.kind===metric.kind);
    if(!proof||!metric.live)return [];
    if(metric.live.home===proof.countHome&&metric.live.away===proof.countAway)return [];
    return [{kind:metric.kind,label:metric.label,
     live:{home:metric.live.home,away:metric.live.away},
     timeline:{home:proof.countHome,away:proof.countAway},
     complete:proof.complete,confirmed:proof.confirmed}];
   });
  }
  item.eventTimelineSource=!item.eventTimeline.length?'UNAVAILABLE':
   item.eventTimeline.some(event=>event.provider==='fotmob'||
    event.alsoReportedBy?.includes('fotmob'))||
    item.eventCoverage.some(event=>event.provider==='fotmob')?'MULTI_PROVIDER':
   item.eventTimeline.every(event=>event.verified)?'ZIZOBET_CONFIRMED':'ZIZOBET_ARCHIVED';
 }
 return {items,count:items.length,notificationCount:items.filter(item=>item.notificationActive).length,
  hasMore:rows.length===scanLimit,nextOffset:start+rows.length,offset:start,reviewOnly};
}
