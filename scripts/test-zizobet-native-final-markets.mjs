import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {gradeLine,hasRequiredSettlementEvidence,gradeHeldNativeCombo,hydrateHeldZizobetScoreGrid} from '../server/ledger/settler.mjs';
import {liveContract} from '../server/ledger/live-contract-rules.mjs';
import {nativeZizobetContractRow} from '../server/ledger/native-zizobet-contract.mjs';
import {gradeWinningMethod} from '../server/ledger/winning-method.mjs';
import {oddsOf} from '../server/zizobet/normalize.mjs';

const result={
 home_team:'Chelsea Women',away_team:'Paris Saint-Germain Women',
 home_score:2,away_score:1,half_home_score:1,half_away_score:1,
 corners_home:10,corners_away:6,cards_home:1,cards_away:2,source:'ZIZOBET'
};
const quote=(market_name,outcome_name,extra={})=>({
 market_name,outcome_name,outcome_key:outcome_name,line:'',period:0,...extra
});
const grade=(market,outcome,extra={})=>gradeLine(quote(market,outcome,extra),result);

for(const [market,selection,expected] of [
 ['1st half - Awayteam clean sheet','Yes','LOST'],
 ['1st half - Awayteam clean sheet','No','WON'],
 ['1st half - Hometeam clean sheet','Yes','LOST'],
 ['1st half - Hometeam clean sheet','No','WON'],
 ['2nd half - Awayteam clean sheet','Yes','LOST'],
 ['2nd half - Awayteam clean sheet','No','WON'],
 ['2nd half - Hometeam clean sheet','Yes','WON'],
 ['2nd half - Hometeam clean sheet','No','LOST'],
 ['Clean sheet awayteam','Yes','LOST'],
 ['Clean sheet awayteam','No','WON'],
 ['Clean sheet hometeam','Yes','LOST'],
 ['Clean sheet hometeam','No','WON']
]) {
 const ticket=quote(market,selection);
 assert.equal(gradeLine(ticket,result),expected,market+' '+selection);
 assert.equal(hasRequiredSettlementEvidence(ticket,result),true,
  'A named team and verified scoreboards are sufficient: '+market);
}


// A held Zizobet quote can use a normal grader only after its exact frozen
// provider identity matches. This repairs accepted standard markets without
// opening a generic fallback for unknown compound or event contracts.
const held=(market,outcome,line='',extra={})=>{
 const marketKey='native-market-key',outcomeKey=outcome;
 return quote(market,outcome,{
  line,market_key:marketKey,outcome_key:outcomeKey,
  accepted_contract:{
   sourceProviderId:'ZIZOBET',settlementHold:'NATIVE_FINAL_RULE_UNMAPPED',
   providerMarketName:market,providerOutcomeName:outcome,
   providerMarketKey:marketKey,providerOutcomeKey:outcomeKey,
   line,providerPeriod:0,...extra
  }
 });
};
const heldDcBttsYes=held('Double Chance & Both Teams To Score','1XYes','',{
 settlementHold:'NATIVE_DC_BTTS_UNMAPPED'
});
assert.equal(gradeLine(heldDcBttsYes,result),'WON',
 'a legacy held Zizobet DC+BTTS selection is recovered from its exact combined outcome and final score');
assert.equal(hasRequiredSettlementEvidence(heldDcBttsYes,result),true,
 'the repaired DC+BTTS contract has the required final-score evidence');
const heldDcBttsNo=held('Double Chance & Both Teams To Score','1XNo','',{
 settlementHold:'NATIVE_DC_BTTS_UNMAPPED'
});
assert.equal(gradeLine(heldDcBttsNo,result),'LOST',
 'a correctly parsed DC+BTTS No selection loses when both teams scored');
const heldDcBttsMismatch=held('Double Chance & Both Teams To Score','1XYes','',{
 settlementHold:'NATIVE_DC_BTTS_UNMAPPED'
});
heldDcBttsMismatch.outcome_name='X2Yes';
assert.equal(gradeLine(heldDcBttsMismatch,result),null,
 'a changed displayed selection cannot rewrite the immutable accepted DC+BTTS outcome');

const heldFirstHalfCombo=held('1st Half Result and Total','X / Over 1.5','',{
 settlementHold:'NATIVE_HALF_COMBO_UNMAPPED',providerPeriod:1
});
heldFirstHalfCombo.period=1;
assert.equal(gradeHeldNativeCombo(heldFirstHalfCombo,result),'WON',
 'a legacy held first-half result+total combination uses the confirmed HT score');
