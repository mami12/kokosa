import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {zizobetStatisticsEventRows} from '../server/zizobet/statistics-events-source.mjs';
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
console.log('PASS Zizobet Match statistics and events: canonical source, empty-list VAR corrections, stale event view ignored');
