import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {evaluateZizobetWatchdog} from '../server/zizobet/watchdog-policy.mjs';

const now=1_000_000;
assert.deepEqual(evaluateZizobetWatchdog({
 now,running:true,tickStartedAt:now-180_000,tickProgressAt:now-10_000
}),{
 tickIdleMs:10_000,flushIdleMs:0,tickStalled:false,flushStalled:false,loopStale:false,action:'none'
},'A long-running tick that is making progress is not recovered');
const stalledTick=evaluateZizobetWatchdog({
 now,running:true,tickStartedAt:now-240_000,tickProgressAt:now-130_000
});
assert.equal(stalledTick.tickStalled,true);
assert.equal(stalledTick.action,'wait-for-inflight',
 'The watchdog must not unlock a tick while its original promise is still active');
const stalledFlush=evaluateZizobetWatchdog({
 now,flushing:true,flushStartedAt:now-240_000,flushProgressAt:now-130_000
});
assert.equal(stalledFlush.flushStalled,true);
assert.equal(stalledFlush.action,'wait-for-inflight',
 'The watchdog must not start a second flush while the original request is active');
assert.equal(evaluateZizobetWatchdog({now,lastSyncAt:now-100_000}).action,'restart-idle',
 'A genuinely idle loop can safely restart');
const feed=await readFile(new URL('../server/zizobet-feed.mjs',import.meta.url),'utf8');
const wd=feed.slice(feed.indexOf('function watchdog(){'),feed.indexOf('mqtt=connectMqtt'));
assert.match(wd,/action==='wait-for-inflight'[\s\S]*?return;/);
assert.doesNotMatch(wd,/tickGeneration\+\+|flushGeneration\+\+|state\.running=false|flushing=false/,
 'Watchdog recovery must never clear active-task locks or invalidate active generations');
const index=await readFile(new URL('../server/index.mjs',import.meta.url),'utf8');
const settlementWd=index.slice(index.indexOf('function runSettlementWatchdog()'),index.indexOf('async function runSettlement'));
assert.match(settlementWd,/settlementRerunReason='watchdog recovery'/);
assert.doesNotMatch(settlementWd,/settlementBusy=false|settlementRunGeneration\+\+/,
 'Settlement watchdog must queue recovery instead of running a second settlement pass concurrently');
console.log('PASS Zizobet and settlement watchdogs avoid overlapping active work and retry only after safe release');
