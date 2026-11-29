import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fotMobIncidents,fotMobLivetickerIncidents,storeSupplementalIncidents} from '../server/stats-providers/supplemental-incidents.mjs';
import {validateHistoricalTimedEvents} from '../server/ledger/historical-timed-events.mjs';
import {historicalEventCounters} from '../server/stats-providers/historical-event-counters.mjs';

const details={
 header:{teams:[{id:11,name:'Home FC'},{id:22,name:'Away FC'}]},
 general:{homeTeam:{id:11,name:'Home FC'},awayTeam:{id:22,name:'Away FC'}},
 content:{
  matchFacts:{events:{events:[
   {type:'Goal',eventId:'goal-1',isHome:true,time:'12',player:{id:1,name:'Home Scorer'}},
   {event_type:'CornerKick',eventId:'corner-1',teamId:22,time:'45+2'},
   {type:'YellowCard',eventId:'yellow-1',team:{id:11},time:{elapsed:67,extra:3},
    player:{id:2,name:'Booked Home'}},
   {type:'Card',eventId:'red-1',isHome:false,time:'88',card:'Red'},
   {type:'Foul',eventId:'foul-1',teamName:'Home FC',time:'90+4'}
  ]}},
  shotmap:{shots:[
   {id:'shot-1',isHome:true,min:77,minAdded:0,isOnTarget:true,playerName:'Shooter'}
  ]}
 }
};


const ltc={
 hasUrl:true,
 events:[
  {id:'ltc-home-corner-1',type:'corner',time:{secs:1569,label:'27'},
   text:'Corner, Home FC. Conceded by Away Defender.'},
  {id:'ltc-away-corner-2',type:'corner',time:{secs:2048,label:'35'},
   text:'Corner, Away FC. Conceded by Home Defender.'},
  {id:'ltc-home-corner-added',type:'corner',time:{secs:2820,label:'45+2'},elapsed:47,elapsedPlus:2,
   text:'Corner, Home FC. Conceded by Away Defender.'},
  {id:'ltc-free-kick',type:'free kick',time:{secs:2100,label:'36'},
   text:'Free kick, Away FC.'}
 ]
};
const ltcIncidents=fotMobLivetickerIncidents(ltc,details);
assert.equal(ltcIncidents.length,3,'FotMob LTC contributes timed corner commentary rows');
assert.deepEqual(ltcIncidents.map(row=>[row.team,row.minute,row.addedMinute]),[
 ['home',27,0],['away',35,0],['home',45,2]
]);
assert.equal(ltcIncidents[2].minute,45,
 'The elapsed clock 47 must remain 45+2 instead of being displayed as 47+2');
assert.ok(ltcIncidents.every(row=>row.type==='corner'&&row.id===row.providerEventId),
 'LTC corners expose the validated event type and stable event ID expected by settlement');
assert.equal(ltcIncidents[2].injury,2,'Added-time offset is retained in the historical validation contract');
assert.equal(ltcIncidents[0].seconds,null,
 'Rounded commentary minute labels do not receive fabricated second precision');
assert.equal(ltcIncidents[2].seconds,2820,
 'An added-time clock is retained only when exact seconds agree with the absolute minute');
assert.equal(fotMobLivetickerIncidents({...ltc,hasUrl:false},details).length,0,
 'An unavailable LTC archive cannot be treated as an empty complete corner timeline');

const settlementTimeline=validateHistoricalTimedEvents({
 source:'fotmob',kind:'corner',final:true,complete:true,timelineAvailable:true,
 homeCount:2,awayCount:1,homeScore:1,awayScore:0,throughMinute:91,
 events:ltcIncidents
});
assert.ok(settlementTimeline,'Parsed LTC corners must satisfy the historical settlement contract');
assert.deepEqual(settlementTimeline.facts.map(row=>row.minute),[27,35,47]);
assert.deepEqual(settlementTimeline.facts.map(row=>row.team),['home','away','home']);



const structuredLtc={
 hasUrl:true,
 events:[
  {id:'structured-away-corner',type:'event',eventType:'corner_kick',
   team:{id:22},time:{main:'41',secs:2460},text:''},
  {id:'structured-home-corner',type:'Corner Kick Awarded',teamId:11,
   time:{main:'63',secs:3780},text:''}
 ]
};
const structuredIncidents=fotMobLivetickerIncidents(structuredLtc,details);
assert.deepEqual(structuredIncidents.map(row=>[row.team,row.minute]),[
 ['away',41],['home',63]
],'LTC parser handles nested eventType and structured team IDs even when commentary text is absent');
assert.ok(validateHistoricalTimedEvents({
 source:'fotmob',kind:'corner',final:true,complete:true,timelineAvailable:true,
 homeCount:1,awayCount:1,homeScore:1,awayScore:0,throughMinute:91,
 events:structuredIncidents
 }),'Structured FotMob corner rows remain eligible after full counter reconciliation');

