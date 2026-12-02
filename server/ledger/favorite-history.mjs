import {query} from '../db.mjs';
import {teamStatisticsFromRow,statisticNumber} from '../match-statistics.mjs';

export const FINISHED_FAVORITE_RETENTION_MS=24*60*60*1000;

/** Read-only final match summaries, indexed by requested favorite IDs.
 * No odds, no wallet operations and no archived match is ever bettable.
 */
export function favoriteIds(value){
 const raw=Array.isArray(value)?value:String(value??'').split(',');
 return [...new Set(raw.map(v=>String(v).trim()).filter(v=>/^\d{1,16}$/.test(v)&&Number(v)>0&&Number.isSafeInteger(Number(v))))].slice(0,100);
}
const pair=(home,away)=>{
 const h=statisticNumber(home),a=statisticNumber(away);
 return h!==null&&a!==null?{home:h,away:a}:null;
};
const iso=value=>{
 const at=new Date(value??'').getTime();
 return Number.isFinite(at)?new Date(at).toISOString():null;
};
const parse=value=>{if(typeof value!=='string')return value;try{return JSON.parse(value);}catch{return null;}};
export function archivedFavorite(row,now=Date.now()){
 const end=iso(row.finished_at),at=end?Date.parse(end):NaN;
 if(!Number.isFinite(at)||at>now+60000||now-at>=FINISHED_FAVORITE_RETENTION_MS)return null;
 const snapshot=parse(row.snapshot)??{},raw=snapshot.raw??{};
 const score=pair(row.home_score,row.away_score);
 if(!score)return null;
 const fromFeed=teamStatisticsFromRow(snapshot);
 const zizobetHistory=parse(row.zizobet_history)??{};
 const primaryTimelineAvailable=typeof row.zizobet_timeline_signature==='string'&&row.zizobet_timeline_signature.trim().length>0;
 const finalStats=parse(row.statistics)??{},review=parse(row.statistics_review);
 const stats=name=>{
   if(review?.conflicts?.[name])return null;
   const consensus=review?.complete?review.consensus?.[name]:null;
   return pair(consensus?.home??finalStats?.[name]?.home??fromFeed.home?.[name],
     consensus?.away??finalStats?.[name]?.away??fromFeed.away?.[name]);
 };
 const cornerConsensus=review?.complete&&!review.conflicts?.corners?review.consensus?.corners:null;
 const corners=review?.conflicts?.corners?null:pair(
   cornerConsensus?.home??row.corners_home??zizobetHistory.corners?.home??fromFeed.home?.corners,
   cornerConsensus?.away??row.corners_away??zizobetHistory.corners?.away??fromFeed.away?.corners);
 const yellowCards=pair(zizobetHistory.yellowCards?.home,zizobetHistory.yellowCards?.away);
 const redCards=pair(zizobetHistory.redCards?.home,zizobetHistory.redCards?.away);
 const cards=review?.conflicts?.cards?null:pair(row.cards_home,row.cards_away);
 const sourceTimelineHints=Array.isArray(raw.eventTimeline)?raw.eventTimeline:[];
 const sourceEvents=!primaryTimelineAvailable&&sourceTimelineHints.length?sourceTimelineHints.filter(event=>
   event&&['home','away'].includes(event.team)&&Number.isInteger(Number(event.minute))&&
   Number(event.minute)>=0&&Number(event.minute)<=130&&
   ['goal','corner','yellow_card','red_card'].includes(event.type)):[];

 // The exact event stream shown to users is archived independently of the
 // final-result snapshot. Merge it here so late corners/cards survive FT even
 // when the provider removes its TimeLines from the next finished response.
 const archivedEvents=(Array.isArray(row.zizobet_events)?row.zizobet_events:[]).map(incident=>{
   const detail=parse(incident.detail)??{};
   const kind=String(incident.kind??'').toLowerCase();
   const rawType=String(detail.type??'').toLowerCase();
   const color=String(detail.cardColor??'').toLowerCase();
   const text=String(detail.text??'').toLowerCase();
   const red=color==='red'||rawType==='red_card'||/red|kuq/.test(text);
   const yellow=color==='yellow'||rawType==='yellow_card'||/yellow|verd/.test(text);
   const type=kind==='card'?(red?'red_card':yellow?'yellow_card':'card'):kind;
   const minute=Number(incident.minute);
   // An unclassified card must not be displayed as a yellow card by default.
   if(kind==='card'&&type==='card')return null;
   if(!['goal','corner','red_card','yellow_card'].includes(type)||
      !['home','away'].includes(incident.team)||
      !Number.isInteger(minute)||minute<0||minute>130)return null;
   const player=typeof detail.playerName==='string'?detail.playerName.trim():
     typeof detail.player==='string'?detail.player.trim():'';
   const fallbackText=type==='goal'?'Goal':type==='corner'?'Corner':
     type==='red_card'?'Red card':type==='yellow_card'?'Yellow card':'Card';
   return {
     id:String(incident.provider_event_id??''),
     matchId:String(row.match_id),type,minute,
     minuteLabel:String(detail.minuteLabel??minute),
     team:incident.team,text:detail.text||fallbackText,
     ...(player?{player}:{}),
     ...(incident.sequence!=null&&Number.isSafeInteger(Number(incident.sequence))?{sequence:Number(incident.sequence)}:{})
   };
 }).filter(Boolean);
 // Use snapshot data only to enrich an archived, still-active incident with a
 // scorer name. It cannot add an incident absent from the authoritative archive.
 const enrichedArchivedEvents=archivedEvents.map(event=>{
   const hint=event.id?sourceTimelineHints.find(candidate=>candidate&&
     String(candidate.id??'')===event.id&&candidate.type===event.type&&
     candidate.team===event.team&&Number(candidate.minute)===event.minute):null;
   const hintedPlayer=typeof hint?.player==='string'?hint.player.trim():'';
   return !event.player&&hintedPlayer?{...event,player:hintedPlayer}:event;
 });
 const seenEvents=new Set();
 const events=[...sourceEvents,...enrichedArchivedEvents].filter(event=>{
   const identity=event.id?String(event.id):
     [event.type,event.team,event.minute,event.minuteLabel,event.player??''].join('|');
   if(seenEvents.has(identity))return false;
   seenEvents.add(identity);return true;
 }).slice(0,300);
 // Completed historical goal evidence is display-only here. A partial list
 // must never be presented as an authoritative chronology of an FT fixture.
 const history=parse(row.event_evidence);
 const historicGoals=!primaryTimelineAvailable&&history?.complete===true&&history?.final===true&&
   history?.goalsAvailable===true&&
   ['apifootball','sportapi','goalapi','bsd','worldcup26','livescore','cloudbet'].includes(history.source)&&
   Array.isArray(history.events)&&history.events.length<=40?
   history.events.filter(e=>e.type==='goal'&&['home','away'].includes(e.team)&&
     Number.isInteger(Number(e.minute))&&Number(e.minute)>=0&&Number(e.minute)<=130):[];
 const historyConfirmed=historicGoals.filter(e=>e.team==='home').length===score.home&&
   historicGoals.filter(e=>e.team==='away').length===score.away&&
   new Set(historicGoals.map(e=>String(e.id))).size===historicGoals.length;
 if(historyConfirmed){
   const observed=new Set(events.filter(e=>e.type==='goal').map(e=>e.team+'|'+e.minute));
   for(const goal of historicGoals){
     const key=goal.team+'|'+goal.minute,player=typeof goal.player==='string'?goal.player.trim():'';
     const existing=events.find(e=>e.type==='goal'&&e.team===goal.team&&
       Number(e.minute)===Number(goal.minute));
     if(existing){
       if(player&&!existing.player){existing.player=player;existing.text='Goal: '+player;}
       continue;
     }
     if(observed.has(key))continue;
     events.push({id:'historical-'+goal.id,matchId:String(row.match_id),
       type:'goal',team:goal.team,minute:Number(goal.minute),
       minuteLabel:String(goal.minute)+(goal.injury?'+'+goal.injury:''),
       ...(player?{player}:{}),text:player?'Goal: '+player:'Goal'});
     observed.add(key);
   }
   events.sort((a,b)=>Number(a.minute)-Number(b.minute));
 }
 const startTime=iso(snapshot.start_at)??end;
 return {
   id:String(row.match_id),
   homeTeam:snapshot.home??row.home_team??'',
   awayTeam:snapshot.away??row.away_team??'',
   startTime,finishedAt:end,
   tournamentId:String(snapshot.tournament_id??''),
   tournament:{id:String(snapshot.tournament_id??''),name:snapshot.tournament_name??'',
     category:{id:String(snapshot.category_id??''),name:snapshot.category_name??''}},
   status:'ENDED',period:'FT',homeScore:score.home,awayScore:score.away,
   scoreAt:iso(snapshot.score_at)??end,phaseAt:end,updatedAt:end,snapshotAt:end,
   isSuspended:true,marketCount:0,markets:[],
   corners,cards,yellowCards,redCards,shots:stats('shots'),shotsOnTarget:stats('shotsOnTarget'),fouls:stats('fouls'),
   events,listingStale:false,
 };
}
export async function recentFinishedFavorites(ids,{runQuery=query,now=Date.now()}={}){
 const unique=favoriteIds(ids);
 if(!unique.length)return [];
 const result=await runQuery(`select r.match_id,r.home_team,r.away_team,r.home_score,r.away_score,
   r.corners_home,r.corners_away,r.cards_home,r.cards_away,r.statistics,r.finished_at,
   s.snapshot,sr.payload as statistics_review,e.payload as event_evidence,
   zh.details as zizobet_history,zh.timeline_signature as zizobet_timeline_signature
   from app_match_result r
   left join app_match_snapshot s on s.match_id=r.match_id
   left join app_stat_review sr on sr.match_id=r.match_id
   left join app_match_event_evidence e on e.match_id=r.match_id
   left join app_zizobet_match_history zh on zh.match_id=r.match_id
   where r.match_id=any($1::bigint[])
     and r.finished_at >= now()-interval '24 hours'
   order by r.finished_at desc`,[unique.map(Number)]);
 if(!result.rows.length)return [];
 const matchIds=result.rows.map(row=>Number(row.match_id));
 const incidents=await runQuery(`select match_id,kind,provider_event_id,team,minute,sequence,detail
   from app_zizobet_match_incident
   where match_id=any($1::bigint[]) and active=true
     and kind in ('goal','corner','card')
   order by match_id,minute,sequence nulls last,first_observed_at`,[matchIds]);
 const eventsByMatch=new Map();
 for(const incident of incidents.rows??[]){
   const key=String(incident.match_id);
   if(!eventsByMatch.has(key))eventsByMatch.set(key,[]);
   eventsByMatch.get(key).push(incident);
 }
 return result.rows.map(row=>archivedFavorite({
   ...row,zizobet_events:eventsByMatch.get(String(row.match_id))??[]
 },now)).filter(Boolean);
}
