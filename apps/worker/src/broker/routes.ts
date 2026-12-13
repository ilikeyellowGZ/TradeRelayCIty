import { Hono } from 'hono'
import { createAuth } from '../auth'
import { digestSecret, normalizeSnapshot, randomDeviceToken, randomPairingCode } from './model'
import { answerBrokerQuestion, requiresUnavailableBrokerData } from './assistant'
import { brokerAiConfig, intentQuestion, requestBrokerIntent, type BrokerAiEnv } from './ai-intent'
import { requestRealProvider } from '../ai/real-providers'
import { normalizeDemoDecisionRequest } from './demo-decision'
import { normalizeDemoStrategy } from './strategy'
import { draftDemoStrategy } from './strategy-draft'
import { strategyCatalog } from '../../../../src/features/broker/strategyCatalog'
import { DEFAULT_LIVE_CONTROLS, evaluateLiveReadiness, parseLiveLimits, parseMaxRiskAmount, type LiveControls, type LiveValidation } from './live-readiness'

type Bindings = { DB: D1Database; APP_BASE_URL?: string; BETTER_AUTH_SECRET?: string } & BrokerAiEnv
type Variables = { ownerId: string; deviceId: string; deviceOwnerId: string }
type BrokerEnv = { Bindings: Bindings; Variables: Variables }

export const ownerBrokerRoutes = new Hono<BrokerEnv>()
export const connectorBrokerRoutes = new Hono<BrokerEnv>()
const researchStrategyIds = new Set(strategyCatalog.map((strategy) => strategy.backtestId))

async function pairedDemoAccount(db: D1Database, ownerId: string, accountId: string): Promise<boolean> {
  const account = await db.prepare("SELECT a.id FROM broker_accounts a INNER JOIN connector_devices d ON d.id=a.device_id AND d.revoked_at IS NULL WHERE a.id=? AND a.owner_id=? AND a.environment='DEMO'").bind(accountId, ownerId).first()
  return account !== null
}

type LiveAccountRow = { id: string; name: string | null; broker: string; server: string; login: string; environment: string; currency: string; equity: number | null; observedAt: string | null }
type LiveControlsRow = { enabled: number; paused: number; maxRiskBps: number; maxDailyLossBps: number; maxDrawdownBps: number; maxRiskAmountCents: number | null }

async function pairedLiveAccount(db: D1Database, ownerId: string, accountId: string, deviceId?: string): Promise<LiveAccountRow | null> {
  const sql = "SELECT a.id,a.name,a.broker,a.server,a.login,a.environment,a.currency,s.equity,s.observed_at AS observedAt FROM broker_accounts a INNER JOIN connector_devices d ON d.id=a.device_id AND d.revoked_at IS NULL LEFT JOIN broker_snapshots s ON s.account_id=a.id WHERE a.id=? AND a.owner_id=? AND a.environment='LIVE'" + (deviceId ? ' AND a.device_id=?' : '')
  const query = db.prepare(sql)
  return deviceId ? query.bind(accountId, ownerId, deviceId).first<LiveAccountRow>() : query.bind(accountId, ownerId).first<LiveAccountRow>()
}

async function liveAccountState(db: D1Database, ownerId: string, account: LiveAccountRow) {
  const stored = await db.prepare('SELECT enabled,paused,max_risk_bps AS maxRiskBps,max_daily_loss_bps AS maxDailyLossBps,max_drawdown_bps AS maxDrawdownBps,max_risk_amount_cents AS maxRiskAmountCents FROM broker_live_controls WHERE account_id=? AND owner_id=?').bind(account.id, ownerId).first<LiveControlsRow>()
  const controls: LiveControls = stored ? {
    enabled: stored.enabled === 1,
    paused: stored.paused === 1,
    maxRiskBps: stored.maxRiskBps,
    maxDailyLossBps: stored.maxDailyLossBps,
    maxDrawdownBps: stored.maxDrawdownBps,
    maxRiskAmountCents: stored.maxRiskAmountCents,
  } : { ...DEFAULT_LIVE_CONTROLS }
  const validation = await db.prepare("SELECT v.demo_order_reference AS demoOrderReference,v.stop_verified_at AS stopVerifiedAt,v.history_reconciled_at AS historyReconciledAt,v.live_tools_verified_at AS liveToolsVerifiedAt,v.operator_reviewed_at AS operatorReviewedAt FROM broker_live_validation v INNER JOIN broker_accounts demo ON demo.id=v.demo_account_id AND demo.owner_id=v.owner_id AND demo.environment='DEMO' WHERE v.account_id=? AND v.owner_id=?").bind(account.id, ownerId).first<LiveValidation>()
  const readiness = evaluateLiveReadiness({ environment: account.environment, deviceActive: true, observedAt: account.observedAt }, controls, validation, Date.now())
  return { account, controls, readiness }
}

async function ensureLiveControls(db: D1Database, ownerId: string, accountId: string): Promise<void> {
  await db.prepare('INSERT OR IGNORE INTO broker_live_controls(account_id,owner_id,enabled,paused,max_risk_bps,max_daily_loss_bps,max_drawdown_bps,updated_at) VALUES(?,?,0,1,50,200,1000,?)').bind(accountId, ownerId, Date.now()).run()
}

ownerBrokerRoutes.use('*', async (c, next) => {
  if (!c.env.APP_BASE_URL || !c.env.BETTER_AUTH_SECRET) return c.json({ error: 'Authentication is unavailable.' }, 503)
  if (!c.req.header('cookie')) return c.json({ error: 'Sign in required.' }, 401)
  let userId: string | undefined
  try {
    const session = await createAuth({ DB: c.env.DB, APP_BASE_URL: c.env.APP_BASE_URL, BETTER_AUTH_SECRET: c.env.BETTER_AUTH_SECRET }).api.getSession({ headers: c.req.raw.headers })
    userId = session?.user?.id
  } catch {
    return c.json({ error: 'Session check unavailable.' }, 503)
  }
  if (!userId) return c.json({ error: 'Sign in required.' }, 401)
  if (c.req.method !== 'GET' && c.req.header('origin') !== new URL(c.req.url).origin) return c.json({ error: 'Invalid origin.' }, 403)
  c.set('ownerId', userId)
  await next()
})

ownerBrokerRoutes.post('/pairing-codes', async (c) => {
  const now = Date.now()
  const code = randomPairingCode()
  const expiresAt = now + 10 * 60_000
  const digest = await digestSecret(code)
  await c.env.DB.prepare('UPDATE connector_pairing_codes SET consumed_at=? WHERE owner_id=? AND consumed_at IS NULL').bind(now, c.get('ownerId')).run()
  await c.env.DB.prepare('INSERT INTO connector_pairing_codes(id,owner_id,code_digest,expires_at,created_at) VALUES(?,?,?,?,?)').bind(crypto.randomUUID(), c.get('ownerId'), digest, expiresAt, now).run()
  c.header('cache-control', 'no-store')
  return c.json({ code, expiresAt: new Date(expiresAt).toISOString() }, 201)
})

