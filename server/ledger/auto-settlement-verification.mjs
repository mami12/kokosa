import {createHash} from 'node:crypto';

export const AUTO_SETTLEMENT_HOLD_MS=300_000;
export const AUTO_SETTLEMENT_RECHECK_MS=50_000;
export const AUTO_SETTLEMENT_MAX_GAP_MS=90_000;
export const AUTO_SETTLEMENT_REQUIRED_CHECKS=Math.ceil(
 AUTO_SETTLEMENT_HOLD_MS/AUTO_SETTLEMENT_RECHECK_MS
)+1;

export const AUTO_SETTLEMENT_VERIFICATION_SQL=String.raw`
create table if not exists app_auto_settlement_verification (
 line_id uuid primary key references app_ticket_line(id) on delete cascade,
 ticket_id uuid not null,
 match_id bigint not null,
 proposed_status text not null check(proposed_status in ('WON','LOST','VOID')),
 evidence_signature text not null,
 first_seen_at timestamptz not null,
 last_verified_at timestamptz not null,
 last_source_seen_at timestamptz not null,
 verification_count integer not null default 1 check(verification_count>=1),
 ready_at timestamptz,
 updated_at timestamptz not null default now()
);
create index if not exists app_auto_settlement_verification_ticket_idx
 on app_auto_settlement_verification(ticket_id,ready_at);
`;

export function advanceAutoSettlementVerification(current,{
 status,evidenceSignature,sourceSeenAt,persistedFinal=false,now=Date.now(),
 holdMs=AUTO_SETTLEMENT_HOLD_MS,
 recheckMs=AUTO_SETTLEMENT_RECHECK_MS,
 maxGapMs=AUTO_SETTLEMENT_MAX_GAP_MS
}={}){
 const at=Number(now);
 // A confirmed, persisted FT result remains eligible after the fixture leaves
 // the live feed. Re-read its final signature on every pass; any correction
 // resets the hold rather than treating an old live cursor as fresh.
 const sourceAt=persistedFinal?at:(sourceSeenAt==null?NaN:new Date(sourceSeenAt).getTime());
 if(!Number.isFinite(at)||!Number.isFinite(sourceAt)||sourceAt>at+5_000||
    (!persistedFinal&&at-sourceAt>maxGapMs)||
    !['WON','LOST','VOID'].includes(status)||typeof evidenceSignature!=='string'||!evidenceSignature)
  return {state:current??null,ready:false,reason:'PRIMARY_OBSERVATION_MISSING_OR_STALE'};
 const timestamp=value=>value==null?NaN:new Date(value).getTime();
 const first=timestamp(current?.first_seen_at),last=timestamp(current?.last_verified_at);
 const lastSource=timestamp(current?.last_source_seen_at);
 const reset=!current||current.proposed_status!==status||
  current.evidence_signature!==evidenceSignature||
  !Number.isFinite(first)||!Number.isFinite(last)||!Number.isFinite(lastSource)||
  at-last>maxGapMs||sourceAt-lastSource>maxGapMs;
 if(reset){
  const state={proposed_status:status,evidence_signature:evidenceSignature,
   first_seen_at:new Date(at),last_verified_at:new Date(at),
   last_source_seen_at:new Date(sourceAt),verification_count:1,ready_at:null};
  return {state,ready:false,reason:'VERIFICATION_STARTED'};
 }
 if(current.ready_at){
  return {state:current,ready:true,reason:'VERIFICATION_ALREADY_MATURED'};
 }
 if(sourceAt<=lastSource||at-last<recheckMs){
  return {state:current,ready:false,reason:'WAITING_FOR_NEXT_PRIMARY_POLL'};
 }
 const count=Number(current.verification_count??0)+1;
 const state={...current,last_verified_at:new Date(at),
  last_source_seen_at:new Date(sourceAt),verification_count:count};
 const ready=count>=Math.ceil(holdMs/recheckMs)+1&&
  at-first>=holdMs&&at>=first+holdMs;
 if(ready)state.ready_at=new Date(at);
 return {state,ready,reason:ready?'VERIFICATION_MATURED':'VERIFICATION_CONTINUES'};
}

const parseJson=value=>{
 if(typeof value==='string'){try{return JSON.parse(value);}catch{return null;}}
 return value??null;
};
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Read the newest authoritative evidence while the ticket/line locks are held.
 * Advancing clocks are excluded; corrected score/timeline/counters are included.
 */
