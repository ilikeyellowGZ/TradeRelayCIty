// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { DemoStrategiesPage } from './DemoStrategiesPage'

const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)
afterEach(() => { cleanup(); vi.clearAllMocks() })

it('shows a paired LIVE account as read only without DEMO strategy controls', async () => {
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ accounts: [{
    id: 'live-1', broker: 'Broker', server: 'Live', login: '12345', environment: 'LIVE',
    observedAt: '2026-11-19T10:00:00.000Z', stale: true, currency: 'EUR', balance: 125,
  }] }) })

  render(<DemoStrategiesPage />)

  expect(await screen.findByRole('heading', { name: 'Live accounts are read only' })).toBeTruthy()
  expect(screen.getByText(/LIVE · Login 12345/)).toBeTruthy()
  expect(screen.getByText(/Automatic live orders are unavailable/)).toBeTruthy()
  expect(screen.getByText('125.00 EUR')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Save strategy draft' })).toBeNull()
  expect(screen.queryByLabelText('Maximum DEMO entries per UTC day')).toBeNull()
  expect(fetchMock).toHaveBeenCalledWith('/api/broker/accounts', { cache: 'no-store' })
  expect(screen.getByRole('combobox', { name: 'Trading account' })).toBeTruthy()
})

it('shows synced DEMO funds, validates a smaller budget and isolates it by account', async () => {
  const accounts = [1, 2].map(id => ({
    id: `demo-${id}`, environment: 'DEMO', broker: 'Test', server: 'Practice', login: String(id),
    currency: 'USD', balance: id === 1 ? 5000 : 0, equity: 4900, marginFree: 4500,
    observedAt: new Date().toISOString(), stale: false, demoDailyEntryLimit: 2, demoBudgetCents: null,
  }))
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => ({
    ok: true, json: async () => url === '/api/broker/accounts' ? { accounts } : init?.method === 'PUT'
      ? JSON.parse(String(init.body)) : url.endsWith('/research-selection') ? { selection: null } : { strategies: [] },
  }))
  render(<DemoStrategiesPage />)
  expect(await screen.findByText('5,000.00 USD')).toBeTruthy()
  const input = () => screen.getByLabelText<HTMLInputElement>('DEMO amount to use (USD)')
  fireEvent.change(input(), { target: { value: '4501' } })
  expect(input().validity.rangeOverflow).toBe(true)
  fireEvent.change(input(), { target: { value: '250.01' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save DEMO limits' }))
  expect(await screen.findByText(/DEMO limits saved/i)).toBeTruthy()
  expect(fetchMock).toHaveBeenCalledWith('/api/broker/accounts/demo-1/demo-entry-limit', expect.objectContaining({
    body: JSON.stringify({ dailyEntryLimit: 2, budgetCents: 25001 }),
  }))
  const account = screen.getByRole('combobox', { name: 'Trading account' })
  fireEvent.change(account, { target: { value: 'demo-2' } })
  expect(input().disabled).toBe(true)
  expect(input().value).toBe('')
  expect(screen.getByText(/positive balance/i)).toBeTruthy()
  fireEvent.change(account, { target: { value: 'demo-1' } })
  expect(input().value).toBe('250.01')
})

it('explains and saves the daily entry limit for the selected DEMO account', async () => {
  const accounts = [1, 2].map((id) => ({
    id: `demo-${id}`, broker: 'FxPro', server: 'Demo', login: `${id}`, environment: 'DEMO',
    observedAt: null, stale: true, demoDailyEntryLimit: id,
  }))
  fetchMock.mockImplementation(async (url: string) => ({
    ok: true,
    json: async () => url === '/api/broker/accounts' ? { accounts } : url.endsWith('/demo-entry-limit') ? { dailyEntryLimit: 3 }
      : url.endsWith('/research-selection') ? { selection: null } : { strategies: [] },
  }))

  render(<DemoStrategiesPage />)

  const getLimit = () => screen.getByLabelText<HTMLSelectElement>('Maximum DEMO entries per UTC day')
  await screen.findByLabelText('Maximum DEMO entries per UTC day')
  expect(getLimit().value).toBe('1')
  expect(screen.getByText(/manual entries count toward this limit/i)).toBeTruthy()
  fireEvent.change(getLimit(), { target: { value: '3' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save DEMO limits' }))
  expect(await screen.findByText(/DEMO limits saved/i)).toBeTruthy()
  expect(fetchMock).toHaveBeenCalledWith('/api/broker/accounts/demo-1/demo-entry-limit', expect.objectContaining({
    method: 'PUT', body: JSON.stringify({ dailyEntryLimit: 3 }),
  }))

  const account = screen.getByRole('combobox', { name: 'Trading account' })
  fireEvent.change(account, { target: { value: 'demo-2' } })
  expect(getLimit().value).toBe('2')
  fireEvent.change(account, { target: { value: 'demo-1' } })
  expect(getLimit().value).toBe('3')
})

it('switches the Trading workspace between a paired DEMO and LIVE account', async () => {
  const demo = { id: 'demo-1', name: 'Practice', broker: 'FxPro', server: 'Demo', login: '111', environment: 'DEMO', observedAt: '2026-12-03T10:00:00.000Z', stale: false }
  const live = { id: 'live-1', name: 'Funded', broker: 'FxPro', server: 'Live', login: '222', environment: 'LIVE', currency: 'USD', equity: 10000, observedAt: '2026-12-03T10:00:00.000Z', stale: false }
  fetchMock.mockImplementation(async (url: string) => ({
    ok: true,
    json: async () => url === '/api/broker/accounts' ? { accounts: [demo, live] } : url.endsWith('/live-controls') ? {
      account: live,
      controls: { enabled: false, paused: true, maxRiskBps: 50, maxDailyLossBps: 200, maxDrawdownBps: 1000, maxRiskAmountCents: null },
      readiness: { ready: false, entryEnabled: false, reasons: ['Broker validation pending.'] },
    } : url.endsWith('/research-selection') ? { selection: null } : { strategies: [] },
  }))
  render(<DemoStrategiesPage />)
  expect(await screen.findByRole('heading', { name: 'Saved strategies' })).toBeTruthy()
  fireEvent.change(screen.getByRole('combobox', { name: 'Trading account' }), { target: { value: live.id } })
  expect(await screen.findByRole('heading', { name: 'Maximum loss per trade' })).toBeTruthy()
  expect(screen.queryByRole('heading', { name: 'Saved strategies' })).toBeNull()
  expect((screen.getAllByRole('button', { name: 'Review on account' })[0] as HTMLButtonElement).disabled).toBe(true)
  fireEvent.change(screen.getByRole('combobox', { name: 'Trading account' }), { target: { value: demo.id } })
  expect(await screen.findByRole('heading', { name: 'Saved strategies' })).toBeTruthy()
  expect((screen.getAllByRole('button', { name: 'Review on account' })[0] as HTMLButtonElement).disabled).toBe(false)
})

it('explains that selected DEMO drafts require connector arming for orders', async () => {
  fetchMock.mockImplementation(async (url: string) => ({
    ok: true,
    json: async () => url === '/api/broker/accounts' ? { accounts: [{ id: 'demo-1', broker: 'FxPro', server: 'MT5 Demo', login: '12345', environment: 'DEMO', observedAt: '2026-12-03T10:00:00.000Z', stale: false }] }
      : url.endsWith('/research-selection') ? { selection: null } : { strategies: [] },
  }))

  render(<DemoStrategiesPage />)

  expect(await screen.findByRole('heading', { name: 'Saved strategies' })).toBeTruthy()
  expect(screen.getByText(/selecting a draft does not place an order/i)).toBeTruthy()
  expect(screen.getByText(/arm the windows connector/i)).toBeTruthy()
  expect(screen.getByText(/live entries remain disabled/i)).toBeTruthy()
})

it('shows all twelve research strategies and HOLD without a paired DEMO account', async () => {
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ accounts: [] }) })

  render(<DemoStrategiesPage />)

  const library = screen.getByRole('region', { name: 'Strategy library' })
  expect(within(library).getAllByText('Select for backtest')).toHaveLength(12)
  for (const name of ['Trend following', 'Range trading', 'Breakout', 'End-of-day breakout', 'Mean reversion', 'Momentum', 'News breakout', '50 EMA Pullback', 'Breakout and Retest', 'Daily RSI Divergence', 'Fibonacci Pullback', 'Scalping Preset']) {
    expect(within(library).getByText(name)).toBeTruthy()
  }
  expect(within(library).getByRole('button', { name: 'Select HOLD' }).getAttribute('aria-pressed')).toBe('true')
  expect(await screen.findByRole('heading', { name: 'Pair a DEMO account first' })).toBeTruthy()
  expect(within(library).queryByRole('button', { name: /activate/i })).toBeNull()
})

it('reveals the stored signal and exit rules for a selected strategy', async () => {
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ accounts: [] }) })

  render(<DemoStrategiesPage />)

  const news = screen.getByText('News breakout')
  fireEvent.click(news)
  expect(news.closest('details')?.open).toBe(true)
  const library = screen.getByRole('region', { name: 'Strategy library' })
  expect(within(library).getByText(/15 minutes before release/)).toBeTruthy()
  expect(within(library).getByText(/one entry per symbol per event/)).toBeTruthy()
  expect(within(library).getByText(/after 30 minutes/)).toBeTruthy()
})

