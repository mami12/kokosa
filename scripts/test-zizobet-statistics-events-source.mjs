import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {zizobetStatisticsEventRows,zizobetStatisticsEventSectionPresent} from '../server/zizobet/statistics-events-source.mjs';
import {normalizeLiveFrame} from '../server/ledger/live-observation-store.mjs';
import {providerTimeline,mergeProviderTimeline} from '../server/live-event-timeline.mjs';

// The dedicated "Match statistics and events" payload wins over a stale
// TimeLines/Match Events snapshot returned alongside it.
const corrected={
 Match:{Score:'0:0',MatchTimeExtended:'67:00',EventStatus:10,
  CornersTeam1:0,CornersTeam2:0},
 MatchStatisticsAndEvents:{Events:[]},
 TimeLines:[{id:'old-var-goal',type:'score_change',team:1,gt:54}]
};
assert.deepEqual(zizobetStatisticsEventRows(corrected),[],
 'An authoritative empty events list is a correction, not missing data');
const frame=normalizeLiveFrame(corrected);
assert.deepEqual(frame.events.filter(e=>e.type==='goal'),[]);
assert.equal(frame.coverage.goalThrough,67,
 'The zero score and empty authoritative timeline reconcile complete goal coverage');
const previous=[{id:'old-var-goal',matchId:'fixture',type:'goal',team:'home',
 minute:54,addedMinute:0,sequence:1,counterOrdinal:1}];
const incoming=providerTimeline('fixture',zizobetStatisticsEventRows(corrected),corrected.Match);
assert.deepEqual(incoming,[]);
assert.deepEqual(mergeProviderTimeline(previous,incoming,{verifiedKinds:['goal']}),[],
 'A VAR-removed goal must disappear from the displayed chronology');

// Also accept the common nested wrapper used by match-detail responses.
assert.deepEqual(zizobetStatisticsEventRows({
 Match:{StatisticsAndEvents:{events:[{id:'g1'}]}}
}),[{id:'g1'}]);
assert.deepEqual(zizobetStatisticsEventRows({
 StatisticsAndEvents:{Data:{Incidents:[{id:'c1'}]}}
}),[{id:'c1'}]);
// Do not fall back to the separate Match Events payload when the canonical
// statistics-and-events section is absent.
assert.equal(zizobetStatisticsEventRows({
 MatchEvents:[{id:'stale'}]
}),undefined);

const malformedPrimary={
 Match:{Score:'0:0',EventStatus:40,CornersTeam1:0,CornersTeam2:0},
 MatchStatisticsAndEvents:{Data:{unrecognizedPayload:[{id:'hidden'}]}},
 TimeLines:[{id:'stale',type:'score_change',team:1,gt:10}]
};
assert.equal(zizobetStatisticsEventRows(malformedPrimary),undefined,
 'An unknown dedicated primary section is not replaced with stale legacy events');
assert.equal(zizobetStatisticsEventSectionPresent(malformedPrimary),true,
 'Presence of an unrecognized primary event section is still recorded');
const malformedFrame=normalizeLiveFrame(malformedPrimary);
assert.equal(malformedFrame.eventListAvailable,true,
 'Unknown primary payload shape is treated as present but unverified');
assert.equal(malformedFrame.coverage.goalThrough,undefined,
 'Unknown primary payload shape cannot prove zero goals');

 // Some Zizobet responses expose two event arrays in the same detail payload.
 // The first array can contain a duplicate card; select the candidate whose
 // goal/corner/card/foul counts reconcile with the same native counters.
 const duplicateCardCandidates={
  Match:{Score:'0:0',MatchTimeExtended:'85:00',EventStatus:10,
   CornersTeam1:10,CornersTeam2:1,
   YellowCardsTeam1:3,YellowCardsTeam2:4,
   RedCardsTeam1:0,RedCardsTeam2:0},
  MatchStatisticsAndEvents:{Events:[
   {id:'h1',type:'yellow_card',team:1,gt:3},
   {id:'h2',type:'yellow_card',team:1,gt:16},
   {id:'h3',type:'yellow_card',team:1,gt:23},
   {id:'h4-duplicate',type:'yellow_card',team:1,gt:54},
   {id:'a1',type:'yellow_card',team:2,gt:16},
   {id:'a2',type:'yellow_card',team:2,gt:23},
   {id:'a3',type:'yellow_card',team:2,gt:53},
   {id:'a4',type:'yellow_card',team:2,gt:54}
  ]},
  TimeLines:[
   {id:'h1',type:'yellow_card',team:1,gt:3},
   {id:'h2',type:'yellow_card',team:1,gt:16},
   {id:'h3',type:'yellow_card',team:1,gt:47},
   {id:'a1',type:'yellow_card',team:2,gt:16},
   {id:'a2',type:'yellow_card',team:2,gt:23},
   {id:'a3',type:'yellow_card',team:2,gt:53},
   {id:'a4',type:'yellow_card',team:2,gt:54}
  ]
 };
 assert.equal(zizobetStatisticsEventRows(duplicateCardCandidates),
  duplicateCardCandidates.TimeLines,
  'The candidate matching Zizobet card counters wins over the first array with a duplicate');
 const duplicateCardFrame=normalizeLiveFrame(duplicateCardCandidates);
 assert.equal(duplicateCardFrame.events.filter(event=>event.type==='card').length,7);
 assert.equal(duplicateCardFrame.coverage.cardThrough,85,
  'Admin/financial card evidence uses the reconciled candidate, not the duplicate list');

 console.log('PASS Zizobet event-source selection: counter reconciliation, duplicate-card rejection, empty-list VAR corrections');

