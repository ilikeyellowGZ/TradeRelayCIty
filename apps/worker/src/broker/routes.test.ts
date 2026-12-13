import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../auth', () => ({
  createAuth: () => ({ api: { getSession: async ({ headers }: { headers: Headers }) => {
    const cookie = headers.get('cookie')
    return cookie === 'session=owner' ? { user: { id: 'owner-a', emailVerified: true } }
      : cookie === 'session=other' ? { user: { id: 'owner-b', emailVerified: true } }
        : cookie === 'session=unverified' ? { user: { id: 'owner-b', emailVerified: false } } : null
  } } }),
}))

import { connectorBrokerRoutes, ownerBrokerRoutes } from './routes'

class SqliteD1 {
  readonly sqlite = new DatabaseSync(':memory:')

  constructor() {
    this.sqlite.exec('PRAGMA foreign_keys=ON; CREATE TABLE "user" (id TEXT PRIMARY KEY); CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO "user" VALUES (\'owner-a\'); INSERT INTO "user" VALUES (\'owner-b\'); INSERT INTO app_settings VALUES (\'owner_user_id\',\'owner-a\');')
    this.sqlite.exec(readFileSync(new URL('../../../../migrations/0009_connector_pairing.sql', import.meta.url), 'utf8'))
    this.sqlite.exec(readFileSync(new URL('../../../../migrations/0010_broker_account_metrics.sql', import.meta.url), 'utf8'))
    this.sqlite.exec(readFileSync(new URL('../../../../migrations/0011_connector_status.sql', import.meta.url), 'utf8'))
    this.sqlite.exec(readFileSync(new URL('../../../../migrations/0012_broker_ai_usage.sql', import.meta.url), 'utf8'))
    this.sqlite.exec(readFileSync(new URL('../../../../migrations/0013_broker_demo_decisions.sql', import.meta.url), 'utf8'))
    this.sqlite.exec(readFileSync(new URL('../../../../migrations/0016_broker_demo_strategies.sql', import.meta.url), 'utf8'))
    this.sqlite.exec(readFileSync(new URL('../../../../migrations/0017_broker_research_selections.sql', import.meta.url), 'utf8'))
    this.sqlite.exec(readFileSync(new URL('../../../../migrations/0018_broker_live_controls.sql', import.meta.url), 'utf8'))
    this.sqlite.exec(readFileSync(new URL('../../../../migrations/0019_broker_account_name.sql', import.meta.url), 'utf8'))
    this.sqlite.exec(readFileSync(new URL('../../../../migrations/0020_live_risk_amount.sql', import.meta.url), 'utf8'))
    this.sqlite.exec(readFileSync(new URL('../../../../migrations/0021_activity_events.sql', import.meta.url), 'utf8'))
    this.sqlite.exec(readFileSync(new URL('../../../../migrations/0022_demo_daily_entry_limit.sql', import.meta.url), 'utf8'))
    this.sqlite.exec(readFileSync(new URL('../../../../migrations/0023_demo_budget.sql', import.meta.url), 'utf8'))
  }

  prepare(sql: string) {
    const statement = this.sqlite.prepare(sql)
    return {
      bind: (...values: unknown[]) => ({
        first: async () => statement.get(...values as Parameters<typeof statement.get>) ?? null,
        all: async () => ({ results: statement.all(...values as Parameters<typeof statement.all>) }),
        run: async () => ({ success: true, meta: statement.run(...values as Parameters<typeof statement.run>) }),
      }),
    }
  }

  async batch(statements: Array<{ run: () => Promise<unknown> }>) {
    this.sqlite.exec('BEGIN')
    try {
      const results = []
      for (const statement of statements) results.push(await statement.run())
      this.sqlite.exec('COMMIT')
      return results
    } catch (error) {
      this.sqlite.exec('ROLLBACK')
      throw error
    }
  }
}

const base = 'https://test.example'
function setup(ai: Record<string, string> = {}) {
  const db = new SqliteD1()
  const app = new Hono()
  app.route('/api/broker', ownerBrokerRoutes)
  app.route('/api/connector', connectorBrokerRoutes)
  const env = { DB: db as unknown as D1Database, APP_BASE_URL: base, BETTER_AUTH_SECRET: 'test-only-secret-with-at-least-32-characters', ...ai }
  const request = (path: string, init?: RequestInit) => app.request(base + path, init, env)
  const ownerHeaders = { cookie: 'session=owner', origin: base, 'content-type': 'application/json' }
  return { db, request, ownerHeaders }
}

const snapshot = () => ({
  observedAt: new Date().toISOString(),
  account: { name: 'Jane Trader', broker: 'FxPro', server: 'FxPro-MT5 Demo', login: '12345', environment: 'DEMO', currency: 'USD', balance: 10000, equity: 9998, marginUsed: 120, marginFree: 9878, floatingProfit: -2 },
  positions: [{ ticket: '42', symbol: 'EURUSD', side: 'BUY', volume: 0.1, priceOpen: 1.1, priceCurrent: 1.101, profit: 8, stop: 1.09, target: 1.12 }],
})

