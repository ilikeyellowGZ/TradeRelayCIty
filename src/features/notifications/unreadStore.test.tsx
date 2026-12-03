// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { setNotificationUnread, useNotificationUnread } from './unreadStore'

const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)
afterEach(() => { cleanup(); vi.clearAllMocks() })

function Probe() { return <span>Unread {useNotificationUnread()}</span> }

it('loads unread activity and updates the bell count when the page marks events read', async () => {
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ unreadCount: 2 }) })
  render(<Probe />)
  expect(await screen.findByText('Unread 2')).toBeTruthy()
  act(() => setNotificationUnread(0))
  expect(await screen.findByText('Unread 0')).toBeTruthy()
})