assert.equal(hasRequiredSettlementEvidence(heldFirstHalfCombo,result),true,
 'the first-half combo is gradeable only with a verified HT score');
const heldSecondHalfCombo=held('2nd Half Result and BTTS','1 / No','',{
 settlementHold:'NATIVE_HALF_COMBO_UNMAPPED',providerPeriod:2
});
heldSecondHalfCombo.period=2;
assert.equal(gradeHeldNativeCombo(heldSecondHalfCombo,result),'WON',
 'a legacy held second-half result+BTTS combo uses FT minus HT, not the full-time score');
const heldHalfComboNoHt=held('2nd Half Result and BTTS','1 / No','',{
 settlementHold:'NATIVE_HALF_COMBO_UNMAPPED',providerPeriod:2
});
heldHalfComboNoHt.period=2;
assert.equal(gradeHeldNativeCombo(heldHalfComboNoHt,{...result,half_home_score:null}),null,
 'a half-specific combination remains pending without verified halftime evidence');
const heldWrongPeriod=held('1st Half Result and Total','X / Over 1.5','',{
 settlementHold:'NATIVE_HALF_COMBO_UNMAPPED',providerPeriod:1
});
heldWrongPeriod.period=2;
assert.equal(gradeHeldNativeCombo(heldWrongPeriod,result),null,
 'a saved first-half combo cannot be reinterpreted as a second-half selection');

for(const [market,outcome,line,expected] of [
 ['Match Result','1','','WON'],
 ['Double Chance','X2','','LOST'],
 ['Draw No Bet','1','','WON'],
 ['Clean sheet awayteam','No','','WON'],
 ['Total Goals','Over','2.5','WON'],
 ['Correct Score','2:1','','WON']
]){
 const ticket=held(market,outcome,line);
 assert.equal(gradeLine(ticket,result),expected,'held native '+market+' / '+outcome);
 assert.equal(hasRequiredSettlementEvidence(ticket,result),true,
  'held native quote has sufficient verified evidence: '+market);
}
// A leading asterisk in an accepted Zizobet title is display-only. The
// parser uses a derived title while the ticket and accepted quote stay intact.
const starredAwayCorners=held('* Total Corners awayteam','Under','3.5');
const starredCornerResult={...result,corners_home:7,corners_away:4};
assert.equal(gradeLine(starredAwayCorners,starredCornerResult),'LOST',
 'A held * Total Corners awayteam Under 3.5 settles against the away total of 4');
assert.equal(starredAwayCorners.market_name,'* Total Corners awayteam',
 'The user-facing ticket title remains unchanged');
assert.equal(starredAwayCorners.accepted_contract.providerMarketName,'* Total Corners awayteam',
 'The immutable accepted Zizobet quote remains unchanged');

// A statistic hold must reach the existing exact-statistic recovery branch.
// Previously its code existed below, but the top-level reason allowlist rejected
// it first, leaving verified Zizobet final card totals permanently PENDING.
const heldNativeCards=quote('Total cards','Over',{
 line:'1.5',market_key:'zizobet:total-cards',outcome_key:'Over',
 accepted_contract:{
  sourceProviderId:'ZIZOBET',settlementHold:'NATIVE_STATISTIC_UNMAPPED',
  providerMarketName:'Total cards',providerOutcomeName:'Over',
  providerMarketKey:'zizobet:total-cards',providerOutcomeKey:'Over',
  line:'1.5',providerPeriod:0
 }
});
assert.equal(hasRequiredSettlementEvidence(heldNativeCards,result),true,
 'verified Zizobet card counters are enough for a supported aggregate total');
assert.equal(gradeHeldNativeCombo(heldNativeCards,result),'WON',
 'NATIVE_STATISTIC_UNMAPPED must be allowed into the existing statistic recovery path');

