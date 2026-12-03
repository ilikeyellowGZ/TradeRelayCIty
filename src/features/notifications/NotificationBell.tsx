import { Bell } from 'lucide-react'

export function NotificationBell({ unreadCount, active, onOpen }: { unreadCount: number; active: boolean; onOpen: () => void }) {
  return <button className="icon-button notification-trigger" type="button" onClick={onOpen} aria-label={`Notifications${unreadCount ? `, ${unreadCount} unread` : ''}`} aria-current={active ? 'page' : undefined} title="Open recorded activity"><Bell size={18} />{unreadCount > 0 && <span className="notification-unread-count" aria-hidden="true">{unreadCount > 99 ? '99+' : unreadCount}</span>}</button>
}
