import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {LEDGER_SQL} from '../server/ledger/schema.mjs';
import {liveContract} from '../server/ledger/live-contract-rules.mjs';
import {normalizeLiveFrame,recordWatchedLiveFrame} from '../server/ledger/live-observation-store.mjs';
import {gradeStoredEventContract} from '../server/ledger/match-event-facts.mjs';
import {providerTimeline} from '../server/live-event-timeline.mjs';
const contract=(name,label,line='')=>liveContract({market_name:name,outcome_name:label,line});
const yellow=contract('Total Yellow Cards','Over','0.5');
const red=contract('Total Red Cards','Over','0.5');
const scorer=contract('Anytime Goalscorer','Player Alpha');
const minute=contract('Yellow card in minutes 10-20','Yes');
assert.equal(yellow?.cardColor,'yellow');assert.equal(red?.cardColor,'red');
assert.equal(minute?.cardColor,'yellow');assert.equal(scorer?.kind,'player-goal');
assert.equal(contract('Second Yellow Cards','Over','0.5'),null);

const genericRedYes=contract('Red card','Yes');
const genericRedNo=contract('Red card','No');
assert.deepEqual([genericRedYes?.kind,genericRedYes?.event,genericRedYes?.cardColor,genericRedYes?.target],
 ['atLeast','card','red',1]);
assert.deepEqual([genericRedNo?.kind,genericRedNo?.event,genericRedNo?.cardColor,genericRedNo?.target],
 ['exact','card','red',0]);
const homeRed=contract('Hometeam red card','Yes');
const awayRed=contract('Awayteam red card','No');
assert.deepEqual([homeRed?.kind,homeRed?.event,homeRed?.side,homeRed?.cardColor,homeRed?.target],
 ['atLeast','card','home','red',1]);
assert.deepEqual([awayRed?.kind,awayRed?.event,awayRed?.side,awayRed?.cardColor,awayRed?.target],
 ['exact','card','away','red',0]);
const firstHalfRed=contract('1st half - Red card','Yes');
const firstHalfHomeRed=contract('1st half - Hometeam red card','Yes');
const firstHalfAwayRed=contract('1st half - Awayteam red card','No');
assert.deepEqual([firstHalfRed?.kind,firstHalfRed?.half,firstHalfRed?.cardColor],
 ['half-exact-count',1,'red']);
assert.deepEqual([firstHalfHomeRed?.kind,firstHalfHomeRed?.half,firstHalfHomeRed?.side,
 firstHalfHomeRed?.cardColor],['half-exact-count',1,'home','red']);
assert.deepEqual([firstHalfAwayRed?.kind,firstHalfAwayRed?.half,firstHalfAwayRed?.side,
 firstHalfAwayRed?.cardColor,firstHalfAwayRed?.target],
 ['half-exact-count',1,'away','red',0]);
const homeTotal=contract('Hometeam total cards','Over','2.5');
const awayTotal=contract('Awayteam total cards','Under','3.5');
assert.deepEqual([homeTotal?.kind,homeTotal?.event,homeTotal?.side],
 ['over','card','home']);
assert.deepEqual([awayTotal?.kind,awayTotal?.event,awayTotal?.side],
 ['under','card','away']);

const frame=(color='yellow_card',ownGoal=false)=>({
 Match:{Score:'1:0',MatchTimeExtended:'25:00',EventStatus:6,CornersTeam1:0,CornersTeam2:0,
  YellowCardsTeam1:color==='yellow_card'?1:0,YellowCardsTeam2:0,
  RedCardsTeam1:color==='red_card'?1:0,RedCardsTeam2:0},
 TimeLines:[{id:'g1',type:'score_change',team:1,gt:9,clk:'08:35',pl:'Player Alpha',ownGoal},
  {id:'c1',type:color,team:1,gt:15,clk:'14:40'}]});
assert.equal(normalizeLiveFrame(frame()).cardColorsVerified,true);
assert.equal(normalizeLiveFrame(frame('card')).cardColorsVerified,false);

// Mathieu Buyens-style dismissal: the second generic Zizobet "card" for a
// player with an earlier yellow is a red-card dismissal, not unknown evidence.
const secondYellowFrame={
 Match:{Score:'0:0',MatchTimeExtended:'75:00',EventStatus:6,CornersTeam1:0,CornersTeam2:0,
  YellowCardsTeam1:0,YellowCardsTeam2:1,RedCardsTeam1:0,RedCardsTeam2:1},
 TimeLines:[
  {id:'buyens-yellow-1',type:'yellow_card',team:2,gt:49,clk:'49:17',pl:'Mathieu Buyens'},
  {id:'buyens-second-yellow',type:'card',team:2,gt:65,clk:'65:42',pl:'Mathieu Buyens'}
 ]
};
const secondYellow=normalizeLiveFrame(secondYellowFrame);
assert.equal(secondYellow.cardColorsVerified,true,
 'the second generic card is recognised as a red dismissal after the same player’s first yellow');
assert.deepEqual(secondYellow.teams.card,{home:0,away:2});
assert.deepEqual(secondYellow.events.filter(e=>e.type==='card').map(e=>e.cardColor),['yellow','red']);
assert.equal(secondYellow.events[1].yellowRedCard,true,
 'an identified second-yellow dismissal carries the manual-review marker');
