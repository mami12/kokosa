# Kokosa

Kokosa is a football sportsbook and match-information application with a React web client, a Node.js backend, a durable betting ledger, administrative and manager tooling, and a separately managed casino/game area.

This README describes the repository as it exists now. It replaces older setup notes that described the earlier FAQJA / Lucky-Bet / bitgames prototype as the current production architecture. Those names and some legacy adapters may still appear in historical files or compatibility code; they are not the default sports-feed design described here.

## 1. Project history and current direction

The repository began as a football-board prototype under the older FAQJA name. Earlier documentation covered a different upstream feed, early odds experiments, and deployment arrangements that are no longer the source of truth.

The project subsequently evolved in several stages:

1. **Sports-feed migration.** Zizobet became the default sports provider. Its football header, match-detail cache, metadata dictionaries and MQTT cache invalidations now drive the live and prematch football board. The feed's HTTP detail endpoint remains important because cache invalidations alone do not contain the full event chronology.
2. **Application and betting ledger.** The React client, login, users, tickets, bet placement, balance transactions, result recording, automatic settlement, manual review and admin/manager workflows became part of the same application.
3. **Evidence-led settlement.** Sporting facts, Dashboard observations, provider coverage and financial settlement were separated. An aggregate counter is not treated as an invented list of individual incidents. A final count can prove a full-time total market without proving the time or order of each event.
4. **Additional information sources.** Configured statistics providers are used to enrich or recover information where their fixtures, quotas and evidence satisfy the application's matching and verification rules. Different provider timelines are not blended into a synthetic chronology.
5. **Casino and original game integrations.** The repository also contains wallet/finance services, casino administration, manager settings and original game clients/assets. These are separate from the Zizobet football feed.
6. **Local operation and background delivery.** The backend supports PostgreSQL and the local-database mode, and the application includes Web Push notifications that are delivered by the server rather than depending on an open browser tab.

The current source of truth is the code on the active Git branch plus the protected project specification. Older project notes should be treated as historical unless they agree with the code and the current protected requirements.

## 2. Repository map

| Path | Responsibility |
|---|---|
| `server/index.mjs` | Express application, Socket.IO delivery, startup/recovery coordination, background jobs and feed callbacks |
| `server/zizobet-feed.mjs` | Zizobet metadata, live/prematch fixture collection, Dashboard polling, match-detail and Timeline polling |
| `server/zizobet/` | Zizobet transport, normalization, status, event collection, event reconciliation and watchdog policy |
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
- PostgreSQL or the configured local database stores the information that must survive restarts: users, transactions, tickets, accepted ticket lines, results, sporting evidence, event coverage, Dashboard snapshots, push subscriptions and audit records.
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

### Primary source

Zizobet is the default sports provider in `server/config.mjs`. The main feed implementation is `server/zizobet-feed.mjs`.

The feed uses, among other resources:

- the Zizobet football live header for fixture discovery and fast score/stat/clock changes;
- the Zizobet `live/gamenew/{id}` detail cache for fuller match data and Timeline rows;
- Zizobet metadata dictionaries for teams, competitions, statuses and market definitions;
- MQTT cache invalidations to trigger prompt refreshes.

The live header is the fast signal; the detailed match snapshot is required for the richer event chronology. A header counter change can therefore trigger a targeted detail refresh without fetching the full odds grid for every match.

The current default live-header refresh is approximately five seconds, with a three-second feed flush. These intervals are configuration defaults, not a guarantee that the upstream provider itself publishes every event at that rate.

### Fixture and market policy

The sports board is for real football fixtures. Virtual/simulated fixtures are not treated as real football matches. The protected requirements describe the intended publication policy: include real football supplied by the API, retain unlimited live fixtures, and let the administrator choose the prematch publication limit. Do not introduce new country, competition, date or missing-price filters without explicit authorization.

The main match list is deliberately lighter than the opened match detail. It should load the primary markets first and fetch the expanded market set only for a match when requested. Preserve the existing paging/swipe and lazy-market behavior.