ownerBrokerRoutes.get('/devices', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT d.id,d.name,d.created_at AS createdAt,d.last_seen_at AS lastSeenAt,d.revoked_at AS revokedAt,d.last_state AS lastState,d.last_status_at AS statusAt,a.name AS accountName,a.broker,a.server,a.login,a.environment FROM connector_devices d LEFT JOIN broker_accounts a ON a.device_id=d.id WHERE d.owner_id=? ORDER BY d.created_at DESC LIMIT 50').bind(c.get('ownerId')).all()
  c.header('cache-control', 'no-store')
  return c.json({ devices: results })
})

ownerBrokerRoutes.delete('/devices/:id', async (c) => {
  const device = await c.env.DB.prepare('UPDATE connector_devices SET revoked_at=? WHERE id=? AND owner_id=? AND revoked_at IS NULL RETURNING id').bind(Date.now(), c.req.param('id'), c.get('ownerId')).first()
  if (!device) return c.json({ error: 'Active device not found.' }, 404)
  return c.json({ revoked: true, deviceId: device.id })
})

ownerBrokerRoutes.delete('/devices/:id/purge', async (c) => {
  const ownerId = c.get('ownerId')
  const deviceId = c.req.param('id')
  const device = await c.env.DB.prepare('SELECT revoked_at AS revokedAt FROM connector_devices WHERE id=? AND owner_id=?').bind(deviceId, ownerId).first<{ revokedAt: number | null }>()
  if (!device) return c.json({ error: 'Device not found.' }, 404)
  if (device.revokedAt === null) return c.json({ error: 'Revoke this device before deleting it.' }, 409)
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM broker_live_validation WHERE owner_id=? AND demo_account_id IN (SELECT id FROM broker_accounts WHERE device_id=? AND owner_id=?)').bind(ownerId, deviceId, ownerId),
    c.env.DB.prepare("INSERT INTO activity_events(owner_id,kind,title,detail,occurred_at) SELECT owner_id,'connector','Revoked connector deleted',name,? FROM connector_devices WHERE id=? AND owner_id=? AND revoked_at IS NOT NULL").bind(Date.now(), deviceId, ownerId),
    c.env.DB.prepare('DELETE FROM connector_devices WHERE id=? AND owner_id=? AND revoked_at IS NOT NULL').bind(deviceId, ownerId),
  ])
  return c.json({ deleted: true, deviceId })
})

ownerBrokerRoutes.get('/devices/:id/events', async (c) => {
  const device = await c.env.DB.prepare('SELECT id FROM connector_devices WHERE id=? AND owner_id=?').bind(c.req.param('id'), c.get('ownerId')).first()
  if (!device) return c.json({ error: 'Device not found.' }, 404)
  const { results } = await c.env.DB.prepare('SELECT state,recorded_at AS recordedAt FROM connector_status_events WHERE device_id=? AND owner_id=? ORDER BY id DESC LIMIT 25').bind(c.req.param('id'), c.get('ownerId')).all()
  c.header('cache-control', 'no-store')
  return c.json({ events: results })
})

ownerBrokerRoutes.get('/notifications', async (c) => {
  const rawLimit = c.req.query('limit') ?? '50'
  const rawBefore = c.req.query('before')
  if (!/^\d{1,3}$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > 100
    || (rawBefore !== undefined && (!/^\d{1,15}$/.test(rawBefore) || !Number.isSafeInteger(Number(rawBefore)) || Number(rawBefore) < 1))) {
    return c.json({ error: 'Invalid notification page.' }, 400)
  }
  const ownerId = c.get('ownerId')
  const limit = Number(rawLimit)
  const before = rawBefore === undefined ? null : Number(rawBefore)
  const { results } = await c.env.DB.prepare('SELECT id,kind,title,detail,occurred_at AS occurredAt FROM activity_events WHERE owner_id=? AND (? IS NULL OR id<?) ORDER BY id DESC LIMIT ?')
    .bind(ownerId, before, before, limit + 1).all<{ id: number; kind: string; title: string; detail: string; occurredAt: number }>()
  const more = results.length > limit
  const events = results.slice(0, limit)
  const summary = await c.env.DB.prepare("SELECT COALESCE(MAX(e.id),0) AS latestId,COUNT(CASE WHEN e.id>COALESCE(r.last_seen_id,0) AND e.kind<>'snapshot' THEN 1 END) AS unreadCount FROM activity_events e LEFT JOIN activity_read_state r ON r.owner_id=e.owner_id WHERE e.owner_id=?")
    .bind(ownerId).first<{ latestId: number; unreadCount: number }>()
  c.header('cache-control', 'no-store')
  return c.json({ events, nextCursor: more ? events.at(-1)?.id ?? null : null, latestId: summary?.latestId ?? 0, unreadCount: summary?.unreadCount ?? 0 })
})

ownerBrokerRoutes.post('/notifications/read', async (c) => {
  const raw = await c.req.text()
  if (raw.length > 64) return c.json({ error: 'Invalid read marker.' }, 400)
  let body: unknown
  try { body = JSON.parse(raw) } catch { return c.json({ error: 'Invalid read marker.' }, 400) }
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).join(',') !== 'throughId'
    || !Number.isSafeInteger((body as { throughId: unknown }).throughId) || Number((body as { throughId: unknown }).throughId) < 0) {
    return c.json({ error: 'Invalid read marker.' }, 400)
  }
  const ownerId = c.get('ownerId')
  const throughId = (body as { throughId: number }).throughId
  const latest = await c.env.DB.prepare('SELECT COALESCE(MAX(id),0) AS latestId FROM activity_events WHERE owner_id=?').bind(ownerId).first<{ latestId: number }>()
  if (throughId > (latest?.latestId ?? 0)) return c.json({ error: 'Read marker is ahead of recorded events.' }, 400)
  await c.env.DB.prepare('INSERT INTO activity_read_state(owner_id,last_seen_id) VALUES(?,?) ON CONFLICT(owner_id) DO UPDATE SET last_seen_id=MAX(last_seen_id,excluded.last_seen_id)')
    .bind(ownerId, throughId).run()
  const count = await c.env.DB.prepare("SELECT COUNT(*) AS unreadCount FROM activity_events WHERE owner_id=? AND id>(SELECT last_seen_id FROM activity_read_state WHERE owner_id=?) AND kind<>'snapshot'")
    .bind(ownerId, ownerId).first<{ unreadCount: number }>()
  c.header('cache-control', 'no-store')
  return c.json({ lastSeenId: throughId, unreadCount: count?.unreadCount ?? 0 })
})

ownerBrokerRoutes.get('/accounts', async (c) => {
  const { results } = await c.env.DB.prepare("SELECT a.id,a.device_id AS deviceId,a.name,a.broker,a.server,a.login,a.environment,a.currency,CASE WHEN a.environment='DEMO' THEN a.demo_daily_entry_limit END AS demoDailyEntryLimit,a.demo_budget_cents AS demoBudgetCents,s.balance,s.equity,s.margin_used AS marginUsed,s.margin_free AS marginFree,s.floating_profit AS floatingProfit,s.positions_json AS positionsJson,s.observed_at AS observedAt,s.received_at AS receivedAt FROM broker_accounts a INNER JOIN connector_devices d ON d.id=a.device_id LEFT JOIN broker_snapshots s ON s.account_id=a.id WHERE a.owner_id=? AND d.revoked_at IS NULL ORDER BY a.updated_at DESC LIMIT 20").bind(c.get('ownerId')).all<{
    id: string; deviceId: string; name: string | null; broker: string; server: string; login: string; environment: string; currency: string; demoDailyEntryLimit: number | null; demoBudgetCents: number | null; balance: number | null; equity: number | null; marginUsed: number | null; marginFree: number | null; floatingProfit: number | null; positionsJson: string | null; observedAt: string | null; receivedAt: number | null
  }>()
  const now = Date.now()
  const accounts = results.map(({ positionsJson, ...row }) => ({
    ...row,
    positions: positionsJson ? JSON.parse(positionsJson) as unknown[] : [],
    stale: !row.observedAt || !(Date.parse(row.observedAt) <= now && Date.parse(row.observedAt) >= now - 60_000),
  }))
  c.header('cache-control', 'no-store')
  return c.json({ accounts })
})

