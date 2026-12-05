# Kokosa

Kokosa is a football sportsbook and match-information application with a React web client, a Node.js backend, a durable betting ledger, administrative and manager tooling, and a separately managed casino/game area.

This README describes the repository as it exists now. It replaces older setup notes that described the earlier FAQJA / Lucky-Bet / bitgames prototype as the current production architecture. Those names and some legacy adapters may still appear in historical files or compatibility code; they are not the default sports-feed design described here.

## 1. Project history and current direction

The repository began as a football-board prototype under the older FAQJA name. Earlier documentation covered a different upstream feed, early odds experiments, and deployment arrangements that are no longer the source of truth.

The project subsequently evolved in several stages:

1. **Sports-feed migration.** Zizobet supplies fixture discovery, the match board, bookmaker markets and odds. It is not used as a source of event chronology, live/final score verification or settlement evidence. Winbeast + FeedConstruct supply the sporting evidence described below.
2. **Application and betting ledger.** The React client, login, users, tickets, bet placement, balance transactions, result recording, automatic settlement, manual review and admin/manager workflows became part of the same application.
3. **Evidence-led settlement.** Live score, clock and event chronology are published from Winbeast + FeedConstruct. The old Zizobet Dashboard/Timeline archive is disabled for runtime evidence. An aggregate counter is never treated as an invented list of individual incidents.
4. **Additional information sources.** Configured statistics providers are used to enrich or recover information where their fixtures, quotas and evidence satisfy the application's matching and verification rules. Different provider timelines are not blended into a synthetic chronology.
5. **Casino and original game integrations.** The repository also contains wallet/finance services, casino administration, manager settings and original game clients/assets. These are separate from the Zizobet football feed.
6. **Local operation and background delivery.** The backend supports PostgreSQL and the local-database mode, and the application includes Web Push notifications that are delivered by the server rather than depending on an open browser tab.

The current source of truth is the code on the active Git branch plus the protected project specification. Older project notes should be treated as historical unless they agree with the code and the current protected requirements.

## 2. Repository map

| Path | Responsibility |
|---|---|
| `server/index.mjs` | Express application, Socket.IO delivery, startup/recovery coordination, background jobs and feed callbacks |
| `server/zizobet-feed.mjs` | Zizobet fixture discovery, match-board identity, bookmaker markets and odds only; sporting scores, clocks, statistics and events are stripped or ignored |
| `server/zizobet/` | Zizobet transport and fixture/market normalization; legacy Dashboard/Timeline event helpers remain for compatibility tests but are disabled in the live feed |
| `server/match-store.mjs` | In-memory match state, live score/clock/stat updates and match-list reads |
| `server/odds-store.mjs` | Current in-memory odds state and odds history for the active process |
| `server/ledger/` | Authentication, users, balances, tickets, betting, results, settlement, event evidence, admin APIs, push and durable sporting archives |
| `server/stats-providers/` | Supplemental information adapters, provider rotation, matching, enrichment and historical incident recovery |
| `web/` | React, TypeScript and Vite client for sportsbook, betslip, user area, admin/manager area and games |
| `web/public/sw.js` | Service worker used by browser notifications |
| `scripts/` | Isolated tests, regression suites, diagnostics, migration and local-operation tools |
| `docs/` | Operational guides, Android Web Push notes, game integration notes and settlement audit references |
| `PROTECTED_REQUIREMENTS.md` | The user's protected project specification; must be read before changes |
| `AGENTS.md` | Contributor and AI-agent rules derived from the protected specification |

The repository contains legacy files and compatibility paths. Do not infer that a provider, endpoint or deployment platform is active just because an old documentation file mentions it. Check the current configuration and the runtime wiring.

## 3. Runtime architecture

### Backend and client

The Node.js backend serves the React application under `/app`, its API under `/app/api`, and realtime updates through Socket.IO. The sports board also has its own read APIs. The browser receives match, match-information and odds updates from the backend; it should not call the bookmaker's private services directly.

The main runtime responsibilities are separated:

