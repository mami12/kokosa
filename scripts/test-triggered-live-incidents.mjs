import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {
 liveScoreFixtures,cloudbetFixtures,worldCupScoreboardFixtures,worldCupMetaIsFresh,worldCupLeagueIsAvailable,
 normalizeTriggeredIncidentPayload,incidentFixtureMatches
} from '../server/stats-providers/triggered-live-incidents.mjs';
import {teamsMatch} from '../server/stats-providers/adapters.mjs';
import {providerUrls,ticketIncidentEndpoints,worldCupLeagueForRow} from '../server/stats-providers/service.mjs';

assert.equal(providerUrls.livescore,'https://prod-cdn-public-api.lsmedia1.com');
assert.equal(ticketIncidentEndpoints.livescore.live,
 'https://prod-cdn-mev-api.lsmedia1.com/api/v2/live/soccer/1?direction=down&locale=en');
assert.equal(ticketIncidentEndpoints.livescore.statistics,
 '/v1/api/app/statistics/soccer/{eventId}');
assert.equal(providerUrls.cloudbet,'https://www.cloudbet.com/sports-api/c/v6/sports');
assert.equal(ticketIncidentEndpoints.cloudbet.live,'/events?live=true&locale=en&sports=soccer');
assert.equal(ticketIncidentEndpoints.cloudbet.details,'/events/{eventId}?entities=all&locale=en');
assert.equal(providerUrls.worldcup26,'https://worldcup26.ir');
assert.equal(ticketIncidentEndpoints.worldcup26.meta,'/get/soccer/meta');
assert.equal(ticketIncidentEndpoints.worldcup26.fixtures,'/get/soccer/{league}/fixtures?status=all');
assert.equal(ticketIncidentEndpoints.worldcup26.scoreboard,
 '/get/soccer/{league}/scoreboard?dates={yyyymmdd}');
assert.equal(ticketIncidentEndpoints.worldcup26.plays,
 '/get/soccer/{league}/events/{eventId}/plays?pageIndex={page}&pageSize=100');
assert.deepEqual(Object.keys(providerUrls).filter(key=>['livescore','cloudbet','worldcup26'].includes(key)).sort(),
 ['cloudbet','livescore','worldcup26']);
assert.deepEqual(Object.keys(ticketIncidentEndpoints).sort(),['cloudbet','livescore','worldcup26']);
assert.equal(worldCupLeagueForRow({
 category_name:'Spain',tournament_name:'LaLiga EA Sports'
}),'esp.1','LaLiga EA Sports is recognized for WorldCup26 historical recovery');
assert.equal(worldCupLeagueForRow({
 category_name:'England',tournament_name:'Premier League'
}),'eng.1','Premier League is recognized for WorldCup26 historical recovery');
assert.equal(worldCupLeagueForRow({
 category_name:'Spain',tournament_name:'LaLiga Hypermotion'
}),null,'the Spanish second division must not be mapped to the top-division feed');

const kickoff='2026-12-02T18:00:00.000Z';
const liveScore=liveScoreFixtures({Stages:[{
 Snm:'Serie A',Cnm:'Italy',Ccd:'ITA',CompN:'Serie A',
 Events:[{Eid:101,T1:[{ID:1,Nm:'FC Inter'}],T2:[{ID:2,Nm:'AC Milan'}],
  Esd:'20261202180000',Tr1:1,Tr2:0,Eps:'2nd half'}]
}]});
assert.equal(liveScore.length,1,'LiveScore Stages/Events fixture is parsed');
assert.equal(liveScore[0].id,'101');
assert.equal(liveScore[0].home,'FC Inter');
assert.equal(liveScore[0].away,'AC Milan');
assert.equal(liveScore[0].start,kickoff,'LiveScore packed UTC kickoff is parsed');
assert.equal(liveScore[0].competition,'Serie A');

const fixture=liveScore[0];
const kokosaRow={
 match_id:9001,home:'Inter Milan',away:'Milan',start_at:kickoff,
 tournament_name:'Serie A',category_name:'Italy'
};
assert.equal(teamsMatch('FC Inter','Inter Milan'),true,'FC Inter and Inter Milan share one canonical club');
assert.equal(teamsMatch('AC Milan','Milan'),true,'AC Milan and Milan share one canonical club');
assert.equal(incidentFixtureMatches(kokosaRow,fixture),true,
 'the normalized Inter vs Milan names, ordered sides, kickoff, country and league match');
assert.equal(incidentFixtureMatches({...kokosaRow,home:'Inter Miami'},fixture),false,
 'Inter Miami must not match Inter Milan');
assert.equal(incidentFixtureMatches({...kokosaRow,home:'Milan',away:'Inter Milan'},fixture),false,
 'home and away cannot be reversed');
assert.equal(incidentFixtureMatches({...kokosaRow,start_at:'2026-12-02T18:45:00.000Z'},fixture),false,
 'a different kickoff is rejected outside the 30-minute tolerance');
assert.equal(incidentFixtureMatches({...kokosaRow,tournament_name:'Coppa Italia'},fixture),false,
 'different competitions are rejected');