ownerBrokerRoutes.put('/accounts/:id/demo-entry-limit', async (c) => {
  const raw = await c.req.text()
  if (raw.length > 128) return c.json({ error: 'DEMO limit request too large.' }, 413)
  let body: { dailyEntryLimit?: unknown; budgetCents?: unknown } | null
  try { body = JSON.parse(raw) } catch { return c.json({ error: 'Invalid JSON.' }, 400) }
  const limit = body?.dailyEntryLimit
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 5) {
    return c.json({ error: 'Enter a whole number from 1 to 5 for the daily DEMO entry limit.' }, 400)
  }
  const budget = body?.budgetCents
  if (budget != null && (typeof budget !== 'number' || !Number.isSafeInteger(budget) || budget < 1 || budget > 1e14)) {
    return c.json({ error: 'Enter a positive DEMO amount with up to two decimal places.' }, 400)
  }
  // A daily-limit-only update must preserve the existing budget. Explicit null restores automatic sizing.
  const now = Date.now()
  const saved = await c.env.DB.prepare(`UPDATE broker_accounts SET demo_daily_entry_limit=?,
    demo_budget_cents=CASE WHEN ? THEN ? ELSE demo_budget_cents END
    WHERE id=? AND owner_id=? AND environment='DEMO'
      AND device_id IN (SELECT id FROM connector_devices WHERE revoked_at IS NULL)
      AND (? IS NULL OR EXISTS (
        SELECT 1 FROM broker_snapshots WHERE account_id=broker_accounts.id
        AND observed_at BETWEEN ? AND ? AND min(balance,equity,margin_free) >= ?
      ))
    RETURNING demo_daily_entry_limit AS dailyEntryLimit, demo_budget_cents AS budgetCents`)
    .bind(limit, Number(budget !== undefined), budget ?? null, c.req.param('id'), c.get('ownerId'),
      budget ?? null, new Date(now - 60_000).toISOString(), new Date(now).toISOString(), (budget ?? 0) / 100)
    .first<{ dailyEntryLimit: number; budgetCents: number | null }>()
  if (!saved) {
    if (budget != null) return c.json({ error: 'Sync a fresh DEMO snapshot and enter an amount within the balance, equity and free margin.' }, 409)
    return c.json({ error: 'Paired DEMO account not found.' }, 404)
  }
  c.header('cache-control', 'no-store')
  return c.json(saved)
})

ownerBrokerRoutes.get('/accounts/:id/live-controls', async (c) => {
  const account = await pairedLiveAccount(c.env.DB, c.get('ownerId'), c.req.param('id'))
  if (!account) return c.json({ error: 'Paired LIVE account not found.' }, 404)
  c.header('cache-control', 'no-store')
  return c.json(await liveAccountState(c.env.DB, c.get('ownerId'), account))
})

ownerBrokerRoutes.put('/accounts/:id/live-controls', async (c) => {
  const raw = await c.req.text()
  if (raw.length > 256) return c.json({ error: 'LIVE limits request too large.' }, 413)
  let limits: ReturnType<typeof parseLiveLimits>
  try { limits = parseLiveLimits(JSON.parse(raw)) } catch { return c.json({ error: 'Invalid LIVE risk limits.' }, 400) }
  const account = await pairedLiveAccount(c.env.DB, c.get('ownerId'), c.req.param('id'))
  if (!account) return c.json({ error: 'Paired LIVE account not found.' }, 404)
  await ensureLiveControls(c.env.DB, c.get('ownerId'), account.id)
  await c.env.DB.prepare('UPDATE broker_live_controls SET max_risk_bps=?,max_daily_loss_bps=?,max_drawdown_bps=?,updated_at=? WHERE account_id=? AND owner_id=?').bind(limits.maxRiskBps, limits.maxDailyLossBps, limits.maxDrawdownBps, Date.now(), account.id, c.get('ownerId')).run()
  c.header('cache-control', 'no-store')
  return c.json(await liveAccountState(c.env.DB, c.get('ownerId'), account))
})

ownerBrokerRoutes.put('/accounts/:id/live-risk-amount', async (c) => {
  const raw = await c.req.text()
  if (raw.length > 128) return c.json({ error: 'LIVE risk amount request too large.' }, 413)
  let cents: number
  try {
    const body: unknown = JSON.parse(raw)
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).join(',') !== 'amount') throw new Error('Invalid amount')
    cents = parseMaxRiskAmount((body as { amount: unknown }).amount)
  } catch { return c.json({ error: 'Enter a positive amount up to 999,999.99 with at most two decimals.' }, 400) }
  const account = await pairedLiveAccount(c.env.DB, c.get('ownerId'), c.req.param('id'))
  if (!account) return c.json({ error: 'Paired LIVE account not found.' }, 404)
  const age = account.observedAt ? Date.now() - Date.parse(account.observedAt) : NaN
  if (!Number.isFinite(account.equity) || (account.equity ?? 0) <= 0 || !Number.isFinite(age) || age < 0 || age > 30_000) return c.json({ error: 'A fresh LIVE account equity snapshot is required.' }, 409)
  const state = await liveAccountState(c.env.DB, c.get('ownerId'), account)
  if (cents > Math.floor((account.equity as number) * state.controls.maxRiskBps / 100)) return c.json({ error: 'Maximum loss amount exceeds the account risk percentage limit.' }, 400)
  await ensureLiveControls(c.env.DB, c.get('ownerId'), account.id)
  await c.env.DB.prepare('UPDATE broker_live_controls SET max_risk_amount_cents=?,updated_at=? WHERE account_id=? AND owner_id=?').bind(cents, Date.now(), account.id, c.get('ownerId')).run()
  c.header('cache-control', 'no-store')
  return c.json(await liveAccountState(c.env.DB, c.get('ownerId'), account))
})

