import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {clear,upsert,applyInfo,getById} from '../server/match-store.mjs';
import {serializeMatch} from '../server/collector.mjs';

const matchId=7;
const now=Date.parse('2026-11-05T13:15:00Z');
const row=(over={})=>({
 match_id:matchId,sport_id:1,sport_tag:'football',
 category_id:1,category_slug:'premier-league',category_name:'Premier League',
 tournament_id:10,tournament_slug:'epl',tournament_name:'Premier League',
 competition_rank:1,home:'Home FC',away:'Away FC',service:'PREMATCH',
 start_at:'2026-11-05T12:00:00Z',is_hot:false,is_real:true,
 live_minute:null,phase:'pre',status:'scheduled',raw:{nativeId:matchId},
 ...over
});

const wbfcEvents=[
 {id:'wbfc-goal-23',type:'goal',team:'home',minute:23,minuteLabel:'23',
  seconds:1384,phase:'first-half',player:'Home Scorer',source:'winbeast-feedconstruct'},
 {id:'wbfc-yellow-45-plus-2',type:'yellow_card',team:'away',minute:47,minuteLabel:'47',
  providerMinuteLabel:'45+2',seconds:2810,phase:'first-half',player:'Away Player',
  cardColor:'yellow',source:'winbeast-feedconstruct'}
];

clear();
upsert([row()]);
const first=applyInfo({
 matchId,source:'WINBEAST_FEEDCONSTRUCT',homeScore:1,awayScore:0,
 matchTimeMs:75*60000+12000,matchTimeHasSeconds:true,
 providerClockAt:new Date(now).toISOString(),feedStatus:'LIVE',events:wbfcEvents
});
assert.ok(first);
assert.equal(getById(matchId).raw.eventTimelineSource,'winbeast-feedconstruct');
assert.deepEqual(getById(matchId).raw.eventTimeline.map(e=>e.minuteLabel),['23','47']);

const before=serializeMatch(getById(matchId),[],now);
assert.deepEqual(before.events.map(e=>e.minuteLabel),['23','47'],
 'the frontend/REST match detail carries provider event minutes, not the current scoreboard minute');
assert.equal(before.events[1].providerMinuteLabel,'45+2');
assert.equal(before.events[1].minute,47);
assert.equal(before.events[0].player,'Home Scorer');

// A subsequent Zizobet fixture + market refresh contains no sporting fields.
// The memory store must preserve the canonical timeline rather than clearing it.
upsert([row({service:'LIVE',status:'live',raw:{nativeId:matchId,bookmakerFixture:true}})]);
const after=serializeMatch(getById(matchId),[],now+1000);
assert.deepEqual(after.events.map(e=>e.id),['wbfc-goal-23','wbfc-yellow-45-plus-2'],
 'bookmaker fixture refreshes cannot erase or replace the Winbeast + FeedConstruct chronology');
assert.equal(getById(matchId).raw.eventTimelineSource,'winbeast-feedconstruct');
assert.equal(after.events[1].providerMinuteLabel,'45+2');
assert.equal(after.live,true);
assert.equal(after.score.home,1);
assert.equal(after.score.away,0);

// An odds/availability-only Zizobet info frame must not mutate the timeline.
applyInfo({matchId,hasOpenOdds:true,broadcastUrl:'https://example.invalid/live'});
assert.deepEqual(serializeMatch(getById(matchId),[],now+2000).events.map(e=>e.id),
 ['wbfc-goal-23','wbfc-yellow-45-plus-2']);
clear();
console.log('PASS sporting timeline retention: Winbeast + FeedConstruct 45+2 event chronology survives bookmaker fixture/odds refresh and cold match serialization');
