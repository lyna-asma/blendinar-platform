import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Ban,
  CheckCircle2,
  Clock,
  ExternalLink,
  Globe,
  Lock,
  ShieldCheck,
  Store,
  Wallet,
} from 'lucide-react';
import Layout from '../components/Layout.jsx';
import Modal from '../components/Modal.jsx';
import StatusBadge from '../components/StatusBadge.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useLanguage } from '../context/LanguageContext.jsx';
import { apiFetch } from '../lib/api.js';
import { formatDateTime, formatDzd } from '../lib/format.js';

function getSafeExternalUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function formatSecondsCountdown(expiresAt, nowMs) {
  if (!expiresAt) return '—';
  const diffSec = Math.floor((new Date(expiresAt).getTime() - nowMs) / 1000);
  if (Number.isNaN(diffSec)) return '—';
  if (diffSec <= 0) return 'Expired';
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function generateIdempotencyKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `chk-${crypto.randomUUID()}`;
  }
  return `chk-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export default function HostedCheckoutPage() {
  const { sessionId } = useParams();
  const { token, logout } = useAuth();
  const { t } = useLanguage();

  const [loading, setLoading] = useState(true);
  const [checkout, setCheckout] = useState(null);
  const [balance, setBalance] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [isSuspended, setIsSuspended] = useState(false);

  const [modalOpen, setModalOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [payError, setPayError] = useState(null);
  const [receipt, setReceipt] = useState(null);

  const [nowMs, setNowMs] = useState(() => Date.now());
  const attemptIdempotencyKeyRef = useRef(generateIdempotencyKey());

  const loadCheckout = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setIsSuspended(false);
    try {
      const balPromise = apiFetch('/api/customer/balance?detailed=true', { token }).catch(
        () => null
      );
      const [sessionRes, balRes] = await Promise.all([
        apiFetch(`/api/customer/checkout/${encodeURIComponent(sessionId || '')}`, { token }),
        balPromise,
      ]);
      setCheckout(sessionRes);
      setBalance(balRes);
      if (balRes?.status === 'suspended') {
        setIsSuspended(true);
      }
    } catch (err) {
      if (err.status === 401) {
        logout();
        return;
      }
      if (err.status === 403 && err.data?.status === 'suspended') {
        setIsSuspended(true);
      }
      setLoadError(err.message);
    } finally {
      setLoading(false);
    }
  }, [sessionId, token, logout]);

  useEffect(() => {
    loadCheckout();
  }, [loadCheckout]);

  useEffect(() => {
    if (!checkout?.expiresAt || receipt) return undefined;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [checkout?.expiresAt, receipt]);

  const isExpired = useMemo(() => {
    if (!checkout?.expiresAt || receipt) return false;
    return new Date(checkout.expiresAt).getTime() <= nowMs;
  }, [checkout?.expiresAt, nowMs, receipt]);

  const spendableDinars =
    balance?.spendableBalanceDinars ?? balance?.balanceDinars ?? null;
  const pendingDinars = balance?.pendingTopUpsDinars ?? 0;
  const lockedDinars = balance?.lockedRefundBalanceDinars ?? 0;

  const isVerifiedMerchant = checkout?.verificationStatus === 'verified';
  const hasInsufficientSpendable =
    spendableDinars !== null && checkout
      ? Number(balance?.spendableBalanceCentimes ?? balance?.balanceCentimes ?? spendableDinars * 100) <
        Number(checkout.amountCentimes)
      : false;

  const safeReturnUrl = getSafeExternalUrl(receipt?.returnUrl || checkout?.returnUrl);
  const safeCancelUrl = getSafeExternalUrl(checkout?.cancelUrl);
  const safeWebsiteUrl = getSafeExternalUrl(checkout?.websiteUrl);

  const openConfirmModal = () => {
    setPayError(null);
    setPassword('');
    attemptIdempotencyKeyRef.current = generateIdempotencyKey();
    setModalOpen(true);
  };

  const handleConfirmPayment = async (e) => {
    e.preventDefault();
    if (!checkout) return;
    setSubmitting(true);
    setPayError(null);
    try {
      const res = await apiFetch(
        `/api/customer/checkout/${encodeURIComponent(checkout.sessionId)}/confirm`,
        {
          method: 'POST',
          token,
          idempotencyKey: attemptIdempotencyKeyRef.current,
          body: { password },
        }
      );
      setModalOpen(false);
      setPassword('');
      setReceipt(res);
    } catch (err) {
      // Keep the user on the modal on 401 Invalid password (do NOT log them out!)
      if (err.status === 401 && /password/i.test(err.message)) {
        setPayError('Invalid password. No money was charged — please try again.');
      } else if (err.status === 403 && err.data?.status === 'suspended') {
        setIsSuspended(true);
        setPayError('Account suspended (Read-Only Mode). Payment blocked — balances preserved.');
      } else {
        setPayError(err.message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Layout>
      <div className="mx-auto max-w-xl py-4">
        <div className="mb-4">
          <Link
            to="/customer"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-emerald-600"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            {t('chk.backWallet')}
          </Link>
        </div>

        {loading ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500 shadow-sm">
            {t('chk.loading')}
          </div>
        ) : receipt ? (
          <section className="rounded-2xl border border-emerald-200 bg-white p-6 shadow-sm sm:p-8">
            <div className="text-center">
              <span className="inline-flex h-14 w-14 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
                <CheckCircle2 className="h-8 w-8" aria-hidden="true" />
              </span>
              <h1 className="mt-4 text-2xl font-bold text-slate-900">
                {t('chk.paymentConfirmed')}
              </h1>
              <p className="mt-1 text-sm text-slate-600">
                Your simulated payment to <strong>{receipt.businessName}</strong> is complete.
              </p>
            </div>

            <dl className="mt-6 space-y-2.5 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm">
              <div className="flex justify-between gap-2">
                <dt className="text-slate-600">Merchant</dt>
                <dd className="font-semibold text-slate-900">{receipt.businessName}</dd>
              </div>
              {receipt.websiteDomain && (
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-600">Website</dt>
                  <dd className="font-mono text-xs text-slate-800">{receipt.websiteDomain}</dd>
                </div>
              )}
              {receipt.orderReference && (
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-600">Order Reference</dt>
                  <dd className="font-mono text-xs font-semibold text-slate-900">
                    {receipt.orderReference}
                  </dd>
                </div>
              )}
              <div className="flex justify-between gap-2 border-t border-slate-200 pt-2.5">
                <dt className="text-slate-600">Amount Paid</dt>
                <dd className="font-bold text-slate-900">
                  {formatDzd(receipt.grossAmountDinars, receipt.grossAmountCentimes)}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-600">Customer Fee</dt>
                <dd className="font-semibold text-emerald-700">0 DZD</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-600">New Spendable Balance</dt>
                <dd className="font-semibold text-slate-900">
                  {formatDzd(receipt.newCustomerBalanceDinars, receipt.newCustomerBalanceCentimes)}
                </dd>
              </div>
              {receipt.transaction?.id && (
                <div className="flex justify-between gap-2 text-xs text-slate-500">
                  <dt>Transaction ID</dt>
                  <dd className="font-mono">#{receipt.transaction.id}</dd>
                </div>
              )}
              {receipt.transaction?.createdAt && (
                <div className="flex justify-between gap-2 text-xs text-slate-500">
                  <dt>Paid At</dt>
                  <dd>{formatDateTime(receipt.transaction.createdAt)}</dd>
                </div>
              )}
            </dl>

            <div className="mt-6 flex flex-col gap-2.5 sm:flex-row">
              {safeReturnUrl && (
                <a
                  href={safeReturnUrl}
                  rel="noopener noreferrer"
                  className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 focus-visible:outline-2 focus-visible:outline-emerald-600"
                >
                  Return to {receipt.businessName}
                  <ExternalLink className="h-4 w-4" aria-hidden="true" />
                </a>
              )}
              <Link
                to="/customer"
                className="inline-flex min-h-11 flex-1 items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50"
              >
                {t('chk.openWallet')}
              </Link>
            </div>
          </section>
        ) : loadError ? (
          <section className="rounded-2xl border border-rose-200 bg-white p-6 shadow-sm sm:p-8">
            <div className="flex items-start gap-3">
              <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-rose-50 text-rose-700">
                {isSuspended ? (
                  <Ban className="h-5 w-5" aria-hidden="true" />
                ) : (
                  <AlertCircle className="h-5 w-5" aria-hidden="true" />
                )}
              </span>
              <div>
                <h1 className="text-xl font-bold text-slate-900">
                  {isSuspended ? 'Account Suspended (Read-Only Mode)' : 'Checkout Session Unavailable'}
                </h1>
                <p role="alert" className="mt-1.5 text-sm text-rose-800">
                  {loadError}
                </p>
                <p className="mt-2 text-xs text-slate-600">
                  No money was charged from your wallet.
                </p>
              </div>
            </div>
            <div className="mt-6 flex flex-wrap gap-2.5">
              <Link
                to="/customer"
                className="inline-flex min-h-10 items-center justify-center rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
              >
                Return to Wallet
              </Link>
            </div>
          </section>
        ) : checkout ? (
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
                  <Store className="h-6 w-6" aria-hidden="true" />
                </span>
                <div>
                  <h1 className="text-xl font-bold text-slate-900">{checkout.businessName}</h1>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-600">
                    <Globe className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                    {safeWebsiteUrl ? (
                      <a
                        href={safeWebsiteUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-mono text-emerald-700 hover:underline"
                      >
                        {checkout.websiteDomain || checkout.websiteUrl}
                      </a>
                    ) : (
                      <span className="font-mono">
                        {checkout.websiteDomain || 'External storefront'}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <StatusBadge
                status={isVerifiedMerchant ? 'verified' : 'unverified'}
                labelOverride={
                  isVerifiedMerchant
                    ? t('chk.verifiedMerchant')
                    : t('chk.unverifiedMerchant')
                }
              />
            </div>

            {/* Simulated Money Notice Inside Hosted Checkout */}
            <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-950">
              {checkout.simulatedMoneyNotice ||
                'SIMULATED DIGITAL DINARS (DZD) — 100% fake prototype money (0 real bank/CCP transfers).'}
            </div>

            {/* Amount & Zero Customer Fee Breakdown */}
            <div className="mt-5 rounded-xl border border-slate-200 bg-slate-50 p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                  {t('chk.orderTotal')}
                </span>
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                    isExpired
                      ? 'border-rose-200 bg-rose-50 text-rose-800'
                      : 'border-slate-200 bg-white text-slate-700'
                  }`}
                >
                  <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                  {formatSecondsCountdown(checkout.expiresAt, nowMs)}
                </span>
              </div>

              <p className="mt-2 text-3xl font-bold tracking-tight text-slate-900">
                {formatDzd(checkout.amountDinars, checkout.amountCentimes)}
              </p>

              <dl className="mt-4 space-y-2 border-t border-slate-200 pt-3 text-sm">
                {checkout.orderReference && (
                  <div className="flex justify-between gap-2">
                    <dt className="text-slate-600">Order Reference</dt>
                    <dd className="font-mono text-xs font-semibold text-slate-900">
                      {checkout.orderReference}
                    </dd>
                  </div>
                )}
                {checkout.description && (
                  <div className="flex justify-between gap-2">
                    <dt className="text-slate-600">Description</dt>
                    <dd className="text-end text-slate-800">{checkout.description}</dd>
                  </div>
                )}
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-600">{t('chk.customerFee')}</dt>
                  <dd className="font-semibold text-emerald-700">{t('chk.zeroFee')}</dd>
                </div>
                <div className="flex justify-between gap-2 border-t border-slate-200 pt-2 font-bold text-slate-900">
                  <dt>{t('chk.youPay')}</dt>
                  <dd>
                    {formatDzd(
                      checkout.totalCustomerChargeDinars,
                      checkout.totalCustomerChargeCentimes
                    )}
                  </dd>
                </div>
              </dl>
            </div>

            {/* Customer Spendable Balance Summary */}
            {spendableDinars !== null && (
              <div className="mt-4 rounded-xl border border-slate-200 bg-white p-3.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-medium text-slate-700">
                    <Wallet className="h-4 w-4 text-emerald-600" aria-hidden="true" />
                    {t('chk.yourSpendable')}
                  </span>
                  <strong className="text-sm text-slate-900">{formatDzd(spendableDinars)}</strong>
                </div>
                {(pendingDinars > 0 || lockedDinars > 0) && (
                  <p className="mt-1.5 text-slate-600">
                    Not usable here: <strong>{formatDzd(pendingDinars)}</strong> Pending Top-Ups
                    (awaiting Admin hand-in confirmation) •{' '}
                    <strong>{formatDzd(lockedDinars)}</strong> Locked for Refund.
                  </p>
                )}
              </div>
            )}

            {/* Action Blocking Warnings */}
            {isExpired && (
              <div
                role="alert"
                className="mt-4 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-3 text-sm text-rose-800"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  This 5-minute checkout session has expired. Return to the merchant website to
                  create a new checkout session.
                </span>
              </div>
            )}

            {!isVerifiedMerchant && (
              <div
                role="alert"
                className="mt-4 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 text-xs text-amber-950"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
                <span>
                  {checkout.verificationBadge ||
                    'This merchant is currently Unverified. Live customer payments are blocked until an Administrator verifies the store.'}
                </span>
              </div>
            )}

            {hasInsufficientSpendable && !isExpired && (
              <div
                role="alert"
                className="mt-4 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-3 text-xs text-rose-800"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  Insufficient spendable balance ({formatDzd(spendableDinars)} available vs{' '}
                  {formatDzd(checkout.amountDinars)} required).
                  {pendingDinars > 0
                    ? ' Your Pending Top-Ups cannot be spent until Admin confirms the Agent cash hand-in.'
                    : ''}
                </span>
              </div>
            )}

            <div className="mt-6 flex flex-col gap-2.5 sm:flex-row">
              <button
                type="button"
                onClick={openConfirmModal}
                disabled={isExpired || isSuspended || !isVerifiedMerchant || hasInsufficientSpendable}
                className="inline-flex min-h-12 flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 disabled:cursor-not-allowed disabled:opacity-55"
              >
                <Lock className="h-4 w-4" aria-hidden="true" />
                {t('chk.confirmAndPay')} {formatDzd(checkout.amountDinars, checkout.amountCentimes)}
              </button>

              {safeCancelUrl ? (
                <a
                  href={safeCancelUrl}
                  rel="noopener noreferrer"
                  className="inline-flex min-h-12 items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                >
                  {t('chk.cancelReturn')}
                </a>
              ) : (
                <Link
                  to="/customer"
                  className="inline-flex min-h-12 items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                >
                  {t('common.cancel')}
                </Link>
              )}
            </div>
          </section>
        ) : null}

        {/* Hosted Checkout Payment Confirmation Modal (design-system.md 5C) */}
        <Modal
          open={modalOpen}
          title={t('chk.modalTitle')}
          onClose={() => !submitting && setModalOpen(false)}
        >
          {checkout && (
            <form onSubmit={handleConfirmPayment} className="space-y-4 text-sm">
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-1.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-slate-900">{checkout.businessName}</span>
                  <StatusBadge
                    status={isVerifiedMerchant ? 'verified' : 'unverified'}
                    labelOverride={isVerifiedMerchant ? 'Verified Merchant' : 'Unverified'}
                  />
                </div>
                {checkout.websiteDomain && (
                  <p className="font-mono text-slate-600">{checkout.websiteDomain}</p>
                )}
                <div className="flex justify-between border-t border-slate-200 pt-2">
                  <span className="text-slate-600">Gross Amount</span>
                  <strong className="text-slate-900">
                    {formatDzd(checkout.amountDinars, checkout.amountCentimes)}
                  </strong>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">Customer Fee</span>
                  <strong className="text-emerald-700">0 DZD customer fee</strong>
                </div>
              </div>

              <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                <ShieldCheck className="h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
                <span>Simulated DZD payment — no real bank or card is charged.</span>
              </div>

              {payError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{payError}</span>
                </div>
              )}

              <div>
                <label
                  htmlFor="checkout-password"
                  className="block text-sm font-medium text-slate-800"
                >
                  {t('chk.enterPassword')}
                </label>
                <input
                  id="checkout-password"
                  type="password"
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Your account password"
                  className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus-visible:border-emerald-600 focus-visible:outline-2 focus-visible:outline-emerald-600"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setModalOpen(false)}
                  className="min-h-10 rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100"
                >
                  Back
                </button>
                <button
                  type="submit"
                  disabled={submitting || !password}
                  className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                >
                  <Lock className="h-4 w-4" aria-hidden="true" />
                  {submitting
                    ? 'Processing...'
                    : `Pay ${formatDzd(checkout.amountDinars, checkout.amountCentimes)}`}
                </button>
              </div>
            </form>
          )}
        </Modal>
      </div>
    </Layout>
  );
}