ownerBrokerRoutes.post('/accounts/:id/live-controls/enable', async (c) => {
  const raw = await c.req.text()
  if (raw.length > 512) return c.json({ error: 'LIVE confirmation request too large.' }, 413)
  let body: unknown
  try { body = JSON.parse(raw) } catch { return c.json({ error: 'Invalid JSON.' }, 400) }
  const account = await pairedLiveAccount(c.env.DB, c.get('ownerId'), c.req.param('id'))
  if (!account) return c.json({ error: 'Paired LIVE account not found.' }, 404)
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).sort().join(',') !== 'broker,login,server') return c.json({ error: 'Confirm the exact LIVE broker account.' }, 400)
  const confirmation = body as Record<string, unknown>
  if (confirmation.broker !== account.broker || confirmation.server !== account.server || confirmation.login !== account.login) return c.json({ error: 'LIVE account confirmation did not match.' }, 409)
  const state = await liveAccountState(c.env.DB, c.get('ownerId'), account)
  if (!state.readiness.ready) return c.json({ error: 'LIVE account readiness checks are incomplete.', reasons: state.readiness.reasons }, 409)
  await ensureLiveControls(c.env.DB, c.get('ownerId'), account.id)
  await c.env.DB.prepare('UPDATE broker_live_controls SET enabled=1,paused=0,updated_at=? WHERE account_id=? AND owner_id=?').bind(Date.now(), account.id, c.get('ownerId')).run()
  c.header('cache-control', 'no-store')
  return c.json(await liveAccountState(c.env.DB, c.get('ownerId'), account))
})

ownerBrokerRoutes.post('/accounts/:id/live-controls/pause', async (c) => {
  const account = await pairedLiveAccount(c.env.DB, c.get('ownerId'), c.req.param('id'))
  if (!account) return c.json({ error: 'Paired LIVE account not found.' }, 404)
  await ensureLiveControls(c.env.DB, c.get('ownerId'), account.id)
  await c.env.DB.prepare('UPDATE broker_live_controls SET paused=1,updated_at=? WHERE account_id=? AND owner_id=?').bind(Date.now(), account.id, c.get('ownerId')).run()
  c.header('cache-control', 'no-store')
  return c.json(await liveAccountState(c.env.DB, c.get('ownerId'), account))
})

ownerBrokerRoutes.post('/accounts/:id/live-controls/resume', async (c) => {
  const account = await pairedLiveAccount(c.env.DB, c.get('ownerId'), c.req.param('id'))
  if (!account) return c.json({ error: 'Paired LIVE account not found.' }, 404)
  const state = await liveAccountState(c.env.DB, c.get('ownerId'), account)
  if (!state.controls.enabled || !state.readiness.ready) return c.json({ error: 'LIVE account readiness checks are incomplete.', reasons: state.readiness.reasons }, 409)
  await c.env.DB.prepare('UPDATE broker_live_controls SET paused=0,updated_at=? WHERE account_id=? AND owner_id=?').bind(Date.now(), account.id, c.get('ownerId')).run()
  c.header('cache-control', 'no-store')
  return c.json(await liveAccountState(c.env.DB, c.get('ownerId'), account))
})

ownerBrokerRoutes.post('/accounts/:id/live-controls/disable', async (c) => {
  const account = await pairedLiveAccount(c.env.DB, c.get('ownerId'), c.req.param('id'))
  if (!account) return c.json({ error: 'Paired LIVE account not found.' }, 404)
  await ensureLiveControls(c.env.DB, c.get('ownerId'), account.id)
  await c.env.DB.prepare('UPDATE broker_live_controls SET enabled=0,paused=1,updated_at=? WHERE account_id=? AND owner_id=?').bind(Date.now(), account.id, c.get('ownerId')).run()
  c.header('cache-control', 'no-store')
  return c.json(await liveAccountState(c.env.DB, c.get('ownerId'), account))
})

ownerBrokerRoutes.get('/accounts/:id/research-selection', async (c) => {
  const accountId = c.req.param('id'), ownerId = c.get('ownerId')
  if (!await pairedDemoAccount(c.env.DB, ownerId, accountId)) return c.json({ error: 'Paired DEMO account not found.' }, 404)
  const selection = await c.env.DB.prepare('SELECT strategy_id AS strategyId,selected_at AS selectedAt FROM broker_research_selections WHERE account_id=? AND owner_id=?').bind(accountId, ownerId).first<{ strategyId: string; selectedAt: number }>()
  c.header('cache-control', 'no-store')
  return c.json({ selection: selection ?? null })
})

ownerBrokerRoutes.post('/accounts/:id/research-selection', async (c) => {
  const raw = await c.req.text()
  if (raw.length > 128) return c.json({ error: 'Selection request too large.' }, 413)
  let body: { strategyId?: unknown }
  try { body = JSON.parse(raw) } catch { return c.json({ error: 'Invalid JSON.' }, 400) }
  if (typeof body.strategyId !== 'string' || !researchStrategyIds.has(body.strategyId)) return c.json({ error: 'Choose a strategy from the research library.' }, 400)
  const accountId = c.req.param('id'), ownerId = c.get('ownerId')
  if (!await pairedDemoAccount(c.env.DB, ownerId, accountId)) return c.json({ error: 'Paired DEMO account not found.' }, 404)
  const selectedAt = Date.now()
  await c.env.DB.prepare('INSERT INTO broker_research_selections(account_id,owner_id,strategy_id,selected_at) VALUES(?,?,?,?) ON CONFLICT(account_id) DO UPDATE SET owner_id=excluded.owner_id,strategy_id=excluded.strategy_id,selected_at=excluded.selected_at').bind(accountId, ownerId, body.strategyId, selectedAt).run()
  c.header('cache-control', 'no-store')
  return c.json({ selection: { strategyId: body.strategyId, selectedAt } })
})

ownerBrokerRoutes.delete('/accounts/:id/research-selection', async (c) => {
  const accountId = c.req.param('id'), ownerId = c.get('ownerId')
  if (!await pairedDemoAccount(c.env.DB, ownerId, accountId)) return c.json({ error: 'Paired DEMO account not found.' }, 404)
  await c.env.DB.prepare('DELETE FROM broker_research_selections WHERE account_id=? AND owner_id=?').bind(accountId, ownerId).run()
  c.header('cache-control', 'no-store')
  return c.json({ selection: null })
})

ownerBrokerRoutes.get('/accounts/:id/strategies', async (c) => {
  const account = await c.env.DB.prepare("SELECT a.id FROM broker_accounts a INNER JOIN connector_devices d ON d.id=a.device_id AND d.revoked_at IS NULL WHERE a.id=? AND a.owner_id=? AND a.environment='DEMO'").bind(c.req.param('id'), c.get('ownerId')).first()
  if (!account) return c.json({ error: 'Paired DEMO account not found.' }, 404)
  const { results } = await c.env.DB.prepare('SELECT id,name,config_json AS configJson,active,created_at AS createdAt,updated_at AS updatedAt FROM broker_demo_strategies WHERE account_id=? AND owner_id=? ORDER BY updated_at DESC LIMIT 20').bind(c.req.param('id'), c.get('ownerId')).all<{ id: string; name: string; configJson: string; active: number; createdAt: number; updatedAt: number }>()
  c.header('cache-control', 'no-store')
  return c.json({ strategies: results.map(({ configJson, active, ...row }) => ({ ...row, config: JSON.parse(configJson), active: active === 1 })) })
})