const CURRENT_EVIDENCE_SQL=String.raw`
select l.id,l.ticket_id,l.match_id,l.market_key,l.market_name,l.line,
       l.outcome_key,l.outcome_name,
        case
         when l.accepted_contract->>'providerPeriod' is null then 0
         when l.accepted_contract->>'providerPeriod' in ('0','1','2')
          then (l.accepted_contract->>'providerPeriod')::integer
         else null
        end as period,
        l.accepted_contract,l.live_contract,l.builder_legs,t.placed_at,
       h.source as half_time_source,h.half_home_score as verified_half_home_score,
       h.half_away_score as verified_half_away_score,h.signature as half_time_signature,
       h.first_seen_at as half_time_first_seen_at,h.signature_first_seen_at as half_time_signature_first_seen_at,
       h.confirmed_at as half_time_confirmed_at,h.statistics as half_time_statistics,
       r.source as result_source,r.finished_at as result_finished_at,r.home_score,r.away_score,r.half_home_score,r.half_away_score,
       r.corners_home,r.corners_away,r.cards_home,r.cards_away,r.statistics,
       p.source as penalty_source,p.home_team as penalty_home_team,p.away_team as penalty_away_team,
       p.home_score as penalty_home_score,p.away_score as penalty_away_score,
       p.base_home_score as penalty_base_home_score,p.base_away_score as penalty_base_away_score,
       p.recorded_at as penalty_recorded_at,
       c.last_seen_at as source_seen_at,
       coalesce((
        select jsonb_agg(jsonb_build_array(e.provider,e.kind,e.count_home,e.count_away,
         e.complete,e.card_colors_verified,e.sample_signature,e.confirmed_at)
         order by e.provider,e.kind)
        from app_match_event_coverage e where e.match_id=l.match_id
       ),'[]'::jsonb) as coverage,
       coalesce((
        select jsonb_agg(jsonb_build_array(f.provider,f.provider_event_id,f.kind,f.team,
         f.minute,f.seconds,f.sequence,f.card_color,f.own_goal,f.phase,f.observed_at)
         order by f.provider,f.kind,f.minute,f.seconds,f.provider_event_id)
        from app_match_event_fact f where f.match_id=l.match_id and f.active=true
       ),'[]'::jsonb) as event_facts,
       coalesce((
        select jsonb_build_object('source',v.payload->>'source',
         'teams',v.payload->'teams','counts',v.payload->'counts',
         'events',v.payload->'events','coverage',v.payload->'coverage',
         'dashboardCorrectionRevision',v.payload->'correctionRevision')
        from app_live_event_frame v where v.match_id=l.match_id
        order by v.observed_at desc,v.id desc limit 1
       ),'{}'::jsonb) as live_frame
from app_ticket_line l
join app_ticket t on t.id=l.ticket_id
left join app_match_result r on r.match_id=l.match_id
left join app_match_half_result h on h.match_id=l.match_id
left join app_match_penalty_result p on p.match_id=l.match_id
left join app_live_event_cursor c on c.match_id=l.match_id
where l.id=any($1::uuid[]) and l.status='PENDING' and t.status='PENDING'
  and not exists(select 1 from app_settlement_override o where o.line_id=l.id)
order by l.id
for update of l
`;

function contractIsFirstHalf(row){
 const accepted=parseJson(row?.accepted_contract)??{};
 const contract=parseJson(row?.live_contract)??accepted.liveContract??accepted.contract??null;
 // First-half race/next-event markets can resolve as soon as their threshold
 // is proven. They must not wait for the HT archive simply because they carry
 // a half=1 label; their chronological H1 facts are verified below instead.
 if(['half-race','half-next-event'].includes(contract?.kind))return false;
 const name=String(row?.market_name??'');
 return contract?.half===1||Number(row?.period)===1||
  /(?:^|[^a-z0-9])(?:1st|first)\s*[- .]*half(?:[^a-z0-9]|$)|(?:^|[^a-z0-9])1h(?:[^a-z0-9]|$)/i.test(name);
}

