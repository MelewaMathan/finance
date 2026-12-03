import { useEffect, useRef, useState, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import {
  fetchNotifications,
  fetchUnreadCount,
  markAllRead,
  markRead,
  type AppNotification,
} from '../lib/notifications';

function destinationFor(n: AppNotification, role: string, staffTier?: string | null): { to: string; label: string } | null {
  if (n.type === 'fraud_report' || n.type === 'fraud_report_response') {
    if (role === 'admin') return { to: '/admin/fraud-reports', label: 'View report →' };
    if (role === 'staff' && staffTier === 'fraud_officer') return { to: '/staff/fraud-desk', label: 'Open Fraud Desk →' };
    if (role === 'staff' && staffTier === 'finance_manager') return { to: '/staff/fraud-reports', label: 'View report →' };
  }
  if (n.type === 'fraud_escalation' || n.type === 'fraud_escalation_update' || n.type === 'fraud_alarm') {
    if (role === 'staff' && staffTier === 'fraud_officer') return { to: '/staff/fraud-desk', label: 'Open Fraud Desk →' };
    if (role === 'staff') return { to: '/staff/fraud', label: 'View fraud alarms →' };
  }
  if (n.loanId) {
    if (role === 'borrower') return { to: `/borrower/loans/${n.loanId}`, label: 'View loan →' };
    if (role === 'staff') return { to: `/staff/loans/${n.loanId}`, label: 'View loan →' };
  }
  return null;
}
const POLL_INTERVAL = 60_000;

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

export function NotificationBell() {
  const { user }                = useAuth();
  const [unread, setUnread]       = useState(0);
  const [open, setOpen]           = useState(false);
  const [items, setItems]         = useState<AppNotification[]>([]);
  const [loading, setLoading]     = useState(false);
  const panelRef                  = useRef<HTMLDivElement>(null);

  /* ── Poll unread count every minute ── */
  const refreshCount = useCallback(async () => {
    try { setUnread(await fetchUnreadCount()); } catch { /* silent */ }
  }, []);

  useEffect(() => {
    void refreshCount();
    const id = setInterval(() => void refreshCount(), POLL_INTERVAL);
    return () => clearInterval(id);
  }, [refreshCount]);

  /* ── Load notifications when panel opens ── */
  useEffect(() => {
    if (!open) return;
    setLoading(true);
    fetchNotifications()
      .then((res) => setItems(res.items))
      .catch(() => undefined)
      .finally(() => setLoading(false));
  }, [open]);

  /* ── Close on outside click ── */
  useEffect(() => {
    if (!open) return;
    function handler(e: MouseEvent) {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  async function handleMarkAll() {
    await markAllRead();
    setItems((prev) => prev.map((n) => ({ ...n, read: true })));
    setUnread(0);
  }

  async function handleMarkOne(id: string) {
    await markRead(id);
    setItems((prev) => prev.map((n) => (n.id === id ? { ...n, read: true } : n)));
    setUnread((c) => Math.max(0, c - 1));
  }

  return (
    <div className="relative" ref={panelRef}>
      {/* Bell button */}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="relative flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 transition"
        aria-label={`Notifications${unread > 0 ? ` (${unread} unread)` : ''}`}
      >
        {/* Bell SVG */}
        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor" aria-hidden="true">
          <path d="M12 2a6 6 0 00-6 6v3.6L4 15v2h16v-2l-2-3.4V8a6 6 0 00-6-6zm0 20a2.5 2.5 0 002.45-2h-4.9A2.5 2.5 0 0012 22z" />
        </svg>
        {unread > 0 && (
          <span className="absolute -top-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-red-500 text-[9px] font-bold text-white">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>

      {/* Dropdown panel */}
      {open && (
        <div className="absolute right-0 top-11 z-50 w-80 rounded-2xl border border-slate-200 bg-white shadow-xl">
          {/* Header */}
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
            <span className="text-sm font-semibold text-slate-900">Notifications</span>
            {unread > 0 && (
              <button
                type="button"
                onClick={() => void handleMarkAll()}
                className="text-xs font-medium text-brand-600 hover:text-brand-800"
              >
                Mark all read
              </button>
            )}
          </div>

          {/* List */}
          <div className="max-h-96 overflow-y-auto divide-y divide-slate-50">
            {loading && (
              <p className="px-4 py-6 text-center text-sm text-slate-400">Loading…</p>
            )}
            {!loading && items.length === 0 && (
              <p className="px-4 py-6 text-center text-sm text-slate-400">No notifications yet.</p>
            )}
            {!loading &&
              items.map((n) => (
                <div
                  key={n.id}
                  className={`flex gap-3 px-4 py-3 ${n.read ? 'bg-white' : 'bg-blue-50/50'}`}
                >
                  {/* Dot */}
                  <div className="mt-1.5 shrink-0">
                    <span
                      className={`block h-2 w-2 rounded-full ${n.read ? 'bg-slate-200' : 'bg-blue-500'}`}
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold text-slate-900 truncate">{n.title}</p>
                    <p className="mt-0.5 text-xs text-slate-600 leading-snug line-clamp-3">{n.body}</p>
                    <div className="mt-1.5 flex items-center gap-3">
                      <span className="text-[10px] text-slate-400">{timeAgo(n.createdAt)}</span>
                      {(() => {
                        const dest = user ? destinationFor(n, user.role, user.staffTier) : null;
                        return dest ? (
                          <Link
                            to={dest.to}
                            className="text-[10px] font-medium text-brand-600 hover:underline"
                            onClick={() => setOpen(false)}
                          >
                            {dest.label}
                          </Link>
                        ) : null;
                      })()}
                      {!n.read && (
                        <button
                          type="button"
                          className="text-[10px] font-medium text-slate-400 hover:text-slate-600"
                          onClick={() => void handleMarkOne(n.id)}
                        >
                          Dismiss
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
          </div>

          {/* Footer */}
          {items.length > 0 && (
            <div className="border-t border-slate-100 px-4 py-2 text-center">
              <span className="text-xs text-slate-400">{items.length} notification(s) shown</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