- The sports feed collects and normalizes fixtures, scores, clocks, statistics and prices.
- The match and odds stores serve hot, frequently changing board data.
- PostgreSQL or the configured local database stores the information that must survive restarts: users, transactions, tickets, accepted ticket lines, Winbeast + FeedConstruct sporting evidence, event coverage, push subscriptions and audit records.
- The settlement layer reads accepted contracts and verified evidence. It must not infer a result from an absent event or from a partial provider response.

### Match and odds storage

The normal configuration uses in-memory match and odds stores. This keeps the board's hot path independent from ledger writes and avoids writing every rapidly changing price to PostgreSQL. A process restart rebuilds the live board from the upstream feed; it does not rebuild the durable ticket ledger.

Relevant settings include:

- `MATCH_STORE`: `memory` is the normal default; `db` is an optional compatibility mode.
- `ODDS_STORE`: `memory` is the normal default; `db` mirrors odds to database tables when explicitly configured.
- `DB_DRIVER`: `postgres` or `local`.
- `DATABASE_URL`: PostgreSQL connection string when PostgreSQL is used.
- `LOCAL_DATABASE_DIR`: data directory for local database mode.

See [LOCAL-DATABASE.md](LOCAL-DATABASE.md), [WINDOWS-SERVER.md](WINDOWS-SERVER.md) and the relevant `.env*.example` files before changing a deployment.

### Realtime data path

The browser receives normalized match and odds frames from Kokosa's backend over Socket.IO. The server uses the provider's MQTT cache invalidations to learn that cached data changed, then fetches and processes the relevant HTTP snapshots. The invalidation itself is not a complete odds or event payload.

The frontend should not wait for database archiving before it receives a fresh provider frame. Durable evidence writes and financial follow-up run in the background with bounded concurrency.

## 4. Sports feed and match policy

### Primary source and source boundaries

Zizobet is the bookmaker-board source configured in `server/config.mjs`. It supplies football fixture discovery, match-list state, market catalogues and odds. Its Dashboard counters, `live/gamenew/{id}` Timeline, event rows and aggregate statistics are **not** accepted as chronology, score-verification or settlement evidence. Do not fall back to them when a sporting provider is unavailable.

Winbeast + FeedConstruct are the sporting-evidence pair:

- FeedConstruct supplies the canonical event chronology, event IDs, `matchMemberId`, event types, minute/seconds and team-side association.
- Winbeast independently verifies the common match identity, home/away competitors, live/final state and score.
- If Winbeast supplies an event array for a fixture, compare it with FeedConstruct as an additional independent check. Its absence does not erase the FeedConstruct timeline.
- Both providers must explicitly report FINISHED and agree on fixture identity and score before final financial evidence is accepted.

Provider IDs are stored in `app_sporting_provider_mapping`. Mapping is accepted only after the shared match URN, competitor IDs, FeedConstruct member IDs and home/away orientation are verified. Never infer or guess provider IDs.

The bookmaker board's refresh and the sporting-evidence worker are independent. A lagging Zizobet LIVE/FT label must not start, stop or invalidate the Winbeast + FeedConstruct poller.

### Fixture and market policy

The sports board is for real football fixtures. Virtual/simulated fixtures are not treated as real football matches. The protected requirements describe the intended publication policy: include real football supplied by the API, retain unlimited live fixtures, and let the administrator choose the prematch publication limit. Do not introduce new country, competition, date or missing-price filters without explicit authorization.

The main match list is deliberately lighter than the opened match detail. It should load the primary markets first and fetch the expanded market set only for a match when requested. Preserve the existing paging/swipe and lazy-market behavior.

Market filtering and betslip compatibility are protected behavior. Do not change market families, allowed combinations, line parsing, market visibility or UI presentation as part of unrelated feed or settlement work.

## 5. Live clock and event chronology

Kokosa has multiple sporting evidence paths. They serve different purposes and must not be confused.

### A. Canonical Winbeast + FeedConstruct chronology

