import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {archivedFavorite} from '../server/ledger/favorite-history.mjs';
import {emitScopedOdds} from '../server/market-delivery.mjs';

const now=Date.now();
const base={match_id:456,home_score:1,away_score:0,
 home_team:'Alpha',away_team:'Beta',finished_at:new Date(now-1000).toISOString(),
 snapshot:{start_at:new Date(now-9000000).toISOString(),raw:{}}};
const history={source:'apifootball',complete:true,final:true,goalsAvailable:true,events:[
 {id:'goal1',type:'goal',team:'home',minute:37,player:'Example Scorer'}
]};
assert.equal(archivedFavorite({...base,event_evidence:history},now)?.events?.[0]?.player,'Example Scorer');
assert.equal(archivedFavorite({...base,event_evidence:{...history,complete:false}},now)?.events.length,0,
 'Partial historical timeline must not be displayed as verified FT');
for(const source of ['livescore','cloudbet','worldcup26']){
 const recovered=archivedFavorite({...base,event_evidence:{...history,source}},now);
 assert.equal(recovered?.events?.[0]?.player,'Example Scorer',
  source+' complete, score-reconciled goals are available in finished history');
}
assert.equal(archivedFavorite({...base,event_evidence:{...history,source:'livescore',goalsAvailable:false}},now)?.events.length,0,
 'A supplemental timeline without complete goal coverage is not displayed');

const messages=[];
const slip={data:{feedScope:{selectionIds:['123|corners||over']}},
 emit:(event,data)=>messages.push({room:'slip:client',event,data})};
const io={to:room=>({emit:(event,data)=>messages.push({room,event,data})}),
 sockets:{adapter:{rooms:new Map([['feed:slip:123',new Set(['client'])],
  ['feed:board:123',new Set(['board-client'])],
  ['feed:detail:123:all',new Set(['detail-client'])]])},
 sockets:new Map([['client',slip]])}};
const mk=(key,name)=>({key,line:'',name,
 outcomes:[{key:'over',price:2},{key:'under',price:2}]});
emitScopedOdds(io,{matchId:'123',markets:[
 mk('result','Full Time Result'),mk('corners','Total Corners')
]},new Set(['result|']));
assert.equal(messages.filter(item=>item.room==='feed:legacy').length,0,
 'Complete fixture markets must never go to all connected browsers');
assert.deepEqual(messages.find(item=>item.room==='feed:board:123')?.data.markets.map(m=>m.key),['result']);
assert.equal(messages.find(item=>item.room==='feed:detail:123:all')?.data.markets.length,2);
assert.deepEqual(messages.find(item=>item.room==='slip:client')?.data.markets[0].outcomes.map(x=>x.key),['over']);

const source=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
assert.match(source('web/src/components/Betslip/TicketReceipt.tsx'),/createPortal\(/);
assert.match(source('web/src/components/Betslip/TicketReceipt.tsx'),/overscroll-contain/);
assert.match(source('web/src/index.css'),/\.ticket-print-panel\s*\{\s*position: static !important;/);
const matchDetailSource=source('web/src/components/Sports/MatchDetail.tsx');
assert.match(matchDetailSource,/playerName: event\.player \?\? event\.playerName/);
assert.match(matchDetailSource,/\{event\.playerName \? <span>\{event\.playerName\}<\/span> : null\}/,
 'Public match chronology renders scorer/player names');
assert.match(matchDetailSource,/canonicalEventId/,
 'Timeline and Dashboard events are linked by canonical identity');
assert.doesNotMatch(matchDetailSource,/event\.minute === Number\(observation\.eventMinute\)/,
 'Same-minute incidents must not be merged by minute alone');
assert.doesNotMatch(source('web/src/components/Tracker/PitchTracker.tsx'),/\.slice\(0,8\)/);
assert.match(source('server/ledger/routes.mjs'),/const board = true;/);
console.log('PASS historical FT parsing, ticket evidence display, scoped quote delivery and long receipt layout');
