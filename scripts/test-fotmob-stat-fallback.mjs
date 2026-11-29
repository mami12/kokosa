import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {parseFotMobPayload} from '../server/stats-providers/match-recovery.mjs';
import {validateHistoricalTimedEvents} from '../server/ledger/historical-timed-events.mjs';

const summary={status:{scoreStr:'2 - 1',finished:true},home:{score:2},away:{score:1}};
const details={
 header:{status:{finished:true,reason:{short:'Full-time'},scoreStr:'2 - 1'}},
 content:{stats:{Periods:{All:{stats:[
  {title:'Cards',stats:[
   {title:'Yellow Cards',stats:['2','1']},
   {title:'Red Cards',stats:['1','0']}
  ]},
  {title:'Shots',stats:[
   {title:'Total Shots',stats:['12','8']},
   {title:'Shots on Target',stats:['5','3']}
  ]}
 ]}}}}
};
const parsed=parseFotMobPayload(summary,details);
const partialDetailsStatus=parseFotMobPayload(
 {status:{finished:true,scoreStr:'2 - 1'},home:{score:2},away:{score:1}},
 {header:{status:{reason:{short:'Full-time'},scoreStr:'2 - 1'}}}
);
assert.equal(partialDetailsStatus.finished,true,
 'A partial details status must not shadow the independent finished date-list status');
const extended=parseFotMobPayload(
 {status:{finished:true,scoreStr:'2 - 1',reason:{short:'After penalties'}}},
 {header:{status:{finished:true,scoreStr:'2 - 1'}}}
);
assert.equal(extended.finished,false,
 'An explicit extra-time or penalty label must override a generic FT flag');

const aetFixture={
 status:{scoreStr:'1 - 1',finished:true,reason:{short:'After Extra Time'}},
 home:{score:1},away:{score:1}
};
const aetDetails={
 header:{status:{finished:true,reason:{short:'AET'},scoreStr:'1 - 1'}},
 content:{matchFacts:{events:{events:[
  {type:'Corner',eventId:'aet-corner-105',isHome:true,time:'105'},
  {eventType:'Yellow Card',eventId:'aet-card-120',isHome:false,time:'120',period:'Second Half',player:{id:45,name:'AET Booked'}}
 ]}},stats:{Periods:{All:{stats:[
  {title:'Corners',stats:['1','0']},
  {title:'Cards',stats:[
   {title:'Yellow Cards',stats:['0','1']},
   {title:'Red Cards',stats:['0','0']}
  ]}
 ]}}}}
};
const aet=parseFotMobPayload(aetFixture,aetDetails);
assert.equal(aet.finished,false,'AET is not the normal-time full-time status');
assert.equal(aet.timelineFinished,true,'AET is a completed match timeline');
assert.equal(aet.timelineThroughMinute,120,'AET coverage extends through the 120th minute');
assert.deepEqual(aet.cornerEvents.map(event=>[event.minute,event.phase]),[[105,'AET']]);
assert.deepEqual(aet.cardEvents.map(event=>[event.minute,event.phase,event.cardColor]),[[120,'AET','yellow']]);
assert.ok(validateHistoricalTimedEvents({
 source:'fotmob',kind:'corner',final:true,complete:true,timelineAvailable:aet.cornerTimelineAvailable,
 homeCount:1,awayCount:0,throughMinute:aet.timelineThroughMinute,events:aet.cornerEvents
 }),'A 105th-minute AET corner can be verified against explicit totals');
assert.ok(validateHistoricalTimedEvents({
 source:'fotmob',kind:'card',final:true,complete:true,timelineAvailable:aet.cardTimelineAvailable,
 homeCount:0,awayCount:1,throughMinute:aet.timelineThroughMinute,events:aet.cardEvents
 }),'A 120th-minute AET card can be verified against explicit totals');

assert.equal(parsed.finished,true);
assert.deepEqual(parsed.yellowCards,{home:2,away:1});
assert.deepEqual(parsed.redCards,{home:1,away:0});
assert.deepEqual([parsed.cardsHome,parsed.cardsAway],[3,1],
 'total cards can be used only when both final yellow and red counts are independently present');
const partial=parseFotMobPayload(summary,{
 ...details,
 content:{stats:{Periods:{All:{stats:[
  {title:'Cards',stats:[{title:'Yellow Cards',stats:['2','1']}]}
 ]}}}}
});
assert.deepEqual(partial.yellowCards,{home:2,away:1});
assert.equal(partial.redCards,null);
assert.equal(partial.cardsHome,null);
assert.equal(partial.cardsAway,null,
 'a missing red-card category is not silently treated as zero');
