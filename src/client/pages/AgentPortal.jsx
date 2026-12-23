import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Banknote,
  Building2,
  CheckCircle2,
  ClipboardCheck,
  FileBadge2,
  PlusCircle,
  RefreshCw,
  Search,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import Layout from '../components/Layout.jsx';
import Modal from '../components/Modal.jsx';
import StatusBadge from '../components/StatusBadge.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useLanguage } from '../context/LanguageContext.jsx';
import { apiFetch } from '../lib/api.js';
import { formatDateTime, formatDzd, formatExpiryCountdown } from '../lib/format.js';

const TABS = [
  { id: 'kyc', labelKey: 'agent.tab.kyc', Icon: FileBadge2 },
  { id: 'topups', labelKey: 'agent.tab.topups', Icon: PlusCircle },
  { id: 'handins', labelKey: 'agent.tab.handins', Icon: ClipboardCheck },
  { id: 'refunds', labelKey: 'agent.tab.refunds', Icon: Banknote },
];

export default function AgentPortal() {
  const { token, user, logout } = useAuth();
  const { t } = useLanguage();
  const [activeTab, setActiveTab] = useState('kyc');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(null);

  const [agent, setAgent] = useState(null);
  const [presets, setPresets] = useState([1000, 2000, 5000, 10000, 20000]);
  const [pendingKyc, setPendingKyc] = useState([]);
  const [topUps, setTopUps] = useState([]);
  const [handIns, setHandIns] = useState([]);
  const [refunds, setRefunds] = useState([]);

  // Step 2 Passport Check Modal State
  const [kycLookupId, setKycLookupId] = useState('');
  const [kycModalTarget, setKycModalTarget] = useState(null);
  const [rejectReason, setRejectReason] = useState('');
  const [showRejectInput, setShowRejectInput] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Record Cash Top-Up State
  const [customerEmail, setCustomerEmail] = useState('');
  const [selectedPreset, setSelectedPreset] = useState(null);
  const [topUpNotes, setTopUpNotes] = useState('');
  const [eligibility, setEligibility] = useState(null);
  const [eligibilityError, setEligibilityError] = useState(null);
  const [topUpConfirmOpen, setTopUpConfirmOpen] = useState(false);

  // Hand-In State
  const [selectedTopUpIds, setSelectedTopUpIds] = useState([]);
  const [handInNotes, setHandInNotes] = useState('');

  // Refund Payout State
  const [refundLookup, setRefundLookup] = useState('');
  const [refundModalTarget, setRefundModalTarget] = useState(null);
  const [pickupCodeInput, setPickupCodeInput] = useState('');
  const [payoutNotes, setPayoutNotes] = useState('');

  const loadData = useCallback(
    async ({ silent = false } = {}) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const [profRes, presetRes, kycRes, topUpRes, handInRes, refundRes] = await Promise.all([
          apiFetch('/api/agent/profile', { token }),
          apiFetch('/api/agent/top-ups/presets', { token }),
          apiFetch('/api/agent/kyc/pending', { token }),
          apiFetch('/api/agent/top-ups', { token }),
          apiFetch('/api/agent/hand-ins', { token }),
          apiFetch('/api/agent/refunds', { token }),
        ]);
        setAgent(profRes?.agent || null);
        const list = presetRes?.presetsDinars || [1000, 2000, 5000, 10000, 20000];
        setPresets(list);
        setSelectedPreset((prev) => (prev && list.includes(prev) ? prev : list[0] || null));
        setPendingKyc(kycRes?.pendingCustomers || []);
        setTopUps(topUpRes?.topUps || []);
        setHandIns(handInRes?.handIns || []);
        setRefunds(refundRes?.refunds || []);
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
    [token, logout]
  );

  useEffect(() => {
    loadData();
  }, [loadData]);

  const limitDinars = agent?.cashExposureLimitDinars ?? 0;
  const currentExposureDinars = agent?.currentExposureDinars ?? 0;
  const remainingExposureDinars = agent?.remainingExposureDinars ?? 0;
  const exposurePct =
    limitDinars > 0 ? Math.min(100, Math.round((currentExposureDinars / limitDinars) * 100)) : 0;
  const isNearCap = exposurePct >= 80;

  const unbatchedPendingTopUps = topUps.filter(
    (tu) => tu.status === 'pending_hand_in' && !tu.handInId
  );

  // Step 2 KYC actions
  const handleKycLookup = async (e) => {
    e.preventDefault();
    if (!kycLookupId.trim()) return;
    setError(null);
    try {
      const res = await apiFetch(
        `/api/agent/kyc/customers/${encodeURIComponent(kycLookupId.trim())}`,
        { token }
      );
      setKycModalTarget({
        userId: res.customer?.id,
        name: res.customer?.name,
        email: res.customer?.email,
        kycStatus: res.customer?.kycStatus,
        verification: res.verification,
      });
      setShowRejectInput(false);
      setRejectReason('');
    } catch (err) {
      setError(err.message);
    }
  };

  const handleKycDecision = async (decision) => {
    if (!kycModalTarget) return;
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      const body =
        decision === 'reject'
          ? { decision: 'reject', rejectionReason: rejectReason.trim() }
          : { decision: 'approve' };
      const res = await apiFetch(
        `/api/agent/kyc/customers/${kycModalTarget.userId}/decision`,
        { method: 'POST', token, body }
      );
      setKycModalTarget(null);
      setRejectReason('');
      setShowRejectInput(false);
      setSuccess(res.message || `Passport check ${decision}d.`);
      await loadData({ silent: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  // Top-up eligibility & recording
  const handleCheckEligibility = async () => {
    if (!customerEmail.trim()) return;
    setEligibility(null);
    setEligibilityError(null);
    try {
      const res = await apiFetch('/api/agent/top-ups/check-eligibility', {
        method: 'POST',
        token,
        body: { customerEmail: customerEmail.trim() },
      });
      setEligibility(res);
    } catch (err) {
      setEligibilityError(err.message);
    }
  };

  const handleRecordTopUp = async () => {
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await apiFetch('/api/agent/top-ups', {
        method: 'POST',
        token,
        body: {
          customerEmail: customerEmail.trim(),
          amountDinars: selectedPreset,
          notes: topUpNotes.trim() || undefined,
        },
      });
      setTopUpConfirmOpen(false);
      setCustomerEmail('');
      setTopUpNotes('');
      setEligibility(null);
      setEligibilityError(null);
      setSuccess(
        res.message ||
          `Recorded ${formatDzd(selectedPreset)} pending_hand_in top-up (not yet spendable until Admin confirms hand-in).`
      );
      await loadData({ silent: true });
    } catch (err) {
      setTopUpConfirmOpen(false);
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  // Hand-in batch submission
  const toggleTopUpSelection = (id) => {
    setSelectedTopUpIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleSubmitHandIn = async (submitAll = false) => {
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      const body = { notes: handInNotes.trim() || undefined };
      if (!submitAll && selectedTopUpIds.length > 0) {
        body.topUpIds = selectedTopUpIds;
      }
      const res = await apiFetch('/api/agent/hand-ins', {
        method: 'POST',
        token,
        body,
      });
      setSelectedTopUpIds([]);
      setHandInNotes('');
      setSuccess(
        `Hand-in batch #${res.handIn?.id} submitted (${formatDzd(res.handIn?.expectedAmountDinars)}). Awaiting Admin confirmation.`
      );
      await loadData({ silent: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  // Refund lookup & payout
  const handleRefundLookup = async (e) => {
    e.preventDefault();
    if (!refundLookup.trim()) return;
    setError(null);
    try {
      const res = await apiFetch(
        `/api/agent/refunds/${encodeURIComponent(refundLookup.trim())}`,
        { token }
      );
      setRefundModalTarget({
        ...res.refund,
        customer: res.customer,
        passportSummary: res.passport || res.passportSummary,
      });
      setPickupCodeInput(res.refund?.pickupCode || '');
      setPayoutNotes('');
    } catch (err) {
      setError(err.message);
    }
  };

  const handleDisburseRefund = async (e) => {
    e.preventDefault();
    if (!refundModalTarget) return;
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await apiFetch(`/api/agent/refunds/${refundModalTarget.id}/pay`, {
        method: 'POST',
        token,
        body: {
          pickupCode: pickupCodeInput.trim(),
          notes: payoutNotes.trim() || undefined,
        },
      });
      setRefundModalTarget(null);
      setPickupCodeInput('');
      setPayoutNotes('');
      setSuccess(
        res.message || `Cash refund ${refundModalTarget.pickupCode} disbursed successfully.`
      );
      await loadData({ silent: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const rightSlot = (
    <button
      type="button"
      onClick={() => loadData({ silent: true })}
      disabled={refreshing}
      title="Refresh agent exposure, pending passport checks, top-ups, hand-ins, and refunds"
      aria-label="Refresh agent portal data"
      className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 text-sm font-medium text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-emerald-600 disabled:opacity-60"
    >
      <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
      <span className="hidden sm:inline">
        {refreshing ? t('common.refreshing') : t('common.refresh')}
      </span>
    </button>
  );

  return (
    <Layout rightSlot={rightSlot}>
      <div className="space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              {t('agent.title')} — {agent?.name || user?.name}
            </h1>
            <p className="mt-0.5 text-sm text-slate-600">
              {agent?.agentType === 'fixed_office'
                ? `Fixed-Location Office: ${agent?.office?.name || 'Assigned Office'}`
                : 'Individual Employee Agent'}{' '}
              • Code:{' '}
              <span className="font-mono font-bold text-slate-900">
                {agent?.verificationCode || '—'}
              </span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={agent?.active === false ? 'suspended' : 'active'} />
            {agent?.office && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-200 bg-indigo-50 px-3 py-1 text-xs font-semibold text-indigo-900">
                <Building2 className="h-3.5 w-3.5" aria-hidden="true" />
                Office Petty Float: {formatDzd(agent.office.refundPettyFloatDinars)}
              </span>
            )}
          </div>
        </div>

        {/* Cash Exposure Limit Meter — Explicitly NOT a prepaid float */}
        <section
          aria-label="Agent cash exposure limit"
          className={`rounded-2xl border p-5 shadow-xs ${
            isNearCap ? 'border-amber-300 bg-amber-50' : 'border-slate-200 bg-white'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-slate-900">{t('agent.exposureTitle')}</h2>
              <p className="text-xs text-slate-600">{t('agent.exposureSub')}</p>
            </div>
            <p className="text-sm font-bold text-slate-900">
              {formatDzd(currentExposureDinars)} / {formatDzd(limitDinars)} ({exposurePct}%)
            </p>
          </div>
          <div className="mt-3 h-3 w-full overflow-hidden rounded-full bg-slate-200">
            <div
              className={`h-full rounded-full transition-all ${
                isNearCap ? 'bg-amber-600' : 'bg-emerald-600'
              }`}
              style={{ width: `${exposurePct}%` }}
            />
          </div>
          <div className="mt-2 flex flex-wrap justify-between gap-2 text-xs text-slate-600">
            <span>Remaining capacity: <strong>{formatDzd(remainingExposureDinars)}</strong></span>
            <span>Un-submitted pending receipts: <strong>{unbatchedPendingTopUps.length}</strong></span>
          </div>
          {isNearCap && (
            <div className="mt-3 flex items-center gap-2 rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-semibold text-amber-950">
              <AlertTriangle className="h-4 w-4 text-amber-700" aria-hidden="true" />
              <span>
                80%+ Exposure Warning: Submit a Cash Hand-In batch to Admin soon before the cap
                blocks new customer top-ups.
              </span>
            </div>
          )}
        </section>

        {error && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}
        {success && (
          <div
            role="status"
            className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
          >
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{success}</span>
          </div>
        )}

        <nav
          aria-label="Agent portal sections"
          className="flex gap-1.5 overflow-x-auto border-b border-slate-200 pb-2"
        >
          {TABS.map(({ id, labelKey, Icon }) => {
            const active = activeTab === id;
            const badgeCount =
              id === 'kyc'
                ? pendingKyc.length
                : id === 'handins'
                  ? unbatchedPendingTopUps.length
                  : id === 'refunds'
                    ? refunds.length
                    : 0;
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
                <span>{t(labelKey)}</span>
                {badgeCount > 0 && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                      active ? 'bg-white/25 text-white' : 'bg-slate-200 text-slate-800'
                    }`}
                  >
                    {badgeCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {loading ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
            Loading Agent Portal...
          </div>
        ) : activeTab === 'kyc' ? (
          <div className="space-y-5">
            <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
              <h2 className="text-lg font-bold text-slate-900">
                Step 2 Physical Passport Checks (O-02)
              </h2>
              <p className="mt-1 text-sm text-slate-600">
                Compare the customer&apos;s pre-checked MRZ summary side-by-side with their physical
                passport. Zero manual passport typing required.
              </p>

              <form onSubmit={handleKycLookup} className="mt-4 flex flex-col gap-2.5 sm:flex-row">
                <label htmlFor="kyc-lookup-id" className="sr-only">
                  Customer User ID
                </label>
                <input
                  id="kyc-lookup-id"
                  value={kycLookupId}
                  onChange={(e) => setKycLookupId(e.target.value)}
                  placeholder="Lookup customer by numeric user ID..."
                  className="flex-1 min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus-visible:outline-2 focus-visible:outline-emerald-600"
                />
                <button
                  type="submit"
                  className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50"
                >
                  <Search className="h-4 w-4" aria-hidden="true" />
                  Lookup ID
                </button>
              </form>

              {pendingKyc.length === 0 ? (
                <p className="mt-5 rounded-xl border border-slate-200 bg-slate-50 px-4 py-6 text-center text-sm text-slate-500">
                  No customers currently waiting in <code>prechecked_pending_agent</code>.
                </p>
              ) : (
                <div className="mt-5 overflow-x-auto">
                  <table className="w-full text-start text-sm">
                    <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
                      <tr>
                        <th className="py-2.5 pe-4 text-start">Customer</th>
                        <th className="py-2.5 pe-4 text-start">Masked Hint</th>
                        <th className="py-2.5 pe-4 text-start">Country</th>
                        <th className="py-2.5 pe-4 text-start">Expiry</th>
                        <th className="py-2.5 text-end">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {pendingKyc.map((row) => (
                        <tr key={row.userId}>
                          <td className="py-3 pe-4">
                            <p className="font-semibold text-slate-900">{row.name}</p>
                            <p className="text-xs text-slate-500">{row.email}</p>
                          </td>
                          <td className="py-3 pe-4 font-mono text-xs text-slate-800">
                            {row.verification?.maskedHint || '—'}
                          </td>
                          <td className="py-3 pe-4 text-xs font-semibold text-slate-700">
                            {row.verification?.issuingCountry || '—'}
                          </td>
                          <td className="py-3 pe-4 text-xs text-slate-600">
                            {formatDateTime(row.verification?.expiresAt)}
                          </td>
                          <td className="py-3 text-end">
                            <button
                              type="button"
                              onClick={() => {
                                setKycModalTarget(row);
                                setShowRejectInput(false);
                                setRejectReason('');
                              }}
                              className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                            >
                              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                              Check Passport
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        ) : activeTab === 'topups' ? (
          <div className="space-y-5">
            <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
              <h2 className="text-lg font-bold text-slate-900">
                Record Fixed-Preset Cash Top-Up (Option B)
              </h2>
              <p className="mt-1 text-sm text-slate-600">
                Funds recorded here remain <strong>Pending (Not Yet Spendable)</strong> until an
                Administrator confirms your physical cash hand-in.
              </p>

              <div className="mt-4 space-y-4">
                <div>
                  <label htmlFor="tu-cust-email" className="block text-sm font-medium text-slate-800">
                    Customer email
                  </label>
                  <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
                    <input
                      id="tu-cust-email"
                      type="email"
                      value={customerEmail}
                      onChange={(e) => {
                        setCustomerEmail(e.target.value);
                        setEligibility(null);
                        setEligibilityError(null);
                      }}
                      placeholder="amira@example.com"
                      className="flex-1 min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus-visible:outline-2 focus-visible:outline-emerald-600"
                    />
                    <button
                      type="button"
                      onClick={handleCheckEligibility}
                      disabled={!customerEmail.trim()}
                      className="min-h-11 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                    >
                      Check Eligibility
                    </button>
                  </div>
                  {eligibility && (
                    <p className="mt-2 flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                      Customer eligible (email &amp; passport verified, account active).
                    </p>
                  )}
                  {eligibilityError && (
                    <p role="alert" className="mt-2 text-xs font-semibold text-rose-700">
                      {eligibilityError}
                    </p>
                  )}
                </div>

                <div>
                  <p className="block text-sm font-medium text-slate-800">
                    Fixed Cash Top-Up Preset (DZD)
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {presets.map((amount) => (
                      <button
                        key={amount}
                        type="button"
                        onClick={() => setSelectedPreset(amount)}
                        className={`min-h-11 rounded-xl border px-4 py-2 text-sm font-bold focus-visible:outline-2 focus-visible:outline-emerald-600 ${
                          selectedPreset === amount
                            ? 'border-emerald-600 bg-emerald-600 text-white'
                            : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
                        }`}
                      >
                        {formatDzd(amount)}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label htmlFor="tu-notes" className="block text-sm font-medium text-slate-800">
                    Notes (optional)
                  </label>
                  <input
                    id="tu-notes"
                    value={topUpNotes}
                    onChange={(e) => setTopUpNotes(e.target.value)}
                    placeholder="Cash receipt note..."
                    className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 text-sm"
                  />
                </div>

                <button
                  type="button"
                  disabled={!customerEmail.trim() || !selectedPreset}
                  onClick={() => setTopUpConfirmOpen(true)}
                  className="inline-flex min-h-11 items-center justify-center rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-55"
                >
                  Review &amp; Record {selectedPreset ? formatDzd(selectedPreset) : 'Cash Top-Up'}
                </button>
              </div>
            </section>

            <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
              <h3 className="text-base font-bold text-slate-900">Your Collected Top-Ups</h3>
              {topUps.length === 0 ? (
                <p className="mt-4 text-sm text-slate-500">No cash top-ups recorded yet.</p>
              ) : (
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full text-start text-sm">
                    <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
                      <tr>
                        <th className="py-2 pe-4 text-start">ID</th>
                        <th className="py-2 pe-4 text-start">Customer</th>
                        <th className="py-2 pe-4 text-start">Amount</th>
                        <th className="py-2 pe-4 text-start">Batch</th>
                        <th className="py-2 text-start">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {topUps.map((tu) => (
                        <tr key={tu.id}>
                          <td className="py-2.5 pe-4 font-mono text-xs text-slate-600">#{tu.id}</td>
                          <td className="py-2.5 pe-4 text-xs">
                            <p className="font-semibold text-slate-900">{tu.customer?.name}</p>
                            <p className="text-slate-500">{tu.customer?.email}</p>
                          </td>
                          <td className="py-2.5 pe-4 font-semibold text-slate-900">
                            {formatDzd(tu.amountDinars, tu.amountCentimes)}
                          </td>
                          <td className="py-2.5 pe-4 font-mono text-xs text-slate-600">
                            {tu.handInId ? `Batch #${tu.handInId}` : 'Not submitted'}
                          </td>
                          <td className="py-2.5">
                            <StatusBadge status={tu.status} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        ) : activeTab === 'handins' ? (
          <div className="space-y-5">
            <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
              <h2 className="text-lg font-bold text-slate-900">
                Submit Cash Hand-In Batch to Admin
              </h2>
              <p className="mt-1 text-sm text-slate-600">
                Group collected <code>pending_hand_in</code> receipts to deliver physical cash to
                an Administrator.
              </p>

              {unbatchedPendingTopUps.length === 0 ? (
                <p className="mt-4 rounded-xl border border-slate-200 bg-slate-50 px-4 py-5 text-center text-sm text-slate-500">
                  No un-submitted pending top-ups waiting for hand-in.
                </p>
              ) : (
                <div className="mt-4 space-y-4">
                  <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                    {unbatchedPendingTopUps.map((tu) => (
                      <li key={tu.id} className="flex items-center justify-between gap-3 px-4 py-3">
                        <label className="flex flex-1 cursor-pointer items-center gap-3 text-sm">
                          <input
                            type="checkbox"
                            checked={selectedTopUpIds.includes(tu.id)}
                            onChange={() => toggleTopUpSelection(tu.id)}
                            className="h-4 w-4 rounded border-slate-300 text-emerald-600"
                          />
                          <span>
                            <strong>#{tu.id}</strong> — {tu.customer?.name} ({tu.customer?.email})
                          </span>
                        </label>
                        <strong className="text-sm text-slate-900">
                          {formatDzd(tu.amountDinars)}
                        </strong>
                      </li>
                    ))}
                  </ul>
                  <input
                    value={handInNotes}
                    onChange={(e) => setHandInNotes(e.target.value)}
                    placeholder="Optional hand-in notes (envelope #, courier, time)..."
                    className="block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 text-sm"
                  />
                  <div className="flex flex-wrap gap-2.5">
                    <button
                      type="button"
                      disabled={submitting || selectedTopUpIds.length === 0}
                      onClick={() => handleSubmitHandIn(false)}
                      className="min-h-11 rounded-xl border border-emerald-600 bg-white px-4 py-2 text-sm font-semibold text-emerald-800 hover:bg-emerald-50 disabled:opacity-50"
                    >
                      Submit Selected ({selectedTopUpIds.length})
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => handleSubmitHandIn(true)}
                      className="min-h-11 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                    >
                      Submit All Pending ({unbatchedPendingTopUps.length})
                    </button>
                  </div>
                </div>
              )}
            </section>

            <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
              <h3 className="text-base font-bold text-slate-900">Hand-In Batch History</h3>
              {handIns.length === 0 ? (
                <p className="mt-4 text-sm text-slate-500">No hand-in batches submitted yet.</p>
              ) : (
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full text-start text-sm">
                    <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
                      <tr>
                        <th className="py-2 pe-4 text-start">Batch</th>
                        <th className="py-2 pe-4 text-start">Expected</th>
                        <th className="py-2 pe-4 text-start">Confirmed</th>
                        <th className="py-2 pe-4 text-start">Shortage</th>
                        <th className="py-2 text-start">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {handIns.map((h) => (
                        <tr key={h.id}>
                          <td className="py-2.5 pe-4 font-mono text-xs text-slate-700">#{h.id}</td>
                          <td className="py-2.5 pe-4 font-semibold">
                            {formatDzd(h.expectedAmountDinars)}
                          </td>
                          <td className="py-2.5 pe-4">
                            {h.confirmedAmountDinars !== null
                              ? formatDzd(h.confirmedAmountDinars)
                              : '—'}
                          </td>
                          <td className="py-2.5 pe-4 text-xs font-semibold text-orange-800">
                            {h.shortageAmountDinars > 0 ? formatDzd(h.shortageAmountDinars) : '0 DZD'}
                          </td>
                          <td className="py-2.5">
                            <StatusBadge status={h.status} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        ) : (
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
            <h2 className="text-lg font-bold text-slate-900">
              Office Cash Refund Disbursements (O-09 Hybrid)
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Walk-in requests <code>&lt;= 20,000 DZD</code> pay from Fixed-Office petty float;
              scheduled next-day pickups must be marked <code>ready_for_pickup</code> by Admin first.
            </p>

            <form onSubmit={handleRefundLookup} className="mt-4 flex flex-col gap-2.5 sm:flex-row">
              <label htmlFor="ref-lookup-code" className="sr-only">
                Refund Pickup Code or ID
              </label>
              <input
                id="ref-lookup-code"
                value={refundLookup}
                onChange={(e) => setRefundLookup(e.target.value)}
                placeholder="Lookup pickup code (e.g. RF-ABC123) or ID..."
                className="flex-1 min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 font-mono text-sm"
              />
              <button
                type="submit"
                className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50"
              >
                <Search className="h-4 w-4" aria-hidden="true" />
                Lookup Refund
              </button>
            </form>

            {refunds.length === 0 ? (
              <p className="mt-5 rounded-xl border border-slate-200 bg-slate-50 px-4 py-6 text-center text-sm text-slate-500">
                {agent?.agentType === 'individual'
                  ? 'Cash refund disbursements are handled at Fixed-Location Offices only.'
                  : 'No open refund requests assigned to your office right now.'}
              </p>
            ) : (
              <div className="mt-5 overflow-x-auto">
                <table className="w-full text-start text-sm">
                  <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
                    <tr>
                      <th className="py-2.5 pe-4 text-start">Code</th>
                      <th className="py-2.5 pe-4 text-start">Customer</th>
                      <th className="py-2.5 pe-4 text-start">Amount</th>
                      <th className="py-2.5 pe-4 text-start">Status</th>
                      <th className="py-2.5 pe-4 text-start">Expiry</th>
                      <th className="py-2.5 text-end">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {refunds.map((r) => (
                      <tr key={r.id}>
                        <td className="py-3 pe-4 font-mono text-xs font-bold text-slate-900">
                          {r.pickupCode}
                        </td>
                        <td className="py-3 pe-4 text-xs">
                          <p className="font-semibold text-slate-900">{r.customer?.name}</p>
                          <p className="text-slate-500">
                            Passport: {r.passportSummary?.maskedHint || 'Unverified'}
                          </p>
                        </td>
                        <td className="py-3 pe-4 font-semibold text-slate-900">
                          {formatDzd(r.amountDinars)}
                        </td>
                        <td className="py-3 pe-4">
                          <StatusBadge status={r.status} />
                        </td>
                        <td className="py-3 pe-4 text-xs text-slate-600">
                          {formatExpiryCountdown(r.expiresAt)}
                        </td>
                        <td className="py-3 text-end">
                          <button
                            type="button"
                            disabled={r.status !== 'locked_refund' && r.status !== 'ready_for_pickup'}
                            onClick={() => {
                              setRefundModalTarget(r);
                              setPickupCodeInput(r.pickupCode || '');
                              setPayoutNotes('');
                            }}
                            className="min-h-9 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-45"
                          >
                            Pay Cash
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {/* Modal 1: Side-by-Side Physical Passport Check (O-02 Step 2) */}
        <Modal
          open={Boolean(kycModalTarget)}
          title="Physical Passport Check (Step 2)"
          onClose={() => !submitting && setKycModalTarget(null)}
        >
          {kycModalTarget && (
            <div className="space-y-4 text-sm">
              <dl className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs">
                <div>
                  <dt className="text-slate-500">Customer Name</dt>
                  <dd className="mt-0.5 font-bold text-slate-900">{kycModalTarget.name}</dd>
                </div>
                <div>
                  <dt className="text-slate-500">Email</dt>
                  <dd className="mt-0.5 font-semibold text-slate-800">{kycModalTarget.email}</dd>
                </div>
                <div>
                  <dt className="text-slate-500">Masked Passport Hint</dt>
                  <dd className="mt-0.5 font-mono text-sm font-bold text-slate-900">
                    {kycModalTarget.verification?.maskedHint || '—'}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">Issuing Country</dt>
                  <dd className="mt-0.5 font-semibold text-slate-900">
                    {kycModalTarget.verification?.issuingCountry || '—'}
                  </dd>
                </div>
                <div className="col-span-2">
                  <dt className="text-slate-500">Expiry Date</dt>
                  <dd className="mt-0.5 font-semibold text-slate-900">
                    {formatDateTime(kycModalTarget.verification?.expiresAt)}
                  </dd>
                </div>
              </dl>

              {showRejectInput && (
                <div>
                  <label htmlFor="kyc-reject-reason" className="block text-xs font-semibold text-rose-800">
                    Mandatory rejection reason
                  </label>
                  <textarea
                    id="kyc-reject-reason"
                    rows={3}
                    value={rejectReason}
                    onChange={(e) => setRejectReason(e.target.value)}
                    placeholder="e.g. Physical passport photo/name does not match customer account"
                    className="mt-1 block w-full rounded-xl border border-rose-300 px-3 py-2 text-sm"
                  />
                </div>
              )}

              <div className="flex flex-wrap justify-end gap-2 pt-2">
                {!showRejectInput ? (
                  <>
                    <button
                      type="button"
                      onClick={() => setShowRejectInput(true)}
                      className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-rose-300 bg-rose-50 px-4 py-2 text-sm font-semibold text-rose-800 hover:bg-rose-100"
                    >
                      <XCircle className="h-4 w-4" aria-hidden="true" />
                      Reject
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => handleKycDecision('approve')}
                      className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                    >
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                      {submitting ? 'Approving...' : 'Approve Physical Passport'}
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => setShowRejectInput(false)}
                      className="min-h-10 rounded-lg border border-slate-300 px-4 py-2 text-sm"
                    >
                      Back
                    </button>
                    <button
                      type="button"
                      disabled={submitting || !rejectReason.trim()}
                      onClick={() => handleKycDecision('reject')}
                      className="min-h-10 rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-60"
                    >
                      {submitting ? 'Rejecting...' : 'Confirm Rejection'}
                    </button>
                  </>
                )}
              </div>
            </div>
          )}
        </Modal>

        {/* Modal 2: Agent Cash-Receipt Confirmation */}
        <Modal
          open={topUpConfirmOpen}
          title="Confirm Cash Top-Up Receipt (Option B)"
          onClose={() => !submitting && setTopUpConfirmOpen(false)}
        >
          <div className="space-y-4 text-sm text-slate-700">
            <p>
              Confirm you have physically received{' '}
              <strong className="text-slate-900">{formatDzd(selectedPreset)}</strong> in cash from{' '}
              <strong className="text-slate-900">{customerEmail}</strong>.
            </p>
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
              Funds will stay <strong>Pending (Not Yet Spendable)</strong> in the customer&apos;s
              app and raise your cash exposure cap until an Admin confirms your hand-in.
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setTopUpConfirmOpen(false)}
                className="min-h-10 rounded-lg border border-slate-300 px-4 py-2 text-sm"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleRecordTopUp}
                className="min-h-10 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
              >
                {submitting ? 'Recording...' : 'Record Pending Cash Top-Up'}
              </button>
            </div>
          </div>
        </Modal>

        {/* Modal 3: Disburse Physical Cash Refund */}
        <Modal
          open={Boolean(refundModalTarget)}
          title="Disburse Physical Cash Refund"
          onClose={() => !submitting && setRefundModalTarget(null)}
        >
          {refundModalTarget && (
            <form onSubmit={handleDisburseRefund} className="space-y-4 text-sm">
              <dl className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs">
                <div>
                  <dt className="text-slate-500">Customer</dt>
                  <dd className="font-bold text-slate-900">{refundModalTarget.customer?.name}</dd>
                </div>
                <div>
                  <dt className="text-slate-500">Cash Amount (0 Fee)</dt>
                  <dd className="font-bold text-emerald-800">
                    {formatDzd(refundModalTarget.amountDinars)}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">Masked Passport</dt>
                  <dd className="font-mono font-bold text-slate-900">
                    {refundModalTarget.passportSummary?.maskedHint || '—'}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">Status</dt>
                  <dd>
                    <StatusBadge status={refundModalTarget.status} />
                  </dd>
                </div>
              </dl>

              <div>
                <label htmlFor="pay-pickup-code" className="block text-sm font-medium text-slate-800">
                  Pickup code
                </label>
                <input
                  id="pay-pickup-code"
                  required
                  value={pickupCodeInput}
                  onChange={(e) => setPickupCodeInput(e.target.value.toUpperCase())}
                  className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 font-mono text-sm"
                />
              </div>
              <div>
                <label htmlFor="pay-notes" className="block text-sm font-medium text-slate-800">
                  Payout notes (optional)
                </label>
                <input
                  id="pay-notes"
                  value={payoutNotes}
                  onChange={(e) => setPayoutNotes(e.target.value)}
                  placeholder="Passport checked in person..."
                  className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 text-sm"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setRefundModalTarget(null)}
                  className="min-h-10 rounded-lg border border-slate-300 px-4 py-2 text-sm"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="min-h-10 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                >
                  {submitting
                    ? 'Disbursing...'
                    : `Mark Paid (${formatDzd(refundModalTarget.amountDinars)})`}
                </button>
              </div>
            </form>
          )}
        </Modal>
      </div>
    </Layout>
  );
}
