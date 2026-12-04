# AGENTS.md — Kokosa contributor rules

This file is mandatory reading for developers and AI coding agents working in this repository.

**The controlling specification is `PROTECTED_REQUIREMENTS.md`.** Read it before every task that may affect application behavior. This file summarizes working rules; it does not replace, weaken or override the protected specification. When the two appear inconsistent, stop and follow the protected specification. Ask for explicit user approval before changing a protected requirement.

## 1. Required reading and source of truth

Before editing, read:

1. `PROTECTED_REQUIREMENTS.md` — protected product, financial, sports, UI/UX and operational requirements, including dated amendments.
2. `README.md` — current architecture, data flow, operations and known limitations.
3. The relevant implementation and regression tests for the requested behavior.

The active Git branch is the source of code truth. Do not rely on old chat summaries, stale README text, old repositories, previous PRs or assumptions when the current source can be inspected.

The project is Kokosa. Older FAQJA, Lucky-Bet, bitgames, Railway, Supabase, Ybets and other historical names may still appear in old code or documentation. Their presence alone does not make them the active source of truth.

## 2. Authorization and scope

- Make only the change requested by the user and the minimum directly related changes.
- Do not refactor unrelated code or silently change product behavior.
- Do not change protected betting, market, settlement, wallet, casino, account, access-control or UI/UX rules without explicit authorization.
- Do not change colors, fonts, dimensions, icons, spacing, layouts, animations, navigation or mobile/desktop presentation unless the user explicitly requests that exact change.
- Do not change market visibility, accepted market types, betslip compatibility, odds validation, stake rules, payout calculation or ticket semantics as part of an unrelated sports-feed task.
- Do not add player markets or non-football sports unless the protected requirements and the user's explicit request authorize them.
- Preserve existing accounts, tickets, accepted selections, transaction history, game rounds, bonuses and financial records. Never use destructive resets as a debugging shortcut.
- If a requested change could affect a protected rule, describe the effect and obtain explicit approval before implementing that part.

## 3. Git and release discipline

- Work on a dedicated branch and open a pull request for review.
- Never push commits directly to `main`, merge a pull request or deploy production changes without the user's explicit approval.
- Before updating a branch, inspect its current head and use a non-forced update based on the expected head SHA. Do not overwrite concurrent work.
- Review the complete diff before opening or updating the PR.
- Report the exact changed files, commit/PR link, CI results and remaining risks.
- A PR being open, mergeable or green is not permission to merge.
- Never claim a change was deployed or is running in production unless that fact was independently verified.

## 4. Sports feed and match-list rules

- Zizobet is the default primary sports feed. Verify current configuration before assuming a different provider is primary.
- The real-football publication rules and administrator-selected prematch limit in `PROTECTED_REQUIREMENTS.md` must be preserved.
- Live fixtures remain unlimited. The configured prematch limit applies exactly as specified by the protected requirements.
- Preserve the existing lightweight main board, primary-market display, lazy expanded markets and 20-match paging/swipe behavior. Do not load every market for every match merely to simplify the implementation.
- MQTT cache invalidations trigger refresh work; they are not complete match, odds or incident payloads by themselves.
- Keep the provider-to-browser update path responsive. Database persistence and settlement follow-up must not unnecessarily block live UI updates.
- Respect provider rate limits, configured keys, quotas and source availability. Never bypass a provider quota by uncontrolled key or provider rotation.

## 5. Sporting evidence and chronology

Treat these as separate data products:

1. **Match history archive:** sporting history retained for all observed fixtures, independent of whether a ticket exists.
2. **Dashboard snapshots and observations:** durable counter samples, individual provisional changes and aggregate audit corrections.
3. **Ticket-scoped recovery:** evidence capture for fixtures with accepted pending ticket lines.
4. **Verified event facts and coverage:** the evidence that a specific contract may rely on.
5. **Financial settlement:** the idempotent decision and payout process.

Mandatory rules:

- A missing statistic is unknown, not zero.
- An aggregate Dashboard correction is an audit delta, not an additional sporting event. Never add aggregate deltas to individual event rows as if they were separate incidents.
- A counter jump, first non-zero baseline or missing counter pair must not be converted into guessed individual events, minutes, seconds, players, IDs or event order.
- Dashboard counters can prove a full-time count only when the required primary final evidence confirms it. They do not independently prove exact event timing, sequence, scorer, period or interval.
- `dashboard_count_complete` and complete event chronology are separate evidence states. Never collapse them into one boolean.
- A Timeline is eligible to reconcile an aggregate only when match identity, event kind, home/away counts and event ordinals match the corresponding Dashboard counters.
- A partial, truncated, stale or contradictory Timeline must not replace a newer Dashboard state or be advertised as complete.
- A provider's exact event clock is preferred when available and reconciled. A server-observed Dashboard clock is observation context, not automatically the event's occurrence time.
- Preserve 45+N and 90+N stoppage-time semantics. Explicit provider phase labels take precedence over rounded minute values. Do not infer second half from minute 46 when the provider says first-half stoppage time.
- Preserve exact seconds only while they remain valid for the same provider minute and phase. Pause the UI timer at HT/FT and recognized break states.
- Keep event-source provenance and corrections auditable. Do not blend contradictory timelines from different providers into a synthetic chronology.
- Keep the special yellow-red/second-yellow-card manual-review policy. Do not guess a second yellow into a normal red-card count.

