import assert from 'node:assert/strict';
import {
  hasExactPrimaryIncidentMatch,
  dashboardIncidentSourceLabel,
} from '../web/src/utils/matchIncidentTimeline.mjs';

const primary = [{
  kind: 'corner',
  team: 'home',
  cardColor: null,
  canonicalEventId: 'zizobet:114:corner:home:none:9',
  providerEventId: 'timeline-corner-9',
  minute: 92,
}];

assert.equal(hasExactPrimaryIncidentMatch(primary, {
  kind: 'corner',
  team: 'home',
  canonicalEventId: 'zizobet:114:corner:home:none:9',
  eventMinute: 90,
  status: 'confirmed-by-final-result',
}), true, 'the same canonical event is deduplicated even when Dashboard and Timeline minutes differ');

assert.equal(hasExactPrimaryIncidentMatch(primary, {
  kind: 'corner',
  team: 'home',
  canonicalEventId: null,
  providerEventId: 'timeline-corner-9',
  eventMinute: 90,
}), true, 'provider event identity also deduplicates an exact match');

assert.equal(hasExactPrimaryIncidentMatch(primary, {
  kind: 'corner',
  team: 'home',
  canonicalEventId: null,
  providerEventId: null,
  eventMinute: 90,
}), false, 'a Dashboard-only 90:00 event remains visible without exact identity');

assert.equal(hasExactPrimaryIncidentMatch(primary, {
  kind: 'corner',
  team: 'away',
  canonicalEventId: 'zizobet:114:corner:home:none:9',
}), false, 'matching IDs cannot deduplicate an event assigned to another team');

const primaryCard = [{
  kind: 'card', team: 'away', cardColor: 'red',
  canonicalEventId: 'zizobet:114:card:away:red:1',
}];
assert.equal(hasExactPrimaryIncidentMatch(primaryCard, {
  kind: 'card', team: 'away', cardColor: 'yellow',
  canonicalEventId: 'zizobet:114:card:away:red:1',
}), false, 'cards with different colors are not treated as the same incident');

assert.equal(dashboardIncidentSourceLabel({
  primarySource: 'zizobet-dashboard',
  minuteSource: 'zizobet_dashboard',
  status: 'confirmed-by-final-result',
}, 'en'), 'Dashboard observation',
'final-result confirmation does not rewrite the source of the Dashboard clock');

assert.equal(dashboardIncidentSourceLabel({
  primarySource: 'zizobet-timeline',
  minuteSource: 'zizobet_dashboard',
  status: 'timeline-confirmed',
}, 'en'), 'Dashboard → Timeline',
'Timeline confirmation preserves the fact that the displayed minute came from Dashboard');

assert.equal(dashboardIncidentSourceLabel({
  primarySource: 'zizobet-timeline',
  minuteSource: 'zizobet_timeline',
  status: 'timeline-confirmed',
}, 'en'), 'ZIZOBET Timeline',
'a Timeline-only event is labeled as Timeline');

assert.equal(dashboardIncidentSourceLabel({
  primarySource: 'zizobet-dashboard',
  minuteSource: 'zizobet_dashboard',
  status: 'confirmed-by-stable-dashboard',
}, 'sq'), 'Vëzhgim nga Dashboard',
'Dashboard-only observations use the localized Dashboard source label');

console.log('PASS match incident chronology identity deduplication and source labels');
