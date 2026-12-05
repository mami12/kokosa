import {createStatsService} from './service.mjs';
import {eventWatchIds,saveEventEvidence,loadEventEvidence} from '../ledger/event-evidence.mjs';
import {getMatchById,getMatches} from '../matches.mjs';
import {matchSnapshots} from '../ledger/match-snapshots.mjs';
import {persistHistoricalGoalFacts} from '../ledger/historical-event-facts.mjs';
import {persistHistoricalTimedEvents} from '../ledger/historical-timed-events.mjs';
import {storeWinbeastFeedConstructResult} from '../ledger/results.mjs';
async function saveStats(id,evidence){
 const old=await loadEventEvidence(id),bySource=new Map();
 for(const item of [old,...(old?.alternatives??[]),evidence].filter(Boolean)){
  const {alternatives,...snapshot}=item;bySource.set(snapshot.source,snapshot);
 }
 const alternatives=[...bySource.values()].filter(x=>x.source!==evidence.source).slice(-4);
 return saveEventEvidence(id,{...evidence,alternatives});
}
export const statsProviders=createStatsService({getEventWatchIds:eventWatchIds,saveEvidence:saveStats,
 persistGoalFacts:(matchId,evidence)=>persistHistoricalGoalFacts(matchId,evidence),
 persistTimedFacts:(matchId,evidence)=>persistHistoricalTimedEvents(matchId,evidence),
 storeVerifiedResult:(matchId,evidence)=>storeWinbeastFeedConstructResult(matchId,evidence),
 loadMatch:getMatchById,loadSnapshots:ids=>matchSnapshots.load(ids),
 getLiveMatchRows:async()=>{
  const rows=await getMatches({catalog:true,includeEnded:true});
  const now=Date.now(),lookback=4*60*60*1000;
  return rows.filter(row=>{
   if(String(row.feed_status_source??'').toLowerCase()==='winbeast-feedconstruct'&&
      String(row.feed_status??'').toUpperCase()==='FT')return false;
   if(String(row.service??'').toUpperCase()==='LIVE')return true;
   const kickoff=new Date(row.start_at??0).getTime();
   return String(row.service??'').toUpperCase()==='PREMATCH'&&
    Number.isFinite(kickoff)&&kickoff<=now&&kickoff>=now-lookback;
  });
 }});
