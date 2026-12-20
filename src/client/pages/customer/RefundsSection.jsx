import React, { useState } from 'react';
import { AlertCircle, Banknote, CheckCircle2, Flag, XCircle } from 'lucide-react';
import Modal from '../../components/Modal.jsx';
import StatusBadge from '../../components/StatusBadge.jsx';
import { apiFetch } from '../../lib/api.js';
import { formatDateTime, formatDzd, formatExpiryCountdown } from '../../lib/format.js';

export default function RefundsSection({
  token,
  offices,
  refundData,
  spendableDinars,
  readOnly,
  onRefresh,
}) {
  const [officeId, setOfficeId] = useState('');
  const [amountDinars, setAmountDinars] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(null);

  const [disputeTarget, setDisputeTarget] = useState(null);
  const [disputeReason, setDisputeReason] = useState('');

  const selectedOffice = offices.find((o) => String(o.id) === String(officeId)) || offices[0] || null;
  const parsedAmount = Number(amountDinars);
  const isWalkInAmount = Number.isInteger(parsedAmount) && parsedAmount > 0 && parsedAmount <= 20000;

  const openConfirmModal = (e) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    if (!selectedOffice) {
      setError('No active Fixed-Location Office is available for cash refund pickup.');
      return;
    }
    if (!Number.isInteger(parsedAmount) || parsedAmount <= 0) {
      setError('Enter a valid whole-dinar amount greater than 0.');
      return;
    }
    setConfirmOpen(true);
  };

  const handleConfirmRefund = async () => {
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      const idempotencyKey = `refund-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const res = await apiFetch('/api/customer/refunds', {
        method: 'POST',
        token,
        idempotencyKey,
        body: {
          officeId: selectedOffice.id,
          amountDinars: parsedAmount,
        },
      });
      setConfirmOpen(false);
      setAmountDinars('');
      setSuccess(
        `Refund request created! Pickup code: ${res.refund?.pickupCode || 'generated'} (${res.refund?.status}). Funds are locked out of your Spendable Balance for 72 hours.`
      );
      await onRefresh();
    } catch (err) {
      setError(err.message);
      setConfirmOpen(false);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelRefund = async (refundId) => {
    setError(null);
    setSuccess(null);
    try {
      await apiFetch(`/api/customer/refunds/${refundId}/cancel`, {
        method: 'POST',
        token,
        body: {},
      });
      setSuccess('Refund request cancelled. Locked funds returned to your Spendable Balance.');
      await onRefresh();
    } catch (err) {
      setError(err.message);
    }
  };

  const handleDisputeSubmit = async (e) => {
    e.preventDefault();
    if (!disputeTarget) return;
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      await apiFetch(`/api/customer/refunds/${disputeTarget.id}/dispute`, {
        method: 'POST',
        token,
        body: { reason: disputeReason.trim() },
      });
      setDisputeTarget(null);
      setDisputeReason('');
      setSuccess('Refund dispute escalated for Admin review.');
      await onRefresh();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const refunds = refundData?.refunds || [];

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-indigo-200 bg-indigo-50 p-4 text-sm text-indigo-950">
        <p className="font-semibold">Pre-Departure Refund Planning Notice (O-09 Confirmed)</p>
        <p className="mt-1 text-xs leading-relaxed">
          {refundData?.preDepartureBanner ||
            'Walk-in cash refunds up to 20,000 DZD are paid from Fixed-Location Office petty float while supplies last. Refunds above 20,000 DZD (or when office float is low) schedule a next-day pickup funded by Admin treasury — please request refunds at least 24 hours before departing Algeria.'}
        </p>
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

      {!readOnly && (
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
          <div className="flex items-center gap-2">
            <Banknote className="h-5 w-5 text-indigo-700" aria-hidden="true" />
            <h2 className="text-lg font-bold text-slate-900">
              Request Pre-Departure Cash Refund (0 DZD Fee)
            </h2>
          </div>
          <p className="mt-1 text-sm text-slate-600">
            Available Spendable Balance: <strong>{formatDzd(spendableDinars)}</strong>. Pending
            top-ups cannot be refunded until Admin confirms the Agent hand-in.
          </p>

          <form onSubmit={openConfirmModal} className="mt-4 grid gap-4 sm:grid-cols-3">
            <div>
              <label htmlFor="ref-office" className="block text-sm font-medium text-slate-800">
                Pickup Fixed Office
              </label>
              <select
                id="ref-office"
                value={selectedOffice?.id || ''}
                onChange={(e) => setOfficeId(e.target.value)}
                className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-emerald-600"
              >
                {offices.length === 0 && <option value="">No active offices</option>}
                {offices.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name} {o.city ? `(${o.city})` : ''}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="ref-amount" className="block text-sm font-medium text-slate-800">
                Amount (whole DZD)
              </label>
              <input
                id="ref-amount"
                type="number"
                min={1}
                step={1}
                required
                value={amountDinars}
                onChange={(e) => setAmountDinars(e.target.value)}
                placeholder="3000"
                className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus-visible:outline-2 focus-visible:outline-emerald-600"
              />
            </div>
            <div className="flex items-end">
              <button
                type="submit"
                disabled={offices.length === 0}
                className="flex w-full min-h-11 items-center justify-center rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 focus-visible:outline-2 focus-visible:outline-indigo-600 disabled:opacity-60"
              >
                Review & Lock Refund
              </button>
            </div>
          </form>
        </section>
      )}

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <h2 className="text-lg font-bold text-slate-900">Your Refund Requests</h2>
        {refunds.length === 0 ? (
          <p className="mt-4 rounded-xl border border-slate-200 bg-slate-50 px-4 py-6 text-center text-sm text-slate-500">
            No cash refund requests yet.
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-start text-sm">
              <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
                <tr>
                  <th className="py-2.5 pe-4 text-start">Pickup Code</th>
                  <th className="py-2.5 pe-4 text-start">Amount</th>
                  <th className="py-2.5 pe-4 text-start">Office</th>
                  <th className="py-2.5 pe-4 text-start">Status</th>
                  <th className="py-2.5 pe-4 text-start">72h Window</th>
                  <th className="py-2.5 text-end">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {refunds.map((r) => {
                  const canCancel =
                    !readOnly &&
                    ['locked_refund', 'scheduled_next_day_pickup', 'ready_for_pickup'].includes(
                      r.status
                    );
                  const canDispute = !readOnly && r.status !== 'disputed' && r.status !== 'cancelled' && r.status !== 'expired';
                  return (
                    <tr key={r.id}>
                      <td className="py-3 pe-4 font-mono text-xs font-bold text-slate-900 whitespace-nowrap">
                        {r.pickupCode}
                      </td>
                      <td className="py-3 pe-4 font-semibold text-slate-900 whitespace-nowrap">
                        {formatDzd(r.amountDinars, r.amountCentimes)}
                      </td>
                      <td className="py-3 pe-4 text-xs text-slate-700">
                        {r.office?.name || `Office #${r.officeId}`}
                      </td>
                      <td className="py-3 pe-4">
                        <StatusBadge status={r.status} />
                      </td>
                      <td className="py-3 pe-4 text-xs text-slate-600 whitespace-nowrap">
                        {r.expiresAt ? (
                          <>
                            <div>{formatExpiryCountdown(r.expiresAt)}</div>
                            <div className="text-[11px] text-slate-400">
                              {formatDateTime(r.expiresAt)}
                            </div>
                          </>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="py-3 text-end whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          {canCancel && (
                            <button
                              type="button"
                              onClick={() => handleCancelRefund(r.id)}
                              className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                            >
                              <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                              Cancel
                            </button>
                          )}
                          {canDispute && (
                            <button
                              type="button"
                              onClick={() => {
                                setDisputeTarget(r);
                                setDisputeReason('');
                              }}
                              className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-800 hover:bg-rose-100"
                            >
                              <Flag className="h-3.5 w-3.5" aria-hidden="true" />
                              Dispute
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <Modal
        open={confirmOpen}
        title="Confirm Refund Lock"
        onClose={() => !submitting && setConfirmOpen(false)}
      >
        <div className="space-y-4 text-sm text-slate-700">
          <p>
            Confirming this request immediately locks{' '}
            <strong className="text-slate-900">{formatDzd(parsedAmount)}</strong> out of your
            Spendable Balance into <strong>Locked for Refund</strong> so it cannot be spent online.
          </p>
          <dl className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs">
            <div className="flex justify-between">
              <dt>Fixed Office:</dt>
              <dd className="font-semibold text-slate-900">{selectedOffice?.name}</dd>
            </div>
            <div className="flex justify-between">
              <dt>Customer Refund Fee:</dt>
              <dd className="font-semibold text-emerald-700">0 DZD</dd>
            </div>
            <div className="flex justify-between">
              <dt>Estimated Routing:</dt>
              <dd className="font-semibold text-slate-900">
                {isWalkInAmount
                  ? 'Walk-in eligible (if petty float suffices)'
                  : 'Scheduled next-day pickup (> 20,000 DZD)'}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt>Auto-Expiry Window:</dt>
              <dd className="font-semibold text-slate-900">72 hours (unlocks if uncollected)</dd>
            </div>
          </dl>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => setConfirmOpen(false)}
              className="min-h-10 rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100"
            >
              Back
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={handleConfirmRefund}
              className="min-h-10 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
            >
              {submitting ? 'Locking Funds...' : 'Lock Funds & Create Pickup Code'}
            </button>
          </div>
        </div>
      </Modal>

      <Modal
        open={Boolean(disputeTarget)}
        title="Escalate Refund Dispute"
        onClose={() => !submitting && setDisputeTarget(null)}
      >
        <form onSubmit={handleDisputeSubmit} className="space-y-4 text-sm">
          <p className="text-slate-600">
            Report an issue with refund{' '}
            <strong className="font-mono text-slate-900">{disputeTarget?.pickupCode}</strong>.
            Disputes are escalated for Admin review without deleting ledger history.
          </p>
          <div>
            <label htmlFor="dispute-reason" className="block text-sm font-medium text-slate-800">
              Dispute reason
            </label>
            <textarea
              id="dispute-reason"
              required
              rows={3}
              value={disputeReason}
              onChange={(e) => setDisputeReason(e.target.value)}
              placeholder="Explain what happened at the office counter..."
              className="mt-1.5 block w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus-visible:outline-2 focus-visible:outline-emerald-600"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setDisputeTarget(null)}
              className="min-h-10 rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="min-h-10 rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-60"
            >
              {submitting ? 'Submitting...' : 'Submit Dispute'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
