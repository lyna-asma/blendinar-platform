import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  Banknote,
  CheckCircle2,
  Copy,
  ExternalLink,
  FlaskConical,
  KeyRound,
  Receipt,
  RefreshCw,
  RotateCw,
  Store,
  Trash2,
  Wallet,
} from 'lucide-react';
import Layout from '../components/Layout.jsx';
import Modal from '../components/Modal.jsx';
import StatusBadge from '../components/StatusBadge.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useLanguage } from '../context/LanguageContext.jsx';
import { apiFetch } from '../lib/api.js';
import { formatDateTime, formatDzd, formatExactCentimesHint } from '../lib/format.js';

const TABS = [
  { id: 'overview', labelKey: 'merch.tab.overview', Icon: Receipt },
  { id: 'payouts', labelKey: 'merch.tab.payouts', Icon: Banknote },
  { id: 'apikeys', labelKey: 'merch.tab.apikeys', Icon: KeyRound },
  { id: 'testcheckout', labelKey: 'merch.tab.testcheckout', Icon: FlaskConical },
  { id: 'profile', labelKey: 'merch.tab.profile', Icon: Store },
];

export default function MerchantPortal() {
  const { token, user, logout } = useAuth();
  const { t } = useLanguage();
  const [activeTab, setActiveTab] = useState('overview');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  const [balanceData, setBalanceData] = useState(null);
  const [profileData, setProfileData] = useState(null);
  const [transactions, setTransactions] = useState([]);
  const [payoutData, setPayoutData] = useState({ payouts: [], totalSettledDinars: 0 });
  const [apiKeys, setApiKeys] = useState([]);

  // Store Profile Form
  const [businessName, setBusinessName] = useState('');
  const [websiteUrl, setWebsiteUrl] = useState('');
  const [category, setCategory] = useState('Retail');
  const [ccpAccountDetails, setCcpAccountDetails] = useState('');
  const [instagramHandle, setInstagramHandle] = useState('');
  const [contactInfo, setContactInfo] = useState('');

  // API Key State
  const [keyLabel, setKeyLabel] = useState('Default Storefront Key');
  const [revealedCredentials, setRevealedCredentials] = useState(null);
  const [copiedField, setCopiedField] = useState(null);

  // Built-In Test Checkout Session Generator (in-memory only)
  const [testApiKey, setTestApiKey] = useState('');
  const [testApiSecret, setTestApiSecret] = useState('');
  const [testAmountDinars, setTestAmountDinars] = useState('1500');
  const [testOrderRef, setTestOrderRef] = useState('ORD-DEMO-1');
  const [testDescription, setTestDescription] = useState('Demo Storefront Order');
  const [testReturnUrl, setTestReturnUrl] = useState('');
  const [testCancelUrl, setTestCancelUrl] = useState('');
  const [createdSession, setCreatedSession] = useState(null);

  const loadData = useCallback(
    async ({ silent = false } = {}) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const [profRes, balRes, txRes, payoutRes, keyRes] = await Promise.all([
          apiFetch('/api/merchant/profile', { token }),
          apiFetch('/api/merchant/balance', { token }),
          apiFetch('/api/merchant/transactions', { token }),
          apiFetch('/api/merchant/payouts', { token }),
          apiFetch('/api/merchant/api-keys', { token }),
        ]);

        const merchant = profRes?.merchant || null;
        setProfileData(merchant);
        setBalanceData(balRes);
        setTransactions(txRes?.transactions || []);
        setPayoutData(payoutRes || { payouts: [], totalSettledDinars: 0 });
        setApiKeys(keyRes?.apiKeys || []);

        const p = merchant?.profile;
        if (p) {
          setBusinessName(p.businessName || '');
          setWebsiteUrl(p.websiteUrl || '');
          setCategory(p.category || 'Retail');
          setCcpAccountDetails(p.ccpAccountDetails || '');
          setInstagramHandle(p.instagramHandle || '');
          setContactInfo(p.contactInfo || '');
          if (p.websiteUrl) {
            const base = p.websiteUrl.replace(/\/$/, '');
            setTestReturnUrl((prev) => prev || `${base}/return`);
            setTestCancelUrl((prev) => prev || `${base}/cancel`);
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
    [token, logout]
  );

  useEffect(() => {
    loadData();
  }, [loadData]);

  const copyText = async (label, value) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(label);
      window.setTimeout(() => setCopiedField(null), 1500);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleSaveProfile = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      await apiFetch('/api/merchant/profile', {
        method: 'PUT',
        token,
        body: {
          businessName: businessName.trim(),
          websiteUrl: websiteUrl.trim(),
          category: category.trim(),
          ccpAccountDetails: ccpAccountDetails.trim(),
          instagramHandle: instagramHandle.trim() || undefined,
          contactInfo: contactInfo.trim() || undefined,
        },
      });
      setSuccess('Store profile saved.');
      await loadData({ silent: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleIssueKey = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await apiFetch('/api/merchant/api-keys', {
        method: 'POST',
        token,
        body: { label: keyLabel.trim() || 'Default Storefront Key' },
      });
      const creds = res.credentials;
      setRevealedCredentials(creds);
      if (creds?.apiKey && creds?.apiSecret) {
        setTestApiKey(creds.apiKey);
        setTestApiSecret(creds.apiSecret);
      }
      await loadData({ silent: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleRotateKey = async (keyId) => {
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await apiFetch(`/api/merchant/api-keys/${keyId}/rotate`, {
        method: 'POST',
        token,
        body: {},
      });
      const creds = res.credentials;
      setRevealedCredentials(creds);
      if (creds?.apiKey && creds?.apiSecret) {
        setTestApiKey(creds.apiKey);
        setTestApiSecret(creds.apiSecret);
      }
      setSuccess('API key rotated. Old key is now revoked.');
      await loadData({ silent: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevokeKey = async (keyId) => {
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      await apiFetch(`/api/merchant/api-keys/${keyId}/revoke`, {
        method: 'POST',
        token,
        body: {},
      });
      setSuccess('API key revoked.');
      await loadData({ silent: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateTestSession = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    setCreatedSession(null);
    try {
      const res = await apiFetch('/api/merchant/checkout-sessions', {
        method: 'POST',
        headers: {
          'X-Api-Key': testApiKey.trim(),
          'X-Api-Secret': testApiSecret.trim(),
        },
        body: {
          amountDinars: Number(testAmountDinars),
          orderRef: testOrderRef.trim() || undefined,
          description: testDescription.trim() || undefined,
          returnUrl: testReturnUrl.trim(),
          cancelUrl: testCancelUrl.trim() || undefined,
        },
      });
      setCreatedSession(res);
      setSuccess(`Checkout session created! Open ${res.checkoutUrl} as a Customer to pay.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const verificationStatus = balanceData?.verificationStatus || 'unverified';
  const sub = balanceData?.subscription || profileData?.subscription || null;
  const subBadgeStatus =
    sub?.status === 'active'
      ? 'subscription_active'
      : sub?.status === 'past_due'
        ? 'subscription_past_due'
        : sub?.status || 'pending';

  const payableDinars = balanceData?.payableBalanceDinars ?? 0;
  const settledDinars = payoutData?.totalSettledDinars ?? 0;

  const rightSlot = (
    <button
      type="button"
      onClick={() => loadData({ silent: true })}
      disabled={refreshing}
      title="Refresh merchant payable balance, sales, payouts, subscription, and API keys"
      aria-label="Refresh merchant portal data"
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
              {balanceData?.businessName || user?.name}
            </h1>
            <p className="mt-0.5 text-sm text-slate-600">
              {balanceData?.websiteDomain ? (
                <span className="font-mono">{balanceData.websiteDomain}</span>
              ) : (
                'Complete Store Profile to add your website URL and CCP details'
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge
              status={verificationStatus === 'verified' ? 'verified' : 'unverified'}
              labelOverride={
                verificationStatus === 'verified'
                  ? 'Verified Merchant'
                  : 'Unverified Merchant (0 DZD Limit)'
              }
            />
            {sub && <StatusBadge status={subBadgeStatus} />}
          </div>
        </div>

        {/* Subscription Renewal / Past-Due / Pending Clock Banner (O-06b & O-07) */}
        {sub?.renewalBannerMessage && (
          <div
            role="note"
            className={`flex items-start gap-2.5 rounded-2xl border p-4 text-sm ${
              sub.status === 'past_due' || sub.status === 'canceled'
                ? 'border-rose-300 bg-rose-50 text-rose-950'
                : 'border-amber-200 bg-amber-50 text-amber-950'
            }`}
          >
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <div>
              <p className="font-semibold">Monthly B2B Subscription Notice (Stream 1 — O-06b)</p>
              <p className="mt-0.5 text-xs leading-relaxed">{sub.renewalBannerMessage}</p>
            </div>
          </div>
        )}

        {/* Payable Balance & Settled Summary Cards */}
        <section className="grid gap-4 md:grid-cols-3">
          <article className="rounded-2xl border border-emerald-200 bg-white p-5 shadow-xs">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wide text-emerald-800">
                {t('merch.payableCard')}
              </span>
              <Wallet className="h-5 w-5 text-emerald-600" aria-hidden="true" />
            </div>
            <p className="mt-2.5 text-3xl font-bold text-slate-900">
              {formatDzd(payableDinars, balanceData?.payableBalanceCentimes)}
            </p>
            {formatExactCentimesHint(balanceData?.payableBalanceCentimes) && (
              <p className="text-xs text-slate-500">
                {formatExactCentimesHint(balanceData.payableBalanceCentimes)}
              </p>
            )}
            <p className="mt-1 text-xs text-slate-600">
              Earned net sales awaiting daily CCP payout (never deducted for B2B subscriptions).
            </p>
          </article>

          <article className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                {t('merch.settledCard')}
              </span>
              <Banknote className="h-5 w-5 text-slate-600" aria-hidden="true" />
            </div>
            <p className="mt-2.5 text-3xl font-bold text-slate-900">
              {formatDzd(settledDinars, payoutData?.totalSettledCentimes)}
            </p>
            <p className="mt-1 text-xs text-slate-600">
              Simulated Algérie Poste CCP transfers confirmed by Admin.
            </p>
          </article>

          <article className="rounded-2xl border border-sky-200 bg-sky-50/50 p-5 shadow-xs">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wide text-sky-900">
                {t('merch.subCard')}
              </span>
              <Store className="h-5 w-5 text-sky-700" aria-hidden="true" />
            </div>
            <p className="mt-2.5 text-2xl font-bold text-slate-900">
              {sub ? `${formatDzd(sub.monthlyFeeDinars)} / mo` : 'Not initialized'}
            </p>
            <p className="mt-1 text-xs text-slate-700">
              {sub?.currentPeriodEnd
                ? `Current period ends ${formatDateTime(sub.currentPeriodEnd)}`
                : '30-day clock starts on Admin verification.'}
            </p>
          </article>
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
          aria-label="Merchant portal sections"
          className="flex gap-1.5 overflow-x-auto border-b border-slate-200 pb-2"
        >
          {TABS.map(({ id, labelKey, Icon }) => {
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
                {t(labelKey)}
              </button>
            );
          })}
        </nav>

        {loading ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
            Loading Merchant Portal...
          </div>
        ) : activeTab === 'overview' ? (
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
            <h2 className="text-lg font-bold text-slate-900">
              Isolated Sales &amp; Stream 2 Fee History
            </h2>
            {transactions.length === 0 ? (
              <p className="mt-4 text-sm text-slate-500">No merchant sales or payouts yet.</p>
            ) : (
              <div className="mt-4 overflow-x-auto">
                <table className="w-full text-start text-sm">
                  <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
                    <tr>
                      <th className="py-2.5 pe-4 text-start">Date</th>
                      <th className="py-2.5 pe-4 text-start">Description</th>
                      <th className="py-2.5 pe-4 text-end">Gross</th>
                      <th className="py-2.5 pe-4 text-end">Fee</th>
                      <th className="py-2.5 pe-4 text-end">Net</th>
                      <th className="py-2.5 text-start">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {transactions.map((tx) => (
                      <tr key={tx.id}>
                        <td className="py-3 pe-4 text-xs text-slate-600 whitespace-nowrap">
                          {formatDateTime(tx.createdAt)}
                        </td>
                        <td className="py-3 pe-4 text-xs text-slate-800">
                          {tx.description || tx.type}
                        </td>
                        <td className="py-3 pe-4 text-end font-medium whitespace-nowrap">
                          {formatDzd(tx.grossAmountDinars, tx.grossAmountCentimes)}
                        </td>
                        <td className="py-3 pe-4 text-end text-xs text-rose-700 whitespace-nowrap">
                          {tx.feeAmountCentimes > 0
                            ? `-${formatDzd(tx.feeAmountDinars, tx.feeAmountCentimes)}`
                            : '0 DZD'}
                        </td>
                        <td className="py-3 pe-4 text-end font-bold text-emerald-700 whitespace-nowrap">
                          {tx.direction === 'in' ? '+' : '-'}
                          {formatDzd(tx.netAmountDinars, tx.netAmountCentimes)}
                        </td>
                        <td className="py-3">
                          <StatusBadge status={tx.status} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        ) : activeTab === 'payouts' ? (
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
            <h2 className="text-lg font-bold text-slate-900">
              Daily Simulated CCP Payout History (O-08)
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              {payoutData?.simulatedNotice ||
                'Daily settlement batches (00:00 Africa/Algiers) include earned payable balances >= 1,000 DZD (configurable minimum). All CCP transfers are 100% simulated.'}
            </p>
            {(payoutData?.payouts || []).length === 0 ? (
              <p className="mt-5 rounded-xl border border-slate-200 bg-slate-50 px-4 py-6 text-center text-sm text-slate-500">
                No CCP payout batches prepared for your store yet.
              </p>
            ) : (
              <div className="mt-4 overflow-x-auto">
                <table className="w-full text-start text-sm">
                  <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
                    <tr>
                      <th className="py-2.5 pe-4 text-start">Cutoff</th>
                      <th className="py-2.5 pe-4 text-start">CCP Snapshot</th>
                      <th className="py-2.5 pe-4 text-end">Net Amount</th>
                      <th className="py-2.5 pe-4 text-start">Status</th>
                      <th className="py-2.5 text-start">Notes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {payoutData.payouts.map((p) => (
                      <tr key={p.id}>
                        <td className="py-3 pe-4 font-mono text-xs">{p.cutoffKey}</td>
                        <td className="py-3 pe-4 font-mono text-xs text-slate-700">
                          {p.ccpAccountSnapshot}
                        </td>
                        <td className="py-3 pe-4 text-end font-bold">
                          {formatDzd(p.netAmountDinars, p.netAmountCentimes)}
                        </td>
                        <td className="py-3 pe-4">
                          <StatusBadge status={p.status} />
                        </td>
                        <td className="py-3 text-xs text-slate-600">{p.statusReason || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        ) : activeTab === 'apikeys' ? (
          <div className="space-y-5">
            <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
              <h2 className="text-lg font-bold text-slate-900">Issue Merchant API Key</h2>
              <p className="mt-1 text-sm text-slate-600">
                Secrets are hashed with SHA-256 in PostgreSQL and shown <strong>once</strong> at
                creation or rotation.
              </p>
              <form onSubmit={handleIssueKey} className="mt-4 flex flex-col gap-3 sm:flex-row">
                <label htmlFor="key-label" className="sr-only">
                  API Key Label
                </label>
                <input
                  id="key-label"
                  value={keyLabel}
                  onChange={(e) => setKeyLabel(e.target.value)}
                  placeholder="Default Storefront Key"
                  className="flex-1 min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 text-sm"
                />
                <button
                  type="submit"
                  disabled={submitting}
                  className="min-h-11 rounded-xl bg-emerald-600 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                >
                  {submitting ? 'Issuing...' : 'Issue New API Key'}
                </button>
              </form>
            </section>

            <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
              <h3 className="text-base font-bold text-slate-900">API Keys</h3>
              {apiKeys.length === 0 ? (
                <p className="mt-4 text-sm text-slate-500">No API keys issued yet.</p>
              ) : (
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full text-start text-sm">
                    <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
                      <tr>
                        <th className="py-2.5 pe-4 text-start">Label</th>
                        <th className="py-2.5 pe-4 text-start">API Key</th>
                        <th className="py-2.5 pe-4 text-start">Secret Prefix</th>
                        <th className="py-2.5 pe-4 text-start">Status</th>
                        <th className="py-2.5 text-end">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {apiKeys.map((k) => (
                        <tr key={k.id}>
                          <td className="py-3 pe-4 font-medium">{k.label}</td>
                          <td className="py-3 pe-4 font-mono text-xs">{k.apiKey}</td>
                          <td className="py-3 pe-4 font-mono text-xs text-slate-500">
                            {k.secretPrefix}••••
                          </td>
                          <td className="py-3 pe-4">
                            <StatusBadge status={k.status === 'active' ? 'active' : 'failed'} labelOverride={k.status} />
                          </td>
                          <td className="py-3 text-end whitespace-nowrap">
                            {k.status === 'active' && (
                              <div className="inline-flex gap-2">
                                <button
                                  type="button"
                                  disabled={submitting}
                                  onClick={() => handleRotateKey(k.id)}
                                  className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                                >
                                  <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
                                  Rotate
                                </button>
                                <button
                                  type="button"
                                  disabled={submitting}
                                  onClick={() => handleRevokeKey(k.id)}
                                  className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-800 hover:bg-rose-100"
                                >
                                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                  Revoke
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        ) : activeTab === 'testcheckout' ? (
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
            <h2 className="text-lg font-bold text-slate-900">
              Built-In Hosted Checkout Session Generator
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Calls <code>POST /api/merchant/checkout-sessions</code> using your Merchant API Key
              and Secret so you can test the full Hosted Checkout flow end-to-end without Postman.
            </p>
            <form onSubmit={handleCreateTestSession} className="mt-5 space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="tc-key" className="block text-sm font-medium text-slate-800">
                    X-Api-Key
                  </label>
                  <input
                    id="tc-key"
                    required
                    value={testApiKey}
                    onChange={(e) => setTestApiKey(e.target.value)}
                    placeholder="mk_..."
                    className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 font-mono text-xs"
                  />
                </div>
                <div>
                  <label htmlFor="tc-secret" className="block text-sm font-medium text-slate-800">
                    X-Api-Secret
                  </label>
                  <input
                    id="tc-secret"
                    type="password"
                    required
                    value={testApiSecret}
                    onChange={(e) => setTestApiSecret(e.target.value)}
                    placeholder="Paste secret shown once at creation"
                    className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 font-mono text-xs"
                  />
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-3">
                <div>
                  <label htmlFor="tc-amount" className="block text-sm font-medium text-slate-800">
                    Amount (whole DZD)
                  </label>
                  <input
                    id="tc-amount"
                    type="number"
                    min={1}
                    step={1}
                    required
                    value={testAmountDinars}
                    onChange={(e) => setTestAmountDinars(e.target.value)}
                    className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="tc-ref" className="block text-sm font-medium text-slate-800">
                    Order Reference
                  </label>
                  <input
                    id="tc-ref"
                    value={testOrderRef}
                    onChange={(e) => setTestOrderRef(e.target.value)}
                    className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 font-mono text-xs"
                  />
                </div>
                <div>
                  <label htmlFor="tc-desc" className="block text-sm font-medium text-slate-800">
                    Description
                  </label>
                  <input
                    id="tc-desc"
                    value={testDescription}
                    onChange={(e) => setTestDescription(e.target.value)}
                    className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 text-sm"
                  />
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="tc-return" className="block text-sm font-medium text-slate-800">
                    Return URL (must match store domain)
                  </label>
                  <input
                    id="tc-return"
                    type="url"
                    required
                    value={testReturnUrl}
                    onChange={(e) => setTestReturnUrl(e.target.value)}
                    placeholder="https://saharacrafts.dz/return"
                    className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 font-mono text-xs"
                  />
                </div>
                <div>
                  <label htmlFor="tc-cancel" className="block text-sm font-medium text-slate-800">
                    Cancel URL (optional)
                  </label>
                  <input
                    id="tc-cancel"
                    type="url"
                    value={testCancelUrl}
                    onChange={(e) => setTestCancelUrl(e.target.value)}
                    placeholder="https://saharacrafts.dz/cancel"
                    className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 font-mono text-xs"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="min-h-11 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
              >
                {submitting ? 'Creating Session...' : 'Generate 5-Min Checkout Session'}
              </button>
            </form>

            {createdSession && (
              <div className="mt-5 space-y-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm">
                <p className="font-bold text-emerald-950">Checkout Session Ready!</p>
                <p className="font-mono text-xs break-all text-slate-800">
                  {window.location.origin}
                  {createdSession.checkoutUrl}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Link
                    to={createdSession.checkoutUrl}
                    className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
                  >
                    Open Hosted Checkout
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  </Link>
                  <button
                    type="button"
                    onClick={() =>
                      copyText('checkoutUrl', `${window.location.origin}${createdSession.checkoutUrl}`)
                    }
                    className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-4 py-2 text-xs font-semibold text-emerald-900 hover:bg-emerald-100"
                  >
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    {copiedField === 'checkoutUrl' ? 'Copied!' : 'Copy Link'}
                  </button>
                </div>
              </div>
            )}
          </section>
        ) : (
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
            <h2 className="text-lg font-bold text-slate-900">External Store Profile</h2>
            <p className="mt-1 text-sm text-slate-600">
              A valid external website URL (http/https) and CCP payout account are required.
            </p>
            <form onSubmit={handleSaveProfile} className="mt-5 space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="mp-name" className="block text-sm font-medium text-slate-800">
                    Business name
                  </label>
                  <input
                    id="mp-name"
                    required
                    value={businessName}
                    onChange={(e) => setBusinessName(e.target.value)}
                    className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="mp-cat" className="block text-sm font-medium text-slate-800">
                    Category
                  </label>
                  <input
                    id="mp-cat"
                    required
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 text-sm"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="mp-url" className="block text-sm font-medium text-slate-800">
                  Website URL
                </label>
                <input
                  id="mp-url"
                  type="url"
                  required
                  value={websiteUrl}
                  onChange={(e) => setWebsiteUrl(e.target.value)}
                  className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 text-sm"
                />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="mp-ccp" className="block text-sm font-medium text-slate-800">
                    CCP payout details
                  </label>
                  <input
                    id="mp-ccp"
                    required
                    value={ccpAccountDetails}
                    onChange={(e) => setCcpAccountDetails(e.target.value)}
                    className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="mp-ig" className="block text-sm font-medium text-slate-800">
                    Instagram handle (optional)
                  </label>
                  <input
                    id="mp-ig"
                    value={instagramHandle}
                    onChange={(e) => setInstagramHandle(e.target.value)}
                    className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 text-sm"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="mp-contact" className="block text-sm font-medium text-slate-800">
                  Contact info (optional)
                </label>
                <input
                  id="mp-contact"
                  value={contactInfo}
                  onChange={(e) => setContactInfo(e.target.value)}
                  className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 text-sm"
                />
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="min-h-11 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
              >
                {submitting ? 'Saving...' : 'Save Store Profile'}
              </button>
            </form>
          </section>
        )}

        {/* Reveal API Secret Once Modal */}
        <Modal
          open={Boolean(revealedCredentials)}
          title="Save Your Merchant API Secret (Shown Once)"
          onClose={() => setRevealedCredentials(null)}
        >
          {revealedCredentials && (
            <div className="space-y-4 text-sm">
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
                Copy and store this secret now. For security, Blendinar stores only a SHA-256 hash
                and will never show this plaintext secret again. It has also been pre-filled in
                your <strong>Test Checkout</strong> tab for this session only.
              </div>
              <div className="space-y-3">
                <div>
                  <p className="text-xs font-semibold text-slate-600">API Key</p>
                  <div className="mt-1 flex items-center gap-2">
                    <code className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs break-all">
                      {revealedCredentials.apiKey}
                    </code>
                    <button
                      type="button"
                      onClick={() => copyText('apiKey', revealedCredentials.apiKey)}
                      className="min-h-9 rounded-lg border border-slate-300 px-3 text-xs font-semibold"
                    >
                      {copiedField === 'apiKey' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                </div>
                <div>
                  <p className="text-xs font-semibold text-slate-600">API Secret</p>
                  <div className="mt-1 flex items-center gap-2">
                    <code className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs break-all">
                      {revealedCredentials.apiSecret}
                    </code>
                    <button
                      type="button"
                      onClick={() => copyText('apiSecret', revealedCredentials.apiSecret)}
                      className="min-h-9 rounded-lg border border-slate-300 px-3 text-xs font-semibold"
                    >
                      {copiedField === 'apiSecret' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                </div>
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => setRevealedCredentials(null)}
                  className="min-h-10 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
                >
                  I Saved My Secret
                </button>
              </div>
            </div>
          )}
        </Modal>
      </div>
    </Layout>
  );
}