assert.deepEqual(historicalEventCounters({
 providerHome:null,providerAway:null,primaryHome:1,primaryAway:10
 }),{home:1,away:10,source:'ZIZOBET_FINAL'},
 'Zizobet final counters independently validate a complete FotMob timeline when FotMob omits its own corner pair');
assert.deepEqual(historicalEventCounters({
 providerHome:1,providerAway:10,primaryHome:1,primaryAway:10
 }),{home:1,away:10,source:'PROVIDER'},
 'Explicit FotMob team counters remain preferred when available');

const realLtcShape={
 hasUrl:true,
 events:[
  {messageId:'en:corner-home-72',optaEventId:26453087200056,teamEvent:'away',
   type:'highlight',text:'Everton win a corner on the left, and Alisson punches out.',
   time:{main:'72‎’‎',added:null},elapsed:72,elapsedPlus:-1},
  {messageId:'en:corner-home-3',optaEventId:26453080300013,teamEvent:'away',
   type:'highlight',text:'Garner bends a fine free-kick over the wall, and Alisson parries behind. The visitors then just about deal with the resulting corner.',
   time:{main:'3‎’‎',added:null},elapsed:3,elapsedPlus:-1},
  {messageId:'en:corner-away-48',optaEventId:26453084800043,teamEvent:'away',
   type:'comment',text:'Garner gives away a free kick, but an Everton touch takes it behind for a corner.',
   time:{main:'48‎’‎',added:null},elapsed:48,elapsedPlus:-1},
  {messageId:'en:corner-away-40',optaEventId:26453084000035,teamEvent:'away',
   type:'comment',text:'A poor pass gives Liverpool another corner.',
   time:{main:'40‎’‎',added:null},elapsed:40,elapsedPlus:-1},
  {messageId:'en:corner-home-52',optaEventId:26453085200045,teamEvent:'away',
   type:'comment',text:'The cross is diverted behind, and the hosts have a corner.',
   time:{main:'52‎’‎',added:null},elapsed:52,elapsedPlus:-1},
  {messageId:'en:corner-away-38',optaEventId:26453083800034,teamEvent:'away',
   type:'comment',text:'Szoboszlai sends in a right-sided corner, but Mykolenko clears. O’Brien clears another delivery for a corner again.',
   time:{main:'38‎’‎',added:null},elapsed:38,elapsedPlus:-1}
 ]
};
const realLtcIncidents=fotMobLivetickerIncidents(realLtcShape,{
 general:{homeTeam:{name:'Everton',shortName:'EVE'},awayTeam:{name:'Liverpool',shortName:'LIV'}},
 header:{teams:[{name:'Everton',shortName:'EVE'},{name:'Liverpool',shortName:'LIV'}]}
});
assert.equal(realLtcIncidents.length,6,
 'Each FotMob commentary row contributes at most one corner, regardless of repeated word mentions');
assert.deepEqual(realLtcIncidents.map(row=>[row.team,row.minute]),[
 ['home',72],['home',3],['away',48],['away',40],['home',52],['away',38]
]);
assert.ok(realLtcIncidents.every(row=>row.type==='corner'&&row.id===row.providerEventId),
 'Real LTC commentary events retain stable IDs and the historical corner contract type');
assert.equal(validateHistoricalTimedEvents({
 source:'fotmob',kind:'corner',final:true,complete:true,timelineAvailable:true,
 homeCount:5,awayCount:9,homeScore:1,awayScore:1,throughMinute:91,
 events:realLtcIncidents
}),null,'A partial LTC commentary stream must not be certified against larger FotMob corner counters');

const incidents=fotMobIncidents(details);
assert.equal(incidents.length,4,'FotMob incident archive retains timed goals, corners and cards');
const find=(kind,id)=>incidents.find(item=>item.kind===kind&&item.providerEventId===id);
assert.deepEqual([find('goal','goal-1')?.team,find('goal','goal-1')?.minute,find('goal','goal-1')?.playerName],
 ['home',12,'Home Scorer'],
 'FotMob goals return to their separate display-only incident archive');
assert.deepEqual([find('corner','corner-1')?.team,find('corner','corner-1')?.minute,find('corner','corner-1')?.addedMinute],
 ['away',45,2], 'A provider-timed corner is kept as an advisory event');
