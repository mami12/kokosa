import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {reviewReason} from '../server/ledger/manual-review-queue.mjs';

const now=Date.parse('2026-11-05T20:00:00Z');
const base={
 line_status:'PENDING',ticket_status:'PENDING',market_name:'Total Goals',line:'5',
 outcome_name:'Under',outcome_key:'under',result_id:123,
 result_source:'WINBEAST_FEEDCONSTRUCT',home_score:2,away_score:3,
 placed_at:new Date(now-86400000).toISOString(),feed_status:'FT',match_status:'ended'
};
assert.equal(reviewReason({...base,market_name:'Total Cards',
 settlement_reason:'YELLOW_RED_CARD_MANUAL_REVIEW'},now),'YELLOW_RED_CARD_MANUAL_REVIEW',
 'yellow-red dismissals remain manual-review only');
assert.equal(reviewReason({...base,line_status:'VOID',ticket_status:'VOID'},now),null,
 'a confirmed full-time integer total push is not a manual-review anomaly');
assert.equal(reviewReason({...base,result_id:null,result_source:null},now),'MISSING_FINAL_RESULT',
 'a legacy bookmaker result is not accepted as final evidence');
assert.equal(reviewReason({...base,accepted_contract:{settlementHold:'NATIVE_FINAL_RULE_UNMAPPED'}},now),
 'NATIVE_CONTRACT_REVIEW','unmapped native contracts remain visible to Admin');

const source=readFileSync(new URL('../server/ledger/manual-review-queue.mjs',import.meta.url),'utf8');
assert.match(source,/upper\(r\.source\) in \('WINBEAST_FEEDCONSTRUCT','ADMIN'\)/,
 'Admin result lookup accepts only Winbeast + FeedConstruct verified finals or explicit admin overrides');
assert.match(source,/c\.provider='winbeast-feedconstruct'/,
 'Admin verified chronology reads only canonical Winbeast + FeedConstruct event coverage');
assert.match(source,/from app_live_event_frame/,
 'Admin also displays live sporting frames before they become final settlement facts');
assert.doesNotMatch(source,/app_zizobet_dashboard_observation|app_zizobet_match_incident/,
 'Admin chronology never reads Zizobet Dashboard or Timeline archives');
assert.doesNotMatch(source,/provider=any\(\$2::text\[\]\)/,
 'Admin does not append unrelated supplemental provider timelines');

console.log('PASS manual review uses Winbeast + FeedConstruct evidence; legacy Zizobet results and timelines are excluded');