// Legacy Correct Score Other tickets can recover their missing grid from
// the exact archived Zizobet football definition. Conflicting definitions
// are deliberately not guessed.
const legacyOtherScore=held('Correct Score','Other home win','',{
 settlementHold:'NATIVE_SCORE_GRID_UNAVAILABLE',
 nativeMarketId:'472',nativeMarketName:'Correct score'
});
const definitionRows=[{
 native_market_id:'472',native_market_name:'Correct score',scope:'PREMATCH',
 definition:{pos:[{id:1,nm:'0:0'},{id:2,nm:'1:0'},{id:3,nm:'2:1'},{id:4,nm:'Any other score'}]}
}];
assert.equal(await hydrateHeldZizobetScoreGrid([legacyOtherScore],
 async()=>({rows:definitionRows})),1,'one exact archived dictionary definition hydrates one legacy ticket');
assert.deepEqual(legacyOtherScore.accepted_contract.nativeMarketOutcomes,['0:0','1:0','2:1']);
assert.equal(gradeHeldNativeCombo(legacyOtherScore,{...result,home_score:3,away_score:1}),'WON',
 'a legacy Other home win settles from the frozen/recovered provider grid');
const ambiguousOtherScore=held('Correct Score','Other home win','',{
 settlementHold:'NATIVE_SCORE_GRID_UNAVAILABLE',
 nativeMarketId:'472',nativeMarketName:'Correct score'
});
assert.equal(await hydrateHeldZizobetScoreGrid([ambiguousOtherScore],async()=>({rows:[
 ...definitionRows,
 {native_market_id:'472',native_market_name:'Correct score',scope:'LIVE',
  definition:{pos:[{id:1,nm:'0:0'},{id:2,nm:'1:0'},{id:3,nm:'3:1'},{id:4,nm:'Any other score'}]}}
]})),0,'conflicting LIVE/PREMATCH grids do not rewrite a legacy wager');
assert.equal(ambiguousOtherScore.accepted_contract.nativeMarketOutcomes,undefined);

const heldMultiscore=held('Multiscores','Other home win','',{
 nativeMarketOutcomes:['1:0','2:0','2:1','0:1','0:2']
});
assert.equal(gradeLine(heldMultiscore,{...result,home_score:3,away_score:1}),'WON');
const heldUnknownComposite=held('Double Chance & First Corner','12/1','');
assert.equal(gradeLine(heldUnknownComposite,result),null,
 'an unparsed composite must remain pending even when one constituent looks familiar');
const mismatchedHeld=held('Match Result','1');
mismatchedHeld.market_name='Double Chance';
assert.equal(gradeLine(mismatchedHeld,result),null,
 'a modified display/market name cannot override the immutable accepted quote');

assert.equal(grade('Hometeam odd/even','Even'),'WON');
assert.equal(grade('Awayteam odd/even','Odd'),'WON');
assert.equal(grade('2nd half - Hometeam odd/even','Odd'),'WON');
assert.equal(grade('2nd half - Awayteam odd/even','Even'),'WON');

assert.equal(grade('Winning margin','Hometeam by 1'),'WON');
assert.equal(grade('Winning margin','Awayteam by 1'),'LOST');

assert.equal(grade('2nd half - Multigoals','1-2'),'WON');
assert.equal(grade('2nd half - Multigoals','2-3'),'LOST');
const fiveGoalResult={...result,home_score:3,away_score:2,half_home_score:1,half_away_score:0};
assert.equal(gradeLine(quote('Number of Goals 6+','4-5 goals'),fiveGoalResult),'WON');
assert.equal(gradeLine(quote('Number of Goals 6+','2-3 goals'),fiveGoalResult),'LOST');

const acceptedGrid={accepted_contract:{nativeMarketOutcomes:['1:0','2:0','2:1','0:1','0:2']}};
assert.equal(gradeLine(quote('Multiscores','X',acceptedGrid),result),'LOST');
assert.equal(gradeLine(quote('Multiscores','Other home win',acceptedGrid),result),'LOST');
assert.equal(gradeLine(quote('Multiscores','Other home win',acceptedGrid),
 {...result,home_score:3,away_score:1}),'WON');
assert.equal(gradeLine(quote('Multiscores','Other away win',acceptedGrid),
 {...result,home_score:0,away_score:3}),'WON');
assert.equal(gradeLine(quote('Multiscores','X',acceptedGrid),
 {...result,home_score:1,away_score:1}),'WON');
assert.equal(gradeLine(quote('Multiscores','Other home win'),result),null);

// Named final-result markets use exact fixture team names, not fuzzy prefixes.
const namedResult={...result,home_team:'Rubin Kazan',away_team:'FK Zenit Saint Petersburg',
 home_score:3,away_score:1};
