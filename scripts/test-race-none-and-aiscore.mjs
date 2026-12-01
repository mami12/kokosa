import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {liveContract,gradeLiveContract,gradeFromAcceptedCounters} from '../server/ledger/live-contract-rules.mjs';
import {frozenLiveContract} from '../server/ledger/live-contract-context.mjs';
import {gradeStoredEventContract} from '../server/ledger/match-event-facts.mjs';
import {primaryLiveDecision,verifiedSecondLiveDecision} from '../server/ledger/verified-live-settlement.mjs';
import {createLiveSettlementPreviews} from '../server/ledger/live-shadow-settlement.mjs';
import {parseAiScoreScorers,enrichPrimaryScorerNames} from '../server/stats-providers/aiscore-scorer-enrichment.mjs';
import {aiscoreFixtureMatches,selectedInformationEndpoints} from '../server/stats-providers/football-information.mjs';

const race=(event,choice,noneOffered=true)=>liveContract({
 market_name:'Which team wins race to 7 '+event,
 outcome_name:choice,raceNoneOffered:noneOffered
});
for(const [market,event] of [['goals','goal'],['corners','corner'],['cards','card']]){
 assert.equal(race(market,'1')?.event,event);
 assert.equal(race(market,'2')?.side,'away');
 assert.equal(race(market,'None')?.side,'none');
 assert.equal(race(market,'Asnjëra')?.side,'none');
 assert.equal(race(market,'X')?.side,'none');
 assert.equal(race(market,'None')?.noneOffered,true);
}
const halfRace=liveContract({
 market_name:'1st half - Which team wins race to 7 corners',outcome_name:'None'});
assert.deepEqual([halfRace?.kind,halfRace?.event,halfRace?.half,halfRace?.target,halfRace?.side],
 ['half-race','corner',1,7,'none'],
 'The 1H race is isolated from FT and needs a verified 1H incident chronology');
const evidence=(event,home,away,reached=null,full=true)=>async(sql,args)=>{
 if(sql.includes('app_match_event_source_state'))return {rows:[{timeline_available:true}]};
 if(sql.includes("provider='zizobet-dashboard'"))return {rows:[]};
 assert.match(sql,/with covered as/);
 const target=7;
 assert.equal(args[7],target);
 return {rows:[{
  home,away,total:home+away,count_home:home,count_away:away,
  through_minute:90,complete:full,open_recovery_gap:false,
  observed_at:'2026-11-08T18:42:00Z',confirmed_at:'2026-11-08T18:41:55Z',
  second_poll_at:'2026-11-08T18:42:00Z',
  race_home_time:reached==='home'?32*60:null,
  race_away_time:reached==='away'?43*60:null
 }]};
};
const result=(home,away)=>({home_score:home,away_score:away,corners_home:home,corners_away:away,cards_home:home,cards_away:away});
const stored=async(event,choice,home,away,reached=null,full=true,noneOffered=true)=>gradeStoredEventContract({
 match_id:1,id:'test-line',live_contract:race(event,choice,noneOffered)
},full?result(home,away):null,{execute:evidence(event,home,away,reached,full)});
for(const event of ['goals','corners','cards']){
 assert.equal(await stored(event,'None',6,5),'WON','No team reaches X, quoted None wins');
 assert.equal(await stored(event,'1',6,5),'LOST','Home loses the three-way race if nobody reaches X');
 assert.equal(await stored(event,'2',6,5),'LOST','Away loses the three-way race if nobody reaches X');
 assert.equal(await stored(event,'1',6,5,null,true,false),'VOID','Two-way race preserves its refund rule');
 assert.equal(await stored(event,'None',7,4,'home'),'LOST');
 assert.equal(await stored(event,'1',7,4,'home'),'WON');
 assert.equal(await stored(event,'2',7,4,'home'),'LOST');
 assert.equal(await stored(event,'None',6,5,null,false),null,'No payout before FT completeness');
}
const prematch={service:'PREMATCH',start_at:'2030-01-01T17:00:00Z',home:'Home',away:'Away'};
assert.equal(frozenLiveContract({market_name:'Which team wins race to 7 corners',
 outcome_name:'None',raceNoneOffered:true},prematch,Date.parse('2026-11-08T12:00:00Z'))?.side,'none');
