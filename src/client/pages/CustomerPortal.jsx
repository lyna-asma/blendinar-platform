import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Ban,
  Banknote,
  Clock,
  FileBadge2,
  Lock,
  RefreshCw,
  Shield,
  Users,
  Wallet,
} from 'lucide-react';
import Layout from '../components/Layout.jsx';
import StatusBadge from '../components/StatusBadge.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { apiFetch } from '../lib/api.js';
import { formatDateTime, formatDzd } from '../lib/format.js';
import NotificationsButton from './customer/NotificationsDrawer.jsx';
import KycSection from './customer/KycSection.jsx';
import AgentsSection from './customer/AgentsSection.jsx';
import RefundsSection from './customer/RefundsSection.jsx';
import SecuritySection from './customer/SecuritySection.jsx';

const TABS = [
  { id: 'overview', label: 'Overview', Icon: Wallet },
  { id: 'kyc', label: 'Passport KYC', Icon: FileBadge2 },
  { id: 'agents', label: 'Agents & Top-Ups', Icon: Users },
  { id: 'refunds', label: 'Cash Refunds', Icon: Banknote },
  { id: 'transactions', label: 'Transactions', Icon: Clock },
  { id: 'security', label: 'Security', Icon: Shield },
];

export default function CustomerPortal() {
  const { token, user, updateUserStatus, logout } = useAuth();
  const [activeTab, setActiveTab] = useState('overview');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [markingRead, setMarkingRead] = useState(false);
  const [error, setError] = useState(null);

  const [profile, setProfile] = useState(null);
  const [balance, setBalance] = useState(null);
  const [kyc, setKyc] = useState(null);
  const [directory, setDirectory] = useState({ offices: [], agents: [] });
  const [topUps, setTopUps] = useState({ pendingTopUpsDinars: 0, topUps: [] });
  const [refundData, setRefundData] = useState({ refunds: [] });
  const [transactions, setTransactions] = useState([]);
  const [notifications, setNotifications] = useState([]);

  const loadData = useCallback(
    async ({ silent = false } = {}) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const [profRes, balRes, kycRes, txRes, topUpRes, refundRes, notifRes] =
          await Promise.all([
            apiFetch('/api/customer/profile', { token }),
            apiFetch('/api/customer/balance?detailed=true', { token }),
            apiFetch('/api/customer/kyc/passport', { token }),
            apiFetch('/api/customer/transactions', { token }),
            apiFetch('/api/customer/top-ups', { token }),
            apiFetch('/api/customer/refunds', { token }),
            apiFetch('/api/customer/notifications', { token }),
          ]);

        setProfile(profRes);
        setBalance(balRes);
        setKyc(kycRes);
        setTransactions(Array.isArray(txRes) ? txRes : []);
        setTopUps(topUpRes || { pendingTopUpsDinars: 0, topUps: [] });
        setRefundData(refundRes || { refunds: [] });
        setNotifications(notifRes?.notifications || []);

        const isSuspended = profRes?.status === 'suspended' || balRes?.status === 'suspended';
        updateUserStatus({
          status: isSuspended ? 'suspended' : 'active',
          readOnly: isSuspended,
          suspendedReason: profRes?.suspension?.reason ?? balRes?.suspendedReason ?? null,
          suspensionNotice: balRes?.suspensionNotice ?? null,
        });

        // Directory is blocked when suspended (non-allowlisted), so load it only when active
        if (!isSuspended) {
          try {
            const dirRes = await apiFetch('/api/customer/agents/directory', { token });
            setDirectory(dirRes || { offices: [], agents: [] });
          } catch {
            // Non-fatal fallback
          }
        }
      } catch (err) {
        if (err.status === 401) {
          logout();
          return;
        }
        setError(err.message);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [token, updateUserStatus, logout]
  );

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleMarkAllRead = async () => {
    setMarkingRead(true);
    try {
      await apiFetch('/api/customer/notifications/read', {
        method: 'POST',
        token,
        body: {},
      });
      setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
    } catch (err) {
      setError(err.message);
    } finally {
      setMarkingRead(false);
    }
  };

  const readOnly = profile?.status === 'suspended' || balance?.status === 'suspended';
  const spendableDinars =
    balance?.spendableBalanceDinars ?? balance?.balanceDinars ?? profile?.spendableBalanceDinars ?? 0;
  const pendingDinars =
    balance?.pendingTopUpsDinars ?? profile?.pendingTopUpsDinars ?? topUps?.pendingTopUpsDinars ?? 0;
  const lockedDinars =
    balance?.lockedRefundBalanceDinars ?? profile?.lockedRefundBalanceDinars ?? 0;
  const pendingItems = balance?.pendingTopUps ?? profile?.pendingTopUps ?? [];

  const rightSlot = (
    <div className="flex items-center gap-2">
      <button
        type="button"
        onClick={() => loadData({ silent: true })}
        disabled={refreshing}
        aria-label="Refresh wallet balances, top-ups, refunds, and notifications"
        title="Refresh wallet balances, top-ups, refunds, and notifications from the server"
        className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 text-sm font-medium text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-emerald-600 disabled:opacity-60"
      >
        <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
        <span className="hidden sm:inline">{refreshing ? 'Refreshing...' : 'Refresh'}</span>
      </button>
      <NotificationsButton
        notifications={notifications}
        onMarkAllRead={handleMarkAllRead}
        markingRead={markingRead}
        readOnly={readOnly}
      />
    </div>
  );

  return (
    <Layout rightSlot={rightSlot}>
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Welcome, {profile?.name || user?.name}
            </h1>
            <p className="text-sm text-slate-600">{profile?.email || user?.email}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={readOnly ? 'suspended' : 'active'} />
            <StatusBadge status={kyc?.kycStatus || 'unverified_passport'} />
          </div>
        </div>

        {/* Read-Only Suspended Account Banner (O-03) */}
        {readOnly && (
          <div
            role="alert"
            className="rounded-2xl border border-rose-300 bg-rose-50 p-4 text-sm text-rose-950"
          >
            <div className="flex items-start gap-2.5">
              <Ban className="mt-0.5 h-5 w-5 shrink-0 text-rose-700" aria-hidden="true" />
              <div className="space-y-1">
                <p className="font-bold">Account Suspended — Read-Only Mode (O-03)</p>
                <p className="text-xs leading-relaxed">
                  Your balances, pending top-ups, locked refunds, and transaction history are safely
                  preserved. All financial and state-changing actions are disabled.
                </p>
                {(profile?.suspension?.reason || balance?.suspendedReason) && (
                  <p className="text-xs">
                    <strong>Reason:</strong>{' '}
                    {profile?.suspension?.reason || balance?.suspendedReason}
                  </p>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Passport KYC Progress Banner (O-02) */}
        {!loading && kyc && kyc.kycStatus !== 'verified' && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" aria-hidden="true" />
              <div>
                <p className="font-semibold">
                  {kyc.kycStatus === 'prechecked_pending_agent'
                    ? 'Passport MRZ pre-scan submitted — bring your physical passport to an Agent'
                    : kyc.kycStatus === 'pending_admin_review'
                      ? 'Passport verification is pending Admin review'
                      : kyc.kycStatus === 'passport_rejected'
                        ? 'Passport verification rejected — please review reason and resubmit'
                        : 'Passport verification required before cash top-ups'}
                </p>
                <p className="text-xs text-amber-900">
                  Cash top-ups unlock after Step 1 (MRZ pre-scan) and Step 2 (Agent physical check).
                </p>
              </div>
            </div>
            {activeTab !== 'kyc' && (
              <button
                type="button"
                onClick={() => setActiveTab('kyc')}
                className="min-h-9 rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-semibold text-amber-950 hover:bg-amber-100"
              >
                {kyc.kycStatus === 'prechecked_pending_agent' ||
                kyc.kycStatus === 'pending_admin_review'
                  ? 'View KYC Status'
                  : 'Open Passport KYC'}
              </button>
            )}
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
          >
            {error}
          </div>
        )}

        {/* Navigation Tabs */}
        <nav
          aria-label="Customer portal sections"
          className="flex gap-1.5 overflow-x-auto border-b border-slate-200 pb-2"
        >
          {TABS.map(({ id, label, Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-emerald-600 ${
                  active
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'text-slate-700 hover:bg-slate-200/70'
                }`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                {label}
              </button>
            );
          })}
        </nav>

        {loading ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
            Loading your Blendinar wallet...
          </div>
        ) : activeTab === 'overview' ? (
          <div className="space-y-6">
            {/* Three Strictly Separate Customer Balance Cards — NEVER Merged */}
            <section
              aria-label="Separated wallet balances"
              className="grid gap-4 md:grid-cols-3"
            >
              <article className="rounded-2xl border border-emerald-200 bg-white p-5 shadow-xs">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wide text-emerald-800">
                    Spendable Balance
                  </span>
                  <Wallet className="h-5 w-5 text-emerald-600" aria-hidden="true" />
                </div>
                <p className="mt-3 text-3xl font-bold tracking-tight text-slate-900">
                  {formatDzd(spendableDinars)}
                </p>
                <p className="mt-1.5 text-xs text-slate-600">
                  Confirmed by Admin. Available now for Hosted Checkout and cash refund requests.
                </p>
              </article>

              <article className="rounded-2xl border border-amber-200 bg-amber-50/40 p-5 shadow-xs">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wide text-amber-900">
                    Pending Top-Ups
                  </span>
                  <Clock className="h-5 w-5 text-amber-700" aria-hidden="true" />
                </div>
                <p className="mt-3 text-3xl font-bold tracking-tight text-slate-900">
                  {formatDzd(pendingDinars)}
                </p>
                <p className="mt-1.5 text-xs font-semibold text-amber-900">
                  Not yet spendable — awaiting Admin confirmation of Agent cash hand-in (Option B).
                </p>
              </article>

              <article className="rounded-2xl border border-indigo-200 bg-indigo-50/40 p-5 shadow-xs">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wide text-indigo-900">
                    Locked for Refund
                  </span>
                  <Lock className="h-5 w-5 text-indigo-700" aria-hidden="true" />
                </div>
                <p className="mt-3 text-3xl font-bold tracking-tight text-slate-900">
                  {formatDzd(lockedDinars)}
                </p>
                <p className="mt-1.5 text-xs font-semibold text-indigo-900">
                  Reserved for cash pickup — cannot be spent again.
                </p>
              </article>
            </section>

            {/* Pre-Departure Refund Planning Banner (O-09 Confirmed) */}
            <div className="rounded-2xl border border-indigo-200 bg-indigo-50 p-4 text-xs leading-relaxed text-indigo-950">
              <strong className="font-semibold">Pre-Departure Refund Planning Notice: </strong>
              Walk-in cash refunds up to <strong>20,000 DZD</strong> are paid from Fixed-Location
              Office petty float while supplies last. Refunds above <strong>20,000 DZD</strong> (or
              when office float is low) schedule a <strong>next-day pickup</strong> funded by Admin
              treasury — please request refunds at least <strong>24 hours</strong> before departing
              Algeria.
            </div>

            {pendingItems.length > 0 && (
              <section className="rounded-2xl border border-amber-200 bg-white p-5 shadow-xs">
                <h2 className="text-base font-bold text-slate-900">
                  Pending Cash Top-Ups (Not Yet Spendable)
                </h2>
                <ul className="mt-3 divide-y divide-slate-100 text-sm">
                  {pendingItems.map((item) => (
                    <li
                      key={item.id}
                      className="flex flex-wrap items-center justify-between gap-2 py-3"
                    >
                      <div>
                        <p className="font-semibold text-slate-900">
                          {formatDzd(item.amountDinars, item.amountCentimes)}
                        </p>
                        <p className="text-xs text-slate-600">
                          Agent: <strong>{item.agent?.name}</strong> (
                          <span className="font-mono">{item.agent?.verificationCode}</span>) •{' '}
                          {formatDateTime(item.createdAt)}
                        </p>
                      </div>
                      <StatusBadge status={item.status} />
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-bold text-slate-900">Recent Transactions</h2>
                <button
                  type="button"
                  onClick={() => setActiveTab('transactions')}
                  className="text-xs font-semibold text-emerald-700 hover:underline"
                >
                  View all
                </button>
              </div>
              {transactions.length === 0 ? (
                <p className="mt-4 text-sm text-slate-500">No ledger transactions yet.</p>
              ) : (
                <ul className="mt-3 divide-y divide-slate-100 text-sm">
                  {transactions.slice(0, 5).map((tx) => (
                    <TransactionRow key={tx.id} tx={tx} />
                  ))}
                </ul>
              )}
            </section>
          </div>
        ) : activeTab === 'kyc' ? (
          <KycSection
            token={token}
            user={profile || user}
            kyc={kyc}
            readOnly={readOnly}
            onRefresh={() => loadData({ silent: true })}
          />
        ) : activeTab === 'agents' ? (
          <AgentsSection
            token={token}
            directory={directory}
            topUps={topUps}
            readOnly={readOnly}
          />
        ) : activeTab === 'refunds' ? (
          <RefundsSection
            token={token}
            offices={directory?.offices || []}
            refundData={refundData}
            spendableDinars={spendableDinars}
            readOnly={readOnly}
            onRefresh={() => loadData({ silent: true })}
          />
        ) : activeTab === 'transactions' ? (
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
            <h2 className="text-lg font-bold text-slate-900">Append-Only Transaction History</h2>
            {transactions.length === 0 ? (
              <p className="mt-4 text-sm text-slate-500">No transactions yet.</p>
            ) : (
              <ul className="mt-4 divide-y divide-slate-100 text-sm">
                {transactions.map((tx) => (
                  <TransactionRow key={tx.id} tx={tx} />
                ))}
              </ul>
            )}
          </section>
        ) : (
          <SecuritySection
            token={token}
            profile={profile}
            readOnly={readOnly}
            onRefresh={() => loadData({ silent: true })}
          />
        )}
      </div>
    </Layout>
  );
}

function TransactionRow({ tx }) {
  const isIncoming = tx.direction === 'in' || tx.direction === 'unlock';
  const Icon = isIncoming ? ArrowDownLeft : ArrowUpRight;
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-3">
      <div className="flex items-center gap-3 min-w-0">
        <span
          className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
            isIncoming ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-700'
          }`}
        >
          <Icon className="h-4 w-4" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <p className="truncate font-semibold text-slate-900">
            {tx.description || String(tx.type || '').replace(/_/g, ' ')}
          </p>
          <p className="text-xs text-slate-500">
            {tx.counterparty?.name ? `${tx.counterparty.name} • ` : ''}
            {formatDateTime(tx.createdAt)}
          </p>
        </div>
      </div>
      <div className="text-end">
        <p className={`font-bold ${isIncoming ? 'text-emerald-700' : 'text-slate-900'}`}>
          {isIncoming ? '+' : '-'}
          {formatDzd(tx.amountDinars, tx.amountCentimes)}
        </p>
        <StatusBadge status={tx.status} />
      </div>
    </li>
  );
}
