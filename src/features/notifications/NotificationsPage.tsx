import { useCallback, useEffect, useRef, useState } from 'react'
import { Bell, RefreshCw } from 'lucide-react'
import './notifications.css'

export type ActivityEvent = {
  id: number
  kind: 'security' | 'connector' | 'account' | 'snapshot' | 'strategy' | 'research' | 'decision' | 'risk'
  title: string
  detail: string
  occurredAt: number
}

type ActivityPage = { events: ActivityEvent[]; nextCursor: number | null; latestId: number; unreadCount: number }
const PAGE_SIZE = 30

async function readJson<T>(response: Response): Promise<T> {
  const data = await response.json() as T & { error?: string }
  if (!response.ok) throw new Error(data.error ?? `Request failed (${response.status}).`)
  return data
}

function mergeEvents(current: ActivityEvent[], incoming: ActivityEvent[]): ActivityEvent[] {
  const byId = new Map(current.map((event) => [event.id, event]))
  for (const event of incoming) byId.set(event.id, event)
  return [...byId.values()].sort((a, b) => b.id - a.id)
}

function eventTime(value: number): string {
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : 'Time unavailable'
}

function eventDateTime(value: number): string | undefined {
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined
}

export function NotificationsPage({ onUnreadChange }: { onUnreadChange: (count: number) => void }) {
  const [events, setEvents] = useState<ActivityEvent[]>([])
  const [nextCursor, setNextCursor] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [error, setError] = useState('')
  const initialized = useRef(false)
  const mounted = useRef(true)
  const refreshInFlight = useRef(false)

  const refresh = useCallback(async () => {
    if (refreshInFlight.current) return
    refreshInFlight.current = true
    setRefreshing(true)
    try {
      const page = await readJson<ActivityPage>(await fetch(`/api/broker/notifications?limit=${PAGE_SIZE}`, { cache: 'no-store' }))
      if (!mounted.current) return
      setEvents((current) => mergeEvents(current, page.events))
      if (!initialized.current) { setNextCursor(page.nextCursor); initialized.current = true }
      setError('')
      if (page.latestId > 0) {
        const result = await readJson<{ unreadCount: number }>(await fetch('/api/broker/notifications/read', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ throughId: page.latestId }),
        }))
        if (mounted.current) onUnreadChange(result.unreadCount)
      } else onUnreadChange(0)
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : 'Could not load recorded activity.')
    } finally {
      refreshInFlight.current = false
      if (mounted.current) { setLoading(false); setRefreshing(false) }
    }
  }, [onUnreadChange])

  useEffect(() => {
    mounted.current = true
    void refresh()
    const timer = window.setInterval(() => void refresh(), 15_000)
    return () => { mounted.current = false; window.clearInterval(timer) }
  }, [refresh])

  async function loadOlder() {
    if (nextCursor === null || loadingOlder) return
    setLoadingOlder(true)
    setError('')
    try {
      const page = await readJson<ActivityPage>(await fetch(`/api/broker/notifications?limit=${PAGE_SIZE}&before=${nextCursor}`, { cache: 'no-store' }))
      if (!mounted.current) return
      setEvents((current) => mergeEvents(current, page.events))
      setNextCursor(page.nextCursor)
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : 'Could not load older activity.')
    } finally { if (mounted.current) setLoadingOlder(false) }
  }

  return <section className="notification-page" aria-labelledby="notifications-title">
    <div className="page-intro page-intro--simple notification-intro"><div><div className="overline"><span className="overline-line" />YOUR ACTIVITY</div><h1 id="notifications-title">Notifications<span className="title-period">.</span></h1><p className="page-subtitle">Recorded account and connector events, newest first.</p></div><button className="pill-button pill-button--secondary" type="button" onClick={() => void refresh()} disabled={refreshing}><RefreshCw size={17} aria-hidden="true" />{refreshing ? 'Refreshing…' : 'Refresh'}</button></div>
    <p className="notification-history-note">Earlier activity appears only where records still exist. Routine MT5 snapshot syncs appear here but do not raise the unread badge. An AI opinion is not a broker fill.</p>
    {error && <p className="broker-error" role="alert">{error}</p>}
    <div className="panel notification-panel">
      {loading ? <p role="status">Loading recorded activity…</p> : events.length === 0 ? <div className="notification-empty"><Bell size={24} aria-hidden="true" /><h2>No recorded activity yet</h2><p>Connector, account, strategy, and risk events will appear here as they happen.</p></div> : <ol className="notification-list">{events.map((event) => <li key={event.id} className="notification-row"><div className="notification-marker" aria-hidden="true" /><div className="notification-copy"><div className="notification-meta"><span>{event.kind}</span><time dateTime={eventDateTime(event.occurredAt)}>{eventTime(event.occurredAt)}</time></div><strong>{event.title}</strong>{event.detail && <p>{event.detail}</p>}</div></li>)}</ol>}
      {nextCursor !== null && <button className="pill-button pill-button--secondary notification-more" type="button" onClick={() => void loadOlder()} disabled={loadingOlder}>{loadingOlder ? 'Loading…' : 'Load older events'}</button>}
    </div>
  </section>
}
