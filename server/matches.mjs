/**
 * Match store facade.
 *
 * MATCH_STORE=memory (default) keeps the match list in RAM (server/match-store.mjs) so the
 * whole board keeps working when the database is unreachable. MATCH_STORE=db routes the same
 * calls to the Postgres driver again (previous behaviour, kept for rollback and comparison).
 *
 * Callers import from here instead of ./db.mjs, so switching is a single env var.
 */
import { config } from './config.mjs';
import * as memory from './match-store.mjs';
import * as db from './db.mjs';
import {isSyntheticFootballMatch} from './football-competitions.mjs';
import {splitByKickoff,DEFAULT_SOON_MS} from './subscribe-plan.mjs';

const inMemory = () => config.matchStore !== 'db';

const driver=()=>inMemory()?memory:db;
const safeRows=rows=>(Array.isArray(rows)?rows:[]).filter(row=>!isSyntheticFootballMatch(row));
const idKey=id=>String(Number(id));
export async function upsertMatches(rows, chunkSize = 150) {
  const source=Array.isArray(rows)?rows:[];
  const rejected=source.filter(isSyntheticFootballMatch).map(row=>row.match_id);
  const accepted=safeRows(source);
  if(rejected.length){
    if(inMemory())memory.removeMatches(rejected);
    else await db.deactivateMatches(rejected);
  }
  return inMemory()?memory.upsert(accepted):db.upsertMatches(accepted,chunkSize);
}

export async function getMatches(opts = {}) {
  // Remove old in-memory rows and deactivate old database rows that were
  // written before synthetic filtering was enforced.
  if(inMemory())memory.removeSyntheticMatches();
  const rows=await driver().getMatches({...opts,catalog:true});
  const rejected=(rows??[]).filter(isSyntheticFootballMatch);
  if(rejected.length&&!inMemory())
    await db.deactivateMatches(rejected.map(row=>row.match_id));
  const filtered=(rows??[]).filter(row=>!isSyntheticFootballMatch(row));
  if(opts.catalog===true)return filtered;
  const offset=Math.max(0,Math.trunc(Number(opts.offset)||0));
  const limit=Math.max(1,Math.min(2000,Math.trunc(Number(opts.limit)||500)));
  return filtered.slice(offset,offset+limit);
}

export async function expireStaleMatches(graceSeconds = 150) {
  return inMemory() ? memory.expireStale(graceSeconds) : db.expireStaleMatches(graceSeconds);
}

export async function getMatchById(matchId) {
  const row=inMemory()?memory.getById(matchId):await db.getMatchById(matchId);
  if(!row)return null;
  if(isSyntheticFootballMatch(row)){
    if(inMemory())memory.removeMatches([matchId]);
    else await db.deactivateMatches([matchId]);
    return null;
  }
  return row;
}

export async function getLeagues() {
  const rows=await getMatches({catalog:true,includeEnded:true});
  const groups=new Map();
  for(const match of rows){
    const slug=match.category_slug??'';
    let group=groups.get(slug);
    if(!group){
      group={slug,name:match.category_name??null,live:0,prematch:0,total:0,
        competition_rank:match.competition_rank==null?100:Number(match.competition_rank)};
      groups.set(slug,group);
    }
    group.competition_rank=Math.min(group.competition_rank,
      match.competition_rank==null?100:Number(match.competition_rank));
    if(match.service==='LIVE')group.live++;
    else if(match.service==='PREMATCH')group.prematch++;
    group.total++;
  }
  return [...groups.values()].sort((a,b)=>a.competition_rank-b.competition_rank||
    b.live-a.live||b.total-a.total);
}

export async function getCounts() {
  const [rows,base]=await Promise.all([
    getMatches({catalog:true,includeEnded:true}),
    driver().getCounts()
  ]);
  return {
    live:rows.filter(row=>row.service==='LIVE'&&row.status!=='ended').length,
    prematch:rows.filter(row=>row.service==='PREMATCH'&&row.status!=='ended').length,
    finished:rows.filter(row=>row.status==='ended').length,
    updatedAt:base?.updatedAt??base?.updated_at??null
  };
}

export async function getSubscriptionIds(opts = {}) {
  const [rows,base]=await Promise.all([
    getMatches({catalog:true,includeEnded:true}),
    driver().getSubscriptionIds(opts)
  ]);
  const at=Date.now(),feedEvidenceMs=Math.max(0,Number(opts.feedEvidenceMs)||900000);
  const liveRows=rows.filter(row=>row.service==='LIVE'&&
    (row.status!=='ended'||new Date(row.clock_at??0).getTime()>=at-feedEvidenceMs))
    .sort((a,b)=>new Date(a.start_at??0)-new Date(b.start_at??0));
  const prematchRows=rows.filter(row=>row.service==='PREMATCH'&&row.status!=='ended')
    .sort((a,b)=>new Date(a.start_at??0)-new Date(b.start_at??0));
  const cap=(list,value)=>Number(value)>0?list.slice(0,Math.floor(Number(value))):list;
  const live=cap(liveRows,opts.liveLimit??0).map(row=>row.match_id);
  const prematch=cap(prematchRows,opts.prematchLimit??0).map(row=>row.match_id);
  const kickoff=Object.fromEntries(prematchRows.map(row=>[row.match_id,new Date(row.start_at??0).getTime()]));
  const groups=splitByKickoff(prematch,kickoff,{soonMs:opts.soonMs??DEFAULT_SOON_MS});
  const allowedIds=new Set(rows.map(row=>idKey(row.match_id)));
  return {
    live,prematch,prematchSoon:groups.soon,prematchLater:groups.later,
    full:(base?.full??[]).filter(id=>allowedIds.has(idKey(id)))
  };
}

export async function knownMatchIds(ids = []) {
  const existing=inMemory()?memory.knownIds(ids):await db.knownMatchIds(ids);
  const safe=new Set((await getMatches({catalog:true,includeEnded:true})).map(row=>idKey(row.match_id)));
  return new Set([...existing].filter(id=>safe.has(idKey(id))));
}

export async function applyMatchInfo(info) {
  return inMemory() ? memory.applyInfo(info) : db.applyMatchInfo(info);
}

export async function getFeedFreshness(olderThanSeconds = 90) {
  return inMemory() ? memory.getFeedFreshness(olderThanSeconds) : db.getFeedFreshness(olderThanSeconds);
}

/** stats for /health (the DB driver has no in-process view, hence the shape difference) */
export function matchStats() {
  return inMemory() ? { ...memory.stats(), mode: config.matchStore } : { mode: config.matchStore };
}

/**
 * Asks the push subscription to include this match in the full-market slice for a while
 * (corners, cards, every total). Memory store only: the DB driver keeps no subscription state.
 */
export function boostMatch(matchId, ttlMs) {
  return inMemory() ? memory.boost(matchId, ttlMs) : false;
}
