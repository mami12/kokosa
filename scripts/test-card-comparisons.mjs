import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {liveContract} from '../server/ledger/live-contract-rules.mjs';
import {gradeCardComparisonFacts} from '../server/ledger/card-comparisons.mjs';
import {gradeStoredEventContract} from '../server/ledger/match-event-facts.mjs';
import {marketEvidenceRequirement} from '../server/ledger/market-evidence-requirements.mjs';
import {eventMarketRequirement} from '../server/ledger/event-market-policy.mjs';

const cards=[
 {team:'home',minute:10,seconds:610,phase:'1H',card_color:'yellow'},
 {team:'away',minute:25,seconds:1500,phase:'First Half',card_color:'red'},
 {team:'home',minute:47,seconds:2820,phase:'45+2',card_color:'yellow'},
 {team:'away',minute:70,seconds:4200,phase:'2H',card_color:'yellow'},
 {team:'away',minute:74,seconds:4440,phase:'Second Half',card_color:'red'},
 {team:'home',minute:120,seconds:7200,phase:'ET',card_color:'red'}
]; // Regulation: home 2, away 3. H1 3 cards (including 45+), H2 2 cards. ET is not regulation.

for(const [title,selection,mode,field,expected] of [
 ['Most Cards','1','most-team','side','home'],
 ['Most Cards','2','most-team','side','away'],
 ['Most Cards','X','most-team','side','none'],
 ['Highest scoring halve in cards','1st Half','most-half','choice',1],
 ['Highest scoring halve in cards','2nd Half','most-half','choice',2],
 ['Highest scoring halve in cards','Draw','most-half','choice',0],
 ['Both teams to receive cards','Yes','both-teams','choice',true],
 ['Both teams to receive cards','No','both-teams','choice',false],
 ['Card shown in both halves','Yes','both-halves','choice',true],
 ['Card shown in both halves','No','both-halves','choice',false]
]){
 const contract=liveContract({market_name:title,outcome_name:selection});
 assert.equal(contract?.kind,'card-comparison',title+' must be admitted as an event contract');
 assert.equal(contract.mode,mode,title+' comparison mode');
 assert.equal(contract[field],expected,title+' parsed choice');
 assert.equal(gradeCardComparisonFacts(contract,cards,{complete:true}),
  title==='Most Cards'&&selection==='1'?'LOST':
  title==='Most Cards'&&selection==='2'?'WON':
  title==='Most Cards'&&selection==='X'?'LOST':
  title==='Highest scoring halve in cards'&&selection==='1st Half'?'WON':
  title==='Highest scoring halve in cards'&&selection==='2nd Half'?'LOST':
  title==='Highest scoring halve in cards'&&selection==='Draw'?'LOST':
  title==='Both teams to receive cards'&&selection==='Yes'?'WON':
  title==='Both teams to receive cards'&&selection==='No'?'LOST':
  title==='Card shown in both halves'&&selection==='Yes'?'WON':'LOST',
  title+' '+selection);
 assert.equal(gradeCardComparisonFacts(contract,cards,{complete:false}),null,
  'Partial chronology cannot settle '+title);
}

// Zizobet also offers Most Cards separately for the first and second half.
const firstHalfMost=liveContract({market_name:'1st half - Most cards',outcome_name:'1'});
assert.deepEqual([firstHalfMost?.kind,firstHalfMost?.mode,firstHalfMost?.half],
 ['card-comparison','most-team-period',1]);
assert.equal(gradeCardComparisonFacts(firstHalfMost,cards,{complete:true}),'WON',
 'The 45+2 card remains in the first-half Most Cards comparison');
const secondHalfMost=liveContract({market_name:'2nd half - Most cards',outcome_name:'2'});
assert.deepEqual([secondHalfMost?.kind,secondHalfMost?.mode,secondHalfMost?.half],
 ['card-comparison','most-team-period',2]);
assert.equal(gradeCardComparisonFacts(secondHalfMost,cards,{complete:true}),'WON',
 'Second-half Most Cards uses only second-half card facts');
assert.equal(eventMarketRequirement({market_name:'1st half - Most cards'}),null,
 'The implemented first-half card comparison must pass the offer-admission policy');
