import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {providerTimeline} from '../server/live-event-timeline.mjs';
import {normalizeLiveFrame} from '../server/ledger/live-observation-store.mjs';
import {projectZizobetHistory} from '../server/ledger/zizobet-match-history.mjs';
import {isFinalZizobetMatch,shouldProcessFinalHistoryDetail,postFinalHistoryRetryDelay,newlyConfirmedHistoryKinds} from '../server/zizobet-feed.mjs';
import {infoOf,oddsOf,resolveMarketTitle} from '../server/zizobet/normalize.mjs';
import {providerResultPair,teamStatisticsFromRow} from '../server/match-statistics.mjs';
import {zizobetEventIdentities} from '../server/zizobet/event-identity.mjs';

// Rounded next-minute clocks at half boundaries must normalize the same
// way in financial event facts and in the match display.
const roundedBoundaryRows=[
 {id:'goal-45-1',type:'score_change',team:1,gt:'46',clk:'45:56'},
 {id:'goal-90-1',type:'score_change',team:2,gt:'91',clk:'90:18'}
];
const roundedBoundaryFrame=normalizeLiveFrame({Match:{
 Score:'1:1',MatchTimeExtended:'90:18',EventStatus:10,
 CornersTeam1:0,CornersTeam2:0
},TimeLines:roundedBoundaryRows});
assert.deepEqual(roundedBoundaryFrame.events.map(e=>[
 e.minute,e.minuteLabel,e.providerMinuteLabel,e.phase
]),[
 [46,'46','45+1','1st half'],
 [91,'91','90+1','2nd half']
]);
const roundedBoundaryDisplay=providerTimeline('rounded-boundary',roundedBoundaryRows);
assert.deepEqual(roundedBoundaryDisplay.map(e=>[
 e.minute,e.addedMinute,e.minuteLabel,e.providerMinuteLabel,e.phase
]),[
 [46,1,'46','45+1','1st half'],
 [91,1,'91','90+1','2nd half']
],'The dashboard and financial parser must share rounded stoppage-time logic');

const raw=Array.from({length:12},(_,i)=>({
 id:'c'+i,type:'corner_kick',team:i%2===0?1:2,gt:i*6+1
}));
const displayed=providerTimeline('123',raw);
assert.equal(displayed.length,12,'Provider timeline retains all 12 events, never last eight');
assert.equal(displayed[0].minute,1);
assert.equal(displayed.at(-1).minute,67);
const frame=normalizeLiveFrame({
 Match:{Score:'0:0',MatchTimeExtended:'79:00',CornersTeam1:6,CornersTeam2:6},
 TimeLines:raw
});
assert.equal(frame.events.filter(e=>e.type==='corner').length,12,
 'All first-to-last corners remain in the evidence used for ticket grading');

assert.equal(frame.coverage.cornerThrough,79,'All twelve corners reconcile to scoreboard');

// Zizobet's own timeline normalizer retains 45+1..45+15 and 90+1..90+15
// as absolute regular-time minutes for goals, corners and cards.
const fullStoppageTimeline=[];
for(const type of ['score_change','corner_kick','yellow_card']){
 for(const base of [45,90])for(let added=1;added<=15;added++)
  fullStoppageTimeline.push({id:`${type}-${base}-plus-${added}`,type,team:1,gt:`${base}+${added}`});
}
const allStoppageFrame=normalizeLiveFrame({Match:{
 EventStatus:40,MatchStatusID:40,Score:'30:0',MatchTimeExtended:'105:00',
 CornersTeam1:30,CornersTeam2:0,
 YellowCardsTeam1:30,YellowCardsTeam2:0,RedCardsTeam1:0,RedCardsTeam2:0
},TimeLines:fullStoppageTimeline});
for(const kind of ['goal','corner','card']){
 const incidents=allStoppageFrame.events.filter(event=>event.type===kind);
 assert.equal(incidents.length,30,`${kind}: all stoppage incidents survive normalization`);
 assert.deepEqual(incidents.map(event=>event.minute),[
  ...Array.from({length:15},(_,i)=>46+i),
  ...Array.from({length:15},(_,i)=>91+i)
 ]);
 assert.ok(incidents.slice(0,15).every(event=>event.phase==='1st half'));
 assert.ok(incidents.slice(15).every(event=>event.phase==='2nd half'));
}
assert.equal(allStoppageFrame.coverage.goalThrough,130);
assert.equal(allStoppageFrame.coverage.cornerThrough,130);
assert.equal(allStoppageFrame.coverage.cardThrough,130);
assert.equal(allStoppageFrame.cardColorsVerified,true);