const time='2026-11-08T17:31:00Z';
const live={service:'LIVE',home:'Home',away:'Away',home_score:0,away_score:0,
 score_at:time,clock_at:time,match_time_ms:31*60000};
const cards={market_name:'Which team wins race to 7 cards',outcome_name:'None',raceNoneOffered:true};
assert.throws(()=>frozenLiveContract(cards,live,Date.parse(time)),
 error=>error.code==='MARKET_EVIDENCE_UNSUPPORTED','Never accept LIVE card race with no verified card count');
assert.equal(frozenLiveContract({...cards,raceCardSnapshot:{count_home:3,count_away:2,
 through_minute:31,observed_at:time,confirmed_at:time}},live,Date.parse(time))?.baseline?.home,3);
const c=race('corners','None');
assert.equal(gradeLiveContract(c,{events:[],clock:90,counts:{corner:0},coverage:{cornerThrough:90}},{ended:true}),'WON');
assert.equal(gradeFromAcceptedCounters({...c,baseline:{home:0,away:0}},
 {teams:{corner:{home:6,away:5}},ended:true}),'WON');

// LIVE second-half Race to X freezes the official HT counter pair and
// grades only increments after that baseline, not first-half corners.
const halfRace2H=liveContract({
 market_name:'2nd half - Which team wins race to 2 corners',
 outcome_name:'Home'
});
assert.deepEqual([halfRace2H?.kind,halfRace2H?.half,halfRace2H?.target,halfRace2H?.side],
 ['half-race',2,2,'home']);
const h2Frame={
 source:'zizobet-dashboard',dashboardObservation:true,clock:78.5,ended:false,
 teams:{corner:{home:5,away:3}},counts:{corner:8}
};
const h2Contract={...halfRace2H,baseline:{home:3,away:2}};
assert.equal(gradeFromAcceptedCounters(h2Contract,h2Frame),'WON',
 'Second-half Race to X uses post-HT deltas');
assert.equal(gradeFromAcceptedCounters({...h2Contract,side:'away'},h2Frame),'LOST');
assert.equal(gradeFromAcceptedCounters(h2Contract,{...h2Frame,clock:44.9}),null,
 'A second-half race cannot use counters before 2H begins');
const firstHalfRace=liveContract({
 market_name:'1st half - Which team wins race to 2 corners',
 outcome_name:'Home'
});
assert.equal(gradeFromAcceptedCounters({...firstHalfRace,baseline:{home:0,away:0}},
 {source:'zizobet-dashboard',dashboardObservation:true,clock:44.8,
  teams:{corner:{home:2,away:1}},ended:false}),'WON',
 'First-half race counts the first-half cumulative counters from zero');
assert.equal(gradeFromAcceptedCounters({...firstHalfRace,baseline:{home:0,away:0}},
 {source:'zizobet-dashboard',dashboardObservation:true,clock:45,
  teams:{corner:{home:2,away:1}},ended:false}),null,
 'First-half race must not run into 2H counters');
assert.equal(gradeFromAcceptedCounters({...firstHalfRace,baseline:{home:0,away:0}},
 {source:'zizobet-dashboard',dashboardObservation:true,clock:45.7,phase:'first',
  teams:{corner:{home:2,away:1}},ended:false}),'WON',
 'A 45+ first-half race remains open while the provider confirms the first-half phase');
assert.equal(gradeFromAcceptedCounters(h2Contract,{...h2Frame,clock:45,phase:'first'}),null,
 'Minute 45 in first-half stoppage is not the start of the second half');
assert.equal(gradeFromAcceptedCounters(h2Contract,{...h2Frame,clock:45,phase:'second'}),'WON',
 'An explicit second-half phase can begin on the 45-minute boundary');
const yellowRace={version:1,kind:'race',event:'card',cardColor:'yellow',
 target:2,side:'home',baseline:{home:1,away:0}};
const yellowFrame={source:'zizobet-dashboard',dashboardObservation:true,
 clock:77,cardColorsVerified:true,
 teams:{card:{home:3,away:0},yellowCard:{home:2,away:0},redCard:{home:1,away:0}}};