assert.equal(gradeLine(quote('Rubin Kazan to win','Yes'),namedResult),'WON');
assert.equal(gradeLine(quote('Rubin Kazan to win','No'),namedResult),'LOST');
assert.equal(gradeLine(quote('FK Zenit Saint Petersburg to win','Yes'),namedResult),'LOST');
assert.equal(gradeLine(quote('FK Zenit Saint Petersburg to win','No'),namedResult),'WON');
const hajdukResult={...namedResult,home_team:'NK Lokomotiva Zagreb',
 away_team:'Hajduk Split',home_score:1,away_score:2};
assert.equal(gradeLine(quote('Hajduk Split to win','No'),hajdukResult),'LOST',
 'The explicit No selection loses because the exact named team won');
assert.equal(gradeLine(held('Rubin Kazan to win','Yes'),namedResult),'WON',
 'An identity-matched held Zizobet named-team winner can use the final score');
assert.equal(gradeLine(held('Rubin Kazan no bet','2'),namedResult),'LOST',
 'A held named no-bet market settles its frozen 2 outcome against FT');
assert.equal(gradeLine(quote('Rubin Kazan no bet','X'),namedResult),'LOST');
assert.equal(gradeLine(quote('Rubin Kazan no bet','X'),
 {...namedResult,home_score:1,away_score:1}),'WON',
 'The explicit X outcome is the draw result, not missing evidence');
const namedCornerResult={...namedResult,corners_home:5,corners_away:4};
assert.equal(gradeLine(held('Corners Hometeam','5-6'),namedCornerResult),'WON',
 'An identity-matched held native team corner band uses verified final counters');

for(const [selection,choice] of [['Over','over'],['Under','under']]) {
 const contract=liveContract(quote(
  'Goal in first 10 min. (00:00 - 09:59) (0.5)',selection,{line:'0.5'}
 ));
 assert.deepEqual(
  [contract?.kind,contract?.event,contract?.from,contract?.to,contract?.choice,contract?.threshold],
  ['window-total','goal',0,9,choice,0.5]
 );
}
assert.equal(liveContract(quote(
 'Goal in first 10 min. (00:00 - 09:59) (0.5)','Over',{line:'1.5'}
)),null);

// Zizobet's full PREMATCH dictionary, not the currently visible sibling
// quotes, defines the complete exact-score grid used by "Any other score".
const providerScoreDefinition={
 ID:472,Name:'Correct score',pos:[
  {id:1,nm:'0:0'},{id:2,nm:'1:0'},{id:3,nm:'Any other score'},{id:4,nm:'2:1'}
 ]
};
const scoreRows=oddsOf(
 {match_id:77,home:'Chelsea Women',away:'Paris Saint-Germain Women'},
 [
  {id:'score-00',mid:472,pos:1,coef:3.2,lock:0,res:0},
  {id:'score-other',mid:472,pos:3,coef:5.8,lock:0,res:0}
 ],
 {preMarkets:new Map([[472,providerScoreDefinition]]),liveMarkets:new Map(),positions:new Map()},
 false
);
assert.equal(scoreRows.length,2,'both currently quoted Correct Score selections are retained');
assert.deepEqual(scoreRows[0].nativeMarketOutcomes,['0:0','1:0','2:1'],
 'the whole native score definition is attached even when only some sibling odds are visible');
const otherScoreRow=scoreRows.find(row=>row.outcomeName==='Any other score');
assert.deepEqual(otherScoreRow?.nativeMarketOutcomes,['0:0','1:0','2:1']);
assert.equal(gradeLine({
 market_name:otherScoreRow.marketName,outcome_name:otherScoreRow.outcomeName,
 outcome_key:otherScoreRow.outcomeKey,live_contract:{
  version:1,kind:'correct-score-grid',
  grid:otherScoreRow.nativeMarketOutcomes.map(value=>value.split(':').map(Number))
 }
},{...result,home_score:0,away_score:3}),'WON',
 'an exact final score outside the provider-defined grid wins Any other score');
assert.equal(gradeLine({
 market_name:otherScoreRow.marketName,outcome_name:otherScoreRow.outcomeName,
 outcome_key:otherScoreRow.outcomeKey,live_contract:{
  version:1,kind:'correct-score-grid',
  grid:otherScoreRow.nativeMarketOutcomes.map(value=>value.split(':').map(Number))
 }
},{...result,home_score:2,away_score:1}),'LOST',
 'an exact final score inside the provider-defined grid loses Any other score');