The sporting timeline is sourced from FeedConstruct event rows, joined to the verified home/away members through `matchMemberId`. Preserve the provider event ID, event type, exact `HH:MM:SS` clock, period and team side. Winbeast independently verifies the same fixture, team orientation, score and match state. When Winbeast supplies its own event list, compare it as an additional check; do not require an event list from Winbeast when the endpoint does not provide one.

Zizobet Timeline and Dashboard rows are not read as event evidence, are not merged into the canonical chronology, and are not required to verify a score, event count, event minute or settlement result. A missing Winbeast or FeedConstruct response is an evidence gap, never a reason to fall back to Zizobet.

### B. Durable and ticket-scoped evidence

The Winbeast + FeedConstruct poller is ticket-scoped for financial evidence. `app_live_event_frame`, `app_live_event_cursor`, `app_match_event_evidence`, `app_match_event_fact` and `app_match_event_coverage` retain provider-labelled observations and verified final facts. The worker polls independently of the bookmaker board's LIVE/FT labels. Fixture/market/odds refreshes must not wait for event archiving or database writes.

The evidence rules are:

- A live provider frame is provisional for financial purposes. It may power live chronology display and shadow previews, but not an irreversible payout.
- Final score and event facts are accepted only when both providers explicitly report FINISHED, fixture identity and score agree, and the FeedConstruct chronology is complete and timed.
- A Winbeast event list, when available, is an additional cross-check. If absent, FeedConstruct remains the canonical event list and Winbeast remains the independent identity/score/state verifier.
- A missing event clock, invalid team mapping, duplicate provider event ID, contradictory provider response or incomplete chronology keeps the affected event-dependent selection pending/manual review.
- A `yellow_red_card` / second-yellow dismissal remains manual review for card markets.
- Keep the minimum five-minute stable-final wait and perform a fresh provider recheck before final settlement.

### C. Exact clock and stoppage time

Preserve the provider's exact event clock and seconds when supplied. Convert FeedConstruct's `HH:MM:SS` without inventing seconds. Use its period ID to retain first-half and second-half stoppage time, including 45+N and 90+N. Do not infer an event minute from the time the server observed a change.

### D. Supplemental statistics

Other configured APIs may enrich non-settlement display fields such as shots on target and fouls, subject to exact fixture matching and quota limits. They do not replace the Winbeast + FeedConstruct chronology or independently authorize event-market settlement.

## 6. Supplemental statistics and alternate event sources

The supplemental provider service is under `server/stats-providers/`. It contains adapters, provider scheduling/rotation, fixture matching, display enrichment and historical incident handling.

Configured sources and quotas are controlled by environment variables and by provider responses. Current configuration/docs may include BSD, Worldcup26, SportAPI, Goal API and API-Football. The exact active set depends on valid keys and runtime configuration. A missing key, exhausted quota, ambiguous fixture match, incomplete provider response or conflicting statistic can leave a field unfilled.

Key rules:

- Provider fixtures must be matched to the same real-world match; do not guess from one team name or a loose date.
- Respect each provider's actual quota and response headers. Rotating to another source does not reset or bypass the first source's quota.
- Do not average contradictory values.
- Do not merge event rows from separate providers into a fabricated single timeline.
- A supplemental count is not automatically authority for a Winbeast + FeedConstruct settlement.
- A missing statistic is not zero.
- A complete alternate historical timed-event list is accepted only by the dedicated strict validator and only for its allowed provider set. That writer currently allows `apifootball`, `sportapi`, `goalapi`, `bsd`, `worldcup26`, `livescore` and `cloudbet`. FotMob is not currently in that particular timed-corner/card writer's allowlist; this does not imply that no FotMob adapter or display use exists elsewhere.

See [API-CONNECTIONS.md](API-CONNECTIONS.md) for provider-specific configuration and quota notes. Older documents can describe an earlier trigger policy, so inspect `server/stats-providers/` before assuming when a source is queried.

## 7. Betting ledger and settlement

The betting ledger is implemented under `server/ledger/`. It is designed to preserve an auditable financial history:

- user and manager accounts;
- balance transactions;
- accepted tickets and ticket lines;
- accepted odds, market labels and placement context;
- final match results and result provenance;
- sporting facts, coverage and manual-review records;
- settlement outcomes and payouts.

A bet must be validated against the current server-side match/market state. Client-supplied prices are not the authority. Accepted ticket lines preserve their placement terms so later market changes do not silently rewrite an existing bet.

Settlement is expected to be idempotent. Do not settle or credit the same ticket twice. Manual decisions must remain auditable and must not destroy the original potential payout or accepted ticket details.

Some contracts require only an official full-time score or statistic. Others require event chronology, order, player identity, event clock or period scope. Unsupported or incomplete evidence must leave the affected selection pending/manual-review according to its contract; it must not be converted into a fabricated loss, win or zero-event result.

Second-yellow/yellow-red cases remain subject to the protected manual-review policy. A mixed or ambiguous dismissal must not be guessed into a simple red-card count.

The admin manual-review queue receives Winbeast + FeedConstruct match facts and coverage. It should explain whether the issue is a missing provider event, a count mismatch, an unresolved event clock/team/card colour or a provider-state disagreement. Admin improvements must preserve the established UI structure and visual styling.

## 8. Web Push notifications

The backend implements Web Push in `server/ledger/web-push.mjs`. Push delivery is initiated by the server, so a user does not need to keep the Kokosa browser tab open. Browser/OS delivery still depends on the device's notification permission, network and background policies.

Configure persistent VAPID values in the backend environment:

- `WEB_PUSH_VAPID_PUBLIC_KEY`
- `WEB_PUSH_VAPID_PRIVATE_KEY` (secret; never commit it)
- `WEB_PUSH_VAPID_SUBJECT` (a valid `mailto:` or HTTPS contact URL)

Generate a key pair with:

```bash
node scripts/generate-web-push-keys.mjs
```

Keep the same key pair across deployments. Changing it invalidates existing subscriptions. Users must enable notifications in the app and grant browser permission.

The sporting-event push path must use verified Winbeast + FeedConstruct event identities for goals, corners, yellow cards and red cards. Delivery records deduplicate the same event for each subscription; Zizobet Dashboard deltas are not the event source. See [docs/ANDROID_PUSH_NOTIFICATIONS.md](docs/ANDROID_PUSH_NOTIFICATIONS.md) for the Android setup and limitations.

## 9. Casino and game integrations

Casino and game functionality is maintained separately from the football feed. The repository includes game clients, original assets, wallet bridges, staff/manager configuration, casino reporting and integration guides.

The protected project rules apply here too:

- Preserve original game assets and client behavior.
- Do not advertise RTP or hit-frequency settings as implemented unless the underlying game mathematics truly supports them.
- A probability such as a winning-round chance cannot exceed 100%; RTP is a different mathematical quantity.
- Respect the agent/manager inheritance and frozen-round rules documented in the relevant protected specifications.
- Do not reset wallets, balances, bonus state, rounds or finance history as a debugging shortcut.

Consult the game-specific documents in the repository before changing a particular game. A football feed task is not authorization to change casino UI, wallet rules or game behavior.

## 10. Configuration and local development

### First setup

Use Node.js 20 or newer (CI currently uses Node.js 22).

```bash
npm ci
npm run build:web
npm start
```

For frontend-only development:

```bash
npm run dev:web
```

For Windows local operation, use the supplied `start.bat` / `stop.bat` scripts and read [WINDOWS-SERVER.md](WINDOWS-SERVER.md). For local database mode and backup/restore, read [LOCAL-DATABASE.md](LOCAL-DATABASE.md).

### Important environment settings