// A provider can reuse one event ID for two separate corners. Keep both rows
// in both the dashboard and financial evidence, and keep their occurrence IDs
// stable across identical polling snapshots.
const repeatedIdTimeline=[
 {id:'shared-corner',type:'corner_kick',team:1,gt:'46',clk:'46:12'},
 {id:'shared-corner',type:'corner_kick',team:1,gt:'47',clk:'47:08'}
];
const repeatedIdentities=zizobetEventIdentities(repeatedIdTimeline);
assert.deepEqual(repeatedIdentities.map(item=>item.id),[
 'shared-corner','shared-corner#000002'
]);
assert.deepEqual(
 zizobetEventIdentities(repeatedIdTimeline).map(item=>item.id),
 repeatedIdentities.map(item=>item.id),
 'Repeated polls retain the same per-occurrence identities'
);
const repeatedDisplay=providerTimeline('same-id-match',repeatedIdTimeline);
assert.equal(repeatedDisplay.length,2,'Dashboard must not collapse repeated provider IDs');
assert.deepEqual(repeatedDisplay.map(event=>[event.id,event.minute]),[
 ['shared-corner',46],['shared-corner#000002',47]
]);

assert.deepEqual(repeatedDisplay.map(event=>event.sequence),[1,2]);
const partlyCancelled=providerTimeline('same-id-cancelled',[
 {id:'same-id-cancelled',type:'corner_kick',team:1,gt:12},
 {id:'same-id-cancelled',type:'corner_kick',team:1,gt:12,cancelled:true}
]);
assert.equal(partlyCancelled.length,1,
 'Cancelling one repeated-ID row must not delete the other occurrence');
const repeatedFrame=normalizeLiveFrame({
 Match:{Score:'0:0',MatchTimeExtended:'47:30',CornersTeam1:2,CornersTeam2:0},
 TimeLines:repeatedIdTimeline
});
assert.equal(repeatedFrame.events.filter(event=>event.type==='corner').length,2,
 'Both repeated-ID corners survive normalization into settlement evidence');
assert.equal(repeatedFrame.coverage.cornerThrough,47.5,
 'Both repeated-ID corners reconcile against the provider counter');


const cornerGame={EventStatus:40,MatchStatusID:40,Score:'1:0',
 RESULT_CORNERHT:'4:2',RESULT_CORNERFT:'10:3'};
assert.deepEqual(providerResultPair(cornerGame,'RESULT_CORNERHT'),{home:4,away:2});
assert.deepEqual(providerResultPair(cornerGame,'RESULT_CORNERFT'),{home:10,away:3});
// The native match score stays authoritative. Period rows must never be
// summed on top of it: three scored goals must not become four just because
// an extended SetScores payload contains another period/segment.
const preciseClockInfo=infoOf({match_id:8083,service:'LIVE'},{
 EventStatus:10,MatchTime:96,MatchTimeExtended:'96:32',Score:'1:0'
 },{statuses:new Map()});
 assert.equal(preciseClockInfo.matchTimeHasSeconds,true,
  'A Zizobet MM:SS clock is marked as having real provider seconds');
 assert.equal(preciseClockInfo.matchTimeMs,96*60000+32*1000);
 const minuteOnlyClockInfo=infoOf({match_id:8084,service:'LIVE'},{
 EventStatus:10,MatchTime:96,Score:'1:0'
 },{statuses:new Map()});
 assert.equal(minuteOnlyClockInfo.matchTimeHasSeconds,false,
  'A minute-only snapshot must not be presented as an exact seconds clock');