// Real FotMob-shaped full-match payload: nested stat groups, percentage strings and stoppage-time incidents.
const fixture={
 status:{scoreStr:'1 - 0',finished:true},
 home:{score:1},away:{score:0}
};
const liveDetails={
 header:{status:{finished:true,reason:{short:'Full-time'},scoreStr:'1 - 0'}},
 content:{
  matchFacts:{events:{events:[
   {type:'Goal',eventId:101,isHome:true,time:'14',player:{id:10,name:'Home Scorer'},ownGoal:false},
   {type:'Corner',eventId:102,isHome:true,time:'45+3'},
   {type:'Corner',eventId:103,isHome:true,time:'90+4'},
   {type:'Card',eventId:104,isHome:true,time:'20',card:'Yellow',player:{id:11,name:'Booked Home'}},
   {type:'Card',eventId:105,isHome:false,time:'85',card:'Red',player:{id:12,name:'Sent Off Away'}}
  ]}},
  stats:{Periods:{All:{stats:[
   {title:'Corners',stats:['2','0']},
   {title:'Cards',stats:[
    {title:'Yellow Cards',stats:['1','0']},
    {title:'Red Cards',stats:['0','1']}
   ]},
   {title:'Shots',stats:[
    {title:'Total Shots',stats:['12','7']},
    {title:'Shots on Target',stats:['5','2']}
   ]},
   {title:'Fouls',stats:['9','13']},
   {title:'Goal Kicks',stats:['8','6']},
   {title:'Possession',stats:['61%','39%']}
  ]}}}
 }
};
const actual=parseFotMobPayload(fixture,liveDetails);
assert.equal(actual.finished,true);
assert.deepEqual([actual.homeScore,actual.awayScore],[1,0]);
assert.deepEqual([actual.cornersHome,actual.cornersAway],[2,0]);
assert.deepEqual(actual.yellowCards,{home:1,away:0});
assert.deepEqual(actual.redCards,{home:0,away:1});
assert.deepEqual([actual.cardsHome,actual.cardsAway],[1,1]);
assert.deepEqual(actual.statistics.shots,{home:12,away:7});
assert.deepEqual(actual.statistics.shotsOnTarget,{home:5,away:2});
assert.deepEqual(actual.statistics.fouls,{home:9,away:13});
assert.deepEqual(actual.statistics.goalKicks,{home:8,away:6},
 'FotMob goal-kick totals are parsed as statistics, not event chronology or goals');
assert.deepEqual(actual.statistics.possession,{home:61,away:39},
 'FotMob percentage strings such as 61% are parsed instead of discarded');
assert.equal('goalEvents' in actual,false,'FotMob does not expose goal chronology to settlement');
assert.equal('halfHomeScore' in actual,false,'FotMob does not supply half-time scores');
assert.equal(actual.cornerTimelineAvailable,true);
assert.deepEqual(actual.cornerEvents.map(event=>[event.team,event.minute,event.injury]),
 [['home',45,3],['home',90,4]]);
assert.equal(actual.cardTimelineAvailable,true);
assert.equal(actual.cardEvents.length,2,
 'FotMob provides separate timed corner and card event lists');
const verifiedCorners=validateHistoricalTimedEvents({
 source:'fotmob',kind:'corner',final:true,complete:true,timelineAvailable:actual.cornerTimelineAvailable,
 homeCount:2,awayCount:0,homeScore:1,awayScore:0,events:actual.cornerEvents
});
assert.ok(verifiedCorners,
 'FotMob corner chronology becomes settlement evidence only when its timed events reconcile with its explicit team totals');
const verifiedCards=validateHistoricalTimedEvents({
 source:'fotmob',kind:'card',final:true,complete:true,timelineAvailable:true,
 homeCount:1,awayCount:1,homeScore:1,awayScore:0,events:actual.cardEvents
});
assert.ok(verifiedCards,'Card colors and team totals must reconcile before settlement');
const noEventFixture={status:{scoreStr:'0 - 0',finished:true},home:{score:0},away:{score:0}};
const noEventDetails={
 header:{status:{finished:true,reason:{short:'Full-time'},scoreStr:'0 - 0'}},
 content:{matchFacts:{events:{events:[]}},stats:{Periods:{All:{stats:[
  {title:'Corners',stats:['0','0']},
  {title:'Cards',stats:[
   {title:'Yellow Cards',stats:['0','0']},
   {title:'Red Cards',stats:['0','0']}
  ]}
 ]}}}}
};
const noEvents=parseFotMobPayload(noEventFixture,noEventDetails);
assert.equal(noEvents.cornerTimelineAvailable,true);
assert.equal(noEvents.cardTimelineAvailable,true);
assert.ok(validateHistoricalTimedEvents({
 source:'fotmob',kind:'corner',final:true,complete:true,timelineAvailable:noEvents.cornerTimelineAvailable,
 homeCount:0,awayCount:0,events:noEvents.cornerEvents
}),'An explicitly present empty event list plus explicit 0-0 counters verifies no corners');
assert.ok(validateHistoricalTimedEvents({
 source:'fotmob',kind:'card',final:true,complete:true,timelineAvailable:true,
 homeCount:0,awayCount:0,events:[]
}),'An explicitly present empty event list and explicit 0-0 card counters verify no cards');

console.log('PASS FotMob final yellow/red facts remain separate; aggregate cards require both explicit categories');
