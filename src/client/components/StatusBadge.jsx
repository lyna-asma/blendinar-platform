import React from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  Lock,
  ShieldAlert,
  ShieldCheck,
  XCircle,
  Banknote,
} from 'lucide-react';
import { useLanguage } from '../context/LanguageContext.jsx';

const STATUS_META = {
  active: {
    label: 'Active',
    className: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    Icon: CheckCircle2,
  },
  suspended: {
    label: 'Suspended (Read-Only)',
    className: 'bg-rose-50 text-rose-800 border-rose-200',
    Icon: Ban,
  },
  verified: {
    label: 'Verified',
    className: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    Icon: ShieldCheck,
  },
  passport_verified: {
    label: 'Passport Verified',
    className: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    Icon: ShieldCheck,
  },
  unverified: {
    label: 'Unverified Merchant',
    className: 'bg-amber-50 text-amber-900 border-amber-200',
    Icon: AlertTriangle,
  },
  unverified_passport: {
    label: 'Unverified Passport',
    className: 'bg-slate-100 text-slate-700 border-slate-300',
    Icon: Clock,
  },
  prechecked_pending_agent: {
    label: 'Awaiting Agent Check',
    className: 'bg-amber-50 text-amber-900 border-amber-200',
    Icon: Clock,
  },
  pending_admin_review: {
    label: 'Pending Admin Review',
    className: 'bg-amber-50 text-amber-900 border-amber-300',
    Icon: ShieldAlert,
  },
  passport_rejected: {
    label: 'Passport Rejected',
    className: 'bg-rose-50 text-rose-800 border-rose-200',
    Icon: XCircle,
  },
  subscription_active: {
    label: 'Subscription Active',
    className: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    Icon: CheckCircle2,
  },
  subscription_past_due: {
    label: 'Subscription Past Due',
    className: 'bg-rose-50 text-rose-800 border-rose-200',
    Icon: AlertTriangle,
  },
  pending_hand_in: {
    label: 'Pending — Not Yet Spendable',
    className: 'bg-amber-50 text-amber-900 border-amber-200',
    Icon: Clock,
  },
  confirmed: {
    label: 'Confirmed',
    className: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    Icon: CheckCircle2,
  },
  shortage_hold: {
    label: 'Shortage Hold',
    className: 'bg-orange-50 text-orange-900 border-orange-300',
    Icon: AlertTriangle,
  },
  disputed: {
    label: 'Disputed',
    className: 'bg-rose-50 text-rose-800 border-rose-200',
    Icon: ShieldAlert,
  },
  locked_refund: {
    label: 'Locked (Walk-In Eligible)',
    className: 'bg-indigo-50 text-indigo-800 border-indigo-200',
    Icon: Lock,
  },
  scheduled_next_day_pickup: {
    label: 'Scheduled Next-Day Pickup',
    className: 'bg-amber-50 text-amber-900 border-amber-200',
    Icon: Clock,
  },
  ready_for_pickup: {
    label: 'Ready for Pickup',
    className: 'bg-sky-50 text-sky-900 border-sky-200',
    Icon: Banknote,
  },
  paid: {
    label: 'Paid',
    className: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    Icon: CheckCircle2,
  },
  cancelled: {
    label: 'Cancelled',
    className: 'bg-slate-100 text-slate-700 border-slate-300',
    Icon: XCircle,
  },
  canceled: {
    label: 'Canceled',
    className: 'bg-slate-100 text-slate-700 border-slate-300',
    Icon: XCircle,
  },
  expired: {
    label: 'Expired (72h)',
    className: 'bg-slate-100 text-slate-700 border-slate-300',
    Icon: Clock,
  },
  prepared: {
    label: 'Prepared',
    className: 'bg-sky-50 text-sky-900 border-sky-200',
    Icon: Clock,
  },
  settled: {
    label: 'Settled',
    className: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    Icon: CheckCircle2,
  },
  failed: {
    label: 'Failed',
    className: 'bg-rose-50 text-rose-800 border-rose-200',
    Icon: XCircle,
  },
  completed: {
    label: 'Completed',
    className: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    Icon: CheckCircle2,
  },
  pending: {
    label: 'Pending',
    className: 'bg-amber-50 text-amber-900 border-amber-200',
    Icon: Clock,
  },
  reversed: {
    label: 'Reversed',
    className: 'bg-slate-100 text-slate-700 border-slate-300',
    Icon: AlertTriangle,
  },
  delayed: {
    label: 'Delayed',
    className: 'bg-amber-50 text-amber-900 border-amber-200',
    Icon: Clock,
  },
};

export default function StatusBadge({ status, labelOverride = null }) {
  const { t } = useLanguage();
  const meta = STATUS_META[status] || {
    label: status ? String(status).replace(/_/g, ' ') : 'Unknown',
    className: 'bg-slate-100 text-slate-700 border-slate-300',
    Icon: Clock,
  };
  const Icon = meta.Icon;
  const translatedLabel = status ? t(`status.${status}`, meta.label) : meta.label;

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap ${meta.className}`}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{labelOverride || translatedLabel}</span>
    </span>
  );
}