| Variable | Purpose |
|---|---|
| `SPORTS_PROVIDER` | Sports adapter selection; default is `zizobet` |
| `DB_DRIVER` | `postgres` or `local` |
| `DATABASE_URL` | PostgreSQL connection |
| `LOCAL_DATABASE_DIR` | Local database files directory |
| `DB_INIT_STRICT` | Whether startup fails when the ledger database cannot be initialized |
| `MATCH_STORE` | Match store mode; normal default is `memory` |
| `ODDS_STORE` | Odds store mode; normal default is `memory` |
| `JWT_SECRET` | JWT signing secret; set a strong private value |
| `ADMIN_USER`, `ADMIN_PASSWORD` | Administrator seed credentials |
| `SEED_DEFAULT_ACCOUNTS` | Disable example account seeding when appropriate |
| `STATS_PROVIDERS_ENABLED` | Enables supplemental statistics collection |
| `WEB_PUSH_VAPID_PUBLIC_KEY`, `WEB_PUSH_VAPID_PRIVATE_KEY`, `WEB_PUSH_VAPID_SUBJECT` | Web Push configuration |

Additional provider, polling, database and feed settings are documented in `.env.example`, `.env.windows.example`, `.env.local-db.example` and the relevant provider guides. Never commit actual API keys, VAPID private keys, JWT secrets, database passwords or private database snapshots.

Some historical defaults (including development account passwords and old deployment labels in metadata) are intentionally not production credentials or deployment instructions. Override development values before exposing the service.

### Health and diagnostics

Use the backend health endpoint and logs to inspect database readiness, sports provider status, feed freshness, push configuration and supplemental-provider usage. A database outage can disable ledger-dependent operations even when the in-memory board process remains alive. Do not assume that a successful board refresh proves that the financial ledger is healthy.

Useful guides include:

- [ZIZOBET.md](ZIZOBET.md)
- [API-CONNECTIONS.md](API-CONNECTIONS.md)
- [PERFORMANCE-NOTES.md](PERFORMANCE-NOTES.md)
- [docs/settlement-audit-guide.md](docs/settlement-audit-guide.md)
- [docs/ANDROID_PUSH_NOTIFICATIONS.md](docs/ANDROID_PUSH_NOTIFICATIONS.md)

## 11. Tests and continuous integration

The repository has isolated Node.js regression scripts and GitHub Actions workflows. Run the relevant focused checks before broad suites.

Common commands:

```bash
npm run build:web
npm run test:matches
npm run test:match-detail
npm run test:statistics
npm run test:historical-settlement
npm run test:settlement-focused
npm run test:protected
npm run verify:admin
```

Chronology/clock regression suite (added with the current chronology repair):

```bash
npm run test:zizobet-chronology
```

This is a legacy compatibility suite for retired Zizobet chronology helpers. It does not describe the live evidence path. Runtime chronology and score verification are covered by the Winbeast + FeedConstruct adapter, mapping, live-publisher and settlement regression tests.

Before reporting a fix as complete:

1. Run the isolated tests for every changed behavior.
2. Run the web production build when frontend code changes.
3. Check the GitHub Actions result for the exact commit/PR.
4. Verify the diff contains no protected UI, financial or market-rule changes outside the requested scope.
5. State any unrun or failed check explicitly.

A passing unit test does not prove that a live provider published every real-world event. Provider behavior must still be validated with controlled live observations and production logs.

## 12. Current known limitations and open verification items

These are explicit operational limitations, not invitations to weaken settlement rules:

1. **Provider availability and mapping.** Winbeast and FeedConstruct are external services. A missing key, rate limit, unavailable fixture, invalid mapping or incomplete response leaves evidence unavailable; do not substitute Zizobet Timeline/Dashboard data.
2. **Monitoring can begin after kick-off.** If the first successful provider poll occurs mid-match and FeedConstruct does not include earlier incidents, the earlier event times are unknown. Do not infer them from a score/counter delta.
3. **Timeline/count mismatch is an evidence gap.** A FeedConstruct event list that does not reconcile with the Winbeast score or its own verified match data must not be treated as complete. Do not invent a missing event minute or event row.
4. **Final counts and event chronology are independent.** A verified full-time aggregate statistic may resolve a total market while a first-half, sequence, race or exact-time market remains pending.
5. **Seconds are provider-dependent.** Show exact seconds only when the FeedConstruct event row actually supplies them. Server observation time is not event occurrence time.
6. **Winbeast may not publish an event array.** FeedConstruct remains the canonical event list; Winbeast verifies identity, team orientation, score and live/final state. Compare Winbeast events only when the endpoint actually returns them.
7. **The five-minute final hold is mandatory.** Re-fetch both primary providers after the stable wait before committing final evidence. Corrections reset the stable signature and hold.
8. **Web Push needs persistent VAPID configuration and a subscribed device.** The server can issue the push, but Android/Chrome controls background delivery and notification-channel sound.
9. **A successful local test is not a live settlement audit.** Before enabling financial writes, verify provider payloads and the exact stored evidence for controlled live fixtures.