ownerBrokerRoutes.post('/accounts/:id/strategies/draft', async (c) => {
  const raw = await c.req.text()
  if (raw.length > 1_500) return c.json({ error: 'Description too long.' }, 413)
  let body: { description?: unknown }
  try { body = JSON.parse(raw) } catch { return c.json({ error: 'Invalid JSON.' }, 400) }
  if (typeof body.description !== 'string' || body.description.trim().length < 20 || body.description.length > 1_000) return c.json({ error: 'Describe the strategy in 20 to 1000 characters.' }, 400)
  const account = await c.env.DB.prepare("SELECT a.id FROM broker_accounts a INNER JOIN connector_devices d ON d.id=a.device_id AND d.revoked_at IS NULL WHERE a.id=? AND a.owner_id=? AND a.environment='DEMO'").bind(c.req.param('id'), c.get('ownerId')).first()
  if (!account) return c.json({ error: 'Paired DEMO account not found.' }, 404)
  const day = new Date().toISOString().slice(0, 10)
  const reserved = await c.env.DB.prepare('INSERT INTO broker_ai_daily_usage(owner_id,day_utc,request_count) VALUES(?,?,1) ON CONFLICT(owner_id,day_utc) DO UPDATE SET request_count=request_count+1 WHERE request_count<30 RETURNING request_count').bind(c.get('ownerId'), day).first()
  if (!reserved) return c.json({ error: 'Daily AI limit reached.' }, 429)
  try { return c.json(await draftDemoStrategy(c.env as Parameters<typeof draftDemoStrategy>[0], body.description.trim())) }
  catch (error) { return c.json({ error: error instanceof Error ? error.message : 'AI draft unavailable.' }, 502) }
})

