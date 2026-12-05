import assert from 'node:assert/strict';
import {gradeOfficialCornerPeriodContract} from '../server/ledger/match-event-facts.mjs';

const result={
 source:'WINBEAST_FEEDCONSTRUCT',home_score:2,away_score:1,
 corners_home:7,corners_away:4,cards_home:2,cards_away:1,
 statistics:{
  corners:{home:7,away:4},cards:{home:2,away:1},
  yellow:{home:2,away:1},red:{home:0,away:0},
  fouls:{home:10,away:9},
  periods:{
   firstHalf:{
    corners:{home:3,away:2},
    yellow:{home:1,away:0},red:{home:0,away:0},cards:{home:1,away:0},
    fouls:{home:4,away:5},
    _evidence:{source:'WINBEAST_FEEDCONSTRUCT',confirmed:true,confirmedAt:'2026-12-02T00:00:00Z'}
   },
   secondHalf:{
    corners:{home:4,away:2},
    yellow:{home:1,away:1},red:{home:0,away:0},cards:{home:1,away:1},
    fouls:{home:6,away:4},
    _evidence:{source:'WINBEAST_FT_MINUS_VERIFIED_HT',confirmed:true,
     derivation:'same_match_ft_minus_confirmed_ht'}
   }
  }
 }
};

assert.equal(gradeOfficialCornerPeriodContract({
 kind:'half-total',event:'corner',half:1,choice:'over',threshold:4.5
},result),'WON','Verified Winbeast + FeedConstruct HT corners 3–2 settle the first-half total');
assert.equal(gradeOfficialCornerPeriodContract({
 kind:'half-total',event:'corner',half:2,choice:'under',threshold:6.5
},result),'WON','FT minus verified HT gives second-half corners 4–2');
assert.equal(gradeOfficialCornerPeriodContract({
 kind:'half-parity',event:'corner',half:1,choice:'odd'
},result),'WON','Five first-half corners is odd');
assert.equal(gradeOfficialCornerPeriodContract({
 kind:'half-total',event:'card',half:2,choice:'over',threshold:1.5
},result),'WON','Second-half card total 1–1 is two cards');
assert.equal(gradeOfficialCornerPeriodContract({
 kind:'half-parity',event:'card',cardColor:'yellow',half:2,choice:'even'
},result),'WON','Yellow cards can be graded separately from red cards');
assert.equal(gradeOfficialCornerPeriodContract({
 kind:'half-total',event:'foul',half:1,choice:'under',threshold:10.5
},result),'WON','First-half fouls use their independently verified phase counters');

const incomplete={
 ...result,statistics:{
  ...result.statistics,
  periods:{
   ...result.statistics.periods,
   secondHalf:{...result.statistics.periods.secondHalf,
    _evidence:{source:'WINBEAST_FT_MINUS_VERIFIED_HT',confirmed:false}}
  }
 }
};
assert.equal(gradeOfficialCornerPeriodContract({
 kind:'half-total',event:'corner',half:2,choice:'under',threshold:6.5
},incomplete),null,'Incomplete phase proof stays unresolved and is not treated as zero');

const conflict={
 ...result,corners_home:8,
 statistics:{...result.statistics,corners:{home:8,away:4}}
};
assert.equal(gradeOfficialCornerPeriodContract({
 kind:'half-total',event:'corner',half:1,choice:'over',threshold:4.5
},conflict),null,'Verified period totals that do not reconcile to FT are a hard conflict');

const legacy={
 ...result,source:'ZIZOBET',statistics:{
  cornerPeriods:{
   source:'ZIZOBET',
   firstHalf:{home:3,away:2},secondHalf:{home:4,away:2},fullTime:{home:7,away:4}
  }
 }
};
assert.equal(gradeOfficialCornerPeriodContract({
 kind:'half-total',event:'corner',half:1,choice:'over',threshold:4.5
},legacy),undefined,'legacy Zizobet cornerPeriods are not financial evidence');

console.log('PASS Winbeast + FeedConstruct HT/2H corners, cards, fouls, conflicts and legacy rejection');