const scoreAuthority=infoOf({match_id:8082,service:'LIVE'},{
 EventStatus:40,MatchStatusID:40,Score:'3:0',
 SetScores:['3:0','1:0','0:0']
},{statuses:new Map()});
assert.deepEqual([scoreAuthority.homeScore,scoreAuthority.awayScore],[3,0],
 'SetScores period detail cannot override the authoritative Zizobet Score');
assert.deepEqual(scoreAuthority.periodsScore,[
 {t1:3,t2:0},{t1:1,t2:0}
]);
// A native score_change marked disallowed/overturned must not appear
// in either the financial event facts or the displayed match chronology.
const overturnedGoalRows=[
 {id:'g1',type:'score_change',team:1,gt:'10'},
 {id:'g2',type:'score_change',team:1,gt:'20'},
 {id:'g3',type:'score_change',team:1,gt:'30'},
 {id:'g4',type:'score_change',team:1,gt:'40',isDisallowed:true}
];
const overturnedGoalFrame=normalizeLiveFrame({
 Match:{Score:'3:0',MatchTimeExtended:'42:00',EventStatus:10,
  CornersTeam1:0,CornersTeam2:0},TimeLines:overturnedGoalRows
});
assert.equal(overturnedGoalFrame.events.filter(event=>event.type==='goal').length,3);
assert.equal(overturnedGoalFrame.coverage.goalThrough,42,
 'Only three confirmed goals reconcile with the authoritative 3-0 score');
const displayedOverturned=providerTimeline('overturned-goal-test',overturnedGoalRows);
assert.equal(displayedOverturned.filter(event=>event.type==='goal').length,3,
 'Disallowed goals are removed from the displayed chronology too');
assert.ok(!displayedOverturned.some(event=>event.id==='g4'));
const statusOverturned=normalizeLiveFrame({
 Match:{Score:'3:0',MatchTimeExtended:'42:00',EventStatus:10,
  CornersTeam1:0,CornersTeam2:0},
 TimeLines:[...overturnedGoalRows.slice(0,3),
  {id:'g4-status',type:'score_change',team:1,gt:'40',status:'disallowed'}]
});
assert.equal(statusOverturned.events.filter(event=>event.type==='goal').length,3,
 'A disallowed status also removes the goal from normalized facts');
const cornerInfo=infoOf({match_id:8081,service:'LIVE'},cornerGame,{statuses:new Map()});
assert.deepEqual(cornerInfo.stats.home,{corners:10,cornersHT:4,cornersFT:10,corners2H:6});
assert.deepEqual(cornerInfo.stats.away,{corners:3,cornersHT:2,cornersFT:3,corners2H:1});
const cornerTeams=teamStatisticsFromRow({
 raw:{homeTeam:{id:'home'},awayTeam:{id:'away'}},
 stats:{home:cornerInfo.stats.home,away:cornerInfo.stats.away}
});
assert.equal(cornerTeams.home.cornersHT,4);
assert.equal(cornerTeams.away.cornersFT,3);
const officialFinalFrame=normalizeLiveFrame({Match:{
 ...cornerGame,MatchTimeExtended:'90:00'
}});
assert.deepEqual(officialFinalFrame.teams.corner,{home:10,away:3});
assert.deepEqual(officialFinalFrame.cornerPeriods,{
 firstHalf:{home:4,away:2},secondHalf:{home:6,away:1},fullTime:{home:10,away:3}
});


