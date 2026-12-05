import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {listLogicalTickets} from '../server/ledger/bets.mjs';
import {attachTicketMatchEvidence} from '../server/ledger/ticket-match-evidence.mjs';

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
const admin=readFileSync(new URL('../server/ledger/admin.mjs',import.meta.url),'utf8');
assert.match(ui,/const dashboardCount = rows\.find\(/,'Manual review queue declares its dashboard count before grouped rendering');
assert.match(ui,/const activeNotices = items\.filter\(item=>item\.notificationActive\)\.length;/,
 'The top summary counts every grouped audit ticket, not only the 48-hour alert subset');
assert.match(admin,/from app_match_event_fact f[\s\S]*?f\.provider='winbeast-feedconstruct'[\s\S]*?f\.active=true/,
 'The all-ticket endpoint loads only active Winbeast + FeedConstruct chronology facts');
assert.doesNotMatch(admin,/from app_zizobet_match_incident z/,
 'Archived Zizobet incidents are not mixed into the canonical ticket chronology');
assert.match(admin,/attachTicketMatchEvidence\(tickets,/,
 'The all-ticket response attaches fixture evidence through the shared match-evidence helper');
const evidenceTickets=[
 {id:'one',lines:[{matchId:'77'},{matchId:'77'}]},
 {id:'two',lines:[{matchId:'77'}]},
];
const sharedTimeline=[{id:'goal-1',provider:'winbeast-feedconstruct',kind:'goal',minute:12}];
const sharedDashboard=[{id:1,observationType:'event',kind:'goal',status:'confirmed-by-final-result'}];
attachTicketMatchEvidence(evidenceTickets,{
 coverageByMatch:new Map([['77',[{kind:'goal',provider:'zizobet-dashboard',dashboardCountComplete:true}]]]),
 timelineByMatch:new Map([['77',sharedTimeline]]),
 dashboardByMatch:new Map([['77',sharedDashboard]])
});
for(const ticket of evidenceTickets){
 assert.deepEqual(ticket.matchEvidenceById['77'].eventTimeline,sharedTimeline);
 assert.deepEqual(ticket.matchEvidenceById['77'].dashboardObservations,sharedDashboard);
}
assert.equal(evidenceTickets[0].lines[0].eventTimeline.length,1);
assert.equal(evidenceTickets[0].lines[1].eventTimeline,undefined);
assert.equal(evidenceTickets[1].lines[0].eventTimeline.length,1);
assert.match(ui,/MatchTimeline item=\{\{/,
 'The grouped ticket-by-match section renders the full match chronology');


const myBets=readFileSync(new URL('../web/src/pages/MyBetsPage.tsx',import.meta.url),'utf8');
assert.match(admin,/Math\.min\(50,Math\.max\(1,Math\.trunc\(Number\(req\.query\.limit\)\|\|30\)\)\)/,
 'Admin all-ticket route enforces a small bounded page even if a client asks for thousands');
assert.match(ui,/const pageSize=30/,'Admin UI loads tickets in small bounded pages');
assert.doesNotMatch(ui,/while\s*\(true\)/,'Admin UI must not synchronously download every ticket in one page loop');
assert.match(ui,/loadAllTickets\(true\)/,'Admin UI provides explicit paging to reach all tickets safely');
assert.match(ui,/limit: 50, offset/,'Manual review queue requests a bounded page of evidence rows');
assert.match(myBets,/TICKET_PAGE_SIZE=40/,'Player tickets are fetched in small pages');
assert.match(myBets,/page:1/,'Player ticket screen uses the paginated API');
assert.match(myBets,/Ngarko më shumë bileta/,'Player can load all tickets page by page');

console.log('PASS admin chronology pagination and bounded player ticket loading');