const displayedCards=providerTimeline(889870,[...secondYellowFrame.TimeLines],secondYellowFrame.Match);
assert.deepEqual(displayedCards.map(e=>[e.type,e.minute,e.player]),[
 ['yellow_card',49,'Mathieu Buyens'],['red_card',65,'Mathieu Buyens']
],'Admin chronology displays the second-yellow dismissal as a red card');
assert.equal(displayedCards[1].yellowRedCard,true);

// Without player identity or an earlier yellow, the colour remains unknown.
// This deliberately stays pending instead of guessing that every generic
// "card" incident is a sending-off.
const unclassified=normalizeLiveFrame({
 Match:{Score:'0:0',MatchTimeExtended:'75:00',EventStatus:6,CornersTeam1:0,CornersTeam2:0,
  YellowCardsTeam1:0,YellowCardsTeam2:0,RedCardsTeam1:0,RedCardsTeam2:0},
 TimeLines:[{id:'unknown-card',type:'card',team:2,gt:65}]
});
assert.equal(unclassified.cardColorsVerified,false);
assert.equal(unclassified.events[0].cardColor,null);

// Zizobet may omit the player on the dismissal row. Native red/yellow
// counters can still classify it when there is exactly one possible colour.
const counterConfirmed=normalizeLiveFrame({
 Match:{Score:'0:0',MatchTimeExtended:'75:00',EventStatus:6,CornersTeam1:0,CornersTeam2:0,
  YellowCardsTeam1:0,YellowCardsTeam2:1,RedCardsTeam1:0,RedCardsTeam2:1},
 TimeLines:[
  {id:'known-yellow',type:'yellow_card',team:2,gt:49,pl:'Mathieu Buyens'},
  {id:'anonymous-dismissal',type:'card',team:2,gt:65}
 ]
});
assert.equal(counterConfirmed.cardColorsVerified,true);
assert.deepEqual(counterConfirmed.events.filter(e=>e.type==='card').map(e=>e.cardColor),['yellow','red']);
assert.equal(counterConfirmed.events[1].yellowRedCard,undefined,
 'a red card inferred only from counters is not assumed to be a second-yellow dismissal');
const counterDisplayed=providerTimeline(889871,[
 {id:'known-yellow',type:'yellow_card',team:2,gt:49,pl:'Mathieu Buyens'},
 {id:'anonymous-dismissal',type:'card',team:2,gt:65}
],{
 YellowCardsTeam1:0,YellowCardsTeam2:1,RedCardsTeam1:0,RedCardsTeam2:1
});
assert.equal(counterDisplayed[1].type,'red_card',
 'A unique native red-card counter disambiguates the generic incident');
const db=new PGlite();try{
 await db.exec(LEDGER_SQL);const q=(sql,p=[])=>db.query(sql,p);
 const database={connect:async()=>({query:q,release(){}})};
 const now=Date.parse('2026-11-06T16:00:00Z'),matchId=889871;
 const user=(await q("insert into app_user(username,password_hash,balance) values('card-scorer-test','isolated',1000) returning id")).rows[0].id;
 const ticket=(await q("insert into app_ticket(user_id,stake,total_odds,potential_payout,status,placed_at) values($1,50,2,100,'PENDING',$2) returning id",[user,new Date(now-10000)])).rows[0].id;
 const put=async(c,name)=>(await q("insert into app_ticket_line(ticket_id,match_id,market_key,outcome_key,outcome_name,market_name,match_name,odds_at_placement,live_contract) values($1,$2,$3,'Yes','Yes',$3,'Home vs Away',2,$4::jsonb) returning *",[ticket,matchId,name,JSON.stringify(c)])).rows[0];
 const y=await put(yellow,'yellow'),r=await put(red,'red'),p=await put(scorer,'scorer'),m=await put(minute,'minute');
 const capture=(f,ms)=>recordWatchedLiveFrame(matchId,f,{database,now:()=>now+ms});
 const judge=l=>gradeStoredEventContract(l,null,{execute:q});
 await capture(frame(),0);assert.equal(await judge(y),null);
 await capture(frame(),6000);assert.equal(await judge(y),null,'Zizobet card timeline is display-only, not settlement evidence');
 assert.equal(await judge(r),null);assert.equal(await judge(p),null);
 assert.equal(await judge(m),null);
 await capture(frame('card'),12000);assert.equal(await judge(y),null);
 await capture(frame('card'),18000);assert.equal(await judge(y),null);
 await capture(frame('red_card'),24000);assert.equal(await judge(r),null);
 await capture(frame('red_card'),30000);assert.equal(await judge(r),null,'red-card proof must come from Winbeast + FeedConstruct');
 await capture(frame('red_card',true),36000);assert.equal(await judge(p),null);
 await capture(frame('red_card',true),42000);
 const rawGoal=(await q("select own_goal,player_name from app_match_event_fact where match_id=$1 and kind='goal' and active",[matchId])).rows[0];
 assert.equal(rawGoal?.own_goal,true,'Own goal correction must be saved before settlement');
 assert.equal(await judge(p),null,'An own goal must not pay a goalscorer bet');
 const facts=(await q('select kind,card_color,own_goal from app_match_event_fact where match_id=$1 and active',[matchId])).rows;
 assert.equal(facts.find(f=>f.kind==='card').card_color,'red');
 assert.equal(facts.find(f=>f.kind==='goal').own_goal,true);
 assert.equal(Number((await q('select balance from app_user where id=$1',[user])).rows[0].balance),1000);
 console.log('PASS separate yellow/red cards, verified scorer and own-goal correction in PostgreSQL');
}finally{await db.close();}
