import { useSyncExternalStore } from 'react'

let unreadCount = 0
let timer: number | null = null
let requestSequence = 0
const listeners = new Set<() => void>()

export function setNotificationUnread(count: number) {
  if (!Number.isSafeInteger(count) || count < 0) return
  requestSequence++
  if (count === unreadCount) return
  unreadCount = count
  for (const listener of listeners) listener()
}

async function refreshUnread() {
  const sequence = ++requestSequence
  try {
    const response = await fetch('/api/broker/notifications?limit=1', { cache: 'no-store' })
    if (!response.ok) return
    const data = await response.json() as { unreadCount?: number }
    if (sequence === requestSequence && listeners.size > 0 && data.unreadCount !== undefined) setNotificationUnread(data.unreadCount)
  } catch { /* The Notifications page shows request errors when opened. */ }
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (listeners.size === 1) {
    void refreshUnread()
    timer = window.setInterval(() => void refreshUnread(), 15_000)
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      if (timer !== null) window.clearInterval(timer)
      timer = null
      requestSequence++
      unreadCount = 0
    }
  }
}

const getSnapshot = () => unreadCount

export function useNotificationUnread() {
  return useSyncExternalStore(subscribe, getSnapshot, () => 0)
}