it('opens an account review confirmation from one library action', async () => {
  fetchMock.mockImplementation(async (url: string) => ({
    ok: true,
    json: async () => url === '/api/broker/accounts' ? { accounts: [{ id: 'demo-1', broker: 'FxPro', server: 'MT5 Demo', login: '12345', environment: 'DEMO', observedAt: '2026-12-03T10:00:00.000Z', stale: false }] }
      : url.endsWith('/research-selection') ? { selection: null } : { strategies: [] },
  }))
  render(<DemoStrategiesPage />)
  const row = screen.getByText('Breakout').closest('.strategy-catalog-item')!
  const review = within(row as HTMLElement).getByRole('button', { name: 'Review on account' })
  await screen.findByRole('heading', { name: 'Saved strategies' })
  fireEvent.click(review)
  const dialog = await screen.findByRole('dialog')
  expect(dialog.textContent).toContain('Breakout')
  expect(dialog.textContent).toContain('FxPro')
  expect(dialog.textContent).toContain('Confirm selection')
  expect(fetchMock.mock.calls.every(([, init]) => !init?.method || init.method === 'GET')).toBe(true)
})

it('sorts by timeframe fit, filters compatible intervals, and selects both new choices', async () => {
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ accounts: [] }) })
  render(<DemoStrategiesPage />)
  const library = screen.getByRole('region', { name: 'Strategy library' })
  fireEvent.change(within(library).getByLabelText('Chart interval'), { target: { value: 'M5' } })
  const names = () => [...library.querySelectorAll('.strategy-catalog-name')].map((item) => item.textContent)
  expect(names()[0]).toBe('Scalping Preset')
  fireEvent.click(within(library).getByLabelText('Show compatible intervals only'))
  expect(names()).toEqual(['Scalping Preset'])
  fireEvent.click(within(library).getByText('Scalping Preset'))
  fireEvent.click(within(library).getByRole('button', { name: 'Select for backtest' }))
  expect(within(library).getByText(/Selected for backtest: Scalping Preset/)).toBeTruthy()
  fireEvent.click(within(library).getByLabelText('Show compatible intervals only'))
  fireEvent.change(within(library).getByLabelText('Chart interval'), { target: { value: 'H4' } })
  fireEvent.change(within(library).getByLabelText('Sort strategies'), { target: { value: 'complexity' } })
  expect(names()[0]).toBe('Trend following')
  fireEvent.click(within(library).getByText('Fibonacci Pullback'))
  const fibonacci = within(library).getByText('Fibonacci Pullback').closest('details')!
  fireEvent.click(within(fibonacci).getByRole('button', { name: 'Select for backtest' }))
  expect(within(library).getByText(/Selected for backtest: Fibonacci Pullback/)).toBeTruthy()
})
