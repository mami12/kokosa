import assert from 'node:assert/strict';
import {attachTicketMatchEvidence} from '../server/ledger/ticket-match-evidence.mjs';

const timelineA=[{provider:'zizobet',kind:'goal',minute:12}];
const dashboardA=[{observationType:'aggregate_dashboard_correction',kind:'goal',team:'home'}];
const coverageA=[{provider:'zizobet-dashboard',kind:'goal',complete:false}];
const timelineB=[{provider:'fotmob',kind:'corner',minute:66}];
const dashboardB=[{observationType:'event',kind:'card',team:'away'}];
const supplementalStatsA=[{
  provider:'livescore',fixtureId:'ls-9001',observedAt:'2026-12-02T12:00:00Z',
  statistics:{corners:{home:5,away:4},yellow:{home:1,away:2}},
  score:{home:2,away:1},eventCount:3
}];

const tickets=[
  {id:'ticket-dashboard',lines:[
    {id:'line-a1',matchId:'8001',marketName:'Full Time Result'},
    {id:'line-a2',matchId:'8001',marketName:'Total Goals'},
    {id:'line-a3',matchId:'8001',marketName:'Correct Score'},
    {id:'line-a12',matchId:'8001',marketName:'Home Team Total Goals'},
    {id:'line-a5',matchId:'8001',marketName:'1st Half Odd/Even'},
    {id:'line-a6',matchId:'8001',marketName:'Half-Time / Full-Time'},
    {id:'line-a7',matchId:'8001',marketName:'Goal Interval'},
    {id:'line-a8',matchId:'8001',marketName:'Race to 5 Corners'},
    {id:'line-a9',matchId:'8001',marketName:'Total Cards'},
    {id:'line-a10',matchId:'8001',marketName:'Goals + Corners Combo'},
    {id:'line-b1',matchId:'8002',marketName:'Corners'}
  ]},
  {id:'ticket-timeline',lines:[
    {id:'line-a11',matchId:'8001',marketName:'Asian Handicap'}
  ]},
  {id:'ticket-other-user',lines:[
    {id:'line-a4',matchId:'8001',marketName:'Both Teams To Score'}
  ]}
];

attachTicketMatchEvidence(tickets,{
  coverageByMatch:new Map([['8001',coverageA],['8002',[]]]),
  timelineByMatch:new Map([['8001',timelineA],['8002',timelineB]]),
  dashboardByMatch:new Map([['8001',dashboardA],['8002',dashboardB]]),
  penaltyByMatch:new Map([['8001',{
    home_team:'CE Europa',away_team:'Rayo Vallecano',home_score:4,away_score:3,
    base_home_score:4,base_away_score:4,source:'ZIZOBET',recorded_at:'2026-12-02T10:00:00Z'
  }]]),
  supplementalStatisticsByMatch:new Map([['8001',supplementalStatsA]])
});

// Both tickets for the same fixture must expose the identical shared proof.
for(const ticket of [tickets[0],tickets[1],tickets[2]]){
  const evidence=ticket.matchEvidenceById['8001'];
  assert.ok(evidence,'each ticket receives match-scoped evidence');
  assert.deepEqual(evidence.eventTimeline,timelineA);
  assert.deepEqual(evidence.dashboardObservations,dashboardA);
  assert.deepEqual(evidence.eventCoverage,coverageA);
  const canonical=ticket.canonicalMatchStateById['8001'];
  assert.ok(canonical,'each ticket receives the canonical match state');
  assert.equal(canonical.match_id,'8001');
  assert.equal(canonical.evidence.dashboardObservations.length,dashboardA.length);
  assert.deepEqual(canonical.evidence.timeline,timelineA);
  assert.deepEqual(canonical.evidence.supplementalStatistics[0],{
    provider:'livescore',fixtureId:'ls-9001',observedAt:'2026-12-02T12:00:00Z',
    scope:'provider_reported_match_total',
    statistics:{corners:{home:5,away:4},yellow:{home:1,away:2}},
    score:{home:2,away:1},phase:null,eventCount:3,settlementAuthority:false
  },'secondary aggregate stats remain source-labelled and non-authoritative');
  assert.equal(canonical.counters.corners_home,null,
    'secondary provider corner totals never overwrite primary canonical counters');
  assert.deepEqual(ticket.lines[0].penaltyShootoutResult,{
    homeTeam:'CE Europa',awayTeam:'Rayo Vallecano',homeScore:4,awayScore:3,
    baseHomeScore:4,baseAwayScore:4,source:'ZIZOBET',recordedAt:'2026-12-02T10:00:00Z'
  });
  assert.equal(ticket.lines[0].matchEvidenceKey,'8001');
}

// Every market line links to the same fixture record, even when a ticket has
// multiple markets for the same match. This avoids duplicating long timelines.
assert.ok(tickets[0].lines.every(line=>line.matchEvidenceKey==='8001'||line.matchId==='8002'),
  'all market families link to the match-level evidence record');
assert.equal(tickets[0].lines[0].eventTimeline.length,1,
  'legacy first-line evidence is retained');
assert.equal(tickets[0].lines[1].eventTimeline,undefined,
  'additional market lines resolve evidence through matchEvidenceKey');
assert.deepEqual(
  tickets[0].matchEvidenceById['8002'].eventTimeline,
  timelineB,
  'one ticket can carry separate proof for multiple fixtures'
);

console.log('PASS ticket match evidence: shared across tickets, users, markets and separate shootout result');