describe('connector pairing and snapshots', () => {
  it('permanently deletes only an owned revoked device and its linked account data', async () => {
    const { db, request, ownerHeaders } = setup()
    const code = (await request('/api/broker/pairing-codes', { method: 'POST', headers: ownerHeaders, body: '{}' }).then((response) => response.json()) as { code: string }).code
    const { token, deviceId } = await request('/api/connector/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name: 'Old PC' }) }).then((response) => response.json()) as { token: string; deviceId: string }
    const path = `/api/broker/devices/${deviceId}/purge`
    expect((await request(path, { method: 'DELETE' })).status).toBe(401)
    expect((await request(path, { method: 'DELETE', headers: { ...ownerHeaders, origin: 'https://wrong.example' } })).status).toBe(403)
    expect((await request(path, { method: 'DELETE', headers: { ...ownerHeaders, cookie: 'session=other' } })).status).toBe(404)
    expect((await request(path, { method: 'DELETE', headers: ownerHeaders })).status).toBe(409)
    await request('/api/connector/snapshot', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(snapshot()) })
    const accountId = db.sqlite.prepare('SELECT id FROM broker_accounts WHERE device_id=?').get(deviceId) as { id: string }
    db.sqlite.prepare('INSERT INTO broker_demo_strategies(id,owner_id,account_id,name,config_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
      .run('old-strategy', 'owner-a', accountId.id, 'Old setup', '{}', Date.now(), Date.now())
    expect((await request(`/api/broker/devices/${deviceId}`, { method: 'DELETE', headers: ownerHeaders })).status).toBe(200)
    expect((await request(path, { method: 'DELETE', headers: ownerHeaders })).status).toBe(200)
    expect(db.sqlite.prepare('SELECT id FROM connector_devices WHERE id=?').get(deviceId)).toBeUndefined()
    expect(db.sqlite.prepare('SELECT id FROM broker_accounts WHERE id=?').get(accountId.id)).toBeUndefined()
    expect(db.sqlite.prepare('SELECT account_id FROM broker_snapshots WHERE account_id=?').get(accountId.id)).toBeUndefined()
    expect(db.sqlite.prepare('SELECT id FROM broker_demo_strategies WHERE id=?').get('old-strategy')).toBeUndefined()
    expect((await request('/api/broker/devices', { headers: ownerHeaders }).then((response) => response.json()) as { devices: unknown[] }).devices).toEqual([])
    expect((await request('/api/broker/notifications', { headers: ownerHeaders }).then((response) => response.json()) as { events: Array<{ title: string }> }).events.some((event) => event.title === 'Revoked connector deleted')).toBe(true)
    expect((await request(path, { method: 'DELETE', headers: ownerHeaders })).status).toBe(404)
  })

  it('invalidates LIVE readiness that references a deleted DEMO account', async () => {
    const { db, request, ownerHeaders } = setup()
    const now = Date.now()
    db.sqlite.prepare('INSERT INTO connector_devices(id,owner_id,name,token_digest,created_at,revoked_at) VALUES(?,?,?,?,?,?)').run('old-demo', 'owner-a', 'Old demo', 'old-token', now, now)
    db.sqlite.prepare('INSERT INTO connector_devices(id,owner_id,name,token_digest,created_at) VALUES(?,?,?,?,?)').run('current-live', 'owner-a', 'Current live', 'live-token', now)
    const insertAccount = db.sqlite.prepare('INSERT INTO broker_accounts(id,owner_id,device_id,broker,server,login,environment,currency,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
    insertAccount.run('demo-account', 'owner-a', 'old-demo', 'FxPro', 'Demo', '12345', 'DEMO', 'USD', now, now)
    insertAccount.run('live-account', 'owner-a', 'current-live', 'FxPro', 'Live', '67890', 'LIVE', 'USD', now, now)
    db.sqlite.prepare('INSERT INTO broker_live_validation(account_id,owner_id,demo_account_id,demo_order_reference,stop_verified_at,history_reconciled_at,live_tools_verified_at,operator_reviewed_at,operator_user_id) VALUES(?,?,?,?,?,?,?,?,?)')
      .run('live-account', 'owner-a', 'demo-account', 'DEMO-123', now, now, now, now, 'owner-a')
    expect((await request('/api/broker/devices/old-demo/purge', { method: 'DELETE', headers: ownerHeaders })).status).toBe(200)
    expect(db.sqlite.prepare('SELECT account_id FROM broker_live_validation WHERE account_id=?').get('live-account')).toBeUndefined()
    expect(db.sqlite.prepare('SELECT id FROM broker_accounts WHERE id=?').get('live-account')).toBeDefined()
    expect(db.sqlite.prepare('SELECT id FROM connector_devices WHERE id=?').get('current-live')).toBeDefined()
  })

  it('lists recorded events by owner, paginates, and marks only seen events read', async () => {
    const { db, request, ownerHeaders } = setup()
    const path = '/api/broker/notifications'
    expect((await request(path)).status).toBe(401)
    expect((await request(path, { headers: ownerHeaders })).status).toBe(200)
    const codeResponse = await request('/api/broker/pairing-codes', { method: 'POST', headers: ownerHeaders, body: '{}' })
    const { code } = await codeResponse.json() as { code: string }
    const pair = await request('/api/connector/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name: 'Owner PC' }) })
    const { token } = await pair.json() as { token: string }
    await request('/api/connector/snapshot', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(snapshot()) })
    const first = await request(`${path}?limit=2`, { headers: ownerHeaders }).then((response) => response.json()) as { events: Array<{ id: number; kind: string; title: string }>; nextCursor: number | null; unreadCount: number; latestId: number }
    expect(first.events).toHaveLength(2)
    expect(first.events[0].id).toBeGreaterThan(first.events[1].id)
    expect(first.nextCursor).toBe(first.events[1].id)
    expect(first.unreadCount).toBeGreaterThanOrEqual(3)
    const older = await request(`${path}?limit=2&before=${first.nextCursor}`, { headers: ownerHeaders }).then((response) => response.json()) as { events: Array<{ id: number }> }
    expect(older.events.length).toBeGreaterThan(0)
    expect(older.events.every((event) => event.id < first.nextCursor!)).toBe(true)
    expect((await request(`${path}/read`, { method: 'POST', headers: { ...ownerHeaders, origin: 'https://wrong.example' }, body: JSON.stringify({ throughId: first.latestId }) })).status).toBe(403)
    expect((await request(`${path}/read`, { method: 'POST', headers: ownerHeaders, body: JSON.stringify({ throughId: first.latestId + 100 }) })).status).toBe(400)
    expect((await request(`${path}/read`, { method: 'POST', headers: ownerHeaders, body: JSON.stringify({ throughId: first.latestId }) })).status).toBe(200)
    expect((await request(path, { headers: ownerHeaders }).then((response) => response.json()) as { unreadCount: number }).unreadCount).toBe(0)
    db.sqlite.prepare("INSERT INTO connector_status_events(device_id,owner_id,state,recorded_at) SELECT id,owner_id,'MCP_OFFLINE',? FROM connector_devices WHERE owner_id='owner-a'").run(Date.now())
    const updated = await request(path, { headers: ownerHeaders }).then((response) => response.json()) as { events: Array<{ title: string }>; unreadCount: number }
    expect(updated.events[0].title).toMatch(/offline/i)
    expect(updated.unreadCount).toBe(1)
    expect((await request(path, { headers: { cookie: 'session=other' } }).then((response) => response.json()) as { events: unknown[]; unreadCount: number }).events).toEqual([])
    expect((await request(path, { headers: { cookie: 'session=other' } }).then((response) => response.json()) as { unreadCount: number }).unreadCount).toBe(0)
  })

  it('keeps LIVE policy owner-scoped, paused by default, and bound to one connector', async () => {
    const { db, request, ownerHeaders } = setup()
    async function pairedAccount(environment: 'DEMO' | 'LIVE', login: string) {
      const codeResponse = await request('/api/broker/pairing-codes', { method: 'POST', headers: ownerHeaders, body: '{}' })
      const { code } = await codeResponse.json() as { code: string }
      const pair = await request('/api/connector/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name: `${environment} PC` }) })
      const { token, deviceId } = await pair.json() as { token: string; deviceId: string }
      const current = snapshot()
      current.account.environment = environment
      current.account.login = login
      await request('/api/connector/snapshot', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(current) })
      const { accounts } = await request('/api/broker/accounts', { headers: ownerHeaders }).then((response) => response.json()) as { accounts: Array<{ id: string; login: string }> }
      return { accountId: accounts.find((account) => account.login === login)!.id, token, deviceId }
    }

    const live = await pairedAccount('LIVE', '67890')
    const basePath = `/api/broker/accounts/${live.accountId}/live-controls`
    const connectorPath = `/api/connector/live/controls?accountId=${live.accountId}`
    const liveHeaders = { authorization: `Bearer ${live.token}` }
    expect((await request(basePath, { headers: { ...ownerHeaders, cookie: 'session=other' } })).status).toBe(404)
    expect((await request(connectorPath)).status).toBe(401)
    const initial = await request(basePath, { headers: ownerHeaders }).then((response) => response.json()) as { controls: { enabled: boolean; paused: boolean }; readiness: { entryEnabled: boolean; reasons: string[] } }
    expect(initial.controls).toMatchObject({ enabled: false, paused: true })
    expect(initial.readiness.entryEnabled).toBe(false)
    expect(initial.readiness.reasons).toContain('Verified DEMO fill and LIVE broker readiness are pending.')
    expect((await request(basePath, { method: 'PUT', headers: ownerHeaders, body: JSON.stringify({ maxRiskBps: 51, maxDailyLossBps: 200, maxDrawdownBps: 1000 }) })).status).toBe(400)
    expect((await request(basePath, { method: 'PUT', headers: ownerHeaders, body: JSON.stringify({ maxRiskBps: 10, maxDailyLossBps: 100, maxDrawdownBps: 500 }) })).status).toBe(200)
    const amountPath = `/api/broker/accounts/${live.accountId}/live-risk-amount`
    expect((await request(amountPath, { method: 'PUT', headers: { ...ownerHeaders, cookie: 'session=other' }, body: JSON.stringify({ amount: '1.00' }) })).status).toBe(404)
    expect((await request(amountPath, { method: 'PUT', headers: ownerHeaders, body: JSON.stringify({ amount: '100.00' }) })).status).toBe(400)
    expect((await request(amountPath, { method: 'PUT', headers: ownerHeaders, body: JSON.stringify({ amount: '0.00' }) })).status).toBe(400)
    expect((await request(amountPath, { method: 'PUT', headers: ownerHeaders, body: JSON.stringify({ amount: '9.99' }) })).status).toBe(200)
    expect((await request(amountPath, { headers: ownerHeaders })).status).toBe(404)
    expect((await request(`${basePath}/enable`, { method: 'POST', headers: ownerHeaders, body: JSON.stringify({ broker: 'FxPro', server: 'FxPro-MT5 Demo', login: '67890' }) })).status).toBe(409)

    const demo = await pairedAccount('DEMO', '12345')
    expect((await request(`/api/broker/accounts/${demo.accountId}/live-controls`, { headers: ownerHeaders })).status).toBe(404)
    expect((await request(connectorPath, { headers: { authorization: `Bearer ${demo.token}` } })).status).toBe(403)
    const now = Date.now()
    db.sqlite.prepare('INSERT INTO broker_live_validation(account_id,owner_id,demo_account_id,demo_order_reference,stop_verified_at,history_reconciled_at,live_tools_verified_at,operator_reviewed_at,operator_user_id) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(live.accountId, 'owner-a', live.accountId, 'DEMO-123', now - 60_000, now - 60_000, now - 60_000, now - 30_000, 'owner-a')
    expect((await request(`${basePath}/enable`, { method: 'POST', headers: ownerHeaders, body: JSON.stringify({ broker: 'FxPro', server: 'FxPro-MT5 Demo', login: '67890' }) })).status).toBe(409)
    db.sqlite.prepare('UPDATE broker_live_validation SET demo_account_id=? WHERE account_id=?').run(demo.accountId, live.accountId)
    expect((await request(`${basePath}/enable`, { method: 'POST', headers: ownerHeaders, body: JSON.stringify({ broker: 'FxPro', server: 'FxPro-MT5 Demo', login: 'wrong' }) })).status).toBe(409)
    expect((await request(`${basePath}/enable`, { method: 'POST', headers: ownerHeaders, body: JSON.stringify({ broker: 'FxPro', server: 'FxPro-MT5 Demo', login: '67890' }) })).status).toBe(200)
    const enabled = await request(connectorPath, { headers: liveHeaders }).then((response) => response.json()) as { controls: { maxRiskBps: number }; readiness: { entryEnabled: boolean } }
    expect(enabled.controls.maxRiskBps).toBe(10)
    expect(enabled.readiness.entryEnabled).toBe(true)
    expect((await request(`${basePath}/pause`, { method: 'POST', headers: ownerHeaders })).status).toBe(200)
    expect((await request(connectorPath, { headers: liveHeaders }).then((response) => response.json()) as { readiness: { entryEnabled: boolean } }).readiness.entryEnabled).toBe(false)
    expect((await request(`${basePath}/resume`, { method: 'POST', headers: ownerHeaders })).status).toBe(200)
    db.sqlite.prepare('UPDATE broker_snapshots SET observed_at=? WHERE account_id=?').run(new Date(now - 60_000).toISOString(), live.accountId)
    expect((await request(connectorPath, { headers: liveHeaders }).then((response) => response.json()) as { readiness: { entryEnabled: boolean } }).readiness.entryEnabled).toBe(false)
    expect((await request(amountPath, { method: 'PUT', headers: ownerHeaders, body: JSON.stringify({ amount: '5.00' }) })).status).toBe(409)
    expect((await request(`/api/broker/devices/${live.deviceId}`, { method: 'DELETE', headers: ownerHeaders })).status).toBe(200)
    expect((await request(connectorPath, { headers: liveHeaders })).status).toBe(401)
  })

  it('stores one website review selection for an owned paired DEMO account', async () => {
    const { request, ownerHeaders } = setup()
    const codeResponse = await request('/api/broker/pairing-codes', { method: 'POST', headers: ownerHeaders, body: '{}' })
    const { code } = await codeResponse.json() as { code: string }
    const pair = await request('/api/connector/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name: 'Windows PC' }) })
    const { token, deviceId } = await pair.json() as { token: string; deviceId: string }
    await request('/api/connector/snapshot', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(snapshot()) })
    const accounts = await request('/api/broker/accounts', { headers: ownerHeaders }).then((response) => response.json()) as { accounts: Array<{ id: string }> }
    const path = `/api/broker/accounts/${accounts.accounts[0].id}/research-selection`

    expect((await request(path, { headers: ownerHeaders }).then((response) => response.json()) as { selection: unknown }).selection).toBeNull()
    expect((await request(path, { method: 'POST', headers: ownerHeaders, body: JSON.stringify({ strategyId: 'breakout_v1' }) })).status).toBe(200)
    expect((await request(path, { headers: ownerHeaders }).then((response) => response.json()) as { selection: { strategyId: string } }).selection.strategyId).toBe('breakout_v1')
    expect((await request(path, { method: 'POST', headers: ownerHeaders, body: JSON.stringify({ strategyId: 'momentum_v1' }) })).status).toBe(200)
    const selected = await request(path, { headers: ownerHeaders }).then((response) => response.json()) as { selection: { strategyId: string; selectedAt: number } }
    expect(selected.selection.strategyId).toBe('momentum_v1')
    expect(selected.selection.selectedAt).toBeGreaterThan(0)
    expect((await request(`/api/connector/demo/strategy?accountId=${accounts.accounts[0].id}`, { headers: { authorization: `Bearer ${token}` } }).then((response) => response.json()) as { strategy: unknown }).strategy).toBeNull()
    expect((await request(path, { method: 'POST', headers: ownerHeaders, body: JSON.stringify({ strategyId: 'unknown_v1' }) })).status).toBe(400)
    expect((await request(path, { method: 'POST', headers: { ...ownerHeaders, cookie: 'session=other' }, body: JSON.stringify({ strategyId: 'breakout_v1' }) })).status).toBe(404)
    expect((await request(path, { method: 'POST', headers: { ...ownerHeaders, origin: 'https://evil.example' }, body: JSON.stringify({ strategyId: 'breakout_v1' }) })).status).toBe(403)
    expect((await request(path, { method: 'DELETE', headers: ownerHeaders })).status).toBe(200)
    expect((await request(path, { headers: ownerHeaders }).then((response) => response.json()) as { selection: unknown }).selection).toBeNull()

    const liveCodeResponse = await request('/api/broker/pairing-codes', { method: 'POST', headers: ownerHeaders, body: '{}' })
    const { code: liveCode } = await liveCodeResponse.json() as { code: string }
    const livePair = await request('/api/connector/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: liveCode, name: 'Live PC' }) })
    const { token: liveToken } = await livePair.json() as { token: string }
    const liveSnapshot = snapshot()
    liveSnapshot.account.environment = 'LIVE'
    liveSnapshot.account.login = '67890'
    await request('/api/connector/snapshot', { method: 'POST', headers: { authorization: `Bearer ${liveToken}`, 'content-type': 'application/json' }, body: JSON.stringify(liveSnapshot) })
    const allAccounts = await request('/api/broker/accounts', { headers: ownerHeaders }).then((response) => response.json()) as { accounts: Array<{ id: string; environment: string }> }
    const livePath = `/api/broker/accounts/${allAccounts.accounts.find((account) => account.environment === 'LIVE')!.id}/research-selection`
    expect((await request(livePath, { method: 'POST', headers: ownerHeaders, body: JSON.stringify({ strategyId: 'breakout_v1' }) })).status).toBe(404)
    await request(`/api/broker/devices/${deviceId}`, { method: 'DELETE', headers: ownerHeaders })
    expect((await request(path, { headers: ownerHeaders })).status).toBe(404)
  })
  it('creates and activates only owned DEMO strategies for the bound connector', async () => {
    const { db, request, ownerHeaders } = setup()
    const codeResponse = await request('/api/broker/pairing-codes', { method: 'POST', headers: ownerHeaders, body: '{}' })
    const { code } = await codeResponse.json() as { code: string }
    const pair = await request('/api/connector/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name: 'Windows PC' }) })
    const { token } = await pair.json() as { token: string }
    const deviceHeaders = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
    await request('/api/connector/snapshot', { method: 'POST', headers: deviceHeaders, body: JSON.stringify(snapshot()) })
    const accounts = await request('/api/broker/accounts', { headers: ownerHeaders }).then((response) => response.json()) as { accounts: Array<{ id: string; demoDailyEntryLimit: number }> }
    const accountId = accounts.accounts[0].id
    const basePath = `/api/broker/accounts/${accountId}/strategies`
    const limitPath = `/api/broker/accounts/${accountId}/demo-entry-limit`
    const saveLimit = (limit: unknown, headers: HeadersInit = ownerHeaders) => request(limitPath, { method: 'PUT', headers, body: JSON.stringify({ dailyEntryLimit: limit }) })
    expect(accounts.accounts[0].demoDailyEntryLimit).toBe(2)
    for (const invalid of [0, 6, 2.5, '3', true, null]) expect((await saveLimit(invalid)).status).toBe(400)
    expect((await saveLimit(3, { ...ownerHeaders, cookie: 'session=other' })).status).toBe(404)
    expect((await saveLimit(3)).status).toBe(200)
    expect((await request(`/api/connector/demo/strategy?accountId=${accountId}`, { headers: deviceHeaders }).then((response) => response.json()) as { strategy: unknown }).strategy).toBeNull()
    const config = { type: 'sweep_fvg_v1', symbol: 'EURUSD', sweepLookback: 8, displacementAtr: 1.2, minGapAtr: 0.1, rewardRisk: 2 }
    expect((await request(basePath, { method: 'POST', headers: ownerHeaders, body: JSON.stringify({ name: 'Invalid', config: { ...config, symbol: 'USDJPY' } }) })).status).toBe(400)
    expect((await request(basePath, { method: 'POST', headers: { ...ownerHeaders, cookie: 'session=other' }, body: JSON.stringify({ name: 'Other owner', config }) })).status).toBe(404)
    const created = await request(basePath, { method: 'POST', headers: ownerHeaders, body: JSON.stringify({ name: 'Sweep test', config }) })
    expect(created.status).toBe(201)
    const { id } = await created.json() as { id: string }
    expect((await request(`${basePath}/${id}/activate`, { method: 'POST', headers: { ...ownerHeaders, cookie: 'session=other' } })).status).toBe(404)
    expect((await request(`${basePath}/${id}/activate`, { method: 'POST', headers: ownerHeaders })).status).toBe(200)
    const active = await request(`/api/connector/demo/strategy?accountId=${accountId}`, { headers: deviceHeaders }).then((response) => response.json()) as { strategy: { id: string; config: typeof config } }
    expect(active.strategy).toMatchObject({ id, config, dailyEntryLimit: 3 })
    const saveBudget = (budgetCents: unknown) => request(limitPath, { method: 'PUT', headers: ownerHeaders, body: JSON.stringify({ dailyEntryLimit: 3, budgetCents }) })
    for (const invalid of [0, -1, true, '42', 1.5]) expect((await saveBudget(invalid)).status).toBe(400)
    expect((await saveBudget(987801)).status).toBe(409)
    expect(await (await saveBudget(50000)).json()).toMatchObject({ budgetCents: 50000 })
    await saveLimit(4)
    await request('/api/connector/snapshot', { method: 'POST', headers: deviceHeaders, body: JSON.stringify(snapshot()) })
    const strategyPath = `/api/connector/demo/strategy?accountId=${accountId}`
    expect((await request(strategyPath, { headers: deviceHeaders })).status).toBe(426)
    expect(await (await request(strategyPath + '&budget=1', { headers: deviceHeaders })).json()).toMatchObject({ strategy: { budgetCents: 50000, dailyEntryLimit: 4 } })
    expect(await (await request('/api/broker/accounts', { headers: ownerHeaders })).json()).toMatchObject({ accounts: [{ demoBudgetCents: 50000, balance: 10000 }] })
    db.sqlite.exec('UPDATE broker_snapshots SET balance=0')
    expect((await saveBudget(100)).status).toBe(409)
    db.sqlite.exec("UPDATE broker_snapshots SET balance=10000, observed_at='2020-01-01T00:00:00.000Z'")
    expect((await saveBudget(100)).status).toBe(409)
    expect(await (await saveBudget(null)).json()).toMatchObject({ budgetCents: null })
    expect((await request(`${basePath}/deactivate`, { method: 'POST', headers: ownerHeaders })).status).toBe(200)
    expect((await request(`/api/connector/demo/strategy?accountId=${accountId}`, { headers: deviceHeaders }).then((response) => response.json()) as { strategy: unknown }).strategy).toBeNull()
  })
  it('denies unsigned and cross-origin browser requests', async () => {
    const { request, ownerHeaders } = setup()
    expect((await request('/api/broker/devices')).status).toBe(401)
    expect((await request('/api/broker/devices', { headers: { cookie: 'session=unverified' } })).status).toBe(200)
    expect((await request('/api/broker/devices', { headers: { cookie: 'session=other' } })).status).toBe(200)
    expect((await request('/api/broker/pairing-codes', { method: 'POST', headers: { ...ownerHeaders, origin: 'https://evil.example' }, body: '{}' })).status).toBe(403)
    expect((await request('/api/connector/snapshot', { method: 'POST', body: '{}' })).status).toBe(401)
    expect((await request('/api/broker/ai-capabilities', { headers: ownerHeaders }).then((response) => response.json()) as { available: boolean }).available).toBe(false)
  })

  it('pairs once, binds one account, exposes its snapshot, and revokes the device', async () => {
    const { request, ownerHeaders } = setup()
    const codeResponse = await request('/api/broker/pairing-codes', { method: 'POST', headers: ownerHeaders, body: '{}' })
    expect(codeResponse.status).toBe(201)
    const { code } = await codeResponse.json() as { code: string }
    expect(code).toMatch(/^[A-Z2-9]{20}$/)
    const pair = await request('/api/connector/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name: 'Windows PC' }) })
    expect(pair.status).toBe(201)
    const { token, deviceId } = await pair.json() as { token: string; deviceId: string }
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect((await request('/api/connector/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name: 'Replay' }) })).status).toBe(401)

    const bearerHeaders = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
    expect((await request('/api/connector/status', { method: 'POST', body: JSON.stringify({ state: 'MCP_OFFLINE' }) })).status).toBe(401)
    expect((await request('/api/connector/status', { method: 'POST', headers: bearerHeaders, body: JSON.stringify({ state: 'SYNCED' }) })).status).toBe(400)
    expect((await request('/api/connector/status', { method: 'POST', headers: bearerHeaders, body: JSON.stringify({ state: 'MCP_OFFLINE' }) })).status).toBe(200)
    expect((await request('/api/connector/status', { method: 'POST', headers: bearerHeaders, body: JSON.stringify({ state: 'MCP_OFFLINE' }) })).status).toBe(200)
    const offlineDevices = await request('/api/broker/devices', { headers: ownerHeaders })
    expect((await offlineDevices.json() as { devices: Array<{ lastState: string }> }).devices[0].lastState).toBe('MCP_OFFLINE')
    const upload = await request('/api/connector/snapshot', { method: 'POST', headers: bearerHeaders, body: JSON.stringify(snapshot()) })
    expect(upload.status).toBe(200)
    const accounts = await request('/api/broker/accounts', { headers: ownerHeaders })
    expect(accounts.status).toBe(200)
    const accountList = (await accounts.json() as { accounts: Array<{ id: string; balance: number; marginUsed: number; marginFree: number; floatingProfit: number; positions: Array<{ ticket: string }>; stale: boolean }> }).accounts
    expect(accountList[0]).toMatchObject({ name: 'Jane Trader', balance: 10000, marginUsed: 120, marginFree: 9878, floatingProfit: -2, positions: [{ ticket: '42' }], stale: false })
    expect((await request('/api/broker/devices', { headers: ownerHeaders }).then((response) => response.json()) as { devices: Array<{ accountName: string }> }).devices[0].accountName).toBe('Jane Trader')
    const eventsPath = `/api/broker/devices/${deviceId}/events`
    expect((await request(eventsPath, { headers: { cookie: 'session=other' } })).status).toBe(404)
    const events = await request(eventsPath, { headers: ownerHeaders })
    expect((await events.json() as { events: Array<{ state: string }> }).events.map((event) => event.state)).toEqual(['SYNCED', 'MCP_OFFLINE', 'PAIRED'])
    const questionPath = `/api/broker/accounts/${accountList[0].id}/questions`
    expect((await request(questionPath, { method: 'POST', headers: { ...ownerHeaders, cookie: 'session=other' }, body: JSON.stringify({ question: 'balance' }) })).status).toBe(404)
    const answerResponse = await request(questionPath, { method: 'POST', headers: ownerHeaders, body: JSON.stringify({ question: 'What is my balance?' }) })
    expect(answerResponse.status).toBe(200)
    expect((await answerResponse.json() as { answer: string; mode: string })).toMatchObject({ mode: 'BROKER_READ_ONLY', answer: expect.stringContaining('$10,000.00') })
    const marginResponse = await request(questionPath, { method: 'POST', headers: ownerHeaders, body: JSON.stringify({ question: 'What is my free margin?' }) })
    expect((await marginResponse.json() as { answer: string }).answer).toContain('$9,878.00')

    const renamed = snapshot()
    renamed.account.name = 'Jane New Name'
    expect((await request('/api/connector/snapshot', { method: 'POST', headers: bearerHeaders, body: JSON.stringify(renamed) })).status).toBe(200)
    expect((await request('/api/broker/accounts', { headers: ownerHeaders }).then((response) => response.json()) as { accounts: Array<{ name: string }> }).accounts[0].name).toBe('Jane New Name')

    const switched = snapshot()
    switched.account.login = '98765'
    expect((await request('/api/connector/snapshot', { method: 'POST', headers: bearerHeaders, body: JSON.stringify(switched) })).status).toBe(409)
    expect((await request(`/api/broker/devices/${deviceId}`, { method: 'DELETE', headers: ownerHeaders })).status).toBe(200)
    expect((await request('/api/connector/snapshot', { method: 'POST', headers: bearerHeaders, body: JSON.stringify(snapshot()) })).status).toBe(401)
    expect((await request('/api/connector/status', { method: 'POST', headers: bearerHeaders, body: JSON.stringify({ state: 'MCP_ERROR' }) })).status).toBe(401)
  })

  it('lets a connector sign itself out and rejects its old token', async () => {
    const { request, ownerHeaders } = setup()
    const codeResponse = await request('/api/broker/pairing-codes', { method: 'POST', headers: ownerHeaders, body: '{}' })
    const { code } = await codeResponse.json() as { code: string }
    const pair = await request('/api/connector/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name: 'Windows PC' }) })
    const { token } = await pair.json() as { token: string }
    const bearerHeaders = { authorization: `Bearer ${token}` }
    expect((await request('/api/connector/sign-out', { method: 'POST' })).status).toBe(401)
    const signedOut = await request('/api/connector/sign-out', { method: 'POST', headers: bearerHeaders })
    expect(signedOut.status).toBe(200)
    expect(await signedOut.json()).toEqual({ signedOut: true })
    expect((await request('/api/connector/snapshot', { method: 'POST', headers: bearerHeaders, body: JSON.stringify(snapshot()) })).status).toBe(401)
    expect((await request('/api/connector/sign-out', { method: 'POST', headers: bearerHeaders })).status).toBe(401)
    const devices = await request('/api/broker/devices', { headers: ownerHeaders })
    expect((await devices.json() as { devices: Array<{ revokedAt: number | null }> }).devices[0].revokedAt).not.toBeNull()
  })

  it('rejects expired pairing codes', async () => {
    const { db, request, ownerHeaders } = setup()
    const response = await request('/api/broker/pairing-codes', { method: 'POST', headers: ownerHeaders, body: '{}' })
    const { code } = await response.json() as { code: string }
    db.sqlite.exec('UPDATE connector_pairing_codes SET expires_at=0')
    expect((await request('/api/connector/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name: 'Late' }) })).status).toBe(401)
  })

  it('classifies an owned broker question with a bounded server-side provider request', async () => {
    const { db, request, ownerHeaders } = setup({ BROKER_AI_PROVIDER: 'openai', BROKER_AI_MODEL: 'gpt-test', OPENAI_API_KEY: 'test-only-key' })
    const codeResponse = await request('/api/broker/pairing-codes', { method: 'POST', headers: ownerHeaders, body: '{}' })
    const { code } = await codeResponse.json() as { code: string }
    const pair = await request('/api/connector/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name: 'Windows PC' }) })
    const { token } = await pair.json() as { token: string }
    await request('/api/connector/snapshot', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(snapshot()) })
    const accountResponse = await request('/api/broker/accounts', { headers: ownerHeaders })
    const { accounts } = await accountResponse.json() as { accounts: Array<{ id: string }> }
    const path = `/api/broker/accounts/${accounts[0].id}/ai-questions`
    expect((await request('/api/broker/ai-capabilities', { headers: ownerHeaders }).then((response) => response.json()) as { available: boolean }).available).toBe(true)
    expect((await request(path, { method: 'POST', headers: { ...ownerHeaders, cookie: 'session=other' }, body: JSON.stringify({ question: 'How much is in my account?' }) })).status).toBe(404)
    const provider = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      id: 'provider-1', status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '{"intent":"BALANCE","symbol":null}' }] }], usage: { input_tokens: 12, output_tokens: 5 },
    }), { status: 200 }))
    try {
      const response = await request(path, { method: 'POST', headers: ownerHeaders, body: JSON.stringify({ question: 'How much is in my account?' }) })
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ supported: true, classification: 'AI_INTENT', answer: expect.stringContaining('$10,000.00'), classifier: { provider: 'openai', model: 'gpt-test' } })
      const blocked = await request(path, { method: 'POST', headers: ownerHeaders, body: JSON.stringify({ question: 'Place a trade now' }) })
      expect((await blocked.json() as { supported: boolean; classification: string })).toMatchObject({ supported: false, classification: 'UNAVAILABLE' })
      expect(provider).toHaveBeenCalledTimes(1)
      db.sqlite.prepare('UPDATE broker_ai_daily_usage SET request_count=30 WHERE owner_id=? AND day_utc=?').run('owner-a', new Date().toISOString().slice(0, 10))
      expect((await request(path, { method: 'POST', headers: ownerHeaders, body: JSON.stringify({ question: 'How much is in my account?' }) })).status).toBe(429)
      expect(provider).toHaveBeenCalledTimes(1)
    } finally { provider.mockRestore() }
  })

  it('isolates two users who pair separate connectors and broker accounts', async () => {
    const { request, ownerHeaders } = setup()
    const otherHeaders = { ...ownerHeaders, cookie: 'session=other' }
    async function pair(headers: typeof ownerHeaders, login: string) {
      const codeResponse = await request('/api/broker/pairing-codes', { method: 'POST', headers, body: '{}' })
      expect(codeResponse.status).toBe(201)
      const { code } = await codeResponse.json() as { code: string }
      const paired = await request('/api/connector/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name: 'Windows PC' }) })
      expect(paired.status).toBe(201)
      const { token, deviceId } = await paired.json() as { token: string; deviceId: string }
      const account = snapshot()
      account.account.login = login
      expect((await request('/api/connector/snapshot', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(account) })).status).toBe(200)
      return { token, deviceId }
    }
    const a = await pair(ownerHeaders, '11111')
    const b = await pair(otherHeaders, '22222')
    const accountsA = await request('/api/broker/accounts', { headers: ownerHeaders }).then(r => r.json()) as { accounts: Array<{ id: string; login: string }> }
    const accountsB = await request('/api/broker/accounts', { headers: otherHeaders }).then(r => r.json()) as { accounts: Array<{ id: string; login: string }> }
    expect(accountsA.accounts.map(a => a.login)).toEqual(['11111'])
    expect(accountsB.accounts.map(a => a.login)).toEqual(['22222'])
    expect((await request(`/api/broker/devices/${a.deviceId}`, { method: 'DELETE', headers: otherHeaders })).status).toBe(404)
    expect((await request(`/api/broker/devices/${a.deviceId}/events`, { headers: otherHeaders })).status).toBe(404)
    expect((await request(`/api/broker/accounts/${accountsA.accounts[0].id}/questions`, { method: 'POST', headers: otherHeaders, body: JSON.stringify({ question: 'What is my balance?' }) })).status).toBe(404)
    expect((await request(`/api/broker/accounts/${accountsA.accounts[0].id}/ai-questions`, { method: 'POST', headers: otherHeaders, body: JSON.stringify({ question: 'What is my balance?' }) })).status).toBe(404)
    expect((await request('/api/connector/snapshot', { method: 'POST', headers: { authorization: `Bearer ${b.token}` }, body: JSON.stringify({ ...snapshot(), account: { ...snapshot().account, login: '11111' } }) })).status).toBe(409)
  })

  it('requires a fresh bound demo snapshot and records the AI opinion', async () => {
    const { db, request, ownerHeaders } = setup({ AI_PROVIDER: 'groq', AI_MODEL: 'openai/gpt-oss-20b', GROQ_API_KEY: 'test-only-key' })
    const codeResponse = await request('/api/broker/pairing-codes', { method: 'POST', headers: ownerHeaders, body: '{}' })
    const { code } = await codeResponse.json() as { code: string }
    const pair = await request('/api/connector/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name: 'Demo PC' }) })
    const { token, deviceId } = await pair.json() as { token: string; deviceId: string }
    const bearerHeaders = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
    const current = snapshot()
    current.positions = []
    expect((await request('/api/connector/snapshot', { method: 'POST', headers: bearerHeaders, body: JSON.stringify(current) })).status).toBe(200)
    const { accounts } = await (await request('/api/broker/accounts', { headers: ownerHeaders })).json() as { accounts: Array<{ id: string }> }
    const strategyPath = `/api/broker/accounts/${accounts[0].id}/strategies`
    const createdStrategy = await request(strategyPath, { method: 'POST', headers: ownerHeaders, body: JSON.stringify({ name: 'AI test setup', config: { type: 'sweep_fvg_v1', symbol: 'EURUSD', sweepLookback: 8, displacementAtr: 1.2, minGapAtr: 0.1, rewardRisk: 2 } }) })
    const strategyId = (await createdStrategy.json() as { id: string }).id
    await request(`${strategyPath}/${strategyId}/activate`, { method: 'POST', headers: ownerHeaders })
    const bars = Array.from({ length: 20 }, (_, index) => ({ time: new Date(Date.now() - (21 - index) * 60_000).toISOString(), open: 1.1, high: 1.101, low: 1.099, close: 1.1 }))
    const body = { accountId: accounts[0].id, strategyId, snapshotId: current.observedAt, setupTime: new Date(Date.now() - 60_000).toISOString(), candidate: { symbol: 'EURUSD', direction: 'BUY', entry: 1.1, stop: 1.095, target: 1.11, strategyVersion: '0.1.0' }, marketSnapshot: { signalBars: bars, higherBars: bars } }
    expect((await request('/api/connector/demo/opinion', { method: 'POST', body: JSON.stringify(body) })).status).toBe(401)
    expect((await request('/api/connector/demo/opinion', { method: 'POST', headers: bearerHeaders, body: JSON.stringify({ ...body, snapshotId: 'stale' }) })).status).toBe(409)
    db.sqlite.exec('UPDATE broker_snapshots SET balance=0')
    expect((await request('/api/connector/demo/opinion', { method: 'POST', headers: bearerHeaders, body: JSON.stringify(body) })).status).toBe(409)
    db.sqlite.exec('UPDATE broker_snapshots SET balance=10000')
    const provider = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      id: 'ai-1', choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ decision: 'BUY', symbol: 'EURUSD', entry: 1.1, stop: 1.095, target: 1.11, rationale: 'Candidate confirmed', invalidation: 'Stop reached', modelScore: 0.7 }) } }],
      usage: { prompt_tokens: 200, completion_tokens: 30 },
    }), { status: 200 }))
    try {
      const response = await request('/api/connector/demo/opinion', { method: 'POST', headers: bearerHeaders, body: JSON.stringify(body) })
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ approved: true, decision: 'BUY', symbol: 'EURUSD', provider: 'groq' })
      expect(db.sqlite.prepare('SELECT side,provider FROM broker_demo_decisions').get()).toMatchObject({ side: 'BUY', provider: 'groq' })
      expect(provider).toHaveBeenCalledTimes(1)
    } finally { provider.mockRestore() }
    expect((await request(`/api/broker/devices/${deviceId}`, { method: 'DELETE', headers: ownerHeaders })).status).toBe(200)
    expect((await request('/api/connector/demo/opinion', { method: 'POST', headers: bearerHeaders, body: JSON.stringify(body) })).status).toBe(401)
  })
})
