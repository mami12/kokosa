import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const [feed,service,index,results,push]=await Promise.all([
 readFile(new URL('../server/zizobet-feed.mjs',import.meta.url),'utf8'),
 readFile(new URL('../server/stats-providers/service.mjs',import.meta.url),'utf8'),
 readFile(new URL('../server/index.mjs',import.meta.url),'utf8'),
 readFile(new URL('../server/ledger/results.mjs',import.meta.url),'utf8'),
 readFile(new URL('../server/ledger/web-push.mjs',import.meta.url),'utf8')
]);

assert.match(feed,/historyEnabled=false/,'Zizobet history ingestion is disabled');
assert.match(feed,/onDashboardObservation=\(\)=>\{\}/,'Dashboard deltas are not forwarded');
assert.match(feed,/onHistoryConfirmed=\(\)=>\{\}/,'Zizobet Timeline confirmations are not forwarded');
assert.doesNotMatch(feed,/void collectEventEvidence\(row/,'Zizobet cannot persist sporting event evidence');
assert.doesNotMatch(feed,/const received=providerTimeline\(/,'Zizobet Timeline is not merged into match rows');
assert.match(service,/ZIZOBET_NOT_A_SPORTING_EVIDENCE_SOURCE/,'Dashboard triggers fail closed');
assert.match(service,/setSportingEvidencePublisher\(fn\)/,'verified sporting evidence has a live publisher');
assert.match(service,/pollWinbeastFeedConstructEvidence\(row\)/,'ticket-scoped Winbeast + FeedConstruct polling remains active');
assert.match(index,/setSportingEvidencePublisher/,'the live match store receives sporting-provider updates');
assert.match(index,/source:'WINBEAST_FEEDCONSTRUCT'/,'live score and event frames are tagged with their true source');
assert.match(index,/onDashboardObservation:\(\)=>\{\}/,'Zizobet cannot trigger push notifications or settlement');
assert.match(index,/onHistoryConfirmed:\(\)=>\{\}/,'Zizobet history cannot trigger settlement');
assert.match(push,/payload\?\.source!=='winbeast-feedconstruct'/,'push alerts accept only verified Winbeast + FeedConstruct events');
assert.match(results,/export async function captureFinishedMatches\(\)\s*\{[\s\S]*?return 0;/,
 'legacy Zizobet final snapshots are not archived as results');

console.log('PASS source boundary: Zizobet fixture/market/odds only; Winbeast + FeedConstruct own live evidence');
