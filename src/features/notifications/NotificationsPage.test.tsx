// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { NotificationsPage } from './NotificationsPage'

const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)
afterEach(() => { cleanup(); vi.clearAllMocks() })

it('shows recorded events, marks the visible latest event read, and loads older pages', async () => {
  const onUnreadChange = vi.fn()
  fetchMock.mockImplementation(async (url: string) => ({
    ok: true,
    json: async () => url.endsWith('/read') ? { unreadCount: 0 } : url.includes('before=4') ? {
      events: [{ id: 3, kind: 'connector', title: 'Connector paired', detail: 'Owner PC', occurredAt: 1_700_000_000_000 }], nextCursor: null, latestId: 5, unreadCount: 2,
    } : {
      events: [
        { id: 5, kind: 'risk', title: 'LIVE policy paused', detail: 'Trade 25 bps', occurredAt: 1_700_000_002_000 },
        { id: 4, kind: 'decision', title: 'DEMO candidate held', detail: 'EURUSD · AI opinion recorded', occurredAt: 1_700_000_001_000 },
      ], nextCursor: 4, latestId: 5, unreadCount: 2,
    },
  }))
  render(<NotificationsPage onUnreadChange={onUnreadChange} />)
  expect(await screen.findByText('LIVE policy paused')).toBeTruthy()
  expect(screen.getByText('DEMO candidate held')).toBeTruthy()
  expect(screen.getByText('EURUSD · AI opinion recorded')).toBeTruthy()
  expect(fetchMock).toHaveBeenCalledWith('/api/broker/notifications/read', expect.objectContaining({ method: 'POST', body: '{"throughId":5}' }))
  expect(onUnreadChange).toHaveBeenCalledWith(0)
  fireEvent.click(screen.getByRole('button', { name: 'Load older events' }))
  expect(await screen.findByText('Connector paired')).toBeTruthy()
  expect(fetchMock).toHaveBeenCalledWith('/api/broker/notifications?limit=30&before=4', expect.objectContaining({ cache: 'no-store' }))
})

it('shows an honest empty state for accounts without recorded activity', async () => {
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ events: [], nextCursor: null, latestId: 0, unreadCount: 0 }) })
  render(<NotificationsPage onUnreadChange={vi.fn()} />)
  expect(await screen.findByText('No recorded activity yet')).toBeTruthy()
  expect(screen.getByText(/Earlier activity appears only where records still exist/)).toBeTruthy()
})
