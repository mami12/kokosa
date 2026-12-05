import assert from 'node:assert/strict';
import {
 isPenaltyShootoutWinningMarginMarket,gradePenaltyShootoutWinningMargin,
 isPenaltyShootoutTotalGoalsMarket,gradePenaltyShootoutTotalGoals
} from '../server/ledger/penalty-shootout.mjs';
import {gradeQualification,qualificationResultWithShootoutWinner} from '../server/ledger/qualification.mjs';

const fixture={home_team:'CE Europa',away_team:'Rayo Vallecano',home_score:4,away_score:3};
const market='Soccer Penalty shootout - Winning Margin';
const line=outcome_name=>({market_name:market,outcome_name});

assert.equal(isPenaltyShootoutWinningMarginMarket(line('Hometeam by 3+')),true);
assert.equal(isPenaltyShootoutWinningMarginMarket({market_name:'Winning Margin'}),false,
 'ordinary football winning margin must not use the penalty score');

for(const selection of ['Hometeam by 3+','Awayteam by 3+','Awayteam by 2','Awayteam by 1']){
 assert.equal(gradePenaltyShootoutWinningMargin(line(selection),fixture),'LOST',selection+' loses when CE Europa wins 4-3 on penalties');
}
assert.equal(gradePenaltyShootoutWinningMargin(line('Hometeam by 1'),fixture),'WON');
assert.equal(gradePenaltyShootoutWinningMargin(line('CE Europa by 1'),fixture),'WON',
 'provider selections may use the exact fixture team name');

const reverse={...fixture,home_score:3,away_score:4};
assert.equal(gradePenaltyShootoutWinningMargin(line('Awayteam by 1'),reverse),'WON');
assert.equal(gradePenaltyShootoutWinningMargin(line('Hometeam by 3+'),reverse),'LOST');
assert.equal(gradePenaltyShootoutWinningMargin(line('Hometeam by 3+'),{...fixture,home_score:4,away_score:4}),null,
 'a tied or missing shootout score is not gradeable');
assert.equal(gradePenaltyShootoutWinningMargin({market_name:'Penalty shootout - Winning Margin',outcome_name:'Unknown'},fixture),null,
 'unknown native selections stay pending');
console.log('PASS penalty-shootout winning margin is graded from its separate shootout score only');


const shootoutTotal={market_name:'Soccer Penalty Shootout - Total Goals',line:'4.5'};
assert.equal(isPenaltyShootoutTotalGoalsMarket(shootoutTotal),true);
assert.equal(gradePenaltyShootoutTotalGoals({...shootoutTotal,outcome_name:'Over 4.5'},fixture),'WON',
 'shootout goals are counted independently of the 4-4 match score');
assert.equal(gradePenaltyShootoutTotalGoals({...shootoutTotal,outcome_name:'Under 4.5'},fixture),'LOST');
assert.equal(gradePenaltyShootoutTotalGoals({
 market_name:'Penalty Shootout Total Goals',outcome_name:'Over',line:'6.5'
},fixture),'WON','native Over selection can use the frozen quoted line');
assert.equal(gradePenaltyShootoutTotalGoals({
 market_name:'Penalty Shootout Total Goals',line:'4',outcome_name:'Under 4'
},{home_score:3,away_score:1}),'VOID','a two-way integer shootout total pushes');
assert.equal(gradePenaltyShootoutTotalGoals({
 market_name:'Total Goals',line:'4.5',outcome_name:'Over 4.5'
},fixture),null,'ordinary totals cannot consume a shootout score');
console.log('PASS shootout totals use only the separate penalty score');


const regularNinety={home_team:'Home',away_team:'Away',home_score:1,away_score:0};
const afterExtraTime={...regularNinety,home_score:1,away_score:1};
const verifiedShootout={source:'WINBEAST_FEEDCONSTRUCT',home_score:3,away_score:4,
 base_home_score:1,base_away_score:1};
const qualification=qualificationResultWithShootoutWinner(afterExtraTime,verifiedShootout);
assert.deepEqual([qualification.home_score,qualification.away_score,
 qualification.penalty_winner],[1,1,'away']);
assert.deepEqual([qualification.penaltyShootout.homeScore,
 qualification.penaltyShootout.awayScore,qualification.penaltyShootout.source],
 [3,4,'WINBEAST_FEEDCONSTRUCT'],'qualification audit retains the separate confirmed shootout score');
assert.equal(gradeQualification({market_name:'To Qualify',outcome_name:'Away'},qualification),'WON',
 'qualification uses the post-extra-time draw and the verified penalty winner');
assert.equal(gradeQualification({market_name:'To Qualify',outcome_name:'Home'},qualification),'LOST');
assert.equal(gradeQualification({market_name:'To Qualify',outcome_name:'Home'},regularNinety),'WON',
 'ordinary score markets stay on the regular-time result view');
assert.equal(qualificationResultWithShootoutWinner(afterExtraTime,{
 ...verifiedShootout,base_home_score:0,base_away_score:0
}).penalty_winner,undefined,'a shootout score with the wrong 120-minute baseline cannot decide qualification');
console.log('PASS qualification uses post-extra-time result and verified shootout winner without changing ordinary result');
