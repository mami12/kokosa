import assert from 'node:assert/strict';
import {reconcileFinalWinbeastFeedConstructWithZizobet} from '../server/ledger/winbeast-feedconstruct-zizobet-reconciliation.mjs';

const evidence={
 source:'winbeast-feedconstruct',
 matchStatus:'FINISHED',
 settlementEligible:true,
 mappingVerified:true,
 scoreVerified:true,
 timelineComplete:true,
 score:{home:1,away:1},
 counts:{
  goal:{home:1,away:1},
  corner:{home:1,away:1},
  card:{home:1,away:0},
  yellow:{home:1,away:0},
  red:{home:0,away:0}
 },
 hasYellowRed:false,
 cardColorsVerified:true,
 events:[
  {id:'fc-g1',type:'goal',team:'home',minute:17,injury:0,seconds:45,phase:'first-half'},
  {id:'fc-g2',type:'goal',team:'away',minute:45,injury:2,seconds:12,phase:'first-half'},
  {id:'fc-c1',type:'corner',team:'home',minute:25,injury:0,seconds:15,phase:'first-half'},
  {id:'fc-c2',type:'corner',team:'away',minute:71,injury:0,seconds:33,phase:'second-half'},
  {id:'fc-y1',type:'card',team:'home',minute:38,injury:0,seconds:18,phase:'first-half',cardColor:'yellow'}
 ]
};
const coverageRows=[
 {kind:'goal',complete:true,confirmed_at:'2026-12-05T11:00:00Z',count_home:1,count_away:1,
  card_colors_verified:false,provider_event_id:'zz-g1',team:'home',minute:17,seconds:1065,phase:'first-half'},
 {kind:'goal',complete:true,confirmed_at:'2026-12-05T11:00:00Z',count_home:1,count_away:1,
  card_colors_verified:false,provider_event_id:'zz-g2',team:'away',minute:47,seconds:2832,phase:'first-half'},
 {kind:'corner',complete:true,confirmed_at:'2026-12-05T11:00:00Z',count_home:1,count_away:1,
  card_colors_verified:false,provider_event_id:'zz-c1',team:'home',minute:25,seconds:1515,phase:'first-half'},
 {kind:'corner',complete:true,confirmed_at:'2026-12-05T11:00:00Z',count_home:1,count_away:1,
  card_colors_verified:false,provider_event_id:'zz-c2',team:'away',minute:71,seconds:4293,phase:'second-half'},
 {kind:'card',complete:true,confirmed_at:'2026-12-05T11:00:00Z',count_home:1,count_away:0,
  card_colors_verified:true,provider_event_id:'zz-y1',team:'home',minute:38,seconds:2298,phase:'first-half',card_color:'yellow'}
];
const execute=async()=>({rows:coverageRows});
const matched=await reconcileFinalWinbeastFeedConstructWithZizobet(900,evidence,{execute});
assert.equal(matched.status,'MATCH');
assert.equal(matched.kinds.goal.status,'MATCH');
assert.equal(matched.kinds.corner.status,'MATCH');
assert.equal(matched.kinds.card.status,'MATCH');

const mismatch=await reconcileFinalWinbeastFeedConstructWithZizobet(900,{
 ...evidence,events:evidence.events.map(event=>event.id==='fc-g2'?{...event,minute:47,injury:2}:event)
},{execute});
assert.equal(mismatch.status,'MISMATCH');
assert.equal(mismatch.reason,'EVENT_TIME_MISMATCH',
 'A stoppage-time clock disagreement blocks the final match reconciliation');

const noTimeline=await reconcileFinalWinbeastFeedConstructWithZizobet(900,evidence,{
 execute:async()=>({rows:[]})
});
assert.equal(noTimeline.status,'INCOMPLETE',
 'No confirmed Zizobet event coverage must not be treated as zero or as a match');

const yellowRed=await reconcileFinalWinbeastFeedConstructWithZizobet(900,{
 ...evidence,hasYellowRed:true
},{execute});
assert.equal(yellowRed.status,'MATCH');
assert.equal(yellowRed.kinds.goal.status,'MATCH');
assert.equal(yellowRed.kinds.corner.status,'MATCH');
assert.equal(yellowRed.kinds.card.status,'MANUAL_REVIEW');
assert.equal(yellowRed.kinds.card.reason,'YELLOW_RED_CARD_MANUAL_REVIEW');

const missingColor=await reconcileFinalWinbeastFeedConstructWithZizobet(900,{
 ...evidence,cardColorsVerified:false
},{execute});
assert.equal(missingColor.status,'MATCH');
assert.equal(missingColor.kinds.card.status,'INCOMPLETE');
assert.equal(missingColor.kinds.card.reason,'CARD_COLOR_SPLIT_NOT_VERIFIED');

console.log('Winbeast + FeedConstruct vs Zizobet final timeline reconciliation tests passed');