const firstHalfRequirement=marketEvidenceRequirement({
 market_name:'1st half - Most cards',live_contract:firstHalfMost
});
assert.equal(firstHalfRequirement.type,'event-sequence');
assert.equal(firstHalfRequirement.scope,'first_half');

// Yellow/red comparisons use only verified card colours and ignore ET cards.
const mostYellow=liveContract({market_name:'Most Yellow Cards',outcome_name:'1'});
assert.deepEqual([mostYellow?.kind,mostYellow?.mode,mostYellow?.cardColor],
 ['card-comparison','most-team','yellow']);
assert.equal(gradeCardComparisonFacts(mostYellow,cards,{complete:true,cardColorsVerified:true}),'WON');
const mostRed=liveContract({market_name:'Most Red Cards',outcome_name:'2'});
assert.equal(mostRed?.cardColor,'red');
assert.equal(gradeCardComparisonFacts(mostRed,cards,{complete:true,cardColorsVerified:true}),'WON');
assert.equal(gradeCardComparisonFacts(mostRed,cards,{complete:true,cardColorsVerified:false}),null,
 'A red/yellow comparison needs verified card-colour facts');

// A tie in Highest Scoring Half is a refund unless Draw was quoted.
const tiedHalves=[
 {team:'home',minute:10,phase:'1H'},
 {team:'away',minute:20,phase:'1H'},
 {team:'home',minute:60,phase:'2H'},
 {team:'away',minute:70,phase:'2H'}
];
const twoWayHalf=liveContract({market_name:'Highest scoring halve in cards',outcome_name:'1st Half'});
assert.equal(gradeCardComparisonFacts(twoWayHalf,tiedHalves,{complete:true}),'VOID');
const drawHalf=liveContract({market_name:'Highest scoring halve in cards',outcome_name:'Draw'});
assert.equal(gradeCardComparisonFacts(drawHalf,tiedHalves,{complete:true}),'WON');

// A tie refunds a two-way "Most Cards" quote. A quoted Draw changes it to a
// real third outcome instead of a refund.
const tieCards=[
 {team:'home',minute:10,phase:'1H'},
 {team:'away',minute:22,phase:'1H'}
];
const twoWay=liveContract({market_name:'Most Cards',outcome_name:'1'});
assert.equal(gradeCardComparisonFacts(twoWay,tieCards,{complete:true}),'VOID');
const threeWay=liveContract({market_name:'Most Cards',outcome_name:'1',cardDrawOffered:true});
assert.equal(gradeCardComparisonFacts(threeWay,tieCards,{complete:true}),'LOST');
const drawPick=liveContract({market_name:'Most Cards',outcome_name:'X',cardDrawOffered:true});
assert.equal(gradeCardComparisonFacts(drawPick,tieCards,{complete:true}),'WON');

// A minute-45 event without an explicit phase cannot be assigned to either half.
assert.equal(gradeCardComparisonFacts(
 liveContract({market_name:'Card shown in both halves',outcome_name:'Yes'}),
 [...cards,{team:'home',minute:45,phase:null}],{complete:true}),null);

// Period/event comparisons must never fall back to the ordinary final-score grader.
const admission=eventMarketRequirement({market_name:'Most Cards'});
assert.equal(admission,null,'The implemented Most Cards market must pass offer admission');
assert.equal(eventMarketRequirement({market_name:'Most Yellow Cards'}),null);
assert.equal(eventMarketRequirement({market_name:'Most Red Cards'}),null);
const requirement=marketEvidenceRequirement({
 market_name:'Most Cards',
 live_contract:liveContract({market_name:'Most Cards',outcome_name:'2'})
});
assert.equal(requirement.type,'event-sequence');

const execute=async(sql,args=[])=>{
 if(sql.startsWith('with covered as'))return {rows:[{
  home:3,away:3,total:6,count_home:3,count_away:3,
  normal_home:2,normal_away:3,through_minute:120,
  complete:true,phase_ambiguous:false,open_recovery_gap:false,
  observed_at:'2026-11-08T19:42:01Z',confirmed_at:'2026-11-08T19:42:00Z',
  second_poll_at:'2026-11-08T19:42:01Z'
 }]};
 if(sql.includes('select minute,seconds,team,phase,card_color'))
  return {rows:cards};
 throw Error('Unexpected SQL '+sql.slice(0,140));
};
const officialResult={
 source:'ZIZOBET',home_score:1,away_score:1,
 cards_home:2,cards_away:3
};
assert.equal(await gradeStoredEventContract({
 id:'00000000-0000-4000-8000-000000000003',
 match_id:99,
 live_contract:liveContract({market_name:'Most Cards',outcome_name:'2'})
},officialResult,{execute}),'WON',
 'The primary event-fact grader must settle the accepted quote from complete Zizobet facts');


