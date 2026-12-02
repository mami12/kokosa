import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {validateHistoricalTimedEvents} from '../server/ledger/historical-timed-events.mjs';
import {validateHistoricalGoals} from '../server/ledger/historical-event-facts.mjs';

// FotMob is no longer a configured or settlement-eligible provider.
// The approved alternatives are independently fixture-matched and must still
// pass the same complete-list, team-counter and score validation.
const providers=['livescore','cloudbet','worldcup26','bsd','sportapi','goalapi','apifootball'];
for(const source of providers){
 const corners=validateHistoricalTimedEvents({
  source,kind:'corner',final:true,complete:true,timelineAvailable:true,
  homeCount:1,awayCount:1,homeScore:1,awayScore:0,throughMinute:91,
  events:[
   {id:source+'-corner-home',type:'corner',team:'home',minute:10,phase:'first'},
   {id:source+'-corner-away',type:'corner',team:'away',minute:88,phase:'second'}
  ]
 });
 assert.ok(corners,source+' complete corner timeline is eligible');
 const cards=validateHistoricalTimedEvents({
  source,kind:'card',final:true,complete:true,timelineAvailable:true,
  homeCount:1,awayCount:0,homeScore:1,awayScore:0,throughMinute:91,
  events:[{id:source+'-yellow',type:'card',team:'home',minute:42,cardColor:'yellow',phase:'first'}]
 });
 assert.ok(cards,source+' complete card timeline is eligible');
 const goals=validateHistoricalGoals({
  source,final:true,complete:true,goalsAvailable:true,homeScore:1,awayScore:0,
  events:[{id:source+'-goal',type:'goal',team:'home',minute:22,phase:'first',own:false}]
 });
 assert.ok(goals,source+' complete goal timeline is eligible');
}
const fotmobTimeline={
 source:'fotmob',kind:'corner',final:true,complete:true,timelineAvailable:true,
 homeCount:1,awayCount:0,homeScore:1,awayScore:0,throughMinute:91,
 events:[{id:'legacy-fotmob-corner',type:'corner',team:'home',minute:10}]
};
assert.equal(validateHistoricalTimedEvents(fotmobTimeline),null,
 'FotMob timelines are rejected at the settlement evidence boundary');
assert.equal(validateHistoricalGoals({
 source:'fotmob',final:true,complete:true,goalsAvailable:true,homeScore:1,awayScore:0,
 events:[{id:'legacy-fotmob-goal',type:'goal',team:'home',minute:22}]
}),null,'FotMob goal timelines are rejected at the settlement evidence boundary');

const serviceSource=readFileSync(new URL('../server/stats-providers/service.mjs',import.meta.url),'utf8');
assert.ok(!/fotmob/i.test(serviceSource),
 'the active stats service must not import, call or report FotMob');
const supplementalSource=readFileSync(new URL('../server/stats-providers/supplemental-incidents.mjs',import.meta.url),'utf8');
assert.ok(/new Set\(\['aiscore','apifootball','sportapi','goalapi','bsd','worldcup26','livescore','cloudbet'\]\)/.test(supplementalSource),
 'only the configured alternative providers may write supplemental incident archives');
console.log('PASS FotMob disabled; LiveScore, Cloudbet, WorldCup26, BSD and historical alternatives retain strict timeline validation');