const endedTimeline=[
 ...[[1,2],[45,2],[52,2]].map(([minute,team],i)=>({id:'away-c'+i,type:'corner_kick',team,gt:minute})),
 ...[[8,1],[10,1],[19,1],[30,1],[65,1],[69,1],[70,1],[71,1],[77,1],[85,1]].map(([minute,team],i)=>({id:'home-c'+i,type:'corner_kick',team,gt:minute}))
];
const noClockFinal=normalizeLiveFrame({Match:cornerGame,TimeLines:endedTimeline});
assert.equal(noClockFinal.clock,130,'An authoritative FT result closes event coverage without a clock');
assert.equal(noClockFinal.coverage.cornerThrough,130,
 'RESULT_CORNERFT reconciles the complete final corner timeline when the clock is omitted');

// Stoppage-time incidents are still part of regular-time settlement. This
// reproduces the reported 15 -> 17 corner case: two incidents arrive at 91' and 94'.
const lateTimeline=[
 ...Array.from({length:15},(_,i)=>({
  id:'pre-late-'+i,type:'corner_kick',team:i<8?1:2,gt:String(5+i*5)
 })),
 {id:'corner-91',type:'corner_kick',team:1,gt:'90',clk:'91:20'},
 {id:'corner-94',type:'corner_kick',team:2,gt:'90+4',clk:'94:06'}
];
const shownLate=providerTimeline('late-match',lateTimeline);
assert.equal(shownLate.length,17,'All 17 corners must remain in the displayed history');
assert.deepEqual(shownLate.slice(-2).map(e=>[e.minute,e.addedMinute,e.minuteLabel]),[
 [91,1,'91'],[94,4,'94']
],'Display timeline retains absolute minute and provider notation separately');
// A final-result corner pair can lag behind the canonical chronology.
// The correct pair is whichever native counter pair matches all taken corners.
// One event ledger must reconcile goals, corners and both card colours.
const allMarketRows=[
 {id:'all-g1',type:'score_change',team:1,gt:12},
 {id:'all-g2',type:'score_change',team:2,gt:38},
 {id:'all-c1',type:'corner_kick',team:1,gt:15,isTaken:true},
 {id:'all-c2',type:'corner_kick',team:2,gt:40,isTaken:true},
 {id:'all-y1',type:'yellow_card',team:1,gt:50},
 {id:'all-y2',type:'yellow_card',team:1,gt:62},
 {id:'all-r1',type:'red_card',team:2,gt:80},
 {id:'all-f1',type:'foul',team:1,gt:25},
 {id:'all-f2',type:'foul',team:2,gt:55}
];
const allMarketFrame=normalizeLiveFrame({Match:{
 EventStatus:40,MatchStatusID:40,Score:'1:1',MatchTimeExtended:'90:00',
 CornersTeam1:1,CornersTeam2:1,
 YellowCardsTeam1:2,YellowCardsTeam2:0,
 RedCardsTeam1:0,RedCardsTeam2:1,
 FoulsTeam1:1,FoulsTeam2:1
},MatchStatisticsAndEvents:{Events:allMarketRows}});
assert.deepEqual(
 ['goal','corner','card','foul'].map(kind=>allMarketFrame.coverage[kind+'Through']),
 [130,130,130,130],
 'Goals, corners, cards and fouls all need the same complete reconciled timeline'
);
assert.equal(allMarketFrame.cardColorsVerified,true,
 'Yellow and red card counts must both reconcile before colour-specific markets settle');

const dortmundTimeline=[
 {id:'d-home-1',type:'corner_kick',team:1,gt:10,isTaken:true},
 {id:'d-home-2',type:'corner_kick',team:1,gt:22,isTaken:true},
 ...Array.from({length:5},(_,i)=>({id:'d-away-'+i,type:'corner_kick',team:2,gt:30+i*7,isTaken:true}))
];
const dortmundMatch={
 EventStatus:40,MatchStatusID:40,Score:'1:5',
 CornersTeam1:2,CornersTeam2:5,RESULT_CORNERFT:'1:5',
 MatchStatisticsAndEvents:{Events:dortmundTimeline}
};
const dortmundData={Match:dortmundMatch,MatchStatisticsAndEvents:{Events:dortmundTimeline}};
const dortmundFrame=normalizeLiveFrame(dortmundData);
assert.deepEqual(dortmundFrame.teams.corner,{home:2,away:5},
 'Chronology proves the cumulative 2-5 pair and rejects stale RESULT_CORNERFT 1-5');