const red=liveContract({market_name:'Most Red Cards',outcome_name:'2'});
assert.equal(red?.kind,'card-comparison');
assert.equal(red?.cardColor,'red');
assert.equal(gradeCardComparisonFacts(red,cards,{complete:true,cardColorsVerified:true}),'WON',
 'Most Red Cards counts only verified red dismissals and ignores extra time');
assert.equal(gradeCardComparisonFacts(red,cards,{complete:true,cardColorsVerified:false}),null,
 'red-card comparisons must remain pending when Dashboard/Timeline color classification is unverified');
const yellow=liveContract({market_name:'Most Yellow Cards',outcome_name:'1'});
assert.equal(yellow?.cardColor,'yellow');
assert.equal(gradeCardComparisonFacts(yellow,cards,{complete:true,cardColorsVerified:true}),'WON');
const firstHalfRed=liveContract({market_name:'1st half - Most red cards',outcome_name:'2'});
assert.deepEqual({kind:firstHalfRed?.kind,mode:firstHalfRed?.mode,half:firstHalfRed?.half,cardColor:firstHalfRed?.cardColor},
 {kind:'card-comparison',mode:'most-team-period',half:1,cardColor:'red'});
assert.equal(gradeCardComparisonFacts(firstHalfRed,cards,{complete:true,cardColorsVerified:true}),'WON');
const firstHalfMost=liveContract({market_name:'1st half - Most cards',outcome_name:'1'});
assert.equal(firstHalfMost?.half,1);
assert.equal(gradeCardComparisonFacts(firstHalfMost,cards,{complete:true}),'WON');
const secondHalfMost=liveContract({market_name:'2nd half - Most cards',outcome_name:'2'});
assert.equal(secondHalfMost?.half,2);
assert.equal(gradeCardComparisonFacts(secondHalfMost,cards,{complete:true}),'WON');
const redHalfComparison=liveContract({market_name:'Highest scoring halve in red cards',outcome_name:'Draw'});
assert.equal(gradeCardComparisonFacts(redHalfComparison,cards,{complete:true,cardColorsVerified:true}),'WON',
 'A tie in verified red-card counts between halves selects Draw');
assert.equal(eventMarketRequirement({market_name:'Most Red Cards'}),null);
assert.equal(eventMarketRequirement({market_name:'1st half - Most cards'}),null);
const firstHalfRequirement=marketEvidenceRequirement({
 market_name:'1st half - Most cards',live_contract:firstHalfMost
});
assert.equal(firstHalfRequirement.type,'event-sequence');
assert.equal(firstHalfRequirement.scope,'first_half',
 'first-half card comparisons must be classified against first-half coverage');
assert.equal(gradeCardComparisonFacts(red,[...cards,{team:'home',minute:40,phase:'1H'}],
 {complete:true,cardColorsVerified:true}),null,
 'a missing card color cannot be counted in a color-specific market');

