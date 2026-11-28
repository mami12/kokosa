import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {parseFotMobPayload} from '../server/stats-providers/match-recovery.mjs';
import {fotMobIncidents} from '../server/stats-providers/supplemental-incidents.mjs';

// FotMob provides display-only goal rows and card chronology, but no corner events.
// Its score fields never authorize financial goal settlement.
// Its score fields are used for fixture/counter reconciliation, never as goal
// chronology, scorer identity, halftime score, or goal-market evidence.
const summary={
 home:{score:1},away:{score:1},
 status:{reason:{short:'FT'}}
};
const details={
 header:{status:{finished:true,reason:{short:'FT'},scoreStr:'1-1'},
  teams:[{id:10,name:'Home'},{id:20,name:'Away'}]},
 general:{homeTeam:{id:10,name:'Home'},awayTeam:{id:20,name:'Away'}},
 content:{matchFacts:{events:{events:[
  {id:'g1',type:'Goal',isHome:true,time:'12',player:{id:1,name:'Goal Scorer'}},
  {id:'c1',type:'Corner',isHome:false,time:'22'},
  {id:'y1',type:'Card',isHome:true,time:'33',card:'Yellow'},
  {id:'f1',type:'Foul',isHome:false,time:'40'}
 ]}}}
};
const parsed=parseFotMobPayload(summary,details);
assert.equal(parsed.finished,true);
assert.equal(parsed.homeScore,1);
assert.equal(parsed.awayScore,1);
assert.equal('goalEvents' in parsed,false,'FotMob cannot expose a goal timeline to settlement');
assert.equal('halfHomeScore' in parsed,false,'FotMob cannot provide a halftime score');
assert.equal('halfAwayScore' in parsed,false,'FotMob cannot provide a halftime score');
assert.equal('scorers' in parsed,false,'FotMob cannot supply scorer identities');
assert.deepEqual(parsed.cornerEvents,[]);
assert.equal(parsed.cornerTimelineAvailable,false);
assert.deepEqual(parsed.cardEvents.map(e=>[e.team,e.minute,e.cardColor]),[['home',33,'yellow']]);
assert.equal(parsed.cornerTimelineAvailable,false);
assert.equal(parsed.cardTimelineAvailable,true);

const incidents=fotMobIncidents(details);
assert.deepEqual(incidents.map(e=>e.kind),['goal','card'],
 'The supplemental archive stores separately sourced display goals and cards');
assert.deepEqual([incidents.find(e=>e.kind==='goal')?.team,incidents.find(e=>e.kind==='goal')?.minute],['home',12]);
assert.equal(incidents.some(e=>e.kind==='corner'||e.kind==='foul'||e.kind==='shot'),false);
console.log('PASS FotMob display-only goal and card archive; no corner or financial goal evidence');
