import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {favoriteIds,archivedFavorite,recentFinishedFavorites,FINISHED_FAVORITE_RETENTION_MS} from '../server/ledger/favorite-history.mjs';
import {snapshotRow} from '../server/ledger/match-snapshots.mjs';

const now=Date.parse('2026-11-05T20:00:00Z');
const base={
 match_id:90001,home_team:'Home',away_team:'Away',home_score:2,away_score:1,
 finished_at:new Date(now-1000).toISOString(),
 statistics:{shotsOnTarget:{home:4,away:3}},
 zizobet_history:{corners:{home:9,away:4},yellowCards:{home:2,away:1},redCards:{home:0,away:1}},
 snapshot:{home:'Home',away:'Away',category_name:'Europe',tournament_name:'League',
  start_at:'2026-11-05T18:00:00Z',raw:{eventTimeline:[
   {id:'goal-home-16',type:'goal',minute:16,minuteLabel:'16',team:'home',player:'Malen, Donyell'},
   {id:'var-removed-goal',type:'goal',minute:33,minuteLabel:'33',team:'home'},
   {id:'goal-away-45',type:'goal',minute:45,minuteLabel:'45+2',team:'away',player:'Away scorer'},
  ]}},
};
const archived=archivedFavorite(base,now);
const secondaryFallback=archivedFavorite({...base,zizobet_timeline_signature:'primary-sig',event_evidence:{complete:true,final:true,goalsAvailable:true,
 source:'apifootball',events:[{id:'secondary-goal',type:'goal',team:'home',minute:12}]}},now);
assert.ok(!secondaryFallback.events.some(event=>String(event.id).startsWith('historical-')),
 'a present Zizobet archive blocks secondary-provider goal chronology');
assert.equal(archived.status,'ENDED');
assert.equal(archived.homeScore,2);
assert.equal(archived.awayScore,1);
assert.deepEqual(archived.shotsOnTarget,{home:4,away:3});
assert.deepEqual(archived.corners,{home:9,away:4});
assert.deepEqual(archived.yellowCards,{home:2,away:1});
assert.deepEqual(archived.redCards,{home:0,away:1});
assert.equal(archived.events.find(event=>event.id==='goal-away-45')?.minuteLabel,'45+2');
assert.deepEqual(archived.markets,[],'finished favorites must never offer odds');
assert.equal(archived.isSuspended,true);
assert.equal(FINISHED_FAVORITE_RETENTION_MS,24*60*60*1000,'finished matches are retained for exactly 24 hours');
assert.equal(archivedFavorite({...base,finished_at:new Date(now-FINISHED_FAVORITE_RETENTION_MS+1000).toISOString()},now)?.status,'ENDED');
assert.equal(archivedFavorite({...base,finished_at:new Date(now-FINISHED_FAVORITE_RETENTION_MS).toISOString()},now),null);
assert.equal(archivedFavorite({...base,finished_at:new Date(now-FINISHED_FAVORITE_RETENTION_MS-1000).toISOString()},now),null);
assert.equal(archivedFavorite({...base,finished_at:new Date(now-48*60*60*1000).toISOString()},now),null,
 'a finished favorite older than 24 hours is no longer exposed');
assert.equal(archivedFavorite({...base,home_score:null},now),null);
assert.equal(archivedFavorite({...base,statistics:{}},now).shotsOnTarget,null,
 'missing shots must remain unknown, never 0-0');

const stored=snapshotRow({match_id:90001,home:'Home',away:'Away',home_score:2,away_score:1,
 category_name:'Europe',tournament_name:'League',raw:{eventTimeline:base.snapshot.raw.eventTimeline}});
assert.equal(stored.tournament_name,'League');
assert.equal(stored.raw.eventTimeline.find(event=>event.id==='goal-away-45')?.minuteLabel,'45+2');
assert.deepEqual(favoriteIds('90001,invalid,90001,-3,90002'),['90001','90002']);
const incidents=[
 {match_id:90001,kind:'goal',provider_event_id:'goal-home-16',team:'home',minute:16,sequence:1,
  detail:{type:'goal',minuteLabel:'16'}},
 {match_id:90001,kind:'goal',provider_event_id:'goal-away-45',team:'away',minute:45,sequence:2,
  detail:{type:'goal',minuteLabel:'45+2',playerName:'Away scorer'}},
 {match_id:90001,kind:'corner',provider_event_id:'corner-54',team:'home',minute:54,sequence:3,
  detail:{type:'corner',minuteLabel:'54',playerName:'Corner taker'}},
 {match_id:90001,kind:'card',provider_event_id:'yellow-90-plus-4',team:'home',minute:94,sequence:2,
  detail:{type:'yellow_card',minuteLabel:'90+4',cardColor:'yellow',playerName:'Yellow recipient'}},
 {match_id:90001,kind:'card',provider_event_id:'unclassified-card',team:'home',minute:70,sequence:5,
  detail:{type:'card',minuteLabel:'70'}},
 {match_id:90001,kind:'card',provider_event_id:'red-90-plus-5',team:'away',minute:95,sequence:6,
  detail:{type:'red_card',minuteLabel:'90+5',cardColor:'red',playerName:'Red recipient'}},
 {match_id:90001,kind:'foul',provider_event_id:'foul-55',team:'away',minute:55,sequence:4,
  detail:{type:'foul',minuteLabel:'55',playerName:'Fouling player'}},
];
const sqls=[],queryIds=[];
const history=await recentFinishedFavorites(['90001'],{
 now,runQuery:async (statement,params)=>{
  sqls.push(statement);queryIds.push(params[0]);
  return /app_zizobet_match_incident/.test(statement)?{rows:incidents}:{rows:[{...base,zizobet_timeline_signature:'primary-sig'}]};
 }
});
assert.deepEqual(queryIds,[[90001],[90001]]);
assert.match(sqls[0],/finished_at >= now\(\)-interval '24 hours'/);
assert.match(sqls[0],/left join app_zizobet_match_history zh on zh\.match_id=r\.match_id/);
assert.match(sqls[0],/zh\.timeline_signature as zizobet_timeline_signature/);
assert.match(sqls[1],/kind in \('goal','corner','card'\)/);
assert.equal(history.length,1);
assert.deepEqual(history[0].events.map(event=>event.type),[
 'goal','goal','corner','yellow_card','red_card'
]);
assert.equal(history[0].events.find(event=>event.type==='corner')?.minuteLabel,'54');
assert.equal(history[0].events.find(event=>event.id==='goal-home-16')?.player,'Malen, Donyell',
 'snapshot scorer names can enrich only still-active archived incidents');
assert.equal(history[0].events.find(event=>event.id==='goal-away-45')?.player,'Away scorer');
assert.ok(!history[0].events.some(event=>event.id==='var-removed-goal'),
 'a VAR-removed event from the stale snapshot is not resurrected');
assert.ok(!history[0].events.some(event=>event.id==='unclassified-card'||event.type==='card'),
 'unclassified cards are not mislabeled as yellow');
assert.equal(history[0].events.find(event=>event.type==='yellow_card')?.minuteLabel,'90+4');
assert.equal(history[0].events.find(event=>event.type==='red_card')?.minuteLabel,'90+5');
assert.ok(!history[0].events.some(event=>event.type==='foul'),'fouls are not included in the finished event timeline');
console.log('PASS finished favorites: 24-hour cutoff, primary Zizobet chronology authority, VAR removals, actor enrichment, goals/corners/cards, no unknown cards/fouls/odds');