assert.equal(dortmundFrame.coverage.cornerThrough,130,
 'A complete final 2-5 timeline is eligible for corner-market settlement');
const dortmundInfo=infoOf({match_id:8098,service:'LIVE'},dortmundMatch,{statuses:new Map()});
assert.deepEqual([dortmundInfo.stats.home.corners,dortmundInfo.stats.away.corners],[2,5],
 'The match statistics display uses the same chronology-reconciled pair');
assert.equal(dortmundInfo.stats.home.cornersFT,undefined,
 'A contradictory FT pair is not exposed as trusted period evidence');
assert.equal(dortmundInfo.stats.home.corners2H,undefined,
 'A stale FT pair cannot manufacture second-half corner totals');
const dortmundHistory=projectZizobetHistory(8098,dortmundData);
assert.deepEqual(dortmundHistory.details.corners,{home:2,away:5},
 'The sporting archive uses the same reconciled final corner pair');
assert.equal(dortmundHistory.details.cornerPeriods,undefined,
 'Contradictory FT pair data cannot be used to grade period-corner markets');
const conflictingDortmund=normalizeLiveFrame({
 Match:{...dortmundMatch,CornersTeam1:1,CornersTeam2:5,RESULT_CORNERFT:'1:5'},
 MatchStatisticsAndEvents:{Events:dortmundTimeline}
});
assert.equal(conflictingDortmund.coverage.cornerThrough,undefined,
 'If neither native pair matches the chronology, corner settlement stays pending');

const lateMatch={MatchStatusID:40,Score:'1:0',CornersTeam1:8,CornersTeam2:7,
 RESULT_CORNERFT:'9:8'};
const lateData={Match:lateMatch,TimeLines:lateTimeline};
const lateFrame=normalizeLiveFrame(lateData);
assert.equal(lateFrame.ended,true,'MatchStatusID=40 is sufficient FT evidence');
assert.deepEqual(lateFrame.teams.corner,{home:9,away:8},
 'Use the final 17-corner provider counter, not the stale pre-90 counter');
assert.equal(lateFrame.events.filter(e=>e.type==='corner').length,17);
assert.equal(lateFrame.coverage.cornerThrough,130,
 'A reconciled final timeline covers stoppage time even when no final clock is supplied');
const lateHistory=projectZizobetHistory(8099,lateData,{home:'Inter',away:'Opponent'});
assert.ok(lateHistory.verifiedKinds.includes('corner'),
 'The 15+2 chronology reconciles and becomes verified Zizobet corner facts');
assert.equal(lateHistory.events.at(-2).minute,91);
assert.equal(lateHistory.events.at(-1).minute,94);

// A header can mark FT via MatchStatusID while the detailed endpoint omits
// EventStatus. That detail must be archived rather than silently discarded.
assert.equal(isFinalZizobetMatch({MatchStatusID:40}),true,
 'MatchStatusID alone marks the fixture ended for scheduling and display');
assert.equal(isFinalZizobetMatch({EventStatus:40}),true);
assert.equal(isFinalZizobetMatch({MatchStatusID:30}),false);
assert.equal(shouldProcessFinalHistoryDetail('ended',{MatchStatusID:40}),true);
assert.equal(shouldProcessFinalHistoryDetail('ended',{EventStatus:40}),true);
assert.equal(shouldProcessFinalHistoryDetail('ended',{}),true,
 'An omitted status on the detail response is not proof that timeline data is stale');
assert.equal(shouldProcessFinalHistoryDetail('ended',{EventStatus:30,MatchStatusID:40}),false,
 'An explicit non-final detail status is still rejected');