// Exercise the full fallback path: when the Zizobet TimeLines list is absent,
// the separately complete Dashboard chronology may settle the same contract.
// Dashboard color comparisons require its explicit verified-color proof too.
const dashboardExecute=async(sql,args=[])=>{
 if(sql.startsWith('with covered as')){
  const dashboard=args[15]==='zizobet-dashboard';
  return {rows:[{
   home:dashboard?2:0,away:dashboard?3:0,total:dashboard?5:0,
   normal_home:dashboard?2:0,normal_away:dashboard?3:0,
   count_home:dashboard?2:0,count_away:dashboard?3:0,
   through_minute:92,complete:dashboard,phase_ambiguous:false,
   open_recovery_gap:false,
   observed_at:'2026-11-08T19:42:01Z',
   confirmed_at:'2026-11-08T19:42:00Z',
   second_poll_at:'2026-11-08T19:42:01Z',
   card_colors_verified:dashboard
  }]};
 }
 if(sql.startsWith('select timeline_available,timeline_complete,timeline_truncated'))
  return {rows:[{timeline_available:false,timeline_complete:false,timeline_truncated:false}]};
 if(sql.startsWith('select complete,confirmed_at'))
  return {rows:[{complete:true,confirmed_at:'2026-11-08T19:42:00Z'}]};
 if(sql.includes('select minute,seconds,team,phase,card_color'))return {rows:cards};
 if(sql.includes('select provider from app_match_event_coverage'))return {rows:[]};
 throw Error('Unexpected Dashboard settlement SQL '+sql.slice(0,150));
};
const dashboardResult={source:'ZIZOBET',home_score:1,away_score:1,cards_home:2,cards_away:3};
const dashboardLine={
 id:'00000000-0000-4000-8000-000000000004',match_id:100,
 live_contract:liveContract({market_name:'Most Cards',outcome_name:'2'})
};
assert.equal(await gradeStoredEventContract(dashboardLine,dashboardResult,{execute:dashboardExecute}),'WON',
 'Dashboard chronology may settle a card comparison after complete coverage is confirmed');
assert.deepEqual(dashboardResult._settlementEventSources.card,['zizobet-dashboard']);
const dashboardRedResult={source:'ZIZOBET',home_score:1,away_score:1,cards_home:2,cards_away:3};
const dashboardRedLine={
 id:'00000000-0000-4000-8000-000000000005',match_id:101,
 live_contract:liveContract({market_name:'Most Red Cards',outcome_name:'2'})
};
assert.equal(await gradeStoredEventContract(dashboardRedLine,dashboardRedResult,{execute:dashboardExecute}),'WON',
 'Dashboard red-card comparisons use only its fully color-verified facts');
const unverifiedDashboard=async(sql,args=[])=>{
 if(sql.startsWith('with covered as')&&args[15]==='zizobet-dashboard')
  return {rows:[{home:2,away:3,total:5,normal_home:2,normal_away:3,count_home:2,count_away:3,
   through_minute:92,complete:true,phase_ambiguous:false,open_recovery_gap:false,
   observed_at:'2026-11-08T19:42:01Z',confirmed_at:'2026-11-08T19:42:00Z',
   card_colors_verified:false}]};
 return dashboardExecute(sql,args);
};
assert.equal(await gradeStoredEventContract(dashboardRedLine,
 {source:'ZIZOBET',home_score:1,away_score:1,cards_home:2,cards_away:3},
 {execute:unverifiedDashboard}),null,
 'Dashboard red-card comparisons stay PENDING when card-color verification is missing');

// First-half Most Cards can settle at the confirmed HT boundary, without
// waiting for a full-time result or using unverified second-half counters.
const halftimeCards=cards.filter(f=>f.phase==='1H'||f.phase==='First Half'||f.phase==='45+2');
const halftimeExecute=async(sql,args=[])=>{
 if(sql.startsWith('with covered as'))return {rows:[{
  home:2,away:1,total:3,count_home:2,count_away:1,
  normal_home:2,normal_away:1,through_minute:47,
  complete:false,phase_ambiguous:false,open_recovery_gap:false,
  observed_at:'2026-11-08T19:42:01Z',confirmed_at:'2026-11-08T19:42:00Z',
  second_poll_at:'2026-11-08T19:42:01Z',card_colors_verified:true
 }]};
 if(sql.includes('app_match_half_result'))return {rows:[{confirmed_at:'2026-11-08T19:42:00Z'}]};
 if(sql.includes('select minute,seconds,team,phase,card_color'))return {rows:halftimeCards};
 if(sql.includes('select provider from app_match_event_coverage'))return {rows:[]};
 throw Error('Unexpected halftime SQL '+sql.slice(0,150));
};
assert.equal(await gradeStoredEventContract({
 id:'00000000-0000-4000-8000-000000000006',
 match_id:102,
 live_contract:firstHalfMost
},null,{execute:halftimeExecute}),'WON',
 'A verified first-half card comparison can settle at HT without an FT result');

console.log('PASS full-time/period/color card comparisons, primary and Dashboard chronology settlement');