## 13. Contributor rules

Read [PROTECTED_REQUIREMENTS.md](PROTECTED_REQUIREMENTS.md) and [AGENTS.md](AGENTS.md) before changing code.

In particular:

- Do not change protected UI/UX, market acceptance, betslip rules, settlement semantics, wallet rules, casino math or original game assets without explicit user authorization.
- Prefer narrow, testable changes. Avoid unrelated refactors.
- Keep match-history archiving, ticket-scoped recovery, event chronology and settlement as separate concepts.
- Never fabricate event minutes, seconds, teams, actors, order or provider IDs.
- Never count aggregate corrections as extra incidents.
- Never merge contradictory provider statistics by averaging them.
- Preserve existing accounts, balances, tickets, transactions, rounds and history.
- Do not publish secrets or private database snapshots.
- Do not push or merge to `main` without explicit approval.
- Report the actual changed files, exact test results, and any remaining limitations.

The protected requirements are the controlling specification. This README is an architecture and operations guide; it does not supersede them.


## Winbeast + FeedConstruct settlement integration

The intended source split is: **Zizobet remains responsible for fixture discovery, bookmaker markets and odds. Winbeast and FeedConstruct are ticket-scoped evidence sources for event chronology, live/final score and statistics.** They must not replace the Zizobet board or market catalog.

A strict adapter is present at `server/stats-providers/winbeast-feedconstruct.mjs`. It provides provider fetch helpers, FeedConstruct member mapping, event/stat normalization and a dual-source evidence gate. It does not guess fixture IDs, invent missing incidents, or merge conflicting provider timelines into a fabricated chronology. A disagreement or a missing event clock is not settlement-eligible.

The first real payload pair validated the matching structure using Persijap Jepara – Arema FC:

- Winbeast match URN `bc:match:31688824` matches FeedConstruct `externalId`.
- Winbeast competitor URN suffixes `6690` (home) and `4947` (away) match FeedConstruct `matchMembers[].team.externalId`.
- With `competition.matchMemberReversed=false`, FeedConstruct `matchMembers[].side` confirms side 1 as home and side 2 as away.
- FeedConstruct `matchMemberId` is the join key for match-result, event and statistic rows. The observed IDs are `7293738` for Persijap Jepara and `7293737` for Arema FC.
- FeedConstruct rows with `time=00:00:00` can contribute aggregate statistics when a numeric value and event type are present, but they do not prove the occurrence minute of a goal, corner or card.
- The FeedConstruct chronology endpoint is `/matches/{id}/events?languageId=1` and returns an event array. The adapter must preserve array payloads rather than coercing them into an empty object.
- The observed football event type IDs include `1=Goal`, `2=Corner`, `14=Shots On Target`, and `19=Foul`. Only goal and corner are normalized as settlement incident kinds from these IDs; shots on target and fouls remain statistics.
- FeedConstruct event clocks use `HH:MM:SS` (for example `00:17:45` is minute 17, second 45). Period 1/2 plus elapsed clock is used to retain first/second-half stoppage time. Exact seconds are preserved in normalized rows, while event reconciliation remains minute/team/type based to avoid false mismatches from provider clock precision.

**Current integration:** verified fixture mappings are stored in `app_sporting_provider_mapping` and discovered automatically only for matches with active tickets. The worker reads the Winbeast `/api/v2/matches` and FeedConstruct `/api/v1/matches` lists, selects a unique Winbeast fixture by exact home/away team identity and kickoff, joins FeedConstruct by the shared `bc:match:<id>` / `externalId`, then fetches both details and verifies competitor IDs, `matchMemberId`, kickoff and home/away orientation before saving. Ambiguous or incomplete matches are not mapped. Admin shows read-only mapping status; it does not accept provider IDs.