assert.equal(gradeFromAcceptedCounters(yellowRace,yellowFrame),'WON',
 'A yellow-card race uses yellow counters, not the combined card total');
const yellowInterval={version:1,kind:'window-total',event:'card',cardColor:'yellow',
 from:70,to:80,entryClockMinute:75,entryBaseline:{home:1,away:0},
 threshold:0.5,choice:'over'};
assert.equal(gradeFromAcceptedCounters(yellowInterval,{...yellowFrame,clock:76,
 teams:{...yellowFrame.teams,yellowCard:{home:2,away:0}}}),'WON',
 'Interval Over/Under can use separately confirmed yellow-card increments');

// Freeze a live second-half baseline from the confirmed HT data.
const h2At='2026-11-08T17:58:00Z';
const h2Match={
 service:'LIVE',home:'Home',away:'Away',
 match_time_ms:58*60000,clock_at:h2At,score_at:h2At,
 home_score:1,away_score:0,feed_status:'Second Half',
 raw:{homeTeam:{id:'h1'},awayTeam:{id:'a1'}},
 stats:{
  h1:{corners:4,_observedAt:{corners:h2At}},
  a1:{corners:3,_observedAt:{corners:h2At}}
 }
};
const frozenH2=frozenLiveContract({
 market_name:'2nd half - Which team wins race to 2 corners',
 outcome_name:'Home',nativeQuoteVerified:true,
 raceHalfBaseline:{home:3,away:2}
},h2Match,Date.parse(h2At));
assert.deepEqual(frozenH2?.baseline,{home:3,away:2},
 'LIVE 2H quote freezes independent first-half totals');
const frozenH2NonNative=frozenLiveContract({
 market_name:'2nd half - Which team wins race to 2 corners',
 outcome_name:'Home',raceHalfBaseline:{home:3,away:2}
},h2Match,Date.parse(h2At));
assert.deepEqual(frozenH2NonNative?.baseline,{home:3,away:2},
 'Non-native LIVE 2H race also uses HT counters instead of rejecting the market');


// Dashboard-only Race previews still require two same-source observations,
// the accepted baseline and unchanged counters. A primary/secondary source
// swap may not be treated as two confirmations of one decision.
const dashContract={...h2Contract,baseline:{home:3,away:2}};
const firstAt='2026-11-30T18:00:01.000Z';
const previewAt='2026-11-30T18:00:05.000Z';
const currentAt='2026-11-30T18:00:10.000Z';
const nowAt='2026-11-30T18:00:15.000Z';
const dashFrame={
 source:'zizobet-dashboard',dashboardObservation:true,clock:78.5,ended:false,
 teams:{corner:{home:5,away:3}},counts:{corner:8},events:[],coverage:{}
};
const dashboardDecision=primaryLiveDecision(dashContract,dashFrame);
assert.equal(dashboardDecision,'WON');
const verifiedDashboard=verifiedSecondLiveDecision({
 open_recovery_gap:false,payload:{
  contract:dashContract,frame:dashFrame,frameAt:firstAt
 },live_contract:dashContract,provider_frame:{...dashFrame,clock:79},
 placed_at:'2026-11-30T17:59:00.000Z',
 preview_at:previewAt,frame_at:currentAt,second_seen_at:'2026-11-30T18:00:12.000Z',
 proposed_status:'WON'
},{now:Date.parse(nowAt)});
assert.equal(verifiedDashboard,'WON',
 'Two separate Dashboard polls with the same stable race counters may verify the same result');
assert.equal(verifiedSecondLiveDecision({
 open_recovery_gap:false,payload:{
  contract:dashContract,frame:dashFrame,frameAt:firstAt
 },live_contract:dashContract,
 provider_frame:{source:'zizobet',clock:79,ended:false,
  teams:{corner:{home:5,away:3}},counts:{corner:8},events:[],coverage:{}},
 placed_at:'2026-11-30T17:59:00.000Z',
 preview_at:previewAt,frame_at:currentAt,second_seen_at:'2026-11-30T18:00:12.000Z',
 proposed_status:'WON'
},{now:Date.parse(nowAt)}),null,
 'A Dashboard preview cannot be confirmed by a different source frame');

