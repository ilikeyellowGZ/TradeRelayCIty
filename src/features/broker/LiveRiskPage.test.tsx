// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { LiveRiskPage } from './LiveRiskPage'

const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)
afterEach(() => { cleanup(); vi.clearAllMocks() })

const state = {
  account: { id: 'live-1', name: null, broker: 'Example Broker', server: 'Live-01', login: '32145', environment: 'LIVE', currency: 'USD', equity: 10000, observedAt: '2026-12-03T10:00:00.000Z' },
  controls: { enabled: false, paused: true, maxRiskBps: 50, maxDailyLossBps: 200, maxDrawdownBps: 1000, maxRiskAmountCents: null },
  readiness: { ready: false, entryEnabled: false, reasons: ['Verified DEMO fill and LIVE broker readiness are pending.', 'LIVE trading is not enabled for this account.', 'LIVE trading is paused.'] },
}

it('shows exact LIVE identity, readiness and bounded limits while activation is blocked', async () => {
  fetchMock.mockImplementation(async (url: string) => ({
    ok: true,
    json: async () => url === '/api/broker/accounts' ? { accounts: [state.account] } : state,
  }))
  render(<LiveRiskPage />)
  expect(await screen.findByText('Example Broker')).toBeTruthy()
  expect(screen.getAllByText(/Live-01/).length).toBeGreaterThan(0)
  expect(screen.getAllByText(/32145/).length).toBeGreaterThan(0)
  expect(screen.getByText(/Verified DEMO fill/)).toBeTruthy()
  expect(screen.getByRole('spinbutton', { name: /Maximum risk per trade/ }).getAttribute('max')).toBe('50')
  expect(screen.getByRole('spinbutton', { name: /Maximum daily loss/ }).getAttribute('max')).toBe('200')
  expect(screen.getByRole('spinbutton', { name: /Maximum drawdown/ }).getAttribute('max')).toBe('1000')
  expect(screen.getByRole('spinbutton', { name: /Maximum loss amount \(USD\)/ })).toBeTruthy()
  expect((screen.getByRole('button', { name: 'Enable LIVE permission' }) as HTMLButtonElement).disabled).toBe(true)
  expect(screen.queryByRole('button', { name: /place order|submit order/i })).toBeNull()
})

it('saves the user selected maximum loss for the selected LIVE account', async () => {
  const saved = { ...state, controls: { ...state.controls, maxRiskAmountCents: 2500 } }
  fetchMock.mockImplementation(async (url: string) => ({ ok: true, json: async () => url === '/api/broker/accounts' ? { accounts: [state.account] } : url.endsWith('/live-risk-amount') ? saved : state }))
  render(<LiveRiskPage />)
  fireEvent.change(await screen.findByRole('spinbutton', { name: /Maximum loss amount \(USD\)/ }), { target: { value: '25.00' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save maximum loss' }))
  expect(await screen.findByText(/Maximum loss amount saved/)).toBeTruthy()
  expect(fetchMock).toHaveBeenCalledWith('/api/broker/accounts/live-1/live-risk-amount', expect.objectContaining({ method: 'PUT', body: '{"amount":"25.00"}' }))
})

it('saves limits without enabling and supports pausing an enabled account', async () => {
  const enabled = { ...state, controls: { ...state.controls, enabled: true, paused: false }, readiness: { ready: true, entryEnabled: true, reasons: [] } }
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => ({
    ok: true,
    json: async () => url === '/api/broker/accounts' ? { accounts: [state.account] } : init?.method === 'POST' && url.endsWith('/pause') ? { ...enabled, controls: { ...enabled.controls, paused: true } } : enabled,
  }))
  render(<LiveRiskPage />)
  fireEvent.change(await screen.findByRole('spinbutton', { name: /Maximum risk per trade/ }), { target: { value: '25' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save limits' }))
  expect(await screen.findByText(/Limits saved/)).toBeTruthy()
  expect(fetchMock).toHaveBeenCalledWith('/api/broker/accounts/live-1/live-controls', expect.objectContaining({ method: 'PUT', body: expect.stringContaining('"maxRiskBps":25') }))
  fireEvent.click(screen.getByRole('button', { name: 'Pause LIVE permission' }))
  expect(fetchMock).toHaveBeenCalledWith('/api/broker/accounts/live-1/live-controls/pause', expect.objectContaining({ method: 'POST' }))
})
