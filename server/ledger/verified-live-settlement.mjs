/**
 * Two independent PRIMARY-feed observations are required before committing a
 * previously proposed LIVE decision. Never decide from AiScore discovery JSON,
 * an unresolved recovery gap, a browser label or a stale single observation.
 *
 * The existing atomic updatePendingLine/recalcTicket financial path is reused,
 * default-on for independently confirmed provider milestones; deployments may
 * explicitly pause real payouts with LIVE_VERIFIED_AUTO_SETTLEMENT_ENABLED=false.
 */
import {query} from '../db.mjs';
import {gradeLiveContract,gradeFromAcceptedCounters} from './live-contract-rules.mjs';
import {isPlayerOfferMarket} from '../market-policy.mjs';
import {yellowRedCardReviewExistsSql} from './card-manual-review.mjs';

export const VERIFIED_LIVE_PROPOSALS_SQL=String.raw`
select p.line_id,p.match_id,p.proposed_status,p.payload,p.updated_at as preview_at,
       ${yellowRedCardReviewExistsSql('l.match_id')} as yellow_red_card_manual_review,
       l.ticket_id,l.live_contract,l.market_name,l.accepted_contract,l.builder_legs,t.placed_at,
       f.payload as provider_frame,f.observed_at as frame_at,
       c.last_seen_at as second_seen_at,
       exists(select 1 from app_live_event_recovery g
              where g.match_id=l.match_id and g.status='AWAITING_BACKUP_API'
                and l.id=any(g.line_ids)) as open_recovery_gap
from app_live_settlement_preview p
join app_ticket_line l on l.id=p.line_id
join app_ticket t on t.id=l.ticket_id
left join lateral (
  select payload,observed_at from app_live_event_frame
  where match_id=l.match_id order by observed_at desc,id desc limit 1
) f on true
left join app_live_event_cursor c on c.match_id=l.match_id
where t.status='PENDING' and l.status='PENDING'
  and l.live_contract is not null
  and not exists(select 1 from app_settlement_override o where o.line_id=l.id)
  and ($2::bigint is null or l.match_id=$2)
order by p.updated_at,p.line_id limit $1
`;

const obj=value=>{
 try{return typeof value==='string'?JSON.parse(value):value;}catch{return null;}
};
const millis=value=>{
 const n=value==null?NaN:new Date(value).getTime();
 return Number.isFinite(n)?n:NaN;
};
export function primaryLiveDecision(contract,frame){
 if(!contract||!frame)return null;
 const dashboard=frame.source==='zizobet-dashboard'&&frame.dashboardObservation===true;
 if(frame.source!=='zizobet'&&!dashboard)return null;
 // FeedConstruct supplies the event chronology for every live decision. The
 // accepted quote baseline prevents pre-purchase events from winning a new bet.
 const timed=['window','window-total','nth-time'].includes(contract.kind)&&contract.entryBaseline!=null;
 const timeline=gradeLiveContract(contract,frame,{ended:frame.ended===true});
 const delta=gradeFromAcceptedCounters(contract,frame);
 if(timeline&&delta&&timeline!==delta)return null;
 const decision=timeline??delta;
 return decision==='WON'||decision==='LOST'?decision:null;
}

