/**
 * Admin and manager panels.
 *
 * Same endpoints the UI already calls, with the original behaviour: admins see everything,
 * a manager only ever sees the players they own. Match control is implemented as overrides
 * (see overrides.mjs) because the feed would otherwise overwrite any edit on the next frame.
 */
import express from 'express';
import crypto from 'node:crypto';
import { requireAuth, hashPassword } from './auth.mjs';
import {assertAccountPassword} from './account-password-policy.mjs';
import * as ledger from './store.mjs';
import * as bets from './bets.mjs';
import * as overrides from './overrides.mjs';
import { settleMatch, settleAll, manualSettleLine } from './settler.mjs';
import { recentResults, storeResult, storePenaltyShootoutResult, pendingSettlementReview } from './results.mjs';
import { query } from '../db.mjs';
import { getMatches as getMatchRows, getMatchById as getMatchRow, boostMatch } from '../matches.mjs';
import { withOdds, serializeMatch } from '../collector.mjs';
import { toClientMatch, toClientMatches } from './view.mjs';
import { marketCategories, MARKET_CATEGORY_IDS } from '../market-catalog.mjs';
import {isSyntheticFootballMatch} from '../football-competitions.mjs';
import {isSettlementCheckFixture} from '../fixture-dates.mjs';
import {isDecidedLiveMarket, isDecidedLiveOutcome, isDecidedLiveNumberedGoalWindow, isZizobetNativeOffer} from './decided-markets.mjs';
import {isExcludedOfferMarket, isRetiredPlayerOfferMarket, isHandicapOfferMarket} from '../market-policy.mjs';
import {isCurrentSettlementCheckQuote} from './settlement-check.mjs';
import {isPenaltyShootoutWinningMarginMarket,gradePenaltyShootoutWinningMargin} from './penalty-shootout.mjs';
import {attachTicketMatchEvidence} from './ticket-match-evidence.mjs';
import {
 registerWinbeastFeedConstructMapping,loadWinbeastFeedConstructMapping,
 deleteWinbeastFeedConstructMapping
} from './sporting-provider-mapping.mjs';

export const adminRouter = express.Router();