ownerBrokerRoutes.post('/accounts/:id/strategies', async (c) => {
  const raw = await c.req.text()
  if (raw.length > 2_048) return c.json({ error: 'Strategy request too large.' }, 413)
  let body: { name?: unknown; config?: unknown }
  try { body = JSON.parse(raw) } catch { return c.json({ error: 'Invalid JSON.' }, 400) }
  if (typeof body.name !== 'string' || !/^[\w .'-]{3,60}$/.test(body.name.trim())) return c.json({ error: 'Name must be 3 to 60 characters.' }, 400)
  let config: ReturnType<typeof normalizeDemoStrategy>
  try { config = normalizeDemoStrategy(body.config) } catch (error) { return c.json({ error: error instanceof Error ? error.message : 'Invalid strategy.' }, 400) }
  const account = await c.env.DB.prepare("SELECT a.id FROM broker_accounts a INNER JOIN connector_devices d ON d.id=a.device_id AND d.revoked_at IS NULL WHERE a.id=? AND a.owner_id=? AND a.environment='DEMO'").bind(c.req.param('id'), c.get('ownerId')).first()
  if (!account) return c.json({ error: 'Paired DEMO account not found.' }, 404)
  const count = await c.env.DB.prepare('SELECT COUNT(*) AS total FROM broker_demo_strategies WHERE account_id=?').bind(c.req.param('id')).first<{ total: number }>()
  if ((count?.total ?? 0) >= 20) return c.json({ error: 'Strategy limit reached.' }, 409)
  const id = crypto.randomUUID(), now = Date.now()
  await c.env.DB.prepare('INSERT INTO broker_demo_strategies(id,owner_id,account_id,name,config_json,active,created_at,updated_at) VALUES(?,?,?,?,?,0,?,?)').bind(id, c.get('ownerId'), c.req.param('id'), body.name.trim(), JSON.stringify(config), now, now).run()
  c.header('cache-control', 'no-store')
  return c.json({ id, name: body.name.trim(), config, active: false }, 201)
})

ownerBrokerRoutes.post('/accounts/:id/strategies/:strategyId/activate', async (c) => {
  const strategy = await c.env.DB.prepare("SELECT s.id FROM broker_demo_strategies s INNER JOIN broker_accounts a ON a.id=s.account_id INNER JOIN connector_devices d ON d.id=a.device_id AND d.revoked_at IS NULL WHERE s.id=? AND s.account_id=? AND s.owner_id=? AND a.environment='DEMO'").bind(c.req.param('strategyId'), c.req.param('id'), c.get('ownerId')).first()
  if (!strategy) return c.json({ error: 'DEMO strategy not found.' }, 404)
  await c.env.DB.prepare('UPDATE broker_demo_strategies SET active=0,updated_at=? WHERE account_id=? AND owner_id=? AND active=1').bind(Date.now(), c.req.param('id'), c.get('ownerId')).run()
  await c.env.DB.prepare('UPDATE broker_demo_strategies SET active=1,updated_at=? WHERE id=? AND account_id=? AND owner_id=?').bind(Date.now(), c.req.param('strategyId'), c.req.param('id'), c.get('ownerId')).run()
  c.header('cache-control', 'no-store')
  return c.json({ activeStrategyId: c.req.param('strategyId') })
})

ownerBrokerRoutes.post('/accounts/:id/strategies/deactivate', async (c) => {
  await c.env.DB.prepare('UPDATE broker_demo_strategies SET active=0,updated_at=? WHERE account_id=? AND owner_id=?').bind(Date.now(), c.req.param('id'), c.get('ownerId')).run()
  c.header('cache-control', 'no-store')
  return c.json({ activeStrategyId: null })
})

ownerBrokerRoutes.get('/ai-capabilities', (c) => {
  const config = brokerAiConfig(c.env)
  c.header('cache-control', 'no-store')
  return c.json({ available: config !== null, provider: config?.provider ?? null, dailyLimit: 30 })
})

ownerBrokerRoutes.post('/accounts/:id/questions', async (c) => {
  const raw = await c.req.text()
  if (raw.length > 1024) return c.json({ error: 'Question exceeds size limit.' }, 413)
  let body: { question?: unknown }
  try { body = JSON.parse(raw) as typeof body } catch { return c.json({ error: 'Invalid JSON.' }, 400) }
  if (typeof body.question !== 'string') return c.json({ error: 'QUESTION_INVALID' }, 400)
  const row = await c.env.DB.prepare('SELECT a.broker,a.server,a.login,a.environment,a.currency,s.balance,s.equity,s.margin_used AS marginUsed,s.margin_free AS marginFree,s.floating_profit AS floatingProfit,s.positions_json AS positionsJson,s.observed_at AS observedAt FROM broker_accounts a INNER JOIN connector_devices d ON d.id=a.device_id AND d.revoked_at IS NULL INNER JOIN broker_snapshots s ON s.account_id=a.id WHERE a.id=? AND a.owner_id=?').bind(c.req.param('id'), c.get('ownerId')).first<{
    broker: string; server: string; login: string; environment: 'DEMO' | 'LIVE'; currency: string; balance: number; equity: number; marginUsed: number | null; marginFree: number | null; floatingProfit: number | null; positionsJson: string; observedAt: string
  }>()
  if (!row) return c.json({ error: 'Account snapshot not found.' }, 404)
  try {
    const answer = answerBrokerQuestion(body.question, {
      observedAt: row.observedAt,
      account: { broker: row.broker, server: row.server, login: row.login, environment: row.environment, currency: row.currency, balance: row.balance, equity: row.equity, marginUsed: row.marginUsed, marginFree: row.marginFree, floatingProfit: row.floatingProfit },
      positions: JSON.parse(row.positionsJson),
    })
    c.header('cache-control', 'no-store')
    return c.json(answer)
  } catch (error) {
    if (error instanceof Error && error.message === 'QUESTION_INVALID') return c.json({ error: 'QUESTION_INVALID' }, 400)
    return c.json({ error: 'Account snapshot unavailable.' }, 503)
  }
})

ownerBrokerRoutes.post('/accounts/:id/ai-questions', async (c) => {
  const raw = await c.req.text()
  if (raw.length > 1024) return c.json({ error: 'Question exceeds size limit.' }, 413)
  let body: { question?: unknown }
  try { body = JSON.parse(raw) as typeof body } catch { return c.json({ error: 'Invalid JSON.' }, 400) }
  if (typeof body.question !== 'string') return c.json({ error: 'QUESTION_INVALID' }, 400)
  const question = body.question.trim()
  if (!question || question.length > 500 || /[\x00-\x1f\x7f]/.test(question)) return c.json({ error: 'QUESTION_INVALID' }, 400)
  const row = await c.env.DB.prepare('SELECT a.broker,a.server,a.login,a.environment,a.currency,s.balance,s.equity,s.margin_used AS marginUsed,s.margin_free AS marginFree,s.floating_profit AS floatingProfit,s.positions_json AS positionsJson,s.observed_at AS observedAt FROM broker_accounts a INNER JOIN connector_devices d ON d.id=a.device_id AND d.revoked_at IS NULL INNER JOIN broker_snapshots s ON s.account_id=a.id WHERE a.id=? AND a.owner_id=?').bind(c.req.param('id'), c.get('ownerId')).first<{
    broker: string; server: string; login: string; environment: 'DEMO' | 'LIVE'; currency: string; balance: number; equity: number; marginUsed: number | null; marginFree: number | null; floatingProfit: number | null; positionsJson: string; observedAt: string
  }>()
  if (!row) return c.json({ error: 'Account snapshot not found.' }, 404)
  const config = brokerAiConfig(c.env)
  if (!config) return c.json({ error: 'AI classifier is not configured; use snapshot facts.' }, 503)
  let snapshot: Parameters<typeof answerBrokerQuestion>[1]
  try {
    snapshot = {
      observedAt: row.observedAt,
      account: { broker: row.broker, server: row.server, login: row.login, environment: row.environment, currency: row.currency, balance: row.balance, equity: row.equity, marginUsed: row.marginUsed, marginFree: row.marginFree, floatingProfit: row.floatingProfit },
      positions: JSON.parse(row.positionsJson),
    }
  } catch { return c.json({ error: 'Account snapshot unavailable.' }, 503) }
  if (requiresUnavailableBrokerData(question)) {
    c.header('cache-control', 'no-store')
    return c.json({ ...answerBrokerQuestion(question, snapshot), classification: 'UNAVAILABLE' })
  }
  const day = new Date().toISOString().slice(0, 10)
  const reserved = await c.env.DB.prepare('INSERT INTO broker_ai_daily_usage(owner_id,day_utc,request_count) VALUES(?,?,1) ON CONFLICT(owner_id,day_utc) DO UPDATE SET request_count=request_count+1 WHERE request_count<30 RETURNING request_count').bind(c.get('ownerId'), day).first()
  if (!reserved) return c.json({ error: 'Daily AI question limit reached.' }, 429)
  try {
    const symbols = [...new Set(snapshot.positions.map((position) => position.symbol))]
    const classified = await requestBrokerIntent(config, question, symbols)
    const answer = answerBrokerQuestion(intentQuestion(classified.intent, classified.symbol), snapshot, new Date(), classified.symbol)
    c.header('cache-control', 'no-store')
    return c.json({ ...answer, classification: 'AI_INTENT', classifier: {
      provider: classified.provider, model: classified.model, requestId: classified.requestId,
      inputTokens: classified.inputTokens, outputTokens: classified.outputTokens,
    } })
  } catch {
    return c.json({ error: 'AI classifier unavailable; use snapshot facts.' }, 502)
  }
})

connectorBrokerRoutes.post('/pair', async (c) => {
  const raw = await c.req.text()
  if (raw.length > 1024) return c.json({ error: 'Pairing request too large.' }, 413)
  let body: { code?: unknown; name?: unknown }
  try { body = JSON.parse(raw) as typeof body } catch { return c.json({ error: 'Invalid JSON.' }, 400) }
  if (typeof body.code !== 'string' || !/^[A-Z2-9]{20}$/.test(body.code) || typeof body.name !== 'string' || !/^[\w .()-]{1,60}$/.test(body.name)) return c.json({ error: 'Invalid pairing request.' }, 400)
  const now = Date.now()
  const ipDigest = await digestSecret(c.req.header('cf-connecting-ip') ?? 'unknown')
  const windowStart = Math.floor(now / 600_000) * 600_000
  const attempt = await c.env.DB.prepare('INSERT INTO connector_pairing_attempts(ip_digest,window_start,attempt_count) VALUES(?,?,1) ON CONFLICT(ip_digest,window_start) DO UPDATE SET attempt_count=attempt_count+1 WHERE attempt_count<10 RETURNING attempt_count').bind(ipDigest, windowStart).first()
  if (!attempt) return c.json({ error: 'Pairing attempts exceeded.' }, 429)
  const digest = await digestSecret(body.code)
  const pairing = await c.env.DB.prepare('UPDATE connector_pairing_codes SET consumed_at=? WHERE code_digest=? AND consumed_at IS NULL AND expires_at>? RETURNING owner_id AS ownerId').bind(now, digest, now).first<{ ownerId: string }>()
  if (!pairing) return c.json({ error: 'Pairing code invalid or expired.' }, 401)
  const token = randomDeviceToken()
  const tokenDigest = await digestSecret(token)
  const deviceId = crypto.randomUUID()
  await c.env.DB.prepare('INSERT INTO connector_devices(id,owner_id,name,token_digest,created_at) VALUES(?,?,?,?,?)').bind(deviceId, pairing.ownerId, body.name, tokenDigest, now).run()
  await c.env.DB.prepare('INSERT INTO connector_status_events(device_id,owner_id,state,recorded_at) VALUES(?,?,?,?)').bind(deviceId, pairing.ownerId, 'PAIRED', now).run()
  c.header('cache-control', 'no-store')
  return c.json({ deviceId, token, scope: 'connector:read-only' }, 201)
})

connectorBrokerRoutes.use('/snapshot', async (c, next) => {
  const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(c.req.header('authorization') ?? '')?.[1]
  if (!token) return c.json({ error: 'Device credential required.' }, 401)
  const digest = await digestSecret(token)
  const device = await c.env.DB.prepare('SELECT id,owner_id AS ownerId FROM connector_devices WHERE token_digest=? AND revoked_at IS NULL').bind(digest).first<{ id: string; ownerId: string }>()
  if (!device) return c.json({ error: 'Device credential invalid or revoked.' }, 401)
  c.set('deviceId', device.id)
  c.set('deviceOwnerId', device.ownerId)
  await next()
})

connectorBrokerRoutes.use('/status', async (c, next) => {
  const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(c.req.header('authorization') ?? '')?.[1]
  if (!token) return c.json({ error: 'Device credential required.' }, 401)
  const digest = await digestSecret(token)
  const device = await c.env.DB.prepare('SELECT id,owner_id AS ownerId FROM connector_devices WHERE token_digest=? AND revoked_at IS NULL').bind(digest).first<{ id: string; ownerId: string }>()
  if (!device) return c.json({ error: 'Device credential invalid or revoked.' }, 401)
  c.set('deviceId', device.id)
  c.set('deviceOwnerId', device.ownerId)
  await next()
})

connectorBrokerRoutes.use('/sign-out', async (c, next) => {
  const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(c.req.header('authorization') ?? '')?.[1]
  if (!token) return c.json({ error: 'Device credential required.' }, 401)
  const digest = await digestSecret(token)
  const device = await c.env.DB.prepare('SELECT id,owner_id AS ownerId FROM connector_devices WHERE token_digest=? AND revoked_at IS NULL').bind(digest).first<{ id: string; ownerId: string }>()
  if (!device) return c.json({ error: 'Device credential invalid or revoked.' }, 401)
  c.set('deviceId', device.id)
  c.set('deviceOwnerId', device.ownerId)
  await next()
})

connectorBrokerRoutes.post('/sign-out', async (c) => {
  const revoked = await c.env.DB.prepare('UPDATE connector_devices SET revoked_at=? WHERE id=? AND owner_id=? AND revoked_at IS NULL RETURNING id').bind(Date.now(), c.get('deviceId'), c.get('deviceOwnerId')).first()
  if (!revoked) return c.json({ error: 'Device credential invalid or revoked.' }, 401)
  c.header('cache-control', 'no-store')
  return c.json({ signedOut: true })
})

connectorBrokerRoutes.use('/demo/*', async (c, next) => {
  const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(c.req.header('authorization') ?? '')?.[1]
  if (!token) return c.json({ error: 'Device credential required.' }, 401)
  const digest = await digestSecret(token)
  const device = await c.env.DB.prepare('SELECT id,owner_id AS ownerId FROM connector_devices WHERE token_digest=? AND revoked_at IS NULL').bind(digest).first<{ id: string; ownerId: string }>()
  if (!device) return c.json({ error: 'Device credential invalid or revoked.' }, 401)
  c.set('deviceId', device.id)
  c.set('deviceOwnerId', device.ownerId)
  await next()
})

connectorBrokerRoutes.use('/live/*', async (c, next) => {
  const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(c.req.header('authorization') ?? '')?.[1]
  if (!token) return c.json({ error: 'Device credential required.' }, 401)
  const digest = await digestSecret(token)
  const device = await c.env.DB.prepare('SELECT id,owner_id AS ownerId FROM connector_devices WHERE token_digest=? AND revoked_at IS NULL').bind(digest).first<{ id: string; ownerId: string }>()
  if (!device) return c.json({ error: 'Device credential invalid or revoked.' }, 401)
  c.set('deviceId', device.id)
  c.set('deviceOwnerId', device.ownerId)
  await next()
})

connectorBrokerRoutes.get('/live/controls', async (c) => {
  const accountId = c.req.query('accountId')
  if (!accountId || accountId.length > 100) return c.json({ error: 'Account ID required.' }, 400)
  const account = await pairedLiveAccount(c.env.DB, c.get('deviceOwnerId'), accountId, c.get('deviceId'))
  if (!account) return c.json({ error: 'Bound LIVE account required.' }, 403)
  const state = await liveAccountState(c.env.DB, c.get('deviceOwnerId'), account)
  c.header('cache-control', 'no-store')
  return c.json({ accountId: account.id, controls: state.controls, readiness: state.readiness })
})

connectorBrokerRoutes.get('/demo/strategy', async (c) => {
  const accountId = c.req.query('accountId')
  if (!accountId || accountId.length > 100) return c.json({ error: 'Account ID required.' }, 400)
  const account = await c.env.DB.prepare("SELECT demo_daily_entry_limit AS dailyEntryLimit, demo_budget_cents AS budgetCents FROM broker_accounts WHERE id=? AND owner_id=? AND device_id=? AND environment='DEMO'").bind(accountId, c.get('deviceOwnerId'), c.get('deviceId')).first<{ dailyEntryLimit: number; budgetCents: number | null }>()
  if (!account) return c.json({ error: 'Bound DEMO account required.' }, 403)
  if (account.budgetCents !== null && c.req.query('budget') !== '1') return c.json({ error: 'Update the Windows connector to enforce the saved DEMO budget.' }, 426)
  const strategy = await c.env.DB.prepare('SELECT id,name,config_json AS configJson FROM broker_demo_strategies WHERE account_id=? AND owner_id=? AND active=1').bind(accountId, c.get('deviceOwnerId')).first<{ id: string; name: string; configJson: string }>()
  c.header('cache-control', 'no-store')
  return c.json({ strategy: strategy ? { id: strategy.id, name: strategy.name, config: JSON.parse(strategy.configJson), ...account } : null })
})

connectorBrokerRoutes.post('/demo/opinion', async (c) => {
  const raw = await c.req.text()
  if (raw.length > 16_384) return c.json({ error: 'Decision request too large.' }, 413)
  let input: ReturnType<typeof normalizeDemoDecisionRequest>
  try { input = normalizeDemoDecisionRequest(JSON.parse(raw)) } catch { return c.json({ error: 'Invalid demo decision request.' }, 400) }
  const now = Date.now()
  const account = await c.env.DB.prepare('SELECT a.id,s.observed_at AS observedAt,min(s.balance,s.equity,s.margin_free) AS available FROM broker_accounts a INNER JOIN broker_snapshots s ON s.account_id=a.id WHERE a.id=? AND a.owner_id=? AND a.device_id=? AND a.environment=?').bind(input.accountId, c.get('deviceOwnerId'), c.get('deviceId'), 'DEMO').first<{ id: string; observedAt: string; available: number | null }>()
  if (!account) return c.json({ error: 'Bound demo account snapshot required.' }, 403)
  if ((account.available ?? 0) <= 0) return c.json({ error: 'Positive MT5 balance, equity and free margin required.' }, 409)
  const activeStrategy = await c.env.DB.prepare('SELECT id,config_json AS configJson FROM broker_demo_strategies WHERE id=? AND account_id=? AND owner_id=? AND active=1').bind(input.strategyId, account.id, c.get('deviceOwnerId')).first<{ id: string; configJson: string }>()
  if (!activeStrategy) return c.json({ error: 'Active DEMO strategy changed. Run a new bot cycle.' }, 409)
  const snapshotAge = now - Date.parse(account.observedAt)
  if (!Number.isFinite(snapshotAge) || snapshotAge < 0 || snapshotAge > 30_000 || input.snapshotId !== account.observedAt || now - Date.parse(input.setupTime) > 8 * 15 * 60_000 || Date.parse(input.setupTime) > now) return c.json({ error: 'Demo market or account snapshot is stale.' }, 409)
  if (c.env.AI_PROVIDER !== 'groq' && c.env.AI_PROVIDER !== 'gemini') return c.json({ error: 'Demo AI opinion unavailable.' }, 503)
  const day = new Date().toISOString().slice(0, 10)
  const reserved = await c.env.DB.prepare('INSERT INTO broker_ai_daily_usage(owner_id,day_utc,request_count) VALUES(?,?,1) ON CONFLICT(owner_id,day_utc) DO UPDATE SET request_count=request_count+1 WHERE request_count<30 RETURNING request_count').bind(c.get('deviceOwnerId'), day).first()
  if (!reserved) return c.json({ error: 'Daily AI limit reached.' }, 429)
  try {
    const result = await requestRealProvider(c.env as Parameters<typeof requestRealProvider>[0], {
      snapshotId: input.snapshotId,
      candidate: input.candidate,
      marketSnapshot: input.marketSnapshot,
      historicalSummary: { strategyVersion: '0.1.0', strategyId: activeStrategy.id, strategy: JSON.parse(activeStrategy.configJson), setupTime: input.setupTime },
    })
    const approved = result.opinion.decision === input.candidate.direction
    const decisionId = crypto.randomUUID()
    const expiresAt = Math.min(now + 60_000, Date.parse(input.setupTime) + 8 * 15 * 60_000)
    await c.env.DB.prepare('INSERT INTO broker_demo_decisions(id,owner_id,account_id,symbol,side,setup_time,provider,model,request_id,rationale,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').bind(decisionId, c.get('deviceOwnerId'), account.id, input.candidate.symbol, approved ? input.candidate.direction : 'HOLD', input.setupTime, result.provider, result.model, result.requestId, result.opinion.rationale, now, expiresAt).run()
    c.header('cache-control', 'no-store')
    return c.json({ decisionId, approved, decision: approved ? input.candidate.direction : 'HOLD', symbol: input.candidate.symbol, expiresAt: new Date(expiresAt).toISOString(), provider: result.provider, model: result.model, rationale: result.opinion.rationale })
  } catch {
    return c.json({ error: 'Demo AI opinion unavailable.' }, 502)
  }
})

connectorBrokerRoutes.post('/status', async (c) => {
  const raw = await c.req.text()
  if (raw.length > 128) return c.json({ error: 'Status request too large.' }, 413)
  let body: { state?: unknown }
  try { body = JSON.parse(raw) as typeof body } catch { return c.json({ error: 'Invalid JSON.' }, 400) }
  if (!['MCP_OFFLINE', 'MCP_ERROR', 'PAUSED'].includes(String(body.state))) return c.json({ error: 'Invalid connector state.' }, 400)
  const state = body.state as 'MCP_OFFLINE' | 'MCP_ERROR' | 'PAUSED'
  const now = Date.now()
  const changed = await c.env.DB.prepare('UPDATE connector_devices SET last_state=?,last_status_at=?,last_seen_at=? WHERE id=? AND owner_id=? AND revoked_at IS NULL AND last_state<>? RETURNING id').bind(state, now, now, c.get('deviceId'), c.get('deviceOwnerId'), state).first()
  if (changed) await c.env.DB.prepare('INSERT INTO connector_status_events(device_id,owner_id,state,recorded_at) VALUES(?,?,?,?)').bind(c.get('deviceId'), c.get('deviceOwnerId'), state, now).run()
  else {
    const active = await c.env.DB.prepare('UPDATE connector_devices SET last_status_at=?,last_seen_at=? WHERE id=? AND owner_id=? AND revoked_at IS NULL RETURNING id').bind(now, now, c.get('deviceId'), c.get('deviceOwnerId')).first()
    if (!active) return c.json({ error: 'Device credential invalid or revoked.' }, 401)
  }
  c.header('cache-control', 'no-store')
  return c.json({ state, recordedAt: now })
})

connectorBrokerRoutes.post('/snapshot', async (c) => {
  const raw = await c.req.text()
  if (raw.length > 32_768) return c.json({ error: 'Snapshot exceeds size limit.' }, 413)
  let input: unknown
  try { input = JSON.parse(raw) } catch { return c.json({ error: 'Invalid JSON.' }, 400) }
  let snapshot: ReturnType<typeof normalizeSnapshot>
  try { snapshot = normalizeSnapshot(input, new Date()) } catch (error) { return c.json({ error: error instanceof Error ? error.message : 'SNAPSHOT_INVALID' }, 400) }
  const deviceId = c.get('deviceId')
  const ownerId = c.get('deviceOwnerId')
  const now = Date.now()
  let account = await c.env.DB.prepare('SELECT id,broker,server,login,environment,currency FROM broker_accounts WHERE device_id=? AND owner_id=?').bind(deviceId, ownerId).first<{
    id: string; broker: string; server: string; login: string; environment: string; currency: string
  }>()
  if (!account) {
    await c.env.DB.prepare('INSERT OR IGNORE INTO broker_accounts(id,owner_id,device_id,name,broker,server,login,environment,currency,created_at,updated_at,demo_daily_entry_limit) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').bind(crypto.randomUUID(), ownerId, deviceId, snapshot.account.name, snapshot.account.broker, snapshot.account.server, snapshot.account.login, snapshot.account.environment, snapshot.account.currency, now, now, snapshot.account.environment === 'DEMO' ? 2 : 1).run()
    account = await c.env.DB.prepare('SELECT id,broker,server,login,environment,currency FROM broker_accounts WHERE device_id=? AND owner_id=?').bind(deviceId, ownerId).first<typeof account>()
  }
  if (!account || account.broker !== snapshot.account.broker || account.server !== snapshot.account.server || account.login !== snapshot.account.login || account.environment !== snapshot.account.environment || account.currency !== snapshot.account.currency) return c.json({ error: 'Broker account changed. Re-pair this connector.' }, 409)
  const written = await c.env.DB.prepare('INSERT INTO broker_snapshots(account_id,balance,equity,margin_used,margin_free,floating_profit,positions_json,observed_at,received_at) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(account_id) DO UPDATE SET balance=excluded.balance,equity=excluded.equity,margin_used=excluded.margin_used,margin_free=excluded.margin_free,floating_profit=excluded.floating_profit,positions_json=excluded.positions_json,observed_at=excluded.observed_at,received_at=excluded.received_at WHERE excluded.observed_at>=broker_snapshots.observed_at RETURNING account_id AS accountId').bind(account.id, snapshot.account.balance, snapshot.account.equity, snapshot.account.marginUsed, snapshot.account.marginFree, snapshot.account.floatingProfit, JSON.stringify(snapshot.positions), snapshot.observedAt, now).first<{ accountId: string }>()
  if (!written) return c.json({ error: 'Older broker snapshot rejected.' }, 409)
  await c.env.DB.prepare('UPDATE broker_accounts SET name=COALESCE(?,name),updated_at=? WHERE id=? AND owner_id=?').bind(snapshot.account.name, now, account.id, ownerId).run()
  const changed = await c.env.DB.prepare("UPDATE connector_devices SET last_state='SYNCED',last_status_at=?,last_seen_at=? WHERE id=? AND owner_id=? AND revoked_at IS NULL AND last_state<>'SYNCED' RETURNING id").bind(now, now, deviceId, ownerId).first()
  if (changed) await c.env.DB.prepare('INSERT INTO connector_status_events(device_id,owner_id,state,recorded_at) VALUES(?,?,?,?)').bind(deviceId, ownerId, 'SYNCED', now).run()
  else await c.env.DB.prepare('UPDATE connector_devices SET last_status_at=?,last_seen_at=? WHERE id=? AND owner_id=? AND revoked_at IS NULL').bind(now, now, deviceId, ownerId).run()
  return c.json({ accountId: account.id, environment: account.environment, observedAt: snapshot.observedAt, mode: 'BROKER_READ_ONLY' })
})