assert.deepEqual(
 [find('card','yellow-1')?.team,find('card','yellow-1')?.minute,find('card','yellow-1')?.addedMinute,find('card','yellow-1')?.cardColor],
 ['home',67,3,'yellow']
);
assert.deepEqual(
 [find('card','red-1')?.team,find('card','red-1')?.minute,find('card','red-1')?.cardColor],
 ['away',88,'red']
);
assert.equal(find('foul','foul-1'),undefined,'FotMob fouls are aggregate statistics, not event evidence');
assert.equal(find('shot','shot-1'),undefined,'FotMob shots are aggregate statistics, not incident evidence');

const calls=[];
const stored=await storeSupplementalIncidents(101,'fotmob','fotmob-9001',incidents,{
 execute:async(sql,params=[])=>{calls.push({sql,params});return {rowCount:1};},
 payload:details,
 completeKinds:['goal','corner','card']
});
assert.deepEqual(stored,{stored:4});
assert.equal(calls.length,3,'Archive reconciles active rows, inserts incidents and stores the source snapshot');
const deactivation=calls.find(call=>call.sql.startsWith('update app_supplemental_match_incident'));
assert.deepEqual(deactivation.params[3],['goal','corner','card'],
 'Only independently complete categories retire stale FotMob rows; partial categories are preserved');
const insertion=calls.find(call=>call.sql.includes('insert into app_supplemental_match_incident'));
const savedRows=JSON.parse(insertion.params[3]);
assert.deepEqual(new Set(savedRows.map(row=>row.kind)),new Set(['goal','corner','card']));
assert.ok(savedRows.every(row=>typeof row.provider_event_id==='string'&&row.provider_event_id.length>0),
 'Every stored event retains a stable provider event identity');

// Repeated source IDs in one response must not make PostgreSQL process the
// same ON CONFLICT target twice in a single INSERT batch.
const duplicateCalls=[];
const duplicateRows=[
 {providerEventId:'same-corner',kind:'corner',team:'home',minute:12,sourceOrder:1,raw:{id:'same-corner'}},
 {providerEventId:'same-corner',kind:'corner',team:'home',minute:12,sourceOrder:1,
  playerName:'Corner taker',raw:{id:'same-corner',player:'Corner taker'}},
 {providerEventId:'other-corner',kind:'corner',team:'away',minute:13,sourceOrder:2,raw:{id:'other-corner'}}
];
assert.deepEqual(await storeSupplementalIncidents(101,'apifootball','api-9001',duplicateRows,{
 execute:async(sql,params=[])=>{duplicateCalls.push({sql,params});return {rowCount:1};}
}),{stored:2});
const duplicateInsert=duplicateCalls.find(call=>call.sql.includes('insert into app_supplemental_match_incident'));
const duplicateSaved=JSON.parse(duplicateInsert.params[3]);
assert.equal(duplicateSaved.length,2);
assert.equal(new Set(duplicateSaved.map(row=>row.provider_event_id+'|'+row.kind)).size,2,
 'No INSERT batch may contain duplicate primary-key identities');
assert.equal(duplicateSaved.find(row=>row.provider_event_id==='same-corner').player_name,'Corner taker',
 'Duplicate copies retain the most complete event representation');

const collector=readFileSync(new URL('../server/collector.mjs',import.meta.url),'utf8');
const service=readFileSync(new URL('../server/stats-providers/service.mjs',import.meta.url),'utf8');
assert.match(collector,/if\(displayStats&&!board\)await Promise\.all\(rows\.map\(row=>statsProviders\.warm\(row\)\)\)/,
 'Match detail waits for source enrichment before it reads supplemental incidents');
assert.match(service,/detailTimelineRequested/,
 'Opening a match explicitly requests the FotMob timeline even if aggregate stats are cached');
assert.match(service,/reconcileKind\('corner'/,
 'FotMob corner archive completeness is checked against independent team counters');
assert.match(service,/fotMobLivetickerIncidents/,'FotMob LTC corner commentary is parsed and archived');
assert.match(service,/fetchFotMobLiveticker/,'Opened fixtures fetch FotMob LTC instead of relying only on matchDetails');
assert.match(service,/reconcileKind\('card'/,
 'FotMob card archive completeness is checked against independent team counters');
assert.match(service,/finalTimelineNeeds\.filter\(kind=>kind==='corner'\|\|kind==='card'\)/,
 'FotMob corner and card timelines both enter the historical settlement validator');
assert.match(service,/entry\.fotmobTimelineChecked=ltcTimelineAvailable/,
 'Successful archive refresh is cached to prevent repeated upstream calls');

console.log('PASS FotMob supplemental archive: display-only goals, opportunistic corners/cards and durable storage');
