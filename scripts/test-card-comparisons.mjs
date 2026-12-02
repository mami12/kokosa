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
assert.equal(eventMarketRequirement({market_name:'1st half - Most cards'}),'EVENT_SEQUENCE_DATA_REQUIRED');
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
assert.equal(admission,'EVENT_SEQUENCE_DATA_REQUIRED');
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

console.log('PASS full-time and half card comparisons, draw refunds, phase ambiguity and primary event-fact settlement');
