import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {dedupeSupplementalTimelineAgainstPrimary} from '../server/ledger/manual-review-queue.mjs';
import {buildCanonicalMatchState} from '../server/ledger/canonical-match-state.mjs';

const primary=[
 {id:'z-goal',provider:'zizobet',kind:'goal',team:'home',minute:90,addedMinute:3,
  seconds:5620,playerName:'Inter Scorer',phase:'second_half',verified:true},
 {id:'z-corner-a',provider:'zizobet',kind:'corner',team:'home',minute:60,seconds:3600,verified:true},
 {id:'z-corner-b',provider:'zizobet',kind:'corner',team:'home',minute:60,seconds:3625,verified:true},
 {id:'z-yellow',provider:'zizobet',kind:'card',team:'away',minute:70,seconds:4200,
  cardColor:'yellow',verified:true}
];
const backups=[
 {id:'ls-goal',provider:'livescore',kind:'goal',team:'home',minute:90,addedMinute:3,
  seconds:5624,playerName:'Inter Scorer',phase:'second_half',penalty:true,verified:false},
 {id:'ls-corner-a',provider:'livescore',kind:'corner',team:'home',minute:60,seconds:3602,verified:false},
 {id:'cb-corner-b',provider:'cloudbet',kind:'corner',team:'home',minute:60,seconds:3624,verified:false},
 {id:'wc-red',provider:'worldcup26',kind:'card',team:'away',minute:70,seconds:4201,
  cardColor:'red',verified:false}
];
const timeline=dedupeSupplementalTimelineAgainstPrimary([...primary,...backups]);
assert.equal(timeline.length,5,
 'one primary goal, two distinct same-minute corners and one primary yellow card remain');
const goal=timeline.find(event=>event.id==='z-goal');
assert.deepEqual(goal.alsoReportedBy,['livescore']);
assert.deepEqual(goal.sourceRefs,[{provider:'livescore',eventId:'ls-goal',displayOnly:true}]);
assert.equal(goal.playerName,'Inter Scorer');
assert.equal(goal.penalty,true,'a backup only fills missing explicit goal method metadata');
const cornerA=timeline.find(event=>event.id==='z-corner-a');
const cornerB=timeline.find(event=>event.id==='z-corner-b');
assert.deepEqual(cornerA.alsoReportedBy,['livescore']);
assert.deepEqual(cornerB.alsoReportedBy,['cloudbet']);
assert.equal(timeline.find(event=>event.id==='wc-red').displayOnly,true,
 'a different card colour is retained as a separate unverified incident');

const ambiguous=dedupeSupplementalTimelineAgainstPrimary([
 {id:'z-corner-1',provider:'zizobet',kind:'corner',team:'home',minute:55,seconds:null},
 {id:'z-corner-2',provider:'zizobet',kind:'corner',team:'home',minute:55,seconds:null},
 {id:'ls-corner',provider:'livescore',kind:'corner',team:'home',minute:55,seconds:null}
]);
assert.equal(ambiguous.length,3,
 'ambiguous same-minute events without seconds are never deduplicated');

const sameProviderMultiplicity=dedupeSupplementalTimelineAgainstPrimary([
 {id:'z-corner',provider:'zizobet',kind:'corner',team:'home',minute:61,seconds:3660,verified:true},
 {id:'ls-corner-1',provider:'livescore',kind:'corner',team:'home',minute:61,seconds:3662},
 {id:'ls-corner-2',provider:'livescore',kind:'corner',team:'home',minute:61,seconds:3670}
]);
assert.equal(sameProviderMultiplicity.length,2,
 'two separate LiveScore incidents cannot both be collapsed into one Zizobet incident');
assert.deepEqual(sameProviderMultiplicity.find(event=>event.id==='z-corner').alsoReportedBy,['livescore']);
assert.equal(sameProviderMultiplicity.find(event=>event.id==='ls-corner-2').displayOnly,true,
 'the second same-provider event remains separately visible');

const state=buildCanonicalMatchState(9001,{
 result:{source:'ZIZOBET',home_score:1,away_score:0},
 eventTimeline:timeline
});
assert.equal(state.events.length,5,'canonical state consumes the deduplicated chronology');
const stateGoal=state.events.find(event=>event.id==='z-goal');
assert.deepEqual(stateGoal.alsoReportedBy,['livescore']);
assert.equal(stateGoal.sourceRefs[0].eventId,'ls-goal');
assert.equal(stateGoal.confirmed,true,'secondary corroboration does not downgrade primary confirmation');
const stateRed=state.events.find(event=>event.id==='wc-red');
assert.equal(stateRed.confirmed,false,'secondary-only events remain unverified');

console.log('PASS unified chronology: source references, unique event matches and ambiguity-safe deduplication');