assert.equal(incidentFixtureMatches({...kokosaRow,category_name:'Spain'},fixture),false,
 'different countries are rejected');

const cloudbet=cloudbetFixtures({data:{events:[{
 id:'cb-202',homeTeam:{name:'Inter FC'},awayTeam:{name:'AC Milan'},
 startTime:kickoff,competition:{name:'Serie A'},country:{name:'Italy'}
}]}});
assert.equal(cloudbet.length,1,'Cloudbet nested event fixture is parsed');
assert.equal(incidentFixtureMatches(kokosaRow,cloudbet[0]),true,
 'Cloudbet aliases resolve to the same Kokosa match');
assert.equal(cloudbetFixtures({events:[{id:'x',homeTeam:{name:'A'}}]}).length,0,
 'an incomplete fixture cannot be used for matching');

const worldCup=worldCupScoreboardFixtures({events:[{
 id:'wc-303',date:kickoff,competitions:[{name:'Premier League',area:{name:'England'},
  competitors:[
   {homeAway:'home',team:{id:'h',displayName:'Arsenal'}},
   {homeAway:'away',team:{id:'a',displayName:'Chelsea'}}
  ]}]
}]},'eng.1');
assert.equal(worldCup.length,1,'worldcup26 scoreboard competitors are parsed');
assert.equal(worldCup[0].home,'Arsenal');
assert.equal(worldCup[0].away,'Chelsea');
assert.equal(worldCup[0].league,'eng.1');

const freshNow=Date.parse('2026-12-02T19:00:00.000Z');
assert.equal(worldCupMetaIsFresh({lastSyncedAt:new Date(freshNow-60000).toISOString()},freshNow),true);
assert.equal(worldCupMetaIsFresh({lastSyncedAt:new Date(freshNow-6*60000).toISOString()},freshNow),false);
assert.equal(worldCupMetaIsFresh({},freshNow),false,'unknown metadata freshness must fail closed');
assert.equal(worldCupLeagueIsAvailable({leagues:{'eng.1':{available:true}}},'eng.1'),true);
assert.equal(worldCupLeagueIsAvailable({leagues:{'eng.1':{available:false}}},'eng.1'),false);
assert.equal(worldCupLeagueIsAvailable({leagues:{'esp.1':{available:true}}},'eng.1'),false,
 'worldcup26 is queried only for leagues explicitly marked available');

const incidents=normalizeTriggeredIncidentPayload('livescore',fixture,{
 Tr1:2,Tr2:0,
 Incs:{
  '1':[
   {IT:'G',Min:90,AddedMin:3,Aid:11,Pn:'Home Scorer',Sor:1},
   {IT:'OG',Min:92,AddedMin:1,Aid:12,Pn:'Own Goal Player',Sor:2},
   {IT:'PSG',Min:120,Aid:13,Pn:'Shootout Scorer',Sor:3}
  ],
  '2':[
   {IT:'YC',Min:84,Aid:21,Pn:'Booked Away',Sor:4},
   {IT:'Y2C',Min:90,AddedMin:2,Aid:22,Pn:'Second Yellow Away',Sor:5}
  ]
 }
},{
 statistics:[
  {name:'Corner Kicks',home:5,away:4},
  {name:'Yellow Cards',home:1,away:1},
  {name:'Red Cards',home:0,away:1}
 ]
});
assert.equal(incidents.score.home,2);
assert.equal(incidents.score.away,0);
assert.equal(incidents.events.length,4,
 'shoot-out kicks are not normal match goals');
const goal=incidents.events.find(event=>event.playerName==='Home Scorer');
assert.equal(goal.kind,'goal');
assert.equal(goal.team,'home');
assert.equal(goal.minute,90);
assert.equal(goal.addedMinute,3);
assert.equal(goal.phase,null);
const ownGoal=incidents.events.find(event=>event.playerName==='Own Goal Player');
assert.equal(ownGoal.ownGoal,true);
const yellow=incidents.events.find(event=>event.playerName==='Booked Away');
assert.equal(yellow.cardColor,'yellow');
const secondYellow=incidents.events.find(event=>event.playerName==='Second Yellow Away');
assert.equal(secondYellow.cardColor,'red');
assert.deepEqual(incidents.completeKinds,['goal'],
 'only event lists that reconcile to the same provider counters are marked complete');

const generic=normalizeTriggeredIncidentPayload('cloudbet',
 {...cloudbet[0],provider:'cloudbet'},{
 events:[
  {id:'c1',type:'corner',team:'home',minute:15,seconds:900},
  {id:'y1',type:'yellow card',team:'away',minute:45,addedMinute:2,cardType:'yellow'}
 ]
},{statistics:[
 {name:'Corner Kicks',home:1,away:0},
 {name:'Yellow Cards',home:0,away:1},
 {name:'Red Cards',home:0,away:0},
 {name:'Total Cards',home:0,away:1}
]});
assert.equal(generic.events.length,2);
assert.equal(generic.events[0].kind,'corner');
assert.equal(generic.events[1].addedMinute,2);
assert.deepEqual(generic.completeKinds,['corner','card']);

console.log('PASS ticket-triggered source parsing: names, fixture identity, phase, scorer, own goal, cards and provider counters');