The statistics service polls only fixtures with active tickets. Winbeast + FeedConstruct live frames are retained for chronology display and live previews. Irreversible live milestone settlement is enabled only for supported contracts after a second independent, matching Winbeast + FeedConstruct observation at least five minutes after the original proposal, with unchanged correction revision, complete chronology, a frozen purchase baseline where required, and no recovery gap. Final settlement separately waits at least five minutes on a stable final signature, then both primary providers are polled again. Winbeast must independently confirm the fixture, final score and FINISHED state; FeedConstruct must provide the complete timed event chronology. If Winbeast supplies its own event list, it is compared as an additional check. Zizobet Timeline and Dashboard data are not required or accepted as verification/settlement evidence; they cannot replace missing Winbeast or FeedConstruct proof. Yellow-red events and incomplete card-color proof remain manual/pending.

Only after final reconciliation passes are the verified result and historical event facts written for settlement. The admin ticket chronology shows WB+FC live frames as unconfirmed and the final stored WB+FC events as verified. Zizobet remains fixture/market/odds discovery only; it is not a chronology comparator, score verifier or settlement fallback.

Regression commands:
- `node scripts/test-winbeast-feedconstruct-evidence.mjs`
- `node --import ./scripts/fixtures/isolated-casino-env.mjs scripts/test-sporting-provider-mapping.mjs`

The full settlement regression workflow must pass before merging this branch into `main`.


## Primary football evidence providers — 2026-12-05

**Source hierarchy requested for Kokosa:** Zizobet is limited to fixture discovery, the match board, bookmaker markets and odds. It is not an authority or fallback for match event chronology, live/final score verification, or settlement evidence. Winbeast and FeedConstruct are the primary sporting-evidence providers.

The Winbeast + FeedConstruct adapter is at `server/stats-providers/winbeast-feedconstruct.mjs`. FeedConstruct supplies the primary event chronology and exact event clock; Winbeast independently verifies the common fixture identity, home/away orientation, score and live/final state. If a Winbeast event list is available in a fixture response, it is reconciled as an additional independent timeline check, but its absence does not hide FeedConstruct events. Financial eligibility still requires both providers to report the match finished, the score to agree, and the FeedConstruct chronology to be complete and to reconcile to the verified goal score. Recognized FeedConstruct event IDs include `1=Goal`, `2=Corner`, `3=Yellow Card`, `4=Red Card`, `14=Shots On Target`, and `19=Foul`. Shots on target and fouls are statistics, not goal/corner/card incidents; a penalty event is not itself a goal.

A real fixture used for regression coverage is Elche Ilicitano – Real Murcia B:
- Winbeast match `50388054`, match URN `bc:match:31651316`
- FeedConstruct match `3553453`, external ID `31651316`
- FeedConstruct members `7094324` (home) and `7094333` (away)
- The seven supplied incidents normalize to two goals, two corners and three yellow cards.

**Final eligibility gates:** both providers must explicitly report FINISHED, agree on score and fixture identity, and FeedConstruct must provide a complete timed chronology whose goals reconcile with the independently verified score. If Winbeast provides event rows, those rows are compared with FeedConstruct; an absent Winbeast event list is not a blocker. Card colours must be explicit and internally consistent; a yellow-red dismissal is never auto-settled. Missing or contradictory Winbeast/FeedConstruct evidence leaves the result pending. Zizobet is not queried for this verification.

**Provider limitation:** the supplied Winbeast match endpoint exposes identity, stage, clock and score, but no event array. FeedConstruct therefore supplies the canonical event list; Winbeast independently verifies identity, score and state. Provider IDs are discovered from the provider match lists and saved only after the shared URN and team/member mapping are verified. If list payloads are incomplete or ambiguous, mapping remains unresolved; do not enter IDs manually or fall back to Zizobet Dashboard.