function evidenceSignature(row,status){
 const accepted=parseJson(row.accepted_contract)??{};
 const contract=parseJson(row.live_contract)??accepted.liveContract??accepted.contract??null;
 const event=contract?.event;
 const cardColor=contract?.cardColor;
 const marketName=String(row.market_name??'');
 const firstHalfMarket=contract?.half===1||Number(row.period)===1||
  /(?:^|[^a-z0-9])(?:1st|first)\s*[- .]*half(?:[^a-z0-9]|$)|(?:^|[^a-z0-9])1h(?:[^a-z0-9]|$)/i.test(marketName);
 const halfStatistics=parseJson(row.half_time_statistics)??{};
 const firstHalfMilestone=['half-race','half-next-event'].includes(contract?.kind);
 const halfScoped=firstHalfMarket&&!firstHalfMilestone&&row.half_time_confirmed_at!=null&&
  row.half_time_first_seen_at!=null&&row.half_time_signature;
 const penaltyMarket=/\bpenalt(?:y|ies)\s+shootout\b/i.test(marketName)&&
  /\bwinning\s+margins?\b/i.test(marketName);
 const scoped=['goal','corner','card','foul'].includes(event);
 const allCoverage=parseJson(row.coverage)??[];
 const allFacts=parseJson(row.event_facts)??[];
 const allStatistics=parseJson(row.statistics)??{};
 const coverage=firstHalfMarket?[]:scoped?allCoverage.filter(item=>item?.[1]===event):allCoverage;
 const firstHalfFacts=allFacts.filter(item=>{
  const phase=String(item?.[9]??'').toLowerCase().replace(/[^a-z0-9]/g,'');
  return ['1','h1','1h','1sthalf','firsthalf','first','period1'].includes(phase)&&
   (!scoped||item?.[2]===event)&&(event!=='card'||!cardColor||item?.[7]===cardColor);
 }).map(item=>item.slice(0,10));
 const eventFacts=firstHalfMarket?firstHalfFacts:scoped?allFacts.filter(item=>{
  const kind=item?.[2];
  if(kind!==event)return false;
  return event!=='card'||!cardColor||item?.[7]===cardColor;
 }):allFacts;
 let result;
 if(halfScoped){
  result={source:row.half_time_source??null,
   home:row.verified_half_home_score??null,away:row.verified_half_away_score??null,
   signature:row.half_time_signature??null,
   firstSeenAt:row.half_time_first_seen_at??null,
   signatureFirstSeenAt:row.half_time_signature_first_seen_at??null,
   confirmedAt:row.half_time_confirmed_at??null,
   statistics:halfStatistics};
 }else if(firstHalfMilestone){
  // First-half race/next-event decisions are anchored to H1 incidents and
  // correction revision, not the cumulative match counters that continue in 2H.
  result={firstHalfFacts:eventFacts};
 }else if(event==='goal'){
  result={source:row.result_source??null,home:row.home_score??null,away:row.away_score??null,
   ...(contract?.half===1||contract?.kind==='half-total'||contract?.kind==='period-goal-total'
    ?{halfHome:row.half_home_score??null,halfAway:row.half_away_score??null}:{})};
 }else if(event==='corner'){
  result={source:row.result_source??null,home:row.corners_home??null,away:row.corners_away??null};
 }else if(event==='card'){
  const statistics=cardColor?
   {[cardColor]:allStatistics?.[cardColor]??null}:
   {yellow:allStatistics?.yellow??null,red:allStatistics?.red??null};
  result={source:row.result_source??null,home:row.cards_home??null,away:row.cards_away??null,statistics};
 }else if(scoped){
  result={source:row.result_source??null,statistics:allStatistics?.[event]??null};
 }else{
  result={
   source:row.result_source??null,home:row.home_score??null,away:row.away_score??null,
   halfHome:row.half_home_score??null,halfAway:row.half_away_score??null,
   cornersHome:row.corners_home??null,cornersAway:row.corners_away??null,
   cardsHome:row.cards_home??null,cardsAway:row.cards_away??null,
   statistics:allStatistics
  };
 }
 // Penalty markets are held against their own result scope. Include the
 // validated pre-shootout baseline so a later correction of the regular FT
 // score restarts verification instead of paying from stale shootout evidence.
 if(penaltyMarket){
  result={regularScore:{source:row.result_source??null,
    home:row.home_score??null,away:row.away_score??null,
    finishedAt:row.result_finished_at??null},
   penaltyShootout:{source:row.penalty_source??null,
    homeTeam:row.penalty_home_team??null,awayTeam:row.penalty_away_team??null,
    home:row.penalty_home_score??null,away:row.penalty_away_score??null,
    baseHome:row.penalty_base_home_score??null,baseAway:row.penalty_base_away_score??null,
    recordedAt:row.penalty_recorded_at??null}};
 }
 const live=parseJson(row.live_frame)??{};
 const framePair=firstHalfMarket?{}:event==='card'?
  (cardColor?{[cardColor+'Card']:live.teams?.[cardColor+'Card']}:
   {yellowCard:live.teams?.yellowCard,redCard:live.teams?.redCard}):
  scoped?{[event]:live.teams?.[event]}:live.teams??{};
 const liveFrame={
  source:halfScoped?'HALFTIME':firstHalfMilestone?'FIRST_HALF':live.source??null,
  teams:framePair,
  // A 2H score/counter change must not restart a completed 1H market's hold.
  // A Dashboard correction still restarts it, regardless of which phase it was logged in.
  dashboardCorrectionRevision:live.dashboardCorrectionRevision??null
 };
 return hash({
  proposedStatus:status,
  line:{
   marketKey:row.market_key,marketName:row.market_name,line:row.line,
   outcomeKey:row.outcome_key,outcomeName:row.outcome_name,period:row.period??null,
   acceptedContract:accepted,liveContract:contract,
   builderLegs:parseJson(row.builder_legs)
  },
  result,
  coverage:penaltyMarket||firstHalfMarket?[]:coverage,
  eventFacts:penaltyMarket?[]:eventFacts,
  liveFrame:penaltyMarket?{}:liveFrame
 });
}