assert.equal(postFinalHistoryRetryDelay(2*60_000,60_000,1),6_000);
assert.equal(postFinalHistoryRetryDelay(2*60_000,60_000,10),6_000);
assert.equal(postFinalHistoryRetryDelay(2*60_000,60_000,11),15_000);
assert.equal(postFinalHistoryRetryDelay(2*60_000,60_000,20),15_000);
assert.equal(postFinalHistoryRetryDelay(2*60_000,60_000,21),30_000);
assert.equal(postFinalHistoryRetryDelay(2*60_000,60_000,40),30_000);
assert.equal(postFinalHistoryRetryDelay(2*60_000,60_000,41),60_000);
assert.equal(postFinalHistoryRetryDelay(50*60_000,60_000,41),300_000);
assert.deepEqual(newlyConfirmedHistoryKinds([],['corner','goal']),['corner','goal']);
assert.deepEqual(newlyConfirmedHistoryKinds(['corner'],['corner','goal']),['goal']);
assert.deepEqual(newlyConfirmedHistoryKinds(['corner','goal'],['corner','goal']),[]);

const ui=readFileSync(new URL('../web/src/components/Tracker/PitchTracker.tsx',import.meta.url),'utf8');
const css=readFileSync(new URL('../web/src/styles/zshop.css',import.meta.url),'utf8');
assert.doesNotMatch(ui,/\.slice\(0,\s*8\)/,
 'Eight visible rows must not delete old events from the match-history UI');
assert.match(ui,/className="zshop-tracker-events" role="region" tabIndex=\{0\}/,
 'History must be a scrollable, keyboard-accessible region');
assert.match(css,/\.zshop-tracker-events\{[^}]*max-height:[^}]*overflow-y:auto/,
 'Show approximately eight entries and allow scrolling all the way to minute one');

assert.equal(resolveMarketTitle('Correct score AAMS-logic',{}),'Correct score AAMS-logic',
 'AAMS labels are no longer rewritten into the standard Correct Score family');
assert.equal(resolveMarketTitle('Next Goal 1st',{}),'Next Goal 1st');
assert.equal(resolveMarketTitle('Next Goal 2nd',{}),'Next Goal 2nd');
const providerMeta={
 liveMarkets:new Map([[75001,{Name:'Next Goal 1st'}],[75002,{Name:'Next Goal 2nd'}]]),
 preMarkets:new Map(),
 positions:new Map([['h','1'],['a','2']]),
};
const quotes=[
 {mid:75001,id:901,pid:'h',v:2.1,seq:1},
 {mid:75002,id:902,pid:'a',v:3.2,seq:2},
];
const original=oddsOf({match_id:8080},quotes,providerMeta,true);
assert.equal(original.length,2);
assert.deepEqual(original.map(o=>o.marketName),['Next Goal 1st','Next Goal 2nd'],
 'Zizobet quote titles must not be collapsed into one generic Next Goal');
assert.notEqual(original[0].marketKey,original[1].marketKey);
assert.deepEqual(original.map(o=>o.price),[2.1,3.2],
 'Different goal ordinals retain their own quoted prices');
assert.deepEqual(original.map(o=>o.outcomeKey),['1','2'],
 'Original selection team identity is retained');
const aamsRows=oddsOf({match_id:8083,home:'Real Madrid U19',away:'PSV Eindhoven U19'},[
 {mid:75003,id:903,pid:'h',v:2.65}
],{
 liveMarkets:new Map([[75003,{Name:'Correct score AAMS-logic'}]]),
 preMarkets:new Map(),positions:new Map([['h','Any other score']])
},true);
assert.equal(aamsRows.length,0,'AAMS-logic offers are excluded before delivery or ticket acceptance');
assert.equal(original[0].marketKey.split('@').length,2,
 'Unmodified provider market parameters are encoded in the native key');

console.log('PASS Zizobet full event chronology; eight-row scroll viewport does not cut settling evidence');
