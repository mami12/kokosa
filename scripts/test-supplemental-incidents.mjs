import assert from 'node:assert/strict';
import {backupIncidents,rawProviderIncidents,storeSupplementalIncidents,SUPPLEMENTAL_INCIDENT_SQL}
 from '../server/stats-providers/supplemental-incidents.mjs';
import {enrichPrimaryActors} from '../server/stats-providers/primary-actor-enrichment.mjs';

const details={provider:'livescore',fixture:{id:'ls-555',home:'Home',away:'Away'}};
const incidents=backupIncidents({events:[
 {id:'ls-goal',type:'goal',team:'home',minute:23,player:'Scorer One',ownGoal:false},
 {id:'ls-card',type:'card',team:'away',minute:45,addedMinute:2,playerName:'Player Booked',cardColor:'yellow'},
 {id:'ls-foul',type:'foul',team:'home',minute:64,playerName:'Foul Player'},
 {id:'ls-shot-a',type:'shot',team:'home',minute:23,playerName:'Scorer One',onTarget:true},
 {id:'ls-shot-b',type:'shot',team:'away',minute:75,onTarget:false},
 {id:'ls-shot-c',type:'shot',team:'home',minute:null,onTarget:true}
]});
assert.equal(incidents.length,6);
assert.deepEqual(incidents.map(x=>x.kind),['goal','card','foul','shot','shot','shot']);
assert.equal(incidents[1].minute,45);
assert.equal(incidents[1].addedMinute,2);
assert.equal(incidents[1].playerName,'Player Booked');
assert.equal(incidents[3].onTarget,true);
assert.equal(incidents[0].ownGoal,false);
assert.equal(incidents[4].minute,75);
assert.equal(incidents[5].minute,null,'Missing event time stays unknown');
const backup=backupIncidents({events:[{id:'a',type:'goal',team:'home',minute:23,player:'Other Scorer'}],
 cardEvents:[{id:'b',type:'card',team:'away',minute:30,playerName:'Player B'}]});
assert.deepEqual(backup.map(x=>x.kind),['goal','card']);
const extra=rawProviderIncidents('goalapi',[
 {seq:18,kind_name:'shot',side:'home',minute:62,player_name:'Shooting Player',on_target:true},
 {seq:19,kind_name:'foul',side:'away',minute:63,player_name:'Fouling Player'},
 {seq:20,kind_name:'unknown',side:'home',minute:64,player_name:'Ignore'}
]);
assert.equal(extra.length,2);
assert.deepEqual(extra.map(x=>x.kind),['shot','foul']);
assert.equal(extra[0].onTarget,true);
assert.equal(extra[0].sourceOrder,18);
assert.equal(backupIncidents({otherIncidents:extra}).length,2);


const calls=[];
const execute=async(sql,args)=>{calls.push({sql,args});return {rowCount:1};};
assert.match(SUPPLEMENTAL_INCIDENT_SQL,/primary key\(match_id,provider,provider_event_id,kind\)/);
assert.deepEqual(await storeSupplementalIncidents(8000000000001,'livescore',555,incidents,{execute,payload:details}),
 {stored:6});
assert.equal(calls.length,2);
assert.match(calls[0].sql,/app_supplemental_match_incident/);
assert.deepEqual(JSON.parse(calls[0].args[3]).map(x=>x.player_name).slice(0,3),
 ['Scorer One','Player Booked','Foul Player']);
assert.match(calls[1].sql,/app_supplemental_match_snapshot/);
assert.equal((await storeSupplementalIncidents(11,'unknown',55,incidents,{execute})).stored,0);

// Repeated source IDs in one provider response must be collapsed before the
// INSERT ... ON CONFLICT statement, otherwise PostgreSQL rejects the batch.
const duplicateCalls=[];
const duplicateRows=[
 {providerEventId:'same-corner',kind:'corner',team:'home',minute:12,sourceOrder:1,raw:{id:'same-corner'}},
 {providerEventId:'same-corner',kind:'corner',team:'home',minute:12,sourceOrder:1,
  playerName:'Corner taker',raw:{id:'same-corner',player:'Corner taker'}},
 {providerEventId:'other-corner',kind:'corner',team:'away',minute:13,sourceOrder:2,raw:{id:'other-corner'}}
];
assert.deepEqual(await storeSupplementalIncidents(8000000000001,'livescore',555,duplicateRows,{
 execute:async(sql,args)=>{duplicateCalls.push({sql,args});return {rowCount:1};}
}),{stored:2});
const duplicateInsert=duplicateCalls.find(call=>call.sql.includes('insert into app_supplemental_match_incident'));
const duplicateSaved=JSON.parse(duplicateInsert.args[3]);
assert.equal(duplicateSaved.length,2);
assert.equal(new Set(duplicateSaved.map(row=>row.provider_event_id+'|'+row.kind)).size,2,
 'No INSERT batch may contain duplicate primary-key identities');
assert.equal(duplicateSaved.find(row=>row.provider_event_id==='same-corner').player_name,'Corner taker',
 'Duplicate copies retain the most complete event representation');

const primary=(overrides={})=>({
 provider_event_id:'zz1',kind:'goal',team:'home',minute:23,own_goal:false,
 player_name:null,aiscore_verified:false,
 supplemental_verified:false,...overrides
});
calls.length=0;
assert.equal((await enrichPrimaryActors(123,'apifootball',[primary()],[
 {kind:'goal',team:'home',minute:23,playerName:'Scorer One'}
],{execute})).updated,1);
assert.equal(calls[0].args[3],'Scorer One');
assert.match(calls[0].sql,/own_goal=false/);
for(const facts of [
 [primary({own_goal:null})],
 [primary({own_goal:true})],
 [primary({player_name:'Contradiction'})],
 [primary(),primary({provider_event_id:'zz2'})]
]){
 calls.length=0;
 const result=await enrichPrimaryActors(123,'apifootball',facts,
 [{kind:'goal',team:'home',minute:23,playerName:'Scorer One'}],{execute});
 assert.equal(result.updated,0);
 assert.equal(calls.length,0);
}
calls.length=0;
assert.equal((await enrichPrimaryActors(123,'goalapi',[primary()],
 [{kind:'goal',team:'home',minute:23,playerName:'Own Goal Player',ownGoal:true}],{execute})).updated,0);
assert.equal((await enrichPrimaryActors(123,'goalapi',[primary({kind:'card',own_goal:null,card_color:'red'})],
 [{kind:'card',team:'home',minute:23,playerName:'Booked',cardColor:'yellow'}],{execute})).updated,0);
assert.equal((await enrichPrimaryActors(123,'goalapi',[primary({kind:'card',own_goal:null,card_color:'red'})],
 [{kind:'card',team:'home',minute:23,playerName:'Booked',cardColor:'red'}],{execute})).updated,1);
console.log('PASS source-labelled LiveScore actor, foul, card and shot archives; ambiguous identities rejected');