// The first preview must preserve Dashboard identity, card-color precision,
// exact observed clock and half phase; otherwise its second-poll verifier
// cannot safely recognise the Dashboard observation.
let savedPreview=null;
const previewFrame={
 source:'zizobet-dashboard',dashboardObservation:true,cardColorsVerified:true,
 clock:76,phase:'first',observedClock:{minute:76,second:14},
 teams:{card:{home:3,away:0},yellowCard:{home:2,away:0},redCard:{home:1,away:0}},
 counts:{card:3},coverage:{},events:[],ended:false
};
const previewContract={version:1,kind:'race',event:'card',cardColor:'yellow',
 target:2,side:'home',baseline:{home:1,away:0}};
const previewResult=await createLiveSettlementPreviews({
 now:()=>Date.parse('2026-11-30T18:00:05.000Z'),matchId:8801,
 runQuery:async(sql,args)=>{
  if(sql.includes('select l.id as line_id'))return {rows:[{
   line_id:'20000000-0000-4000-8000-000000000099',ticket_id:'10000000-0000-4000-8000-000000000099',
   match_id:8801,live_contract:previewContract,placed_at:'2026-11-30T17:59:00.000Z',
   provider_frame:previewFrame,frame_at:'2026-11-30T18:00:05.000Z',open_recovery_gaps:0
  }]};
  if(sql.includes('insert into app_live_settlement_preview')){savedPreview=JSON.parse(args[3]);return {rowCount:1};}
  throw Error('Unexpected Dashboard preview query '+sql);
 }
});
assert.equal(previewResult.proposed,1);
assert.equal(savedPreview.frame.dashboardObservation,true);
assert.equal(savedPreview.frame.cardColorsVerified,true);
assert.equal(savedPreview.frame.phase,'first');
assert.deepEqual(savedPreview.frame.observedClock,{minute:76,second:14});
assert.equal(verifiedSecondLiveDecision({
 open_recovery_gap:false,payload:savedPreview,live_contract:previewContract,
 provider_frame:{...previewFrame,clock:76.5},
 placed_at:'2026-11-30T17:59:00.000Z',
 preview_at:'2026-11-30T18:00:05.000Z',
 frame_at:'2026-11-30T18:00:12.000Z',
 second_seen_at:'2026-11-30T18:00:12.000Z',
 proposed_status:'WON'
},{now:Date.parse('2026-11-30T18:00:20.000Z')}),'WON',
 'Saved Dashboard previews retain their identity through the independent second poll');

const payload={data:{match:{id:'abcde1234567',home_team:{name:'Home'},away_team:{name:'Away'}},
 events:[{event_type:'goal',team:'home',minute:'24',player:{id:'p1',name:'Goal Scorer'}},
 {event_type:'goal',team:'away',minute:'52',player_name:'Away Scorer'},
 {event_type:'goal',team:'home',minute:'65',own_goal:true,player_name:'Not Scorer'}]}};
assert.equal(aiscoreFixtureMatches(payload,'abcde1234567',{home:'Home',away:'Away'}),true);
assert.equal(aiscoreFixtureMatches(payload,'abcde1234567',{home:'Away',away:'Home'}),false);
assert.equal(selectedInformationEndpoints({aiscore_id:'abcde1234567'},['player']).length,2);
assert.deepEqual(parseAiScoreScorers(payload).map(e=>e.playerName),['Goal Scorer','Away Scorer']);
let modified=0;
const execute=async(sql)=>{
 if(sql.includes('select mapping_status'))return {rows:[{mapping_status:'CONFIRMED'}]};
 if(sql.includes('select provider_event_id'))return {rows:[{provider_event_id:'provider-goal-24'}]};
 if(sql.includes('update app_match_event_fact')){modified++;return {rowCount:1};}
 throw Error('unexpected DB query');
};
assert.deepEqual(await enrichPrimaryScorerNames(123,payload,{execute}),{updated:2,scorers:2});
assert.equal(modified,2,'Only confirmed, uniquely matched goal scorers are saved');
console.log('PASS Race to X 1/2/None for goals corners cards and AiScore confirmed scorer parser');
