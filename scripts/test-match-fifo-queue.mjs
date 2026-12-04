import assert from 'node:assert/strict';
import {createMatchFifoQueue} from '../server/ledger/match-fifo-queue.mjs';

const events=[];
const errors=[];
let releaseFirst;
const gate=new Promise(resolve=>{releaseFirst=resolve;});
const queue=createMatchFifoQueue({
 concurrency:2,
 onError:(error,matchId)=>errors.push({message:error.message,matchId})
});

assert.equal(queue.schedule('match-a',async()=>{
 events.push('a1:start');
 await gate;
 events.push('a1:end');
}),true);
assert.equal(queue.schedule('match-a',()=>events.push('a2')),true);
assert.equal(queue.schedule('match-b',()=>events.push('b1')),true);
assert.equal(queue.schedule('match-c',()=>{events.push('c1:fail');throw new Error('expected test failure');}),true);
assert.equal(queue.schedule('match-c',()=>events.push('c2')),true);
assert.equal(queue.schedule('',()=>{}),false);

await new Promise(resolve=>setImmediate(resolve));
assert.ok(events.includes('a1:start'));
assert.ok(events.includes('b1'));
assert.equal(events.includes('a2'),false,'same-match work must wait for the active task');
releaseFirst();
await queue.whenIdle();

assert.ok(events.indexOf('a1:start')<events.indexOf('a1:end'));
assert.ok(events.indexOf('a1:end')<events.indexOf('a2'),'same-match tasks must preserve FIFO order');
assert.ok(events.indexOf('c1:fail')<events.indexOf('c2'),'a failed task must not block later match work');
assert.deepEqual(errors,[{message:'expected test failure',matchId:'match-c'}]);
assert.deepEqual(queue.stats(),{pending:0,active:0,matches:0});
console.log('PASS per-match FIFO queue serializes without dropping, bounds concurrency and recovers after errors');