/** Called inside the existing settlement transaction. Only mature proposals
 * leave this gate; every verification must use a newer Zizobet poll.
 */
export async function verifyAutomaticSettlementBatch(client,items,{
 now=Date.now(),holdMs=AUTO_SETTLEMENT_HOLD_MS,
 recheckMs=AUTO_SETTLEMENT_RECHECK_MS,maxGapMs=AUTO_SETTLEMENT_MAX_GAP_MS
}={}){
 const valid=(items??[]).filter(item=>item&&item.lineId&&item.ticketId&&
  ['WON','LOST','VOID'].includes(item.status));
 if(!valid.length)return [];
 const unique=new Map();
 for(const item of valid)unique.set(String(item.lineId),item);
 const batch=[...unique.values()];
 const ids=batch.map(item=>String(item.lineId));
 const {rows}=await client.query(CURRENT_EVIDENCE_SQL,[ids]);
 const byId=new Map(rows.map(row=>[String(row.id),row]));
 const ready=[];
 for(const item of batch){
  const id=String(item.lineId),row=byId.get(id);
  if(!row||String(row.ticket_id)!==String(item.ticketId))continue;
  const signature=evidenceSignature(row,item.status);
  const finalAt=row.result_finished_at==null?NaN:new Date(row.result_finished_at).getTime();
  const finalSource=String(row.result_source??'').toUpperCase();
  const persistedFinal=['ZIZOBET','ADMIN'].includes(finalSource)&&
   Number.isSafeInteger(Number(row.home_score))&&Number.isSafeInteger(Number(row.away_score))&&
   Number.isFinite(finalAt)&&finalAt<=Number(now)+5_000;
  const halfScoped=contractIsFirstHalf(row);
  const placedAt=row.placed_at==null?NaN:new Date(row.placed_at).getTime();
  const halfFirstSeen=row.half_time_first_seen_at==null?NaN:new Date(row.half_time_first_seen_at).getTime();
  const halfConfirmed=row.half_time_confirmed_at==null?NaN:new Date(row.half_time_confirmed_at).getTime();
  const persistedHalfTime=halfScoped&&
   ['ZIZOBET','ZIZOBET_DASHBOARD'].includes(String(row.half_time_source??'').toUpperCase())&&
   Number.isSafeInteger(Number(row.verified_half_home_score))&&
   Number.isSafeInteger(Number(row.verified_half_away_score))&&
   typeof row.half_time_signature==='string'&&row.half_time_signature.length>0&&
   Number.isFinite(placedAt)&&Number.isFinite(halfFirstSeen)&&Number.isFinite(halfConfirmed)&&
   placedAt<halfFirstSeen&&halfConfirmed<=Number(now)+5_000;
  const advanced=advanceAutoSettlementVerification(
   (await client.query('select * from app_auto_settlement_verification where line_id=$1 for update',[id])).rows[0]??null,
   {status:item.status,evidenceSignature:signature,sourceSeenAt:row.source_seen_at,
    persistedFinal:persistedFinal||persistedHalfTime,now,holdMs,recheckMs,maxGapMs}
  );
  const state=advanced.state;
  if(!state)continue;
  await client.query(`insert into app_auto_settlement_verification
   (line_id,ticket_id,match_id,proposed_status,evidence_signature,first_seen_at,
    last_verified_at,last_source_seen_at,verification_count,ready_at,updated_at)
   values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now())
   on conflict(line_id) do update set ticket_id=excluded.ticket_id,
    match_id=excluded.match_id,proposed_status=excluded.proposed_status,
    evidence_signature=excluded.evidence_signature,first_seen_at=excluded.first_seen_at,
    last_verified_at=excluded.last_verified_at,last_source_seen_at=excluded.last_source_seen_at,
    verification_count=excluded.verification_count,ready_at=excluded.ready_at,updated_at=now()`,
   [id,item.ticketId,row.match_id,state.proposed_status,state.evidence_signature,
    state.first_seen_at,state.last_verified_at,state.last_source_seen_at,
    state.verification_count,state.ready_at??null]);
  if(advanced.ready)ready.push(item);
 }
 return ready;
}