const oldFrameHasYellowRed=row=>{
 const payload=obj(row?.payload);
 return payload?.frame?.hasYellowRed===true||payload?.frame?.yellowRedCardManualReview===true;
};
const currentFrameHasYellowRed=row=>{
 const frame=obj(row?.provider_frame);
 return frame?.hasYellowRed===true||frame?.yellowRedCardManualReview===true;
};
/** Return a financial-grade decision only after a separate later provider poll. */
export function verifiedSecondLiveDecision(row,{now=Date.now}={}){
 if(row?.open_recovery_gap===true||!row||isPlayerOfferMarket(row))return null;
 const old=obj(row.payload),contract=obj(row.live_contract),current=obj(row.provider_frame);
 if(contract?.event==='card'&&(
    row.yellow_red_card_manual_review===true||
    oldFrameHasYellowRed(row)||
    obj(row.payload)?.frame?.hasYellowRed===true||
    currentFrameHasYellowRed(row)
 ))return null;
 const oldFrame=old?.frame;
 if(!contract||!oldFrame||!current||!old?.contract||
    JSON.stringify(contract)!==JSON.stringify(old.contract))return null;
 const primaryFrames=oldFrame.source==='winbeast-feedconstruct'&&
  current.source==='winbeast-feedconstruct'&&
  oldFrame.mappingVerified===true&&current.mappingVerified===true&&
  oldFrame.scoreVerified===true&&current.scoreVerified===true&&
  oldFrame.timelineComplete===true&&current.timelineComplete===true;
 if(!primaryFrames)return null;
 if(Number(oldFrame.correctionRevision??0)!==Number(current.correctionRevision??0))return null;
 if(contract?.event==='card'&&(
   oldFrame.hasYellowRed===true||current.hasYellowRed===true||
   oldFrame.yellowRedCardManualReview===true||current.yellowRedCardManualReview===true
 ))return null;

 const timedKinds=['window','window-total','nth-time'].includes(contract.kind);
 const timed=timedKinds&&contract.entryBaseline!=null;
 // A LIVE timed quote must carry its frozen acceptance counters. Without them,
 // the old timeline could contain an incident from before the purchase.
 if(timedKinds&&!timed)return null;
 const baselineDriven=timed||['sequence','race','half-race','half-next-event'].includes(contract.kind);
 const firstHalfTotal=['half-total','period-goal-total'].includes(contract.kind)&&contract.half===1;
 const supported=['sequence','race','half-race','half-next-event','half-total','period-goal-total','window','window-total','nth-time','interval-result',
  'over','under','exact','range','atLeast','team-total-goals'];
 if(!supported.includes(contract.kind)||!(timed?['goal','corner','card','foul']:['goal','corner','card']).includes(contract.event))return null;
 if(baselineDriven){
  const base=timed?contract.entryBaseline:contract.baseline;
  if(!base||!['home','away'].every(side=>Number.isSafeInteger(base[side])&&base[side]>=0))return null;
 }
 if(timed&&(!Number.isFinite(contract.entryClockMinute)||!Number.isFinite(contract.from)||
    !Number.isFinite(contract.to)||contract.entryClockMinute<contract.from||
    contract.entryClockMinute>=contract.to+1))return null;

 const placed=millis(row.placed_at),first=millis(old.frameAt);
 const stored=millis(row.preview_at),latest=millis(row.frame_at),second=millis(row.second_seen_at);
 if(![placed,first,stored,latest,second,now].every(Number.isFinite))return null;
 if(first<placed||stored<first||latest<first||latest>second||second<stored+300000||
    second>now+5000||now-second>60000||now-stored>420000||now-latest>60000)return null;

 const pairValid=pair=>pair&&['home','away'].every(side=>Number.isSafeInteger(pair[side])&&pair[side]>=0);
 const countersConsistent=(before,after)=>{
  if(!pairValid(before)||!pairValid(after))return false;
  return ['home','away'].every(side=>baselineDriven?
   before[side]===after[side]:after[side]>=before[side]);
 };
 if(contract.cardColor!=null){
  if(contract.event!=='card'||!['yellow','red'].includes(contract.cardColor)||
     oldFrame.cardColorsVerified!==true||current.cardColorsVerified!==true)return null;
  const field=contract.cardColor+'Card';
  if(!countersConsistent(oldFrame.teams?.[field],current.teams?.[field]))return null;
 }else if(!countersConsistent(oldFrame.teams?.[contract.event],current.teams?.[contract.event]))return null;
 if(!Number.isFinite(oldFrame.clock)||!Number.isFinite(current.clock)||current.clock<oldFrame.clock)return null;
 const halfScoped=['half-race','half-next-event'].includes(contract.kind);
 const firstFrameSecondHalf=oldFrame.phase==='second'||
  oldFrame.phase!=='first'&&oldFrame.clock>=46;
 const oldFrameAmbiguousHalfBoundary=oldFrame.clock>=45&&oldFrame.clock<46&&oldFrame.phase!=='first';
 if(halfScoped&&(!Number.isFinite(oldFrame.clock)||
    contract.half===1&&(firstFrameSecondHalf||oldFrameAmbiguousHalfBoundary)||
    contract.half===2&&!firstFrameSecondHalf))return null;
 if(firstHalfTotal&&(firstFrameSecondHalf||oldFrameAmbiguousHalfBoundary))return null;

 const firstDecision=primaryLiveDecision(contract,oldFrame);
 const secondDecision=primaryLiveDecision(contract,current);
 if(!['WON','LOST'].includes(firstDecision)||firstDecision!==row.proposed_status)return null;
 if(!baselineDriven){
  if(firstHalfTotal&&Number(current.clock)>=45)return firstDecision===row.proposed_status?firstDecision:null;
  return secondDecision===firstDecision?firstDecision:null;
 }

 const firstDelta=gradeFromAcceptedCounters(contract,oldFrame);
 const secondDelta=gradeFromAcceptedCounters(contract,current);
 if(!['WON','LOST'].includes(firstDelta))return null;
 const crossedTimedEnd=timed&&Number(current.clock)>Number(contract.to)&&
  Number(oldFrame.clock)<=Number(contract.to);
 const currentClock=Number(current.clock);
 const currentFrameSecondHalf=current.phase==='second'||current.phase!=='first'&&currentClock>=46;
 const crossedHalfEnd=halfScoped&&contract.half===1&&
  (currentFrameSecondHalf||currentClock>=45);
 if(crossedTimedEnd||crossedHalfEnd){
  if(secondDelta!==null)return null;
  return firstDecision===firstDelta?firstDelta:null;
 }
 if(secondDelta!==firstDelta||secondDecision!==firstDelta)return null;
 return firstDelta;
}
/**
 * Controlled real writes. A failed/retried wallet update remains exactly-once via
 * the existing row-locked settlement transaction.
 */
export async function settleVerifiedLiveProposals({
 runQuery=query,updateLine,closeTicket,enabled=process.env.LIVE_VERIFIED_AUTO_SETTLEMENT_ENABLED!=='false',
 now=Date.now,limit=400,matchId=null
}={}){
 if(!enabled)return {enabled:false,examined:0,graded:0,closed:[]};
 if(typeof updateLine!=='function'||typeof closeTicket!=='function')
   throw new Error('Settlement writers required');
 const cap=Math.max(1,Math.min(1000,Math.trunc(Number(limit)||400)));
 const scopedMatchId=matchId==null?null:Number(matchId);
 const {rows}=await runQuery(VERIFIED_LIVE_PROPOSALS_SQL,[cap,scopedMatchId]);
 const ticketIds=new Set();
 let graded=0;
 for(const row of rows){
  const decision=verifiedSecondLiveDecision(row,{now:now()});
  if(!decision)continue;
  if(await updateLine(row.line_id,decision,row.ticket_id)){
   graded++;
   ticketIds.add(row.ticket_id);
  }
 }
 const closed=[];
 for(const ticketId of ticketIds){
  const value=await closeTicket(ticketId);
  if(value)closed.push(value);
 }
 return {enabled:true,examined:rows.length,graded,closed};
}