## 6. Settlement and financial safety

- Settlement must use the accepted ticket contract and verified evidence appropriate to that contract.
- Event-time, sequence, race, interval, player and half-specific markets require the corresponding chronology and scope proof. A full-time count is not a substitute for that evidence.
- Unsupported, incomplete or conflicting evidence must remain pending/manual-review according to the protected contract. Never invent a win, loss, void or zero.
- Preserve the configured post-event settlement delay and repeat-recheck behavior. Do not remove or shorten the protected five-minute hold.
- Settlement and payout operations must be idempotent. A retry must never credit a ticket twice.
- Preserve accepted odds, stake, potential payout, transaction records and balance history. Do not recompute historical ticket terms using current market values.
- Keep manual admin decisions attributable and auditable, including actor, time, reason and source.
- Do not relax evidence validation to make a test pass. Correct the test fixture or implementation to reflect the intended protected rule.

## 7. Database and background processing

- Use additive, backward-compatible schema migrations unless a destructive migration is explicitly approved.
- Keep database locks and transaction scopes narrow. Ensure every transaction commits or rolls back and every client is released.
- Bound cross-match concurrency so a busy fixture cannot saturate the database pool.
- Use latest-only/coalescing queues only for state where intermediate samples can safely be dropped. Never use them for incident chronology or other evidence where every sample may matter.
- Serialize chronology snapshots in per-match FIFO order, and drain queued evidence writes before closing the database during graceful shutdown.
- Make retries bounded and observable. Avoid polling every fixture every few seconds without evidence of need.
- Ensure scheduled/background work handles exceptions and cannot block unrelated fixtures indefinitely.

## 8. Supplemental providers

- Verify fixture identity before accepting any supplemental result.
- Preserve provider, observed time, quota state, event identity and coverage provenance.
- Respect each provider's actual terms and quotas.
- Do not average conflicting statistics or mix providers' event rows to create a purported complete timeline.
- A supplemental event list is eligible for settlement only through the specific validator and allowlist implemented for that evidence type.
- Do not assume a provider is allowed for a particular settlement path simply because an adapter or display integration exists elsewhere.

## 9. User data, secrets and casino/game safety

- Do not commit API keys, VAPID private keys, JWT secrets, database passwords, user data, financial exports or private database snapshots.
- Preserve authentication, roles, admin-only operations and account ownership checks.
- Do not change wallet posting, agent/manager inheritance, commissions, RTP, hit frequency, bonus or frozen-round semantics during unrelated work.
- Do not claim a game parameter is supported unless the underlying game engine can actually realize it and the result has been verified.
- Preserve original game clients, assets, graphics, audio, symbols, paytables and timelines unless the user authorizes a specific game change.

## 10. Tests and verification

- Add or update a focused regression test for every changed behavior.
- Prefer isolated fixtures and isolated database/state instances so a new test does not mutate shared state relied upon by later assertions.
- Run the narrowest relevant test first, then the connected regression suite, then the web build if frontend files changed.
- Check GitHub Actions for the exact PR head SHA; do not cite a previous commit's result as proof for a newer commit.
- Inspect failed CI logs and fix the underlying issue. Do not skip or weaken a test merely to obtain a green check.
- If a test cannot be run in the current environment, say so explicitly and rely only on verified CI or tool output.
- A green unit suite does not prove that an external provider has published all real-world events. Live provider behavior still requires real fixture observation and audit logs.

Useful focused commands include:

```bash
npm run test:matches
npm run test:zizobet-chronology
npm run test:settlement-focused
npm run test:historical-settlement
npm run test:markets
npm run build:web
```

## 11. Documentation and reporting

- Keep `README.md` aligned with the active code: architecture, current source selection, storage boundaries, operational configuration, tests and known limitations.
- Update this file when the contributor rules or protected requirements change.
- Do not describe planned or partially wired functionality as implemented.
- In the final report state: what changed, exact files, branch/PR/commit, tests actually run and passed/failed, what remains unverified, and whether main/production was left untouched.