// Native placeholders are decoded with fixture names supplied by the server.
const nativeOffer=(id,title,params,outcome='1:1')=>({
 provider_id:'ZIZOBET',
 market_key:'zz'+id+'@'+Buffer.from(JSON.stringify(params)).toString('base64url'),
 native_market_id:String(id),native_market_name:title,native_parameters:params,
 market_name:'old translated title',outcome_name:outcome,line:''
});
const competitorOffer=nativeOffer(9030,'{competitor1} vs {competitor2} - Result',{});
assert.equal(nativeZizobetContractRow(competitorOffer,{competitors:{
 home:'Chelsea Women',away:'Paris Saint-Germain Women'
 }}).market_name,'Chelsea Women vs Paris Saint-Germain Women - Result');

const halfScoreOffer=nativeOffer(18640,'1st half - correct score [{score}]',{p3:'0:0'},'1:1');
const decodedHalfScore=nativeZizobetContractRow(halfScoreOffer);
assert.equal(decodedHalfScore.market_name,'1st half - correct score 0:0');
const halfScoreResult={...result,half_home_score:1,half_away_score:1};
assert.equal(gradeLine({...decodedHalfScore,outcome_name:'1:1',outcome_key:'1:1',period:1},halfScoreResult),'WON');
assert.equal(gradeLine({...decodedHalfScore,outcome_name:'0:0',outcome_key:'0:0',period:1},halfScoreResult),'LOST');

const heldNativeSnapshot={
 sourceProviderId:'ZIZOBET',settlementHold:'NATIVE_PARAMETERS_UNMAPPED',
 providerMarketName:'old translated title',providerOutcomeName:'1:1',
 providerMarketKey:halfScoreOffer.market_key,providerOutcomeKey:'1:1',
 line:'',providerPeriod:1,nativeMarketId:'18640',
 nativeMarketName:halfScoreOffer.native_market_name,nativeParameters:{p3:'0:0'},
 homeTeamName:'Chelsea Women',awayTeamName:'Paris Saint-Germain Women'
};
const heldNativeLine={
 market_name:'old translated title',outcome_name:'1:1',outcome_key:'1:1',
 market_key:halfScoreOffer.market_key,line:'',period:1,accepted_contract:heldNativeSnapshot
};
assert.equal(gradeLine(heldNativeLine,halfScoreResult),'WON',
 'Old native holds decode only after the frozen quote, teams and HT result match');
assert.equal(gradeLine({...heldNativeLine,accepted_contract:{
 ...heldNativeSnapshot,nativeParameters:{p3:'not-a-score'}
 }},halfScoreResult),null,'Invalid frozen parameters remain pending');

const methodResult={...result,statistics:{
 winningMethod:{source:'ZIZOBET',verified:true,winnerSide:'home',method:'regular time'}
}};
assert.equal(gradeWinningMethod({market_name:'Winning Method',outcome_name:'Chelsea Women regular time'},methodResult),'WON');
assert.equal(gradeWinningMethod({market_name:'Winning Method',outcome_name:'Paris Saint-Germain Women regular time'},methodResult),'LOST');
assert.equal(gradeWinningMethod({market_name:'Winning Method',outcome_name:'Chelsea Women penalties'},methodResult),'LOST');
assert.equal(gradeWinningMethod({market_name:'Winning Method',outcome_name:'Chelsea Women regular time'},
 {...methodResult,statistics:{}}),null,'Missing tie/method evidence stays pending');
assert.equal(gradeWinningMethod({market_name:'Winning Method',outcome_name:'Chelsea Women regular time'},
 {...methodResult,source:'FEED'}),null,'Secondary-provider evidence cannot settle Winning Method');
assert.equal(gradeLine({market_name:'Winning Method',outcome_name:'Chelsea Women regular time'},methodResult),'WON');
assert.equal(hasRequiredSettlementEvidence({market_name:'Winning Method',outcome_name:'Chelsea Women regular time'},methodResult),true);
assert.equal(gradeLine({market_name:'Winning Method',outcome_name:'Chelsea Women regular time'},
 {...methodResult,statistics:{}}),null);
console.log('PASS native placeholder decoding, held-line repair, half correct score and Winning Method evidence');