Market filtering and betslip compatibility are protected behavior. Do not change market families, allowed combinations, line parsing, market visibility or UI presentation as part of unrelated feed or settlement work.

## 5. Live clock and event chronology

Kokosa has multiple sporting evidence paths. They serve different purposes and must not be confused.

### A. Match history archive

The independent Zizobet match-history archive stores sporting history for all observed live fixtures, not only matches with pending tickets. It retains the provider's event list and match statistics without storing bookmaker odds. Relevant tables include:

- `app_zizobet_match_history`
- `app_zizobet_match_incident`

The archive is useful for the match timeline and audit, but an archived event is not automatically a financially verified fact.

### B. Dashboard snapshots and observations

The fast Dashboard counters are archived separately. Relevant storage includes:

- `app_zizobet_dashboard_snapshot`: durable snapshots used as the comparison baseline;
- `app_zizobet_dashboard_observation`: individual provisional events and aggregate correction records.

The PostgreSQL snapshot is the durable baseline. The in-memory `headerEventSignals` map is a fast change detector; it is not the only copy of the comparison baseline.

A single counter increment can produce a provisional individual observation. A counter jump can produce an aggregate correction because several incidents may have occurred between snapshots. That aggregate is an audit delta, **not an additional event** and must never be added to the event rows as though it were a second count.

Current observation states include:

- `provisional`: Dashboard detected a change, awaiting Timeline or stronger confirmation;
- `confirmed-by-stable-dashboard`: the value remained unchanged through the configured stable-snapshot confirmation window;
- `timeline-confirmed`: the full matching Timeline supplied the occurrence time and identity;
- `confirmed-by-final-result`: final score/statistics confirmed the count, without necessarily supplying the individual occurrence times;
- `reversed`, `conflict` or `manual-review`: the observation needs correction or manual attention.

A full Timeline can reconcile an aggregate range only when its event counts, teams and ordinals match the Dashboard counters. The system must not invent a missing event minute, player, event ID or order.

### C. Ticket-scoped financial evidence

The ticket recovery pipeline is separate from the all-match sporting archive. `app_live_event_frame`, `app_live_event_cursor` and `app_live_event_recovery` support recovery for matches with pending accepted ticket lines. They exist to collect the evidence needed for active bets; they are not the only archive of match history.

The following distinction is mandatory:

| Proof | What it can establish | What it cannot establish by itself |
|---|---|---|
| Final Dashboard count reconciled to Zizobet final statistics | Full-time total / team-count markets that need only the verified count | Exact incident minute, order, player or first/second-half allocation |
| Complete, reconciled event chronology | Event-time, order, sequence and period-sensitive contracts where the event fields are sufficiently precise | A count that contradicts the authoritative provider counters |
| Aggregate Dashboard correction | An audit record that explains a count delta or missing baseline | A fabricated list of individual event times |

For this reason, `dashboard_count_complete` and event-chronology `complete` are different evidence states. Do not collapse them into one flag.

### D. Timeline retry and startup behavior

The feed performs bounded round-robin history polling for live fixtures, including matches without tickets. A Dashboard score/stat change triggers a faster targeted Timeline refresh. After a mismatch, live retry intervals are bounded before the feed returns to its normal history interval.

When the server first sees a fixture that is already live, the lightweight header may not contain every counter. The detail snapshot should be fetched promptly so the first archived Dashboard observation contains the fullest available counter pair. The first snapshot can still be non-zero if the monitor started mid-match; a non-zero starting count is an unresolved baseline, not proof of each earlier event.

Dashboard snapshot writes are serialized per match in FIFO order. A latest-only queue is inappropriate for chronology evidence because it would discard intermediate samples. The global concurrency limit prevents a slow fixture from blocking every other fixture.

### E. Exact clock and stoppage time

The provider's event minute is preferred when a Timeline row has reconciled to the Dashboard. Dashboard-observed clock values are retained as observation context; they must not be misrepresented as exact event time when they merely indicate when the server noticed a change.

The clock parser and UI must preserve:

- minute-only updates when the provider changes the minute;
- seconds when they are still valid for that same minute;
- explicit first-half and second-half phase labels over rounded clock values;
- first-half stoppage time such as 45+N and second-half stoppage time such as 90+N;
- paused behavior at half-time and full-time.

No code should infer that minute 46 automatically means the second half if the provider explicitly reports first-half stoppage time.

## 6. Supplemental statistics and alternate event sources

The supplemental provider service is under `server/stats-providers/`. It contains adapters, provider scheduling/rotation, fixture matching, display enrichment and historical incident handling.

Configured sources and quotas are controlled by environment variables and by provider responses. Current configuration/docs may include BSD, Worldcup26, SportAPI, Goal API and API-Football. The exact active set depends on valid keys and runtime configuration. A missing key, exhausted quota, ambiguous fixture match, incomplete provider response or conflicting statistic can leave a field unfilled.

Key rules:

- Provider fixtures must be matched to the same real-world match; do not guess from one team name or a loose date.
- Respect each provider's actual quota and response headers. Rotating to another source does not reset or bypass the first source's quota.
- Do not average contradictory values.
- Do not merge event rows from separate providers into a fabricated single timeline.
- A supplemental count is not automatically authority for a Zizobet settlement.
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

The admin manual-review queue receives match facts, coverage and Dashboard observations. It should explain whether the issue is a missing Timeline event, an aggregate Dashboard correction, a count mismatch or an unresolved event field. Admin improvements must preserve the established UI structure and visual styling.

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

The current Dashboard push path covers live goals, corners, yellow cards and red cards. Delivery records deduplicate the same event for each subscription. See [docs/ANDROID_PUSH_NOTIFICATIONS.md](docs/ANDROID_PUSH_NOTIFICATIONS.md) for the Android setup and limitations.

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

This suite covers the per-match FIFO archive queue, minute/second/phase clock preservation, Dashboard observation stability, Timeline reconciliation and minute formatting. The all-match history regression is also part of the settlement GitHub Actions workflow and checks that all live fixtures enter the history archive.

Before reporting a fix as complete:

1. Run the isolated tests for every changed behavior.
2. Run the web production build when frontend code changes.
3. Check the GitHub Actions result for the exact commit/PR.
4. Verify the diff contains no protected UI, financial or market-rule changes outside the requested scope.
5. State any unrun or failed check explicitly.

A passing unit test does not prove that a live provider published every real-world event. Provider behavior must still be validated with controlled live observations and production logs.

## 12. Current known limitations and open verification items

These are explicit operational limitations, not invitations to weaken settlement rules:

1. **Zizobet Timeline publication can lag the Dashboard.** The fast Dashboard may show an updated goal/corner/card count before the detailed Timeline includes the event. Bounded retries improve recovery but cannot force the upstream provider to publish an event.
2. **Monitoring can begin after kick-off.** If the first durable snapshot already has non-zero counts, the earlier events do not have known individual times from Dashboard deltas. The aggregate record explains the count gap. A complete, counter-matching Timeline may later fill the individual events; otherwise chronology-dependent markets remain unresolved.
3. **A Timeline/count mismatch is still a genuine evidence gap.** An 11-event Timeline against a 12-count Dashboard is not complete. Do not invent the twelfth minute or treat the aggregate delta as a timed event.
4. **Final counts and event chronology are independent.** A verified full-time count may resolve a full-time total while a first-half, sequence, race or exact-time market remains pending.
5. **Seconds are provider-dependent.** Show exact seconds only when an authoritative event row actually supplies them. A Dashboard observation clock can be retained for audit but is not automatically the exact occurrence second.
6. **Alternate event sources are constrained.** Their fixture identity, completeness, event count and available primary counters must reconcile. Different timelines cannot be combined to manufacture coverage.
7. **Provider quotas and availability are external.** A disabled key, rate limit, unavailable fixture or provider outage may prevent enrichment. Do not bypass an external quota by rotating beyond the configured limits.
8. **Web Push needs persistent VAPID configuration and a subscribed device.** The server can issue the push, but Android/Chrome controls background delivery and notification-channel sound.
9. **A successful local test is not a live settlement audit.** Before changing financial behavior, use the dedicated settlement audit workflow and verify the exact evidence records.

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

