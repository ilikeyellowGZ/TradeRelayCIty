// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { BrokerPage } from './BrokerPage'

const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)
afterEach(() => { cleanup(); vi.clearAllMocks() })

it('offers confirmed deletion only for revoked devices', async () => {
  let deleted = false
  const base = { accountName: null, createdAt: 1, lastSeenAt: null, lastState: 'PAIRED', statusAt: null, broker: null, server: null, login: null, environment: null }
  const active = { ...base, id: 'active', name: 'Current PC', revokedAt: null }
  const revoked = { ...base, id: 'old', name: 'Old PC', revokedAt: 2 }
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === '/api/broker/devices/old/purge' && init?.method === 'DELETE') deleted = true
    return { ok: true, json: async () => url === '/api/broker/devices' ? { devices: deleted ? [active] : [active, revoked] } : url === '/api/broker/accounts' ? { accounts: [] } : { deleted: true } }
  })
  render(<BrokerPage />)
  const deleteButton = await screen.findByRole('button', { name: 'Delete revoked device Old PC' })
  expect(screen.queryByRole('button', { name: 'Delete revoked device Current PC' })).toBeNull()
  fireEvent.click(deleteButton)
  expect(screen.getByText(/Linked LIVE validation will be cleared/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByRole('button', { name: 'Confirm delete' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Delete revoked device Old PC' }))
  fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }))
  await waitFor(() => expect(screen.queryByText('Old PC')).toBeNull())
  expect(fetchMock).toHaveBeenCalledWith('/api/broker/devices/old/purge', { method: 'DELETE' })
  expect(screen.getByText('Current PC')).toBeTruthy()
})
