import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {LEDGER_SQL} from '../server/ledger/schema.mjs';
import {
  isZizobetYellowRedCardTimelineEvent
} from '../server/zizobet/card-events.mjs';
import {providerTimeline} from '../server/live-event-timeline.mjs';
import {normalizeLiveFrame,recordWatchedLiveFrame} from '../server/ledger/live-observation-store.mjs';
import {
  isCardSettlementMarket,hasYellowRedCardManualReview,
  matchHasYellowRedCardTimelineMarker,YELLOW_RED_CARD_MANUAL_REVIEW
} from '../server/ledger/card-manual-review.mjs';
import {
  gradeLine,hasRequiredSettlementEvidence,pendingEventReason
} from '../server/ledger/settler.mjs';
import {verifiedSecondLiveDecision} from '../server/ledger/verified-live-settlement.mjs';

assert.equal(isZizobetYellowRedCardTimelineEvent({type:'yellow_red_card'}),true);
assert.equal(isZizobetYellowRedCardTimelineEvent({type:'second_yellow_card'}),true);
assert.equal(isZizobetYellowRedCardTimelineEvent({description:'Second yellow card'}),true);
assert.equal(isZizobetYellowRedCardTimelineEvent({type:'yellow_card'}),false);

const rawTimeline=[
  {id:'yellow-red-1',type:'yellow_red_card',team:1,gt:78,clk:'77:42',pl:'Dismissed Player'}
];
const match={Score:'0:0',MatchTimeExtended:'78:00',EventStatus:6,CornersTeam1:0,CornersTeam2:0,
  YellowCardsTeam1:0,YellowCardsTeam2:0,RedCardsTeam1:1,RedCardsTeam2:0};
const frameData={Match:match,TimeLines:rawTimeline};
const normalized=normalizeLiveFrame(frameData);
assert.equal(normalized.events[0].type,'card');
assert.equal(normalized.events[0].cardColor,'red');
assert.equal(normalized.events[0].yellowRedCard,true);
assert.equal(normalized.events[0].manualReviewReason,YELLOW_RED_CARD_MANUAL_REVIEW);

const displayed=providerTimeline(711001,rawTimeline,match);
assert.equal(displayed[0].type,'red_card',
  'yellow_red_card must render as a red dismissal, not as a yellow card');
assert.equal(displayed[0].yellowRedCard,true);
assert.equal(displayed[0].manualReviewReason,YELLOW_RED_CARD_MANUAL_REVIEW);

assert.equal(isCardSettlementMarket({market_name:'Total Cards'}),true);
assert.equal(isCardSettlementMarket({market_name:'Booking Bet'}),true);
assert.equal(isCardSettlementMarket({market_name:'Sending Off'}),true);
assert.equal(isCardSettlementMarket({market_name:'Total Goals'}),false);
assert.equal(isCardSettlementMarket({live_contract:{kind:'over',event:'card'}}),true);
assert.equal(hasYellowRedCardManualReview({event_evidence:{events:[{yellowRedCard:true}]}}),true);

const result={source:'ADMIN',home_score:1,away_score:0,home_team:'Home',away_team:'Away',_yellowRedCardManualReview:true};
const cardLine={market_name:'Total Cards',outcome_name:'Over 2.5',line:'2.5',
  live_contract:{kind:'over',event:'card',threshold:2.5}};
const goalLine={market_name:'Full Time Result',outcome_name:'Home',outcome_key:'1'};
assert.equal(hasRequiredSettlementEvidence(cardLine,result),false);
assert.equal(gradeLine(cardLine,result),null);
assert.equal(pendingEventReason(cardLine,result),YELLOW_RED_CARD_MANUAL_REVIEW);
assert.equal(isCardSettlementMarket(goalLine),false);
assert.equal(hasRequiredSettlementEvidence(goalLine,result),true,
  'a yellow-red dismissal must not block independent non-card markets');
assert.equal(gradeLine(goalLine,result),'WON',
  'a yellow-red dismissal must not block independent match-result markets');
assert.equal(verifiedSecondLiveDecision({
  yellow_red_card_manual_review:true,
  live_contract:{kind:'over',event:'card',threshold:1},
}),null,'the verified live payout path also holds card-market proposals');

const db=new PGlite();
try{
  await db.exec(LEDGER_SQL);
  // The event-evidence store creates this table lazily in production. Include
  // it in this isolated DB fixture so a missing table is not mistaken for a
  // real yellow-red marker by the fail-closed manual-review query.
  await db.exec(`create table app_match_event_evidence(
    match_id bigint primary key,payload jsonb not null,
    observed_at timestamptz not null default now()
  )`);
  const q=(sql,values=[])=>db.query(sql,values);
  await q(`insert into app_live_event_frame(match_id,fingerprint,payload,observed_at)
    values($1,'yellow-red', $2::jsonb, now())`,[
      711001,JSON.stringify({rawTimeline})
    ]);
  await q(`insert into app_live_event_frame(match_id,fingerprint,payload,observed_at)
    values($1,'normal-yellow', $2::jsonb, now())`,[
      711002,JSON.stringify({rawTimeline:[{type:'yellow_card',team:1,gt:20}]})
    ]);
  await q(`insert into app_live_event_frame(match_id,fingerprint,payload,observed_at)
    values($1,'normalized-second-yellow', $2::jsonb, now())`,[
      711003,JSON.stringify({
        rawTimeline:[{type:'card',team:1,gt:65}],
        events:[{type:'card',team:'home',yellowRedCard:true,
          manualReviewReason:YELLOW_RED_CARD_MANUAL_REVIEW}]
      })
    ]);
  assert.equal(await matchHasYellowRedCardTimelineMarker(711001,q),true,
    'raw Zizobet Timeline is checked even when card chronology cannot be fully reconciled');
  assert.equal(await matchHasYellowRedCardTimelineMarker(711002,q),false,
    'an ordinary yellow card does not activate manual review');
  assert.equal(await matchHasYellowRedCardTimelineMarker(711003,q),true,
    'a generic card archived with a proven second-yellow marker is also detected');
  assert.equal(await matchHasYellowRedCardTimelineMarker(0,q),false);
  console.log('PASS yellow-red card manual review: Timeline marker, red display, card-only hold and independent non-card settlement');
}finally{
  await db.close();
}
