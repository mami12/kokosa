import {isZizobetYellowRedCardTimelineEvent} from '../zizobet/card-events.mjs';

export const YELLOW_RED_CARD_MANUAL_REVIEW = 'YELLOW_RED_CARD_MANUAL_REVIEW';

export function isCardSettlementMarket(line = {}) {
  const parse = value => {
    if (typeof value !== 'string') return value && typeof value === 'object' ? value : {};
    try { return JSON.parse(value); } catch { return {}; }
  };
  const live = parse(line.live_contract);
  const accepted = parse(line.accepted_contract);
  if (live.event === 'card' || live.kind === 'card-comparison' ||
      accepted.event === 'card' || accepted.kind === 'card-comparison') return true;
  if (Array.isArray(line.builder_legs) && line.builder_legs.some(isCardSettlementMarket)) return true;
  const names = [
    line.market_name, line.marketName, line.name,
    accepted.providerMarketName, accepted.nativeMarketName
  ].filter(Boolean).join(' ');
  return /\b(?:cards?|bookings?|booking[\s_-]*bet|sending off|sent off|dismissal|dismissed)\b/i.test(names);
}

export function hasYellowRedCardManualReview(value) {
  if (!value) return false;
  if (value === true) return true;
  if (value._yellowRedCardManualReview === true ||
      value.yellowRedCardManualReview === true ||
      value.yellow_red_card_manual_review === true ||
      value.hasYellowRed === true) return true;
  const collections = [
    value.events,
    value.rawTimeline,
    value.event_evidence?.events,
    value.eventEvidence?.events,
    value.evidence?.timeline
  ];
  return collections.some(rows => Array.isArray(rows) &&
    rows.some(event => event?.yellowRedCard === true ||
      event?.manualReviewReason === YELLOW_RED_CARD_MANUAL_REVIEW ||
      isZizobetYellowRedCardTimelineEvent(event)));
}

/** SQL EXISTS expression over the durable raw Zizobet Timeline archive. */
export function yellowRedCardReviewExistsSql(matchIdExpression) {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*\.[a-zA-Z_][a-zA-Z0-9_]*$/.test(String(matchIdExpression))) {
    throw new Error('Invalid match-id SQL expression');
  }
  return `exists (
    select 1
    from app_live_event_frame yrc_frame
    where yrc_frame.match_id=${matchIdExpression}
      and (
        exists (
          select 1
          from jsonb_array_elements(
            case when jsonb_typeof(yrc_frame.payload->'rawTimeline')='array'
              then yrc_frame.payload->'rawTimeline' else '[]'::jsonb end
          ) as yrc_raw_event(value)
          where concat_ws(' ',yrc_raw_event.value->>'type',yrc_raw_event.value->>'cardType',
            yrc_raw_event.value->>'card_type',yrc_raw_event.value->>'detail',
            yrc_raw_event.value->>'description')
            ~* '(yellow[_ -]?red[_ -]?card|second[_ -]?yellow)'
        )
        or exists (
          select 1
          from jsonb_array_elements(
            case when jsonb_typeof(yrc_frame.payload->'events')='array'
              then yrc_frame.payload->'events' else '[]'::jsonb end
          ) as yrc_normalized_event(value)
          where yrc_normalized_event.value->'yellowRedCard'='true'::jsonb
            or yrc_normalized_event.value->>'manualReviewReason'='YELLOW_RED_CARD_MANUAL_REVIEW'
        )
        or exists (
          select 1 from app_match_event_evidence yrc_evidence
          where yrc_evidence.match_id=${matchIdExpression}
            and yrc_evidence.payload->>'source'='winbeast-feedconstruct'
            and yrc_evidence.payload->'hasYellowRed'='true'::jsonb
        )
      )
  )`;
}

/** A missing archive table is treated as unverified card evidence, never a payout signal. */
export async function matchHasYellowRedCardTimelineMarker(matchId, runQuery) {
  const id = Number(matchId);
  if (!Number.isSafeInteger(id) || id <= 0 || typeof runQuery !== 'function') return false;
  try {
    const {rows = []} = await runQuery(
      `select ${yellowRedCardReviewExistsSql('yrc_match.match_id')} as required
       from (select $1::bigint as match_id) yrc_match`,
      [id]
    );
    return rows[0]?.required === true;
  } catch {
    return true;
  }
}
