import {query} from '../db.mjs';
import {eventMarketRequirement} from './event-market-policy.mjs';
import {settlementStatisticFields} from './settlement-review.mjs';
import {isProvenTwoWayTotalPush} from './settler.mjs';
import {buildCanonicalMatchState} from './canonical-match-state.mjs';

const NOTICE_LIFETIME_MS=48*60*60*1000;
const text=value=>String(value??'').trim();
const nowDate=value=>{const n=new Date(value).getTime();return Number.isFinite(n)?n:0;};

/**
 * Supplemental providers are a second view of the same incident stream, not
 * an instruction to double every Zizobet event. Match copies by kind, side and
 * absolute minute while retaining genuine same-minute multiple incidents.
 */
export function dedupeSupplementalTimelineAgainstPrimary(events=[]){
 if(!Array.isArray(events)||!events.length)return [];
 const secondaryProviders=new Set(['livescore','cloudbet','worldcup26','bsd','apifootball','sportapi','goalapi']);
 const providerOf=event=>String(event?.provider??'').toLowerCase();
 const sourceRef=event=>({
  provider:providerOf(event),
  eventId:String(event?.id??event?.providerEventId??''),
  displayOnly:true
 });
 const keyOf=event=>{
  if(!['goal','corner','card'].includes(String(event?.kind??''))||
     !['home','away'].includes(String(event?.team??'')))return null;
  const minute=Number(event.minute)+Number(event.addedMinute??event.added_minute??0);
  return Number.isSafeInteger(minute)&&minute>=0&&minute<=130
   ?String(event.kind)+'|'+String(event.team)+'|'+minute:null;
 };
 const normalizeName=value=>String(value??'').normalize('NFD')
  .replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]/g,'');
 const normalizePhase=value=>{
  const token=String(value??'').toLowerCase().replace(/[^a-z0-9]/g,'');
  if(!token)return '';
  if(['1','h1','1h','first','firsthalf','1sthalf'].includes(token))return 'first_half';
  if(['2','h2','2h','second','secondhalf','2ndhalf'].includes(token))return 'second_half';
  if(['et','aet','extratime','overtime'].includes(token))return 'extra_time';
  if(['et1','extra1','extratime1','firstextratime','firsthalfofextratime'].includes(token))return 'extra_time_1';
  if(['et2','extra2','extratime2','secondextratime','secondhalfofextratime'].includes(token))return 'extra_time_2';
  if(['pens','penalties','penalty','shootout','penaltyshootout'].includes(token))return 'penalties';
  return token;
 };
 const compatible=(left,right)=>{
  if(left.kind!==right.kind||left.team!==right.team)return false;
  if(left.kind==='card'&&left.cardColor&&right.cardColor&&
     String(left.cardColor).toLowerCase()!==String(right.cardColor).toLowerCase())return false;
  for(const key of ['ownGoal','penalty']){
   if(typeof left[key]==='boolean'&&typeof right[key]==='boolean'&&left[key]!==right[key])return false;
  }
  const leftPhase=normalizePhase(left.phase),rightPhase=normalizePhase(right.phase);
  if(leftPhase&&rightPhase&&leftPhase!==rightPhase)return false;
  const leftName=normalizeName(left.playerName??left.player),rightName=normalizeName(right.playerName??right.player);
  if(leftName&&rightName&&leftName!==rightName)return false;
  const a=Number(left.seconds),b=Number(right.seconds);
  if(Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)>60)return false;
  return true;
 };
 const secondsDistance=(left,right)=>{
  const a=Number(left.seconds),b=Number(right.seconds);
  return Number.isFinite(a)&&Number.isFinite(b)?Math.abs(a-b):null;
 };
 const mergeSource=(base,backup)=>{
  const provider=providerOf(backup),refs=Array.isArray(base.sourceRefs)?base.sourceRefs:[];
  const nextRef=sourceRef(backup);
  const sourceRefs=[...refs.filter(ref=>!(ref.provider===nextRef.provider&&ref.eventId===nextRef.eventId)),nextRef];
  const reported=Array.isArray(base.alsoReportedBy)?base.alsoReportedBy:[];
  return {
   ...base,
   // Preserve the base event's event-time/actor/phase and its verified status.
   // A backup only fills holes; it never replaces a Zizobet detail.
   playerName:base.playerName??backup.playerName??null,
   player:base.player??backup.playerName??null,
   playerId:base.playerId??backup.playerId??null,
   cardColor:base.cardColor??backup.cardColor??null,
   ownGoal:typeof base.ownGoal==='boolean'?base.ownGoal:
    typeof backup.ownGoal==='boolean'?backup.ownGoal:null,
   penalty:typeof base.penalty==='boolean'?base.penalty:
    typeof backup.penalty==='boolean'?backup.penalty:null,
   phase:base.phase??backup.phase??null,
   alsoReportedBy:[...new Set([...reported,provider])],
   sourceRefs,
   displayOnly:base.displayOnly===true&&backup.displayOnly===true
  };
 };
 const kept=[],primaryBuckets=new Map();
 for(const event of events){
  if(secondaryProviders.has(providerOf(event)))continue;
  kept.push(event);
  const key=keyOf(event);if(!key)continue;
  if(!primaryBuckets.has(key))primaryBuckets.set(key,[]);
  primaryBuckets.get(key).push(event);
 }
 const backups=events.filter(event=>secondaryProviders.has(providerOf(event)));
 // Stable provider ordering lets later sources corroborate an already retained
 // secondary-only row when Zizobet has no incident at that minute.
 const providerRank={livescore:0,cloudbet:1,worldcup26:2,bsd:3,apifootball:4,sportapi:5,goalapi:6};
 backups.sort((a,b)=>(providerRank[providerOf(a)]??9)-(providerRank[providerOf(b)]??9));
 for(const backup of backups){
  const key=keyOf(backup);
  if(!key){kept.push({...backup,verified:false,displayOnly:true,sourceRefs:[sourceRef(backup)]});continue;}
  const backupProvider=providerOf(backup);
  const candidates=kept.filter(event=>keyOf(event)===key&&
   providerOf(event)!==backupProvider&&
   !(event.sourceRefs??[]).some(ref=>String(ref?.provider??'').toLowerCase()===backupProvider)&&
   compatible(event,backup));
  let match=null;
  if(candidates.length===1)match=candidates[0];
  else if(candidates.length>1&&Number.isFinite(Number(backup.seconds))){
   const ranked=candidates.map(event=>({event,distance:secondsDistance(event,backup)}))
    .filter(item=>item.distance!==null)
    .sort((a,b)=>a.distance-b.distance);
   if(ranked.length&&ranked[0].distance<=60&&
      (ranked.length===1||ranked[1].distance>ranked[0].distance))match=ranked[0].event;
  }
  if(match){
   const index=kept.indexOf(match);
   kept[index]=mergeSource(match,backup);
  }else{
   kept.push({...backup,verified:false,displayOnly:true,sourceRefs:[sourceRef(backup)]});
  }
 }
 return kept.sort((a,b)=>
  Number(a.minute)+Number(a.addedMinute??0)-Number(b.minute)-Number(b.addedMinute??0)||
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
 if(row.settlement_reason==='YELLOW_RED_CARD_MANUAL_REVIEW')return 'YELLOW_RED_CARD_MANUAL_REVIEW';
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
export async function manualReviewQueue({runQuery=query,limit=150,offset=0,reviewOnly=false,now=Date.now()}={}){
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
   matchResult:row.result_id!=null?{
    source:row.result_source,home_score:row.home_score,away_score:row.away_score,
    half_home_score:row.half_home_score,half_away_score:row.half_away_score,
    corners_home:row.corners_home,corners_away:row.corners_away,
    cards_home:row.cards_home,cards_away:row.cards_away,statistics:row.final_statistics
   }:null,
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
 const eventsByMatch=new Map(),coverageByMatch=new Map(),dashboardByMatch=new Map(),penaltyByMatch=new Map(),halfTimeByMatch=new Map();
 if(matchIds.length){
  const eventRows=(await runQuery(`with confirmed as (
    select c.match_id,c.provider as coverage_provider,c.kind as coverage_kind,c.through_minute,c.complete,
      c.confirmed_at,c.count_home,c.count_away,c.card_colors_verified,
      c.dashboard_count_home,c.dashboard_count_away,
      c.dashboard_yellow_home,c.dashboard_yellow_away,
      c.dashboard_red_home,c.dashboard_red_away,
      c.dashboard_count_complete,c.dashboard_count_confirmed_at,
      f.provider_event_id,f.kind as event_kind,f.team,f.minute,f.seconds,
      case when f.supplemental_verified then f.supplemental_player_name
        when f.aiscore_verified then f.aiscore_player_name
        else f.player_name end as player_name,
      f.card_color,f.own_goal,f.phase,f.canonical_event_id,
      row_number() over(partition by c.match_id,c.provider,c.kind
        order by f.minute,f.seconds nulls last,f.provider_event_id) as event_index
    from app_match_event_coverage c
    left join app_match_event_fact f
      on f.match_id=c.match_id and f.provider=c.provider
      and f.kind=c.kind and f.active=true
    where c.match_id=any($1::bigint[]) and c.provider=any($2::text[])
      and c.kind in ('goal','corner','card','foul')

  )
  select * from confirmed where event_index<=250
  order by match_id,coverage_provider,minute,seconds nulls last,provider_event_id`,[matchIds,['zizobet','zizobet-dashboard','bsd','apifootball','sportapi','goalapi','livescore','cloudbet','worldcup26']])).rows;
  for(const row of eventRows){
   const id=String(row.match_id),kind=String(row.coverage_kind??''),provider=String(row.coverage_provider??'zizobet');
   if(!coverageByMatch.has(id))coverageByMatch.set(id,new Map());
   const coverageKey=provider+':'+kind;
   if(kind&&!coverageByMatch.get(id).has(coverageKey)){
    coverageByMatch.get(id).set(coverageKey,{
     provider,kind,throughMinute:Number(row.through_minute),complete:row.complete===true,
     confirmed:row.confirmed_at!=null,confirmedAt:row.confirmed_at,
     countHome:Number(row.count_home),countAway:Number(row.count_away),
     cardColorsVerified:row.card_colors_verified===true,
     dashboardCountHome:row.dashboard_count_home==null?null:Number(row.dashboard_count_home),
     dashboardCountAway:row.dashboard_count_away==null?null:Number(row.dashboard_count_away),
     dashboardYellowHome:row.dashboard_yellow_home==null?null:Number(row.dashboard_yellow_home),
     dashboardYellowAway:row.dashboard_yellow_away==null?null:Number(row.dashboard_yellow_away),
     dashboardRedHome:row.dashboard_red_home==null?null:Number(row.dashboard_red_home),
     dashboardRedAway:row.dashboard_red_away==null?null:Number(row.dashboard_red_away),
     dashboardCountComplete:row.dashboard_count_complete===true,
     dashboardCountConfirmedAt:row.dashboard_count_confirmed_at??null
    });
   }
   if(row.event_kind&&row.provider_event_id!=null){
    if(!eventsByMatch.has(id))eventsByMatch.set(id,[]);
    eventsByMatch.get(id).push({
     id:String(row.provider_event_id),provider:String(row.coverage_provider??'zizobet'),kind:String(row.event_kind),team:String(row.team),
     minute:Number(row.minute),seconds:row.seconds==null?null:Number(row.seconds),
     playerName:row.player_name??null,cardColor:row.card_color??null,
     ownGoal:row.own_goal??null,phase:row.phase??null,
      canonicalEventId:row.canonical_event_id??null,verified:row.confirmed_at!=null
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
    phase:detail.phase??null,
    canonicalEventId:detail.canonicalEventId??detail.canonical_event_id??null,verified:false
   });
  }
   // Supplemental provider incidents remain explicitly display-only here;
   // only reconciled complete timelines are promoted into financial facts.
   const supplementalRows=(await runQuery(`select match_id,provider,provider_event_id,kind,team,minute,added_minute,seconds,
       player_name,card_color,raw
      from app_supplemental_match_incident
     where match_id=any($1::bigint[]) and provider=any($2::text[]) and active=true
       and kind=any($3::text[]) and team in ('home','away') and minute is not null
     order by match_id,minute,added_minute nulls first,seconds nulls first,source_order`,
     [matchIds,['livescore','cloudbet','worldcup26','bsd','apifootball','sportapi','goalapi'],['goal','corner','card']])).rows;
   for(const row of supplementalRows){
    const id=String(row.match_id),eventId=String(row.provider_event_id);
    if(!eventsByMatch.has(id))eventsByMatch.set(id,[]);
    const events=eventsByMatch.get(id);
    const provider=String(row.provider??'supplemental');
    if(events.some(event=>event.provider===provider&&event.id===eventId))continue;
    const added=Number(row.added_minute)||0;
    let raw=row.raw??{};
    if(typeof raw==='string'){try{raw=JSON.parse(raw);}catch{raw={};}}
    events.push({id:eventId,provider,kind:String(row.kind),team:String(row.team),
     minute:Number(row.minute),addedMinute:added,
     minuteLabel:added>0?`${Number(row.minute)}+${added}`:String(row.minute),
     seconds:row.seconds==null?null:Number(row.seconds),playerName:row.player_name??null,
     cardColor:row.card_color??null,ownGoal:raw?.ownGoal===true||raw?.isOwnGoal===true,
     verified:false,displayOnly:true});
   }
   for(const [id,events] of eventsByMatch)
    eventsByMatch.set(id,dedupeSupplementalTimelineAgainstPrimary(events));

  // Match-level Dashboard evidence is shared by every ticket on the fixture.
  // The all-ticket endpoint already returns these rows; this queue must do the
  // same or individual ticket evidence misleadingly displays "0 observations".
  const dashboardRows=(await runQuery(`select o.match_id,o.id,o.observation_type,o.kind,o.team,o.card_color,o.observed_at,
      o.observed_clock_minute,o.observed_clock_second,o.before_count,o.after_count,o.counter_ordinal,
      o.phase,o.display_minute,o.minute_source,o.event_minute,o.event_seconds,o.retracted_at,o.retraction_reason,
      o.provider_event_id,o.player_name,o.status,o.confirmation_source,o.primary_source,o.canonical_event_id,
      o.final_confirmation,o.final_confirmed_at,
      f.supplemental_player_name,f.supplemental_actor_provider,f.supplemental_verified,
      f.supplemental_own_goal,f.supplemental_penalty,f.supplemental_method_provider,
      f.supplemental_method_verified,f.supplemental_method_conflict
    from app_zizobet_dashboard_observation o
    left join app_match_event_fact f on f.match_id=o.match_id
      and f.provider='zizobet-dashboard' and f.dashboard_observation_id=o.id
      and f.kind=o.kind and f.active=true
    where o.match_id=any($1::bigint[])
    order by o.match_id,o.observed_at,o.id`,[matchIds])).rows;
  for(const row of dashboardRows){
   const id=String(row.match_id);
   if(!dashboardByMatch.has(id))dashboardByMatch.set(id,[]);
   dashboardByMatch.get(id).push({
    id:Number(row.id),observationType:String(row.observation_type??'event'),
    kind:String(row.kind),team:String(row.team),cardColor:row.card_color??null,
    observedAt:row.observed_at,
    observedClockMinute:row.observed_clock_minute==null?null:Number(row.observed_clock_minute),
    observedClockSecond:row.observed_clock_second==null?null:Number(row.observed_clock_second),
    beforeCount:row.before_count==null?undefined:Number(row.before_count),
    afterCount:row.after_count==null?undefined:Number(row.after_count),
    counterOrdinal:Number(row.counter_ordinal),phase:row.phase??null,
    displayMinute:row.display_minute==null?null:Number(row.display_minute),
    minuteSource:row.minute_source??'zizobet_dashboard',
    retractedAt:row.retracted_at??null,retractionReason:row.retraction_reason??null,
    eventMinute:row.event_minute==null?null:Number(row.event_minute),
    eventSeconds:row.event_seconds==null?null:Number(row.event_seconds),
    providerEventId:row.provider_event_id??null,playerName:row.player_name??null,
    supplementalPlayerName:row.supplemental_player_name??null,
    supplementalActorProvider:row.supplemental_actor_provider??null,
    supplementalVerified:row.supplemental_verified===true,
    supplementalOwnGoal:typeof row.supplemental_own_goal==='boolean'?row.supplemental_own_goal:null,
    supplementalPenalty:typeof row.supplemental_penalty==='boolean'?row.supplemental_penalty:null,
    supplementalMethodProvider:row.supplemental_method_provider??null,
    supplementalMethodVerified:row.supplemental_method_verified===true,
    supplementalMethodConflict:row.supplemental_method_conflict===true,
    status:String(row.status),confirmationSource:row.confirmation_source??null,
    primarySource:row.primary_source??null,canonicalEventId:row.canonical_event_id??null,
    finalConfirmation:row.final_confirmation??null,finalConfirmedAt:row.final_confirmed_at??null
   });
  }
  const halfRows=(await runQuery(`select match_id,home_team,away_team,half_home_score,half_away_score,
      source,first_seen_at,confirmed_at,statistics,evidence
     from app_match_half_result where match_id=any($1::bigint[])`,[matchIds])).rows;
  for(const row of halfRows)halfTimeByMatch.set(String(row.match_id),row);
  const penaltyRows=(await runQuery(`select match_id,home_team,away_team,home_score,away_score,base_home_score,base_away_score,source,recorded_at
    from app_match_penalty_result where match_id=any($1::bigint[])`,[matchIds])).rows;
  for(const row of penaltyRows)penaltyByMatch.set(String(row.match_id),{
   homeTeam:row.home_team,awayTeam:row.away_team,
   homeScore:Number(row.home_score),awayScore:Number(row.away_score),
   baseHomeScore:row.base_home_score==null?null:Number(row.base_home_score),
   baseAwayScore:row.base_away_score==null?null:Number(row.base_away_score),
   source:String(row.source),recordedAt:row.recorded_at
  });
 }
 for(const item of items){
  const id=String(item.matchId);
  item.eventTimeline=eventsByMatch.get(id)??[];
  item.eventCoverage=[...(coverageByMatch.get(id)?.values()??[])];
  item.dashboardObservations=dashboardByMatch.get(id)??[];
  item.penaltyShootoutResult=penaltyByMatch.get(id)??null;
  item.canonicalMatchState=buildCanonicalMatchState(id,{
   result:item.matchResult,
   halfTime:halfTimeByMatch.get(id)??null,
   penalties:item.penaltyShootoutResult,
   eventCoverage:item.eventCoverage,
   eventTimeline:item.eventTimeline,
   dashboardObservations:item.dashboardObservations
  });
  item.eventTimelineSource=!item.eventTimeline.length?'UNAVAILABLE':
    item.eventTimeline.some(event=>!['zizobet','zizobet-dashboard'].includes(String(event.provider??'').toLowerCase())||
     (event.alsoReportedBy??[]).some(provider=>!['zizobet','zizobet-dashboard'].includes(String(provider).toLowerCase())))||
     item.eventCoverage.some(event=>!['zizobet','zizobet-dashboard'].includes(String(event.provider??'').toLowerCase()))?'MULTI_PROVIDER':
    item.eventTimeline.every(event=>event.verified)?'ZIZOBET_CONFIRMED':'ZIZOBET_ARCHIVED';
 }
 return {items,count:items.length,notificationCount:items.filter(item=>item.notificationActive).length,
  hasMore:rows.length===scanLimit,nextOffset:start+rows.length,offset:start,reviewOnly};
}
