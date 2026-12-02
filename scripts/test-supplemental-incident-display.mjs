import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {verifiedSupplementalIncidents} from '../web/src/utils/supplementalIncidentDisplay.mjs';

const event=(id,type,team,minute,source)=>({
 id,matchId:'123',type,team,minute,minuteLabel:String(minute),source,text:type
});

// Fulham-Bournemouth example: primary feed and TV scoreboard show two away
// corners. LiveScore repeats both and invents two more from commentary wording.
const primaryCorners=[
 event('z-9','corner','away',9),
 event('z-59','corner','away',59),
];
const livescoreCorners=[
 event('ls-9','corner','away',9,'livescore'),
 event('ls-35','corner','away',35,'livescore'),
 event('ls-55','corner','away',55,'livescore'),
 event('ls-59','corner','away',59,'livescore'),
];
assert.deepEqual(verifiedSupplementalIncidents(primaryCorners,livescoreCorners,{
 corner:{home:0,away:2}
}),[],'LiveScore corners are hidden when duplicates/extras cannot reconcile with primary counters');

// LiveScore may fill events missing from the primary timeline, but only when
// the exact per-team count agrees with Zizobet score/stat counters.
const primaryCards=[event('z-card','yellow_card','away',52)];
const livescoreMissing=[
 {...event('ls-goal','goal','home',28,'livescore'),player:'Home scorer'},
 event('ls-corner','corner','away',9,'livescore'),
 event('ls-card','yellow_card','home',38,'livescore'),
];
const admitted=verifiedSupplementalIncidents(primaryCards,livescoreMissing,{
 goal:{home:1,away:0},
 corner:{home:0,away:1},
 card:{home:1,away:1},
});
assert.deepEqual(admitted.map(item=>item.id),['ls-goal','ls-corner','ls-card']);

// A duplicated source row cannot show a second copy of the same official goal.
assert.deepEqual(verifiedSupplementalIncidents(
 [event('z-goal','goal','home',28)],
 [event('ls-goal-copy','goal','home',28,'livescore')],
 {goal:{home:1,away:0}}
),[]);

// No independent count means the partial LiveScore stream is not displayed.
assert.deepEqual(verifiedSupplementalIncidents([],[
 event('ls-corner','corner','away',35,'livescore')
],{}),[]);

// Stoppage time is part of the identity slot, so a separate 45+2 incident is
// not accidentally collapsed into an event at 45'.
const addedPrimary={...event('z-added','corner','home',45),'minuteLabel':'45+1'};
const addedSupplement={...event('ls-added','corner','home',45,'livescore'),minuteLabel:'45+2'};
assert.deepEqual(verifiedSupplementalIncidents([addedPrimary],[addedSupplement],{
 corner:{home:2,away:0}
}),[addedSupplement]);

// New backend payloads carry the absolute 47th/92nd minute. Their original
// provider offset is metadata only and must not create a second identity slot.
const absolutePrimary={...event('z-47','corner','home',47),minuteLabel:'47',addedMinute:2};
const absoluteSupplement={...event('ls-47','corner','home',47,'livescore'),minuteLabel:'47',addedMinute:2};
assert.deepEqual(verifiedSupplementalIncidents([absolutePrimary],[absoluteSupplement],{
 corner:{home:1,away:0}
}),[],'Absolute stoppage minutes reconcile regardless of the retained addedMinute metadata');

const tracker=readFileSync(new URL('../web/src/components/Tracker/PitchTracker.tsx',import.meta.url),'utf8');
assert.match(tracker,/verifiedSupplementalIncidents/,
 'The match timeline must reconcile secondary events before display');
assert.doesNotMatch(tracker,/Supplemental verified incidents|Ngjarje të verifikuara nga API shtesë/,
 'Secondary providers must not be presented as a separate verified timeline');
assert.ok(tracker.includes("{team}{event.source?' · '+event.source:''}"),
 'Secondary event rows must retain a visible provider label');

console.log('PASS supplemental display: duplicate LiveScore corners removed; only counter-reconciled events are merged');
