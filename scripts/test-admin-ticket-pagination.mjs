import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {listLogicalTickets} from '../server/ledger/bets.mjs';

const calls=[];
const runQuery=async(sql,params=[])=>{
 calls.push({sql,params});
 return {rows:[]};
};

const all=await listLogicalTickets({limit:1000,offset:0},{runQuery});
assert.deepEqual(all,[]);
assert.equal(calls.length,1);
assert.deepEqual(calls[0].params,[1000,0]);
assert.match(calls[0].sql,/limit \$1 offset \$2\s*$/i,
 'An unfiltered all-ticket query must bind LIMIT and OFFSET, not send unused parameters');

calls.length=0;
const scoped=await listLogicalTickets({userId:'00000000-0000-4000-8000-000000000001',limit:1000,offset:500},{runQuery});
assert.deepEqual(scoped,[]);
assert.equal(calls.length,1);
assert.deepEqual(calls[0].params,['00000000-0000-4000-8000-000000000001',1000,500]);
assert.match(calls[0].sql,/where t\.user_id=\$1/i);
assert.match(calls[0].sql,/limit \$2 offset \$3\s*$/i,
 'Scoped query binds the page after the ownership filter');

const ui=readFileSync(new URL('../web/src/components/Admin/ManualReviewQueue.tsx',import.meta.url),'utf8');
assert.match(ui,/const activeNotices = allTickets\.length;/,
 'The top summary counts every grouped audit ticket, not only the 48-hour alert subset');

console.log('PASS admin all-ticket query binds its pagination parameters and counts the full audit list');
