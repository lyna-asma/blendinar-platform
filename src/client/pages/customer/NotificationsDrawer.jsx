import React, { useState } from 'react';
import { Bell, CheckCheck } from 'lucide-react';
import Modal from '../../components/Modal.jsx';
import { formatDateTime } from '../../lib/format.js';

export default function NotificationsButton({
  notifications,
  onMarkAllRead,
  markingRead,
  readOnly,
}) {
  const [open, setOpen] = useState(false);
  const unreadCount = notifications.filter((n) => !n.isRead).length;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`Notifications (${unreadCount} unread)`}
        className="relative inline-flex min-h-10 min-w-10 items-center justify-center rounded-lg border border-slate-300 bg-white px-2.5 text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600"
      >
        <Bell className="h-4 w-4" aria-hidden="true" />
        {unreadCount > 0 && (
          <span className="absolute -top-1.5 -end-1.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white">
            {unreadCount}
          </span>
        )}
      </button>

      <Modal open={open} title="Notifications & Reminders" onClose={() => setOpen(false)}>
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-slate-600">
              {unreadCount > 0
                ? `${unreadCount} unread alert(s)`
                : 'You are all caught up on alerts.'}
            </p>
            {unreadCount > 0 && !readOnly && (
              <button
                type="button"
                disabled={markingRead}
                onClick={onMarkAllRead}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 focus-visible:outline-2 focus-visible:outline-emerald-600 disabled:opacity-60"
              >
                <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                {markingRead ? 'Updating...' : 'Mark All Read'}
              </button>
            )}
          </div>

          {notifications.length === 0 ? (
            <p className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-6 text-center text-sm text-slate-500">
              No notifications yet. Refund lock updates, next-day pickup alerts, and pre-72h expiry
              reminders will appear here.
            </p>
          ) : (
            <ul className="space-y-2.5">
              {notifications.map((n) => (
                <li
                  key={n.id}
                  className={`rounded-xl border p-3.5 text-sm ${
                    n.isRead
                      ? 'border-slate-200 bg-white text-slate-700'
                      : 'border-emerald-200 bg-emerald-50/60 text-slate-900'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold">{n.title}</span>
                    {!n.isRead && (
                      <span className="rounded-full bg-emerald-600 px-2 py-0.5 text-[10px] font-bold uppercase text-white">
                        New
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-700">{n.message}</p>
                  <p className="mt-1.5 text-[11px] text-slate-500">
                    {formatDateTime(n.createdAt)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Modal>
    </>
  );
}
