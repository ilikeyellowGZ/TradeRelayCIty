// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { NotificationBell } from './NotificationBell'

afterEach(cleanup)

it('opens recorded activity from the enabled bell and announces unread events', () => {
  const onOpen = vi.fn()
  render(<NotificationBell unreadCount={3} active={false} onOpen={onOpen} />)
  const button = screen.getByRole('button', { name: 'Notifications, 3 unread' })
  expect((button as HTMLButtonElement).disabled).toBe(false)
  fireEvent.click(button)
  expect(onOpen).toHaveBeenCalledOnce()
})
