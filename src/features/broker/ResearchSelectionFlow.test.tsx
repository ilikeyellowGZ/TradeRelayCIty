// @vitest-environment jsdom
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ResearchSelectionFlow } from './ResearchSelectionFlow'

const account = { id: 'demo-1', name: 'Jane Trader', broker: 'FxPro', server: 'MT5 Demo', login: '12345', environment: 'DEMO' as const }
const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

function Harness() {
  const [pending, setPending] = useState<string | null>(null)
  return <>
    <button onClick={() => setPending('breakout_v1')}>Review on account</button>
    <ResearchSelectionFlow accounts={[account]} accountId={account.id} onAccountChange={() => {}} pendingStrategyId={pending} onDismiss={() => setPending(null)} />
  </>
}

afterEach(() => { cleanup(); vi.clearAllMocks() })

it('explains a strategy and account before confirmation, then shows and closes the saved selection', async () => {
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => ({
    ok: true,
    json: async () => init?.method === 'POST' ? { selection: { strategyId: 'breakout_v1', selectedAt: 1785758400000 } }
      : init?.method === 'DELETE' ? { selection: null } : { selection: null },
  }))
  render(<Harness />)
  fireEvent.click(screen.getByRole('button', { name: 'Review on account' }))
  const dialog = await screen.findByRole('dialog')
  expect(dialog.textContent).toContain('Breakout')
  expect(dialog.textContent).toContain('FxPro')
  expect(dialog.textContent).toContain('Jane Trader')
  expect(dialog.textContent).toContain('MT5 Demo')
  expect(dialog.textContent).toContain('12345')
  expect(dialog.textContent).toContain('Signal')
  expect(dialog.textContent).toContain('Stop')
  expect(dialog.textContent).toContain('Exit')
  expect(dialog.textContent).toContain('Required data')
  expect(dialog.textContent).toContain('no MT5 order')
  expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0)

  fireEvent.click(screen.getByRole('button', { name: 'Confirm selection' }))
  expect(await screen.findByText('Selected for review · orders disabled')).toBeTruthy()
  const card = screen.getByRole('region', { name: 'Selected research strategy' })
  expect(card.textContent).toContain('FxPro')
  expect(card.textContent).toContain('Jane Trader')
  expect(card.textContent).toContain('MT5 Demo')
  expect(card.textContent).toContain('12345')
  expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)

  fireEvent.click(screen.getByRole('button', { name: 'Close strategy' }))
  await waitFor(() => expect(card.textContent).toContain('No strategy selected for this DEMO account'))
  expect(screen.queryByRole('button', { name: 'Close strategy' })).toBeNull()
  expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(1)
})

it('cancels without saving', async () => {
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ selection: null }) })
  render(<Harness />)
  fireEvent.click(screen.getByRole('button', { name: 'Review on account' }))
  await screen.findByRole('dialog')
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0)
})

it('loads a saved selection and never shows it under another account', async () => {
  const other = { ...account, id: 'demo-2', login: '67890' }
  fetchMock.mockImplementation(async (url: string) => ({ ok: true, json: async () => ({
    selection: url.includes('demo-1') ? { strategyId: 'breakout_v1', selectedAt: 1785758400000 } : null,
  }) }))
  function SwitchHarness() {
    const [accountId, setAccountId] = useState(account.id)
    return <><button onClick={() => setAccountId(other.id)}>Switch account</button><ResearchSelectionFlow accounts={[account, other]} accountId={accountId} onAccountChange={setAccountId} pendingStrategyId={null} onDismiss={() => {}} /></>
  }
  render(<SwitchHarness />)
  const card = await screen.findByRole('region', { name: 'Selected research strategy' })
  await waitFor(() => expect(card.textContent).toContain('Breakout'))
  fireEvent.click(screen.getByRole('button', { name: 'Switch account' }))
  expect(card.textContent).not.toContain('Breakout')
  expect(card.textContent).toContain('Loading selected strategy')
  await waitFor(() => expect(card.textContent).toContain('No strategy selected for this DEMO account'))
})
