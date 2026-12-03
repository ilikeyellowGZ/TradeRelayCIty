import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'

function migration(number: string): string {
  const name = {
    '0009': 'connector_pairing', '0010': 'broker_account_metrics', '0011': 'connector_status',
    '0012': 'broker_ai_usage', '0013': 'broker_demo_decisions', '0016': 'broker_demo_strategies',
    '0017': 'broker_research_selections', '0018': 'broker_live_controls',
    '0019': 'broker_account_name', '0020': 'live_risk_amount', '0021': 'activity_events',
  }[number as '0009']
  return readFileSync(new URL(`../../../../migrations/${number}_${name}.sql`, import.meta.url), 'utf8')
}

it('backfills retained activity and appends future state changes without exposing another owner', () => {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys=ON; CREATE TABLE "user" (id TEXT PRIMARY KEY); INSERT INTO "user" VALUES (\'a\'),(\'b\');')
  for (const number of ['0009', '0010', '0011', '0012', '0013', '0016', '0017', '0018', '0019', '0020']) db.exec(migration(number))
  db.prepare('INSERT INTO connector_devices(id,owner_id,name,token_digest,created_at) VALUES(?,?,?,?,?)').run('device-a', 'a', 'Owner PC', 'digest-a', 1000)
  db.prepare('INSERT INTO connector_devices(id,owner_id,name,token_digest,created_at) VALUES(?,?,?,?,?)').run('device-b', 'b', 'Other PC', 'digest-b', 1000)
  db.prepare('INSERT INTO connector_status_events(device_id,owner_id,state,recorded_at) VALUES(?,?,?,?)').run('device-a', 'a', 'PAIRED', 1100)
  db.prepare('INSERT INTO connector_status_events(device_id,owner_id,state,recorded_at) VALUES(?,?,?,?)').run('device-b', 'b', 'MCP_ERROR', 1200)
  db.prepare('INSERT INTO broker_accounts(id,owner_id,device_id,broker,server,login,environment,currency,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run('account-a', 'a', 'device-a', 'FxPro', 'Demo', '123', 'DEMO', 'USD', 1300, 1300)
  db.prepare('INSERT INTO broker_demo_decisions(id,owner_id,account_id,symbol,side,setup_time,provider,model,rationale,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run('decision-a', 'a', 'account-a', 'EURUSD', 'HOLD', '2026-12-03T10:00:00Z', 'test', 'test', 'No setup', 1400, 2000)
  db.exec(migration('0021'))
  const earlier = db.prepare('SELECT owner_id,kind,title FROM activity_events ORDER BY id').all() as Array<{ owner_id: string; kind: string; title: string }>
  expect(earlier.filter((row) => row.owner_id === 'a').map((row) => row.title)).toEqual(['Connector paired', 'MT5 account linked', 'DEMO candidate held'])
  expect(earlier.filter((row) => row.owner_id === 'b').map((row) => row.title)).toEqual(['MT5 read error'])
  db.prepare('INSERT INTO connector_status_events(device_id,owner_id,state,recorded_at) VALUES(?,?,?,?)').run('device-a', 'a', 'MCP_OFFLINE', 1500)
  db.prepare('INSERT INTO broker_snapshots(account_id,balance,equity,positions_json,observed_at,received_at) VALUES(?,?,?,?,?,?)').run('account-a', 10000, 9999, '[]', '2026-12-03T10:00:00Z', 1600)
  db.prepare('UPDATE broker_snapshots SET observed_at=?,received_at=? WHERE account_id=?').run('2026-12-03T10:00:15Z', 1700, 'account-a')
  db.prepare('INSERT INTO broker_demo_strategies(id,owner_id,account_id,name,config_json,active,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)').run('strategy-a', 'a', 'account-a', 'EURUSD sweep', '{}', 0, 1800, 1800)
  db.prepare('UPDATE broker_demo_strategies SET active=1,updated_at=? WHERE id=?').run(1900, 'strategy-a')
  const newEvents = db.prepare('SELECT kind,title FROM activity_events WHERE owner_id=? AND occurred_at>=? ORDER BY id').all('a', 1500) as Array<{ kind: string; title: string }>
  expect(newEvents).toEqual([
    { kind: 'connector', title: 'Connector offline' },
    { kind: 'snapshot', title: 'MT5 snapshot synced' },
    { kind: 'snapshot', title: 'MT5 snapshot synced' },
    { kind: 'strategy', title: 'DEMO strategy saved' },
    { kind: 'strategy', title: 'DEMO strategy activated' },
  ])
  db.prepare('INSERT INTO broker_live_controls(account_id,owner_id,updated_at) VALUES(?,?,?)').run('account-a', 'a', 2000)
  db.prepare('UPDATE broker_live_controls SET max_risk_amount_cents=?,updated_at=? WHERE account_id=?').run(999, 2100, 'account-a')
  expect(db.prepare('SELECT title,detail FROM activity_events WHERE owner_id=? AND kind=? ORDER BY id DESC LIMIT 2').all('a', 'risk')).toMatchObject([
    { title: 'LIVE loss cap updated', detail: expect.stringContaining('loss cap 9.99 USD') },
    { title: 'LIVE risk settings created' },
  ])
  db.close()
})