const guard = (fn) => (req, res, next) => {
  const sendJson = res.json.bind(res);
  return Promise.resolve().then(async () => {
    let queued = false;
    let body;
    res.json = (value) => {
      queued = true;
      body = value;
      return res;
    };
    await fn(req, res, next);
    if (!queued) return;

    const mutatingRequest = ['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method) ||
      (req.method === 'GET' && req.path === '/admin/settlement');
    if (res.statusCode < 400 && mutatingRequest &&
        ['ADMIN', 'MANAGER'].includes(req.user?.role)) {
      try {
        const target = req.path.match(/\/(users|matches|markets|outcomes|tickets|lines)\/([^/]+)/);
        const safeKeys = ['username', 'role', 'managerId', 'initialBalance', 'amount', 'status', 'isSuspended', 'odds', 'price', 'homeScore', 'awayScore', 'country', 'competitionId', 'category', 'suspended', 'hidden', 'countrySlug', 'tournamentId', 'reason'];
        const input = Object.fromEntries(
          safeKeys.filter((key) => req.body?.[key] !== undefined).map((key) => [key, req.body[key]]),
        );
        const targetId = target?.[2] ?? body?.id ?? null;
        const targetType = target
          ? ({ users: 'user', matches: 'match', markets: 'market', outcomes: 'outcome', tickets: 'ticket', lines: 'ticket_line' })[target[1]]
          : req.path.includes('commission') ? 'settings' : 'system';
        await query(
          `insert into app_admin_audit
             (actor_id, actor_name, actor_role, action, target_type, target_id, details)
           values ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
          [
            req.user.id,
            req.user.username,
            req.user.role,
            `${req.method} ${req.path}`,
            targetType,
            targetId ? String(targetId) : null,
            JSON.stringify({ input }),
          ],
        );
      } catch (error) {
        console.error('[admin audit] failed to persist action', req.method, req.path, '-', error?.message);
        res.status(500);
        return sendJson({
          message: 'Veprimi u krye, por regjistri i auditimit nuk u ruajt. Kontakto administratorin.',
          error: 'audit log write failed',
        });
      }
    }
    return sendJson(body);
  }).catch((e) => {
    const status = Number(e?.status) >= 400 && Number(e?.status) < 600 ? Number(e.status) : 500;
    if (status >= 500) console.error('[app api]', req.method, req.originalUrl, '-', e?.message);
    res.json = sendJson;
    res.status(status);
    sendJson({ message: e?.message ?? 'error', error: e?.message ?? 'error' });
  });
};

const requireLedger = (req, res, next) =>
  ledger.isLedgerReady() ? next() : res.status(503).json({ message: 'ledger database unavailable' });

const deny = (res, what) => res.status(403).json({ message: `${what} only` });
const normalizedCompetitionPart = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().replace(/\s+/g, ' ').toLowerCase();

/** admin-only routes */
const admin = [
  requireLedger,
  requireAuth,
  (req, res, next) => (req.user?.role === 'ADMIN' ? next() : deny(res, 'admin')),
];
/** manager-only routes */
const manager = [
  requireLedger,
  requireAuth,
  (req, res, next) => (req.user?.role === 'MANAGER' ? next() : deny(res, 'manager')),
];
/** both, each scoped to what they may touch */
const staff = [
  requireLedger,
  requireAuth,
  (req, res, next) => (req.user?.role === 'ADMIN' || req.user?.role === 'MANAGER' ? next() : deny(res, 'staff')),
];

const badRequest = (message) => Object.assign(new Error(message), { status: 400 });
const asAmount = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw badRequest('amount must be a positive number');
  const amount = Number(n.toFixed(2));
  if (amount <= 0) throw badRequest('amount must be at least 0.01');
  return amount;
};

const automatedCheckStake = 100;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const checkRequestId = (runId, outcomeId) => {
  const hex = crypto.createHash('sha256').update(`${runId}:${outcomeId}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${((Number.parseInt(hex[16], 16) & 3) | 8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};

async function settlementCheckSelections(matchIds, refreshAll) {
  if (!Array.isArray(matchIds) || matchIds.length !== 2) throw badRequest('Zgjidh saktësisht dy ndeshje.');
  const ids = matchIds.map(value => Number(value));
  if (ids.some(id => !Number.isSafeInteger(id) || id <= 0) || new Set(ids).size !== 2) throw badRequest('Dy ndeshjet duhet të jenë të ndryshme.');

  // Resolve each selected fixture independently. One bad provider response or
  // SQL error (including an ambiguous unknown operator) must not discard the
  // other fixture's usable market grid.
  const loaded = await Promise.all(ids.map(async id => {
    try {
      const selected = await getMatchRow(id);
      if (!selected || isSyntheticFootballMatch(selected) || overrides.isMatchHidden(selected)) {
        return { id, error: 'Ndeshja nuk është e disponueshme.' };
      }
      // Refresh one fixture at a time: a failure for one match must not reject
      // the whole two-match operation.
      try { await refreshAll?.([id]); } catch (error) {
        console.warn('[settlement-check] market refresh failed for match', id, '-', error?.message);
      }
      const current = (await getMatchRow(id)) ?? selected;
      if (!current || isSyntheticFootballMatch(current) || overrides.isMatchHidden(current)) {
        return { id, error: 'Ndeshja nuk është më e disponueshme.' };
      }
      const quoted = (await withOdds([current], Date.now(), { board: false }))[0];
      if (!quoted) return { id, error: 'Nuk u ngarkuan kuotat e ndeshjes.' };
      return { id, current, quoted };
    } catch (error) {
      console.error('[settlement-check] fixture load failed', id, '-', error?.message);
      return { id, error: error?.message || 'Gabim gjatë ngarkimit të ndeshjes.' };
    }
  }));
  const usable = loaded.filter(item => item.current && item.quoted);
  if (!usable.length) {
    const detail = loaded.map(item => item.error).filter(Boolean).join(' | ');
    throw badRequest(detail || 'Nuk u ngarkua asnjëra nga ndeshjet e zgjedhura.');
  }
  const matches = [];

  for (const {current,quoted} of usable) {
    try {
    const match = toClientMatch(quoted);
    if (!['LIVE', 'PREMATCH'].includes(match.status) || match.isSuspended || match.isHidden) throw badRequest('Zgjidh vetëm ndeshje aktive live ose para fillimit.');
    const isLiveMatch = match.status === 'LIVE' || current.service === 'LIVE' || current.live === true;
    if(!isSettlementCheckFixture({...current,status:isLiveMatch?'LIVE':match.status},new Date()))
      throw badRequest('Kontrolli pranon vetëm ndeshjet e sotme ose ndeshjet që janë aktualisht live.');
    const currentMin = isLiveMatch ? Number(current.currentMinute ?? current.minute ?? current.live_minute ?? (current.match_time_ms ? Math.floor(current.match_time_ms / 60000) : null)) : null;
    const homeScore = Number(current.home_score ?? current.homeScore ?? current.score?.home ?? 0);
    const awayScore = Number(current.away_score ?? current.awayScore ?? current.score?.away ?? 0);
    const totalGoals = homeScore + awayScore;
    const phase = String(current.period ?? current.phase ?? current.feed_status ?? '').toLowerCase();
    const inSecondHalfOrHT = /^(?:2h|ht|ft|2nd half|second half|break time|half time|halftime|ended|finished)\b/.test(phase);

    const seen = new Set(), selections = [], selectedMarkets = new Set(), quoteNow = Date.now();
    for (const market of match.markets ?? []) {
      if (market.status !== 'ACTIVE') continue;
      // Retain existing exclusions as a second line of defence.
      if (isExcludedOfferMarket(market) || isRetiredPlayerOfferMarket(market) || isHandicapOfferMarket(market)) continue;
      const nativeZizobet = isZizobetNativeOffer(market, current);
      if (isLiveMatch && isDecidedLiveNumberedGoalWindow(current, market)) continue;
      if (isLiveMatch && !nativeZizobet) {
        if (isDecidedLiveMarket(current, market)) continue;
        if (inSecondHalfOrHT && (Number(market.period ?? 0) === 1 || /\b(?:1st|first)\s*half\b|\bhalf.?time\b(?!\s*\/?\s*(?:fulltime|ft))/i.test(String(market.name ?? '')))) continue;
        const isFirstGoalTiming = /^(?:when will (?:the )?(?:first goal|goal 1) be scored|(?:first|1st) goal (?:time|interval)|time of (?:the )?first goal)(?:\b|$)/i.test(String(market.name ?? ''));
        if (isFirstGoalTiming && totalGoals >= 1) continue;
      }
      for (const outcome of market.outcomes ?? []) {
        if (!isCurrentSettlementCheckQuote(market, outcome, quoteNow) || seen.has(outcome.id)) continue;
        if (isLiveMatch && !nativeZizobet) {
          if (isDecidedLiveOutcome(current, { ...market, outcomeName: outcome.name, outcomeCode: outcome.key, outcome_name: outcome.name, outcome_key: outcome.key })) continue;
          if (currentMin !== null && Number.isFinite(currentMin)) {
            const cleanLabel = String(outcome.name ?? '').replace(/\s*(?:st|nd|rd|th)?\s*(?:match|mins?\.?|minutes?\.?)?$/i, '').trim();
            const range = cleanLabel.match(/^(?:min(?:ute)?s?\s*)?(\d{1,3})(?::\d{2})?\s*[-–]\s*(\d{1,3})(?::\d{2})?/);
            if (range && Number(range[2]) <= currentMin) continue;
          }
        }
        seen.add(outcome.id);
        selectedMarkets.add(String(market.id ?? market.extId ?? market.key ?? market.name) + '|' + String(market.line ?? market.specifier ?? ''));
        selections.push({ outcomeId: outcome.id, oddsAtPlacement: Number(outcome.odds) });
      }
    }
    // A fixture with no active quotes is not useful for this run. Keep the
    // other selected fixture instead of failing the whole preview.
    if (!selections.length) continue;
    matches.push({id:match.id,name:`${match.homeTeam?.name ?? match.homeTeam ?? ''} vs ${match.awayTeam?.name ?? match.awayTeam ?? ''}`.trim(),status:match.status,marketCount:selectedMarkets.size,selections});
    } catch (error) {
      console.warn('[settlement-check] skipping unusable fixture', current.match_id ?? current.id, '-', error?.message);
    }
  }
  if (!matches.length) throw badRequest('Asnjëra nga ndeshjet nuk dha kuota aktive për kontroll.');
  return matches;
}

const commissionRate = (value, label) => {
  const rate = Number(value);
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
    throw badRequest(`${label} must be between 0 and 100`);
  }
  return Number(rate.toFixed(2));
};

adminRouter.get(
  '/admin/commission-rates',
  ...admin,
  guard(async (_req, res) => {
    const result = await query(
      'select single_pct as single, double_pct as double, multi_pct as multi, casino_pct as casino from app_commission_config where id = 1',
    );
    const row = result.rows[0] ?? { single: 3, double: 5, multi: 7, casino: 0 };
    res.json({ single: Number(row.single), double: Number(row.double), multi: Number(row.multi), casino: Number(row.casino ?? 0) });
  }),
);

adminRouter.patch(
  '/admin/commission-rates',
  ...admin,
  guard(async (req, res) => {
    const { single, double, multi, casino } = req.body ?? {};
    const rates = {
      single: commissionRate(single, 'single'),
      double: commissionRate(double, 'double'),
      multi: commissionRate(multi, 'multi'),
      casino: casino === undefined ? null : commissionRate(casino, 'casino'),
    };
    const result = await query(
      `update app_commission_config
          set single_pct = $1, double_pct = $2, multi_pct = $3, casino_pct = coalesce($5, casino_pct),
              updated_by = $4, updated_at = now()
        where id = 1
        returning single_pct as single, double_pct as double, multi_pct as multi, casino_pct as casino`,
      [rates.single, rates.double, rates.multi, req.user.id, rates.casino],
    );
    res.json(Object.fromEntries(Object.entries(result.rows[0]).map(([key, value]) => [key, Number(value)])));
  }),
);

adminRouter.get(
  '/admin/audit-log',
  ...admin,
  guard(async (req, res) => res.json(await ledger.listAdminAudit({
    from: req.query.from,
    to: req.query.to,
    actorId: req.query.actorId,
    limit: req.query.limit,
  }))),
);

adminRouter.get(
  '/admin/transactions',
  ...admin,
  guard(async (req, res) => res.json(await ledger.listTransactions({
    role: 'ADMIN',
    from: req.query.from,
    to: req.query.to,
    limit: req.query.limit,
  }))),
);

adminRouter.get(
  '/manager/transactions',
  ...manager,
  guard(async (req, res) => res.json(await ledger.listTransactions({
    role: 'MANAGER',
    userId: req.user.id,
    from: req.query.from,
    to: req.query.to,
    limit: req.query.limit,
  }))),
);

/** a manager may only touch the players they own */
async function assertOwned(req, userId) {
  const target = await ledger.getUserById(userId);
  if (!target) throw Object.assign(new Error('user not found'), { status: 404 });
  if (req.user.role === 'MANAGER' && target.managerId !== req.user.id) {
    throw Object.assign(new Error('this user belongs to another manager'), { status: 403 });
  }
  return target;
}

/* ------------------------------------------------------------------- stats */

/** dashboard numbers in the shape the admin screen expects */
adminRouter.get(
  '/admin/stats',
  ...admin,
  guard(async (_req, res) => {
    const base = await ledger.ledgerStats(null);
    const money = await query(
      `select
         coalesce(sum(stake) filter (where status = 'PENDING'), 0)          as open_stake,
         coalesce(sum(stake) filter (where status in ('WON','LOST')), 0)    as settled_stake,
         coalesce((select sum(amount) from app_transaction where type='BET_WON'), 0) as paid_out
       from app_ticket`,
    );
    const row = money.rows[0] ?? {};
    const managers = await ledger.managerFinancials();
    const commissionTotal = managers.reduce((sum, item) => sum + item.sportCommission, 0);
    const casinoCommission = managers.reduce((sum, item) => sum + item.casinoCommission, 0);
    res.json({
      users: base.users,
      activeBets: base.pendingTickets,
      totalStake: Number(row.open_stake ?? 0),
      revenue: Number(Number(row.settled_stake ?? 0) - Number(row.paid_out ?? 0) - commissionTotal),
      commission: commissionTotal,
      sportCommission: commissionTotal,
      casinoCommission,
      blocked: base.blocked,
      tickets: base.tickets,
      totalBalance: base.totalBalance,
      managers,
    });
  }),
);

/** the same view for a manager, scoped to the players they own */
adminRouter.get(
  '/manager/stats',
  ...manager,
  guard(async (req, res) => {
    const base = await ledger.ledgerStats(req.user.id);
    const financials = await ledger.managerFinancials(req.user.id);
    res.json({
      users: base.users,
      activeBets: base.pendingTickets,
      totalStake: base.pendingStake,
      revenue: financials.manager?.netDifference ?? 0,
      balance: financials.manager?.balance ?? req.user.balance,
      tickets: base.tickets,
      blocked: base.blocked,
      financials,
    });
  }),
);

/* ------------------------------------------------------------------- users */

const publicUsers = (rows) => rows;

adminRouter.get(
  '/admin/users',
  ...admin,
  guard(async (_req, res) => res.json(publicUsers(await ledger.listUsers({})))),
);

adminRouter.get(
  '/manager/users',
  ...manager,
  guard(async (req, res) => res.json(publicUsers(await ledger.listUsers({ managerId: req.user.id })))),
);

/**
 * Creates a login. An admin picks the role (ADMIN / MANAGER / PLAYER) and, for players, who
 * owns them; a manager can only create their own players. Any starting balance is written as
 * a real DEPOSIT so the ledger stays consistent.
 */
const createUser = (resolveRole) =>
  guard(async (req, res) => {
    const { username, password, initialBalance = 0, managerId = null } = req.body ?? {};
    if (!username || !password) throw badRequest('username and password are required');


    const name = String(username).trim();
    if (await ledger.findUserByUsername(name)) throw badRequest('this username is already taken');

    const role = resolveRole(req);
    assertAccountPassword(password,role,{staffMin:3});
    const owner = role !== 'PLAYER' ? null : req.user.role === 'MANAGER' ? req.user.id : managerId || null;

    const openingValue = Number(initialBalance);
    const opening = Number(openingValue.toFixed(2));
    if (!Number.isFinite(openingValue) || opening < 0 || (openingValue > 0 && opening === 0)) {
      throw badRequest('initial balance must be zero or at least 0.01');
    }
    const managedPlayer = role === 'PLAYER' && Boolean(owner);
    const user =
      req.user.role === 'MANAGER' || managedPlayer
        ? await ledger.createManagedPlayer({
            username: name,
            passwordHash: hashPassword(password),
            managerId: req.user.role === 'MANAGER' ? req.user.id : owner,
            initialBalance: opening,
          })
        : await ledger.createUser({ username: name, passwordHash: hashPassword(password), role, managerId: owner });

    if (req.user.role !== 'MANAGER' && !managedPlayer && opening > 0) {
      await ledger.moveMoney(user.id, opening, {
        type: 'DEPOSIT',
        description: 'Bilanci fillestar',
        allowNegative: true,
      });
    }

    res.json(await ledger.getUserById(user.id));
  });

adminRouter.post('/admin/users', ...admin, createUser((req) => {
  const role = String(req.body?.role ?? 'PLAYER').toUpperCase();
  return ['ADMIN', 'MANAGER', 'PLAYER'].includes(role) ? role : 'PLAYER';
}));
adminRouter.post('/manager/users', ...manager, createUser(() => 'PLAYER'));

/** edit username / password (admin), and the role (admin only) */
adminRouter.patch(
  '/admin/users/:id',
  ...admin,
  guard(async (req, res) => {
    const id = req.params.id;
    const { username, password, role } = req.body ?? {};

    if (username) {
      const taken = await ledger.findUserByUsername(String(username).trim());
      if (taken && taken.id !== id) throw badRequest('this username is already taken');
      await query('update app_user set username = $2, updated_at = now() where id = $1', [id, String(username).trim()]);
    }
    if (password) {
      const existing=await ledger.getUserById(id);
      if(!existing)throw badRequest('Përdoruesi nuk u gjet.');
      assertAccountPassword(password,role?String(role).toUpperCase():existing.role,{staffMin:3});
      await query('update app_user set password_hash = $2, updated_at = now() where id = $1', [id, hashPassword(password)]);
    }
    if (role) await ledger.updateUser(id, { role: String(role).toUpperCase() });

    res.json(await ledger.getUserById(id));
  }),
);

adminRouter.patch(
  '/manager/users/:id',
  ...manager,
  guard(async (req, res) => {
    const id = req.params.id;
    await assertOwned(req, id);
    const { username, password } = req.body ?? {};

    if (username) {
      const taken = await ledger.findUserByUsername(String(username).trim());
      if (taken && taken.id !== id) throw badRequest('this username is already taken');
      await query('update app_user set username = $2, updated_at = now() where id = $1', [id, String(username).trim()]);
    }
    if (password) {
      assertAccountPassword(password,'PLAYER',{staffMin:3});
      await query('update app_user set password_hash = $2, updated_at = now() where id = $1', [id, hashPassword(password)]);
    }

    res.json(await ledger.getUserById(id));
  }),
);

/** freeze / ban / reactivate */
const setStatus = (checkOwnership) =>
  guard(async (req, res) => {
    const id = req.params.id;
    if (checkOwnership) await assertOwned(req, id);

    const status = String(req.body?.status ?? '').toUpperCase();
    if (!['ACTIVE', 'FROZEN', 'BANNED'].includes(status)) throw badRequest('status must be ACTIVE, FROZEN or BANNED');
    if (id === req.user.id) throw badRequest('you cannot change your own status');

    res.json(await ledger.updateUser(id, { status }));
  });

adminRouter.patch('/admin/users/:id/status', ...admin, setStatus(false));
adminRouter.patch('/manager/users/:id/status', ...manager, setStatus(true));

/** The transfer rechecks ownership under the money lock, including safe retries
 * after the login has already been removed from the active account list. */
const removeUser = (checkOwnership) =>
  guard(async (req, res) => {
    const id = req.params.id;
    if (id === req.user.id) throw badRequest('you cannot delete your own account');

    const deleted = await ledger.deleteUser(id, req.user);
    if (!deleted) throw Object.assign(new Error('user not found'), { status: 404 });
    res.json({ success: true, ...deleted });
  });

adminRouter.delete('/admin/users/:id', ...admin, removeUser(false));
adminRouter.delete('/manager/users/:id', ...manager, removeUser(true));

/* ------------------------------------------------------------------- money */

/** deposit / withdraw, recorded in the ledger with the resulting balance */
const moveBalance = (sign, type, checkOwnership) =>
  guard(async (req, res) => {
    const id = req.params.id;
    if (checkOwnership) await assertOwned(req, id);

    const amount = asAmount(req.body?.amount);
    if (req.user.role === 'MANAGER') {
      const transfer = await ledger.moveManagerFunds(req.user.id, id, amount, sign > 0 ? 'deposit' : 'withdraw');
      return res.json({ ...transfer.user, manager: transfer.manager, transaction: transfer.playerTransaction });
    }
    const { user, transaction } = await ledger.moveMoney(id, sign * amount, {
      type,
      description: type === 'DEPOSIT' ? 'Depozitim nga paneli' : 'Tërheqje nga paneli',
    });
    res.json({ ...user, transaction });
  });

adminRouter.post('/admin/users/:id/deposit', ...admin, moveBalance(1, 'DEPOSIT', false));
adminRouter.post('/admin/users/:id/withdraw', ...admin, moveBalance(-1, 'WITHDRAWAL', false));
adminRouter.post('/manager/users/:id/deposit', ...manager, moveBalance(1, 'DEPOSIT', true));
adminRouter.post('/manager/users/:id/withdraw', ...manager, moveBalance(-1, 'WITHDRAWAL', true));

/* ------------------------------------------------ settlement check tickets */
adminRouter.post('/admin/settlement-check/preview', ...admin, guard(async (req, res) => {
  const matches = await settlementCheckSelections(req.body?.matchIds, req.app.locals.loadMatchDetailsFully ?? (ids => Promise.all(ids.map(id => req.app.locals.loadMatchDetailFully?.(id)))));
  const ticketCount = matches.reduce((total, match) => total + match.selections.length, 0);
  res.json({stakePerTicket:automatedCheckStake,ticketCount,totalStake:ticketCount * automatedCheckStake,matches:matches.map(({selections,...match})=>({...match,ticketCount:selections.length}))});
}));
adminRouter.post('/admin/settlement-check/place', ...admin, guard(async (req, res) => {
  const { playerId, matchIds, runId } = req.body ?? {};
  if (!uuidPattern.test(String(runId ?? ''))) throw badRequest('Identifikuesi i kontrollit nuk është i vlefshëm. Rifresko dhe provo përsëri.');
  const player = await ledger.getUserById(playerId);
  if (!player || player.role !== 'PLAYER' || player.status !== 'ACTIVE') throw badRequest('Zgjidh një llogari lojtari aktive.');
  const matches = await settlementCheckSelections(matchIds, req.app.locals.loadMatchDetailsFully ?? (ids => Promise.all(ids.map(id => req.app.locals.loadMatchDetailFully?.(id)))));
  const selections = matches.flatMap(match => match.selections.map(selection => ({
    ...selection,
    matchId:String(match.id),
    clientRequestId:checkRequestId(String(runId).toLowerCase(),selection.outcomeId),
  })));
  const result = await bets.placeSettlementCheckSingles({
    user:player,stake:automatedCheckStake,selections,
  });
  res.json({
    stakePerTicket:automatedCheckStake,
    placed:result.placed,
    skipped:result.skipped,
    totalStake:result.placed.length*automatedCheckStake,
  });
}));

/* ----------------------------------------------------------------- tickets */

const listTickets = (scoped) =>
  guard(async (req, res) => {
    const limit = Math.min(50,Math.max(1,Math.trunc(Number(req.query.limit)||30)));
    const offset = Math.max(0,Math.trunc(Number(req.query.offset)||0));
    const tickets=await bets.listLogicalTickets({managerId:scoped?req.user.id:null,limit,offset});
    const matchIds=[...new Set(tickets.flatMap(ticket=>(ticket.lines??[])
      .map(line=>Number(line.matchId)).filter(id=>Number.isSafeInteger(id)&&id>0)))];
    if(matchIds.length){
      try{
        const coverage=(await query(
          "select match_id,provider,kind,through_minute,complete,confirmed_at,count_home,count_away,card_colors_verified,"+
          "dashboard_count_home,dashboard_count_away,dashboard_yellow_home,dashboard_yellow_away,"+
          "dashboard_red_home,dashboard_red_away,dashboard_count_complete,dashboard_count_confirmed_at "+
          "from app_match_event_coverage where match_id=any($1::bigint[]) "+
          "and provider in ('zizobet','zizobet-dashboard','bsd','apifootball','sportapi','goalapi','livescore','cloudbet','worldcup26') and kind in ('goal','corner','card','foul') "+
          "order by match_id,kind,provider",[matchIds])).rows;
        const byMatch=new Map(),eventsByMatch=new Map(),supplementalStatisticsByMatch=new Map();
        const resultRows=(await query("select * from app_match_result where match_id=any($1::bigint[])",[matchIds])).rows;
        const resultByMatch=new Map(resultRows.map(row=>[String(row.match_id),row]));
        const penaltyRows=(await query("select match_id,home_team,away_team,home_score,away_score,base_home_score,base_away_score,source,recorded_at from app_match_penalty_result where match_id=any($1::bigint[])",[matchIds])).rows;
        const penaltyByMatch=new Map(penaltyRows.map(row=>[String(row.match_id),row]));
        const halfRows=(await query("select match_id,home_team,away_team,half_home_score,half_away_score,source,first_seen_at,confirmed_at,statistics,evidence from app_match_half_result where match_id=any($1::bigint[])",[matchIds])).rows;
        const halfTimeByMatch=new Map(halfRows.map(row=>[String(row.match_id),row]));
        for(const row of coverage){
          const id=String(row.match_id);
          if(!byMatch.has(id))byMatch.set(id,[]);
          byMatch.get(id).push({
            provider:String(row.provider),kind:String(row.kind),
            throughMinute:Number(row.through_minute),complete:row.complete===true,
            confirmed:row.confirmed_at!=null,confirmedAt:row.confirmed_at??null,
            countHome:Number(row.count_home),countAway:Number(row.count_away),
            cardColorsVerified:row.card_colors_verified===true,
            dashboardCountHome:row.dashboard_count_home==null?null:Number(row.dashboard_count_home),
            dashboardCountAway:row.dashboard_count_away==null?null:Number(row.dashboard_count_away),
            dashboardYellowHome:row.dashboard_yellow_home==null?null:Number(row.dashboard_yellow_home),
            dashboardYellowAway:row.dashboard_yellow_away==null?null:Number(row.dashboard_yellow_away),
            dashboardRedHome:row.dashboard_red_home==null?null:Number(row.dashboard_red_home),
            dashboardRedAway:row.dashboard_red_away==null?null:Number(row.dashboard_red_away),
            dashboardCountComplete:row.dashboard_count_complete===true,
            dashboardCountConfirmedAt:row.dashboard_count_confirmed_at??null
          });
        }
        // Attach one shared match chronology per match to keep the ticket response compact.
        // Verified financial facts and raw Zizobet observations stay visibly distinct.
        const facts=(await query(`select f.match_id,f.provider,f.provider_event_id,f.kind,f.team,
            f.minute,f.seconds,
            case when f.supplemental_verified then f.supplemental_player_name
              when f.aiscore_verified then f.aiscore_player_name else f.player_name end as player_name,
            f.card_color,f.own_goal,f.phase,f.canonical_event_id,c.confirmed_at
          from app_match_event_fact f
          left join app_match_event_coverage c
            on c.match_id=f.match_id and c.provider=f.provider and c.kind=f.kind
          where f.match_id=any($1::bigint[]) and f.active=true
            and f.provider in ('zizobet','winbeast-feedconstruct')
            and f.kind in ('goal','corner','card','foul')
          order by f.match_id,f.minute,f.seconds nulls last,f.provider_event_id`,[matchIds])).rows;
        for(const row of facts){
          const id=String(row.match_id);
          if(!eventsByMatch.has(id))eventsByMatch.set(id,[]);
          eventsByMatch.get(id).push({
            id:String(row.provider_event_id),provider:String(row.provider),kind:String(row.kind),
            team:String(row.team),minute:Number(row.minute),
            seconds:row.seconds==null?null:Number(row.seconds),
            playerName:row.player_name??null,cardColor:row.card_color??null,
            ownGoal:row.own_goal??null,phase:row.phase??null,
            canonicalEventId:row.canonical_event_id??null,verified:row.confirmed_at!=null
          });
        }
        // The newest WB+FC live frame is a display-only chronology until
        // the final Zizobet reconciliation has confirmed its financial facts.
        // Once final facts are present, those confirmed rows take precedence.
        try{
          const liveFrames=(await query(`select distinct on(match_id) match_id,payload,observed_at
            from app_live_event_frame
            where match_id=any($1::bigint[])
              and payload->>'source'='winbeast-feedconstruct'
            order by match_id,observed_at desc,id desc`,[matchIds])).rows;
          for(const frameRow of liveFrames){
            const id=String(frameRow.match_id);
            let payload=frameRow.payload??{};
            if(typeof payload==='string'){try{payload=JSON.parse(payload);}catch{payload={};}}
            const current=eventsByMatch.get(id)??[];
            if(!eventsByMatch.has(id))eventsByMatch.set(id,current);
            for(const event of Array.isArray(payload.events)?payload.events:[]){
              const eventId=String(event.id??'').trim(),type=String(event.type??'').toLowerCase();
              const kind=type==='yellow_red'?'card':type;
              const minute=Number(event.minute),added=Number(event.injury??0);
              if(!eventId||!['goal','corner','card','foul'].includes(kind)||
                 !['home','away'].includes(event.team)||
                 !Number.isSafeInteger(minute)||minute<0||minute>130||
                 !Number.isSafeInteger(added)||added<0||added>30)continue;
              if(current.some(item=>item.provider==='winbeast-feedconstruct'&&item.id===eventId))continue;
              current.push({
                id:eventId,provider:'winbeast-feedconstruct',kind,team:String(event.team),
                minute,addedMinute:added,
                minuteLabel:added>0?`${minute}+${added}`:String(minute),
                seconds:event.seconds==null?null:(minute+added)*60+Number(event.seconds),
                playerName:event.player??null,cardColor:event.cardColor??null,
                phase:event.phase??null,verified:false,displayOnly:true,
                manualReviewReason:event.yellowRedCard===true?'YELLOW_RED_CARD_MANUAL_REVIEW':null,
                observedAt:frameRow.observed_at??payload.observedAt??null
              });
            }
          }
        }catch(error){
          // Older databases can predate the optional live-frame archive.
          console.warn('[admin tickets] live WB+FC timeline unavailable:',error?.message??error);
        }
        const archived=(await query(`select z.match_id,z.provider_event_id,z.kind,z.team,z.minute,z.detail
          from app_zizobet_match_incident z
          where z.match_id=any($1::bigint[]) and z.active=true
            and not exists(select 1 from app_match_event_fact f
              where f.match_id=z.match_id and f.provider='zizobet'
                and f.provider_event_id=z.provider_event_id and f.kind=z.kind and f.active=true)
          order by z.match_id,z.minute,nullif(z.detail->>'seconds','')::numeric nulls last,z.provider_event_id`,[matchIds])).rows;
        for(const row of archived){
          const id=String(row.match_id);let detail=row.detail??{};
          if(typeof detail==='string'){try{detail=JSON.parse(detail);}catch{detail={};}}
          if(!eventsByMatch.has(id))eventsByMatch.set(id,[]);
          eventsByMatch.get(id).push({
            id:String(row.provider_event_id),provider:'zizobet',kind:String(row.kind),team:String(row.team),
            minute:Number(row.minute),seconds:detail.seconds==null?null:Number(detail.seconds),
            minuteLabel:detail.minuteLabel??null,playerName:detail.playerName??detail.player??null,
            cardColor:detail.cardColor??null,ownGoal:detail.ownGoal??null,phase:detail.phase??null,
            canonicalEventId:detail.canonicalEventId??detail.canonical_event_id??null,verified:false
          });
        }
        const supplemental=(await query(`select match_id,provider,provider_event_id,kind,team,minute,added_minute,
            seconds,player_name,card_color,phase,own_goal,penalty,raw
          from app_supplemental_match_incident
          where match_id=any($1::bigint[])
            and provider in ('livescore','cloudbet','worldcup26','bsd','apifootball','sportapi','goalapi')
            and active=true and kind in ('goal','corner','card')
            and team in ('home','away') and minute is not null
          order by match_id,minute,added_minute nulls first,seconds nulls first,provider,source_order`,[matchIds])).rows;
        for(const row of supplemental){
          const id=String(row.match_id),eventId=String(row.provider_event_id);
          if(!eventsByMatch.has(id))eventsByMatch.set(id,[]);
          const events=eventsByMatch.get(id);
          const provider=String(row.provider??'supplemental');
          if(events.some(event=>event.provider===provider&&event.id===eventId))continue;
          let raw=row.raw??{};if(typeof raw==='string'){try{raw=JSON.parse(raw);}catch{raw={};}}
          const added=Number(row.added_minute)||0;
          const ownGoal=typeof row.own_goal==='boolean'?row.own_goal:
            typeof raw?.ownGoal==='boolean'?raw.ownGoal:
            typeof raw?.isOwnGoal==='boolean'?raw.isOwnGoal:null;
          const penalty=typeof row.penalty==='boolean'?row.penalty:
            typeof raw?.penalty==='boolean'?raw.penalty:
            typeof raw?.isPenalty==='boolean'?raw.isPenalty:null;
          events.push({id:eventId,provider,kind:String(row.kind),team:String(row.team),
            minute:Number(row.minute),addedMinute:added,
            minuteLabel:added>0?`${Number(row.minute)}+${added}`:String(row.minute),
            seconds:row.seconds==null?null:Number(row.seconds),playerName:row.player_name??null,
            cardColor:row.card_color??null,ownGoal,penalty,phase:row.phase??null,
            verified:false,displayOnly:true});
        }
        const dashboardByMatch=new Map();
        const dashboardRows=(await query(`select o.match_id,o.id,o.observation_type,o.kind,o.team,o.card_color,o.observed_at,
            o.observed_clock_minute,o.observed_clock_second,o.before_count,o.after_count,o.counter_ordinal,
            o.phase,o.display_minute,o.minute_source,o.event_minute,o.event_seconds,o.retracted_at,o.retraction_reason,
            o.provider_event_id,o.player_name,o.status,o.confirmation_source,
            o.payload->>'reason' as observation_reason,
            o.primary_source,o.canonical_event_id,o.final_confirmation,o.final_confirmed_at,
            f.supplemental_player_name,f.supplemental_actor_provider,f.supplemental_verified,
            f.supplemental_own_goal,f.supplemental_penalty,f.supplemental_method_provider,
            f.supplemental_method_verified,f.supplemental_method_conflict
          from app_zizobet_dashboard_observation o
          left join app_match_event_fact f on f.match_id=o.match_id
            and f.provider='zizobet-dashboard' and f.dashboard_observation_id=o.id
            and f.kind=o.kind and f.active=true
          where o.match_id=any($1::bigint[])
          order by o.match_id,o.observed_at,o.id`,[matchIds])).rows;
        for(const row of dashboardRows){
          const id=String(row.match_id);
          if(!dashboardByMatch.has(id))dashboardByMatch.set(id,[]);
          dashboardByMatch.get(id).push({
            id:Number(row.id),observationType:String(row.observation_type??'event'),
            kind:String(row.kind),team:String(row.team),
            cardColor:row.card_color??null,observedAt:row.observed_at,
            observedClockMinute:row.observed_clock_minute==null?null:Number(row.observed_clock_minute),
            observedClockSecond:row.observed_clock_second==null?null:Number(row.observed_clock_second),
            beforeCount:Number(row.before_count),afterCount:Number(row.after_count),
            phase:row.phase??null,displayMinute:row.display_minute==null?null:Number(row.display_minute),
            minuteSource:row.minute_source??'zizobet_dashboard',
            retractedAt:row.retracted_at??null,retractionReason:row.retraction_reason??null,
            counterOrdinal:Number(row.counter_ordinal),
            eventMinute:row.event_minute==null?null:Number(row.event_minute),
            eventSeconds:row.event_seconds==null?null:Number(row.event_seconds),
            providerEventId:row.provider_event_id??null,playerName:row.player_name??null,
            reason:row.observation_reason??null,
            supplementalPlayerName:row.supplemental_player_name??null,
            supplementalActorProvider:row.supplemental_actor_provider??null,
            supplementalVerified:row.supplemental_verified===true,
            supplementalOwnGoal:typeof row.supplemental_own_goal==='boolean'?row.supplemental_own_goal:null,
            supplementalPenalty:typeof row.supplemental_penalty==='boolean'?row.supplemental_penalty:null,
            supplementalMethodProvider:row.supplemental_method_provider??null,
            supplementalMethodVerified:row.supplemental_method_verified===true,
            supplementalMethodConflict:row.supplemental_method_conflict===true,
            status:String(row.status),confirmationSource:row.confirmation_source??null,
            primarySource:row.primary_source??null,canonicalEventId:row.canonical_event_id??null,
            finalConfirmation:row.final_confirmation??null,finalConfirmedAt:row.final_confirmed_at??null
          });
        }
        // Keep provider aggregate statistics source-separated. These are
        // audit references only and are never merged into Zizobet counters.
        const statisticSnapshots=(await query(`select distinct on (match_id,provider)
            match_id,provider,provider_fixture_id,payload,observed_at
          from app_supplemental_match_snapshot
          where match_id=any($1::bigint[])
            and provider in ('livescore','cloudbet','worldcup26')
          order by match_id,provider,observed_at desc`,[matchIds])).rows;
        for(const row of statisticSnapshots){
          const id=String(row.match_id);
          let payload=row.payload??{};
          if(typeof payload==='string'){try{payload=JSON.parse(payload);}catch{payload={};}}
          const statistics=payload?.statistics??payload?.stats??{};
          if(!statistics||typeof statistics!=='object'||Array.isArray(statistics))continue;
          if(!supplementalStatisticsByMatch.has(id))supplementalStatisticsByMatch.set(id,[]);
          supplementalStatisticsByMatch.get(id).push({
            provider:String(row.provider),fixtureId:String(row.provider_fixture_id??''),
            observedAt:row.observed_at??null,statistics,
            score:payload?.score??null,phase:payload?.phase??null,
            eventCount:Array.isArray(payload?.events)?payload.events.length:0
          });
        }
        // Every ticket is a separate API object, but evidence belongs to the
        // fixture. Attach the same match-keyed evidence map to every ticket so
        // the ticket that was recorded from Dashboard and the ticket that was
        // recorded from Timeline read one shared source of truth.
        attachTicketMatchEvidence(tickets,{
          coverageByMatch:byMatch,
          timelineByMatch:eventsByMatch,
          dashboardByMatch,
          resultByMatch,
          penaltyByMatch,
          halfTimeByMatch,
          supplementalStatisticsByMatch
        });
      }catch(error){
        console.warn('[admin tickets] event coverage lookup failed:',error?.message??error);
        for(const ticket of tickets)for(const line of ticket.lines??[])line.eventCoverage=[];
      }
    }
    res.json(tickets);
  });

adminRouter.get('/admin/tickets', ...admin, listTickets(false));
adminRouter.get('/manager/tickets', ...manager, listTickets(true));

/**
 * Revert a ticket: refund the stake, void the lines and close it as REVERTED - the original
 * admin behaviour. Only open tickets can be reverted.
 */
const revertTicket = (scoped) =>
  guard(async (req, res) => {
    const id = req.params.id;
    const result = await bets.revertTicket(id, scoped ? req.user.id : null);
    res.json({ ...result, ticket: await bets.getTicketWithLines(id) });
  });

adminRouter.post('/admin/tickets/:id/revert', ...admin, revertTicket(false));
adminRouter.post('/manager/tickets/:id/revert', ...manager, revertTicket(true));

/* --------------------------------------------------- match control (overrides) */

const matchList = guard(async (req, res) => {
  const rows = await getMatchRows({
    service: req.query.status === 'LIVE' ? 'LIVE' : null,
    q: req.query.q ? String(req.query.q) : null,
    limit: Math.min(Number(req.query.limit) || 200, 2000),
    includeEnded: true,
  });
  const realRows = rows.filter(row => !isSyntheticFootballMatch(row));
  // The administration list needs fixture metadata, not every price in every
  // fixture. Keep the original full response unless the client opts in.
  if (req.query.summary === 'true') {
    const now = Date.now();
    const items = realRows.map((row) => ({
      ...toClientMatch(serializeMatch(row, [], now)),
      // Unknown until the selected detail loads; zero would imply no markets.
      marketCount: null,
    }));
    return res.json({ items, overrides: await overrides.list(), summary: true });
  }
  const withPrices = await withOdds(realRows);
  res.json({ items: toClientMatches(withPrices), overrides: await overrides.list() });
});

adminRouter.get('/admin/matches', ...admin, matchList);
adminRouter.get('/manager/matches', ...manager, matchList);
adminRouter.get('/admin/competition-visibility', ...admin, guard(async (_req,res) => {
  res.set('Cache-Control','no-store').json({items:await overrides.listCompetitionVisibility()});
}));
adminRouter.post('/admin/competition-visibility', ...admin, guard(async (req,res) => {
  res.json(await overrides.setCompetitionHidden(req.body?.countrySlug,req.body?.tournamentId,req.body?.hidden));
}));

const matchDetail = guard(async (req, res) => {
  const matchId = Number(req.params.id);
  if (!Number.isSafeInteger(matchId) || matchId <= 0) {
    return res.status(404).json({ message: 'match not found' });
  }
  let row = await getMatchRow(matchId);
  if (!row) return res.status(404).json({ message: 'match not found' });
  // Like the public detail view, ask the feed for this fixture's full markets.
  boostMatch(row.match_id);
  await req.app.locals.loadMatchDetailFully?.(row.match_id);
  row = await getMatchRow(matchId) ?? row;
  const [serialized] = await withOdds([row],Date.now(),{displayStats:true});
  const id = String(row.match_id);
  const relevantOverrides = (await overrides.list()).filter((entry) =>
    entry.kind === 'match' ? entry.ref === id : entry.ref.startsWith(`${id}|`));
  return res.json({ item: {...toClientMatch(serialized),fullMarketsReady:req.app.locals.matchMarketsReady?.(matchId)??true}, overrides: relevantOverrides });
});

adminRouter.get('/admin/matches/:id', ...admin, matchDetail);
adminRouter.get('/manager/matches/:id', ...manager, matchDetail);

// Winbeast + FeedConstruct are the sole automated event-timeline evidence pair.
// Registration fetches both provider payloads and validates their common match
// URN, provider team IDs, home/away direction and the current Kokosa fixture.
adminRouter.get('/admin/matches/:id/sporting-provider-mapping', ...admin, guard(async(req,res)=>{
 const mapping=await loadWinbeastFeedConstructMapping(req.params.id);
 res.json({mapping:mapping??null,configured:!!mapping});
}));
adminRouter.post('/admin/matches/:id/sporting-provider-mapping', ...admin, guard(async(req,res)=>{
 try{
  const mapping=await registerWinbeastFeedConstructMapping(req.params.id,{
   winbeastMatchId:req.body?.winbeastMatchId,
   feedConstructMatchId:req.body?.feedConstructMatchId
  },{
   actorId:req.user?.id,
   winbeastHeaders:process.env.WINBEAST_API_KEY
    ?{Authorization:'Bearer '+String(process.env.WINBEAST_API_KEY)}:{},
   feedConstructHeaders:process.env.FEEDCONSTRUCT_API_KEY
    ?{'X-API-Key':String(process.env.FEEDCONSTRUCT_API_KEY)}:{}
  });
  res.json({saved:true,mapping});
 }catch(error){
  res.status(error.status??502).json({
   error:String(error.message??'SPORTING_MAPPING_FAILED'),
   message:'Mapping-u nuk u ruajt. Kontrolli i identitetit të ndeshjes ose i burimeve dështoi.'
  });
 }
}));
adminRouter.delete('/admin/matches/:id/sporting-provider-mapping', ...admin, guard(async(req,res)=>{
 const deleted=await deleteWinbeastFeedConstructMapping(req.params.id);
 res.json({deleted});
}));

adminRouter.post('/admin/markets/bulk-suspend', ...admin, guard(async (req, res) => {
  const country = String(req.body?.country ?? '').trim();
  const competitionId = String(req.body?.competitionId ?? '').trim();
  const category = String(req.body?.category ?? '').trim();
  const suspended = req.body?.suspended;
  if (!country || !competitionId || !category || typeof suspended !== 'boolean') {
    throw badRequest('Zgjidh shtetin, kampionatin, kategorinë dhe veprimin.');
  }
  if (category !== 'all' && !MARKET_CATEGORY_IDS.includes(category)) {
    throw badRequest('Kategori tregu e pavlefshme.');
  }

  const countryKey = normalizedCompetitionPart(country);
  const rows = (await getMatchRows({ limit: 2000 })).filter(row =>
    normalizedCompetitionPart(row.category_name) === countryKey &&
    String(row.tournament_id ?? row.tournament_name ?? '') === competitionId,
  );
  if (!rows.length) return res.json({ success: true, count: 0, suspended });

  const refs = [];
  for (const match of await withOdds(rows)) {
    for (const market of match.markets ?? []) {
      if (category !== 'all' && !marketCategories(market.name).includes(category)) continue;
      refs.push(`${match.id}|${market.key}|${market.line ?? ''}`);
    }
  }
  const count = await overrides.suspendMarkets(refs, suspended);
  res.json({ success: true, count, suspended });
}));

/** the toggle the UI sends is `isSuspended`; a market/outcome sends `status` */
const wantsSuspend = (body = {}) =>
  body.isSuspended !== undefined ? body.isSuspended === true : String(body.status ?? '').toUpperCase() === 'SUSPENDED';

adminRouter.patch(
  '/admin/matches/:id/suspend',
  ...admin,
  guard(async (req, res) => {
    const suspended = wantsSuspend(req.body);
    const list = await overrides.upsert('match', String(req.params.id), { suspended });
    res.json({ success: true, suspended, overrides: list });
  }),
);

/** marketId from the UI is `matchId|marketKey|line` */
adminRouter.patch(
  '/admin/markets/:id/suspend',
  ...admin,
  guard(async (req, res) => {
    const suspended = wantsSuspend(req.body);
    res.json({ success: true, suspended, overrides: await overrides.upsert('market', req.params.id, { suspended }) });
  }),
);

/**
 * Pin a price. The feed keeps sending its own price, so the override wins in the board view
 * and in bet validation until it is cleared - that is what makes the admin edit meaningful.
 */
adminRouter.patch(
  '/admin/outcomes/:id/odds',
  ...admin,
  guard(async (req, res) => {
    const price = Number(req.body?.odds ?? req.body?.price);
    if (!Number.isFinite(price) || price <= 1) throw badRequest('odds must be a number greater than 1');
    res.json({ success: true, overrides: await overrides.upsert('outcome', req.params.id, { price: Number(price.toFixed(3)) }) });
  }),
);

/** also accepted, matching the original route names */
adminRouter.patch(
  '/admin/markets/:id/odds-adjust',
  ...admin,
  guard(async (req, res) => {
    const price = Number(req.body?.odds ?? req.body?.price);
    if (!Number.isFinite(price) || price <= 1) throw badRequest('odds must be a number greater than 1');
    res.json({ success: true, overrides: await overrides.upsert('outcome', req.params.id, { price: Number(price.toFixed(3)) }) });
  }),
);
adminRouter.patch(
  '/admin/outcomes/:id/suspend',
  ...admin,
  guard(async (req, res) => {
    const suspended = wantsSuspend(req.body);
    res.json({ success: true, suspended, overrides: await overrides.upsert('outcome', req.params.id, { suspended }) });
  }),
);

/** clear one override (or every override when no ref is given) */
adminRouter.delete(
  '/admin/overrides',
  ...admin,
  guard(async (req, res) => {
    const { kind, ref } = req.query;
    if (kind && ref) return res.json({ success: true, overrides: await overrides.clear(String(kind), String(ref)) });
    if (kind) {
      await query('delete from app_feed_override where kind = $1', [String(kind)]);
      await overrides.refresh(true);
      return res.json({ success: true, overrides: await overrides.list() });
    }
    await query('delete from app_feed_override');
    await overrides.refresh(true);
    return res.json({ success: true, overrides: await overrides.list() });
  }),
);

/** what the admin screen shows on its feed-status card */
adminRouter.get(
  '/admin/feed-status',
  ...staff,
  guard(async (_req, res) => {
    const { matchStats } = await import('../matches.mjs');
    res.json({
      matches: matchStats(),
      overrides: (await overrides.list()).length,
      lastPass: null,
    });
  }),
);

/* --------------------------------------------------------------- settlement */

/** Read-only queue of actual pending fixture IDs and missing final evidence. */
adminRouter.get(
  '/admin/settlement/pending',
  ...admin,
  guard(async (req, res) => {
    res.json({ pending: await pendingSettlementReview(req.query.limit) });
  }),
);

/** Decide one unresolved selection without changing unrelated lines.
 * This is an API-only addition; the existing admin UI is left untouched.
 */
adminRouter.patch('/admin/settlement/lines/:id', ...admin, guard(async (req,res) => {
  const id=String(req.params.id??'');
  if(!uuidPattern.test(id))throw badRequest('ID e përzgjedhjes nuk është i vlefshëm.');
  const status=String(req.body?.status??'').toUpperCase();
  if(!['WON','LOST','PENDING'].includes(status))
    throw badRequest('Statusi duhet të jetë WON, LOST ose PENDING.');
  const result=await manualSettleLine(id,status,{actorId:req.user.id,reason:req.body?.reason});
  res.json({ok:true,...result});
}));

/** stored results plus a settlement pass (safe: idempotent) */
const runSettlementHandler = guard(async (_req, res) => {
  const lastPass = await settleAll();
  res.json({ results: await recentResults(50), lastPass });
});
adminRouter.get('/admin/settlement', ...admin, runSettlementHandler);
adminRouter.post('/admin/settlement', ...admin, runSettlementHandler);

/** settle, or correct, a match by hand: stores the score, then recalculates every ticket */
adminRouter.post(
  '/admin/matches/:id/settle',
  ...admin,
  guard(async (req, res) => {
    const matchId = Number(req.params.id);
    const body = req.body ?? {};
    const homeScore = Number(body.homeScore ?? body.home_score ?? NaN);
    const awayScore = Number(body.awayScore ?? body.away_score ?? NaN);

    if (Number.isFinite(homeScore) && Number.isFinite(awayScore)) {
      await storeResult(matchId, homeScore, awayScore, { homeTeam: body.homeTeam, awayTeam: body.awayTeam });
    }

    res.json({ ...(await settleMatch(matchId)), ok: true });
  }),
);

/** Save a separately verified shootout score and grade only its native market family. */
adminRouter.post(
 '/admin/matches/:id/penalty-shootout',
 ...admin,
 guard(async(req,res)=>{
  const matchId=Number(req.params.id),body=req.body??{};
  const homeScore=Number(body.homeScore??body.home_score??NaN);
  const awayScore=Number(body.awayScore??body.away_score??NaN);
  const homeTeam=String(body.homeTeam??'').trim(),awayTeam=String(body.awayTeam??'').trim();
  const reason=String(body.reason??'Rezultati i penalltive u konfirmua nga administratori.');
  const saved=await storePenaltyShootoutResult(matchId,homeScore,awayScore,{
   homeTeam,awayTeam,actorId:req.user.id,reason
  });
  const pending=(await query(
   "select l.* from app_ticket_line l join app_ticket t on t.id=l.ticket_id "+
   "where l.match_id=$1 and l.status='PENDING' and t.status='PENDING' "+
   "and not exists(select 1 from app_settlement_override o where o.line_id=l.id) "+
   "order by l.id",
   [matchId]
  )).rows.filter(isPenaltyShootoutWinningMarginMarket);
  const settled=[],unresolved=[];
  for(const line of pending){
   const status=gradePenaltyShootoutWinningMargin(line,saved);
   if(!['WON','LOST'].includes(status)){unresolved.push(String(line.id));continue;}
   const auditReason=`Rezultati i penalltive ${homeTeam} ${homeScore}-${awayScore} ${awayTeam}; ${line.market_name}.`;
   const out=await manualSettleLine(line.id,status,{actorId:req.user.id,reason:auditReason});
   settled.push({lineId:out.lineId,ticketId:out.ticketId,status:out.status});
  }
  res.json({ok:true,result:{homeTeam:saved.home_team,awayTeam:saved.away_team,
   homeScore:saved.home_score,awayScore:saved.away_score,source:saved.source,
   recordedAt:saved.recorded_at},settled,unresolved});
 })
);

adminRouter.patch('/admin/matches/:id/visibility',...admin,guard(async(req,res)=>res.json(await overrides.setMatchHidden(req.params.id,req.body?.hidden))));