**Current integration:** verified fixture mappings are stored in `app_sporting_provider_mapping` and can be registered from Admin → Match Control. The server fetches both provider records and verifies the shared match URN, team IDs, kickoff consistency and home/away orientation before saving. IDs are entered manually; provider discovery is not automatic.

The statistics service polls only fixtures with active tickets. Winbeast + FeedConstruct live frames are retained for chronology display and SHADOW previews; they cannot trigger irreversible live payouts. A final result waits at least five minutes on a stable final signature, then the FeedConstruct goals/corners timeline is compared against confirmed Zizobet Timeline facts. Goal/corner mismatch or missing Zizobet coverage leaves the result uncommitted and tickets pending. Cards are reconciled independently; yellow-red events and incomplete card-color proof remain manual/pending.

Only after final reconciliation passes are the verified result and historical event facts written for settlement. The admin ticket chronology shows WB+FC live frames as unconfirmed and the final stored WB+FC events as verified. Zizobet remains fixture/market/odds discovery and an independent final chronology comparator, not the event source or settlement fallback.

Regression commands:
- `node scripts/test-winbeast-feedconstruct-evidence.mjs`
- `node --import ./scripts/fixtures/isolated-casino-env.mjs scripts/test-sporting-provider-mapping.mjs`
- `node --import ./scripts/fixtures/isolated-casino-env.mjs scripts/test-winbeast-feedconstruct-zizobet-reconciliation.mjs`

The full settlement regression workflow must pass before merging this branch into `main`.


## Primary football evidence providers — 2026-12-05

**Source hierarchy requested for Kokosa:** Zizobet is limited to fixture discovery, the match board, bookmaker markets and odds. It is not an authority or fallback for match event chronology, live/final score verification, or settlement evidence. Winbeast and FeedConstruct are the primary sporting-evidence providers.

The Winbeast + FeedConstruct adapter is at `server/stats-providers/winbeast-feedconstruct.mjs`. FeedConstruct supplies the primary event chronology and exact event clock; Winbeast independently verifies the common fixture identity, home/away orientation, score and live/final state. If a Winbeast event list is available in a fixture response, it is reconciled as an additional independent timeline check, but its absence does not hide FeedConstruct events. Financial eligibility still requires both providers to report the match finished, the score to agree, and the FeedConstruct chronology to be complete and to reconcile to the verified goal score. Recognized FeedConstruct event IDs include `1=Goal`, `2=Corner`, `3=Yellow Card`, `4=Red Card`, `14=Shots On Target`, and `19=Foul`. Shots on target and fouls are statistics, not goal/corner/card incidents; a penalty event is not itself a goal.

A real fixture used for regression coverage is Elche Ilicitano – Real Murcia B:
- Winbeast match `50388054`, match URN `bc:match:31651316`
- FeedConstruct match `3553453`, external ID `31651316`
- FeedConstruct members `7094324` (home) and `7094333` (away)
- The seven supplied incidents normalize to two goals, two corners and three yellow cards.

**Final eligibility gates:** both providers must explicitly report FINISHED, agree on score and fixture identity, and FeedConstruct must provide a complete timed chronology that reconciles with the score. Separately, Zizobet must have complete, confirmed goal and corner Timeline coverage matching the WB+FC event counts, teams and times. Cards need their own matching event chronology and verified yellow/red split; a yellow-red dismissal is never auto-settled. Missing or contradictory Zizobet Timeline data leaves the result pending.

**Provider limitation:** the supplied Winbeast match endpoint exposes identity, stage, clock and score, but no event array. FeedConstruct therefore supplies the canonical event list; Winbeast independently verifies identity, score and state. Provider IDs are currently entered through the Admin mapping control rather than discovered automatically. These are intentional fail-closed requirements, not reasons to fall back to Zizobet Dashboard or to manufacture missing incidents.
