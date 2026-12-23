import React, { useState } from 'react';
import Modal from '../../components/Modal.jsx';
import StatusBadge from '../../components/StatusBadge.jsx';
import { apiFetch } from '../../lib/api.js';
import { formatDateTime, formatDzd } from '../../lib/format.js';

export default function PayoutsRefundsTab({ token, batches, refunds, onRefresh, onMessage, onError }) {
  const [cutoffDate, setCutoffDate] = useState('');
  const [batchDetail, setBatchDetail] = useState(null);
  const [payoutAudits, setPayoutAudits] = useState(null);
  const [statusTarget, setStatusTarget] = useState(null);
  const [newStatus, setNewStatus] = useState('delayed');
  const [statusReason, setStatusReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handlePrepareBatch = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    onError(null);
    try {
      const res = await apiFetch('/api/admin/payout-batches/prepare', {
        method: 'POST',
        token,
        body: { cutoffDate: cutoffDate.trim() || undefined },
      });
      onMessage(res.message || 'Daily CCP payout batch prepared.');
      await onRefresh();
    } catch (err) {
      onError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const openBatch = async (batchId) => {
    onError(null);
    try {
      const res = await apiFetch(`/api/admin/payout-batches/${batchId}`, { token });
      setBatchDetail(res);
    } catch (err) {
      onError(err.message);
    }
  };

  const handleSettleBatch = async (batchId) => {
    setSubmitting(true);
    onError(null);
    try {
      const res = await apiFetch(`/api/admin/payout-batches/${batchId}/settle`, {
        method: 'POST',
        token,
        body: { reason: 'Admin confirmed simulated CCP batch settlement' },
      });
      onMessage(res.message || `Batch #${batchId} settled.`);
      await onRefresh();
      if (batchDetail?.batch?.id === batchId) {
        await openBatch(batchId);
      }
    } catch (err) {
      onError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSettleSingle = async (payoutId, batchId) => {
    setSubmitting(true);
    onError(null);
    try {
      await apiFetch(`/api/admin/payouts/${payoutId}/settle`, {
        method: 'POST',
        token,
        body: { reason: 'Admin confirmed single simulated CCP payout' },
      });
      onMessage(`Payout #${payoutId} settled.`);
      await onRefresh();
      await openBatch(batchId);
    } catch (err) {
      onError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handlePayoutStatus = async (e) => {
    e.preventDefault();
    if (!statusTarget) return;
    setSubmitting(true);
    onError(null);
    try {
      await apiFetch(`/api/admin/payouts/${statusTarget.id}/status`, {
        method: 'POST',
        token,
        body: { status: newStatus, reason: statusReason.trim() },
      });
      onMessage(`Payout #${statusTarget.id} updated to "${newStatus}".`);
      const parentBatchId = statusTarget.batchId;
      setStatusTarget(null);
      await onRefresh();
      if (parentBatchId) await openBatch(parentBatchId);
    } catch (err) {
      onError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const openPayoutAudits = async (payoutId) => {
    try {
      const res = await apiFetch(`/api/admin/payouts/${payoutId}/audits`, { token });
      setPayoutAudits(res);
    } catch (err) {
      onError(err.message);
    }
  };

  const handleFundRefund = async (refundId) => {
    onError(null);
    try {
      const res = await apiFetch(`/api/admin/refunds/${refundId}/fund`, {
        method: 'POST',
        token,
        body: { notes: 'Admin funded next-day office pickup' },
      });
      onMessage(res.message || `Refund #${refundId} marked ready_for_pickup.`);
      await onRefresh();
    } catch (err) {
      onError(err.message);
    }
  };

  const handleDisputeRefund = async (refundId) => {
    onError(null);
    try {
      await apiFetch(`/api/admin/refunds/${refundId}/dispute`, {
        method: 'POST',
        token,
        body: { reason: 'Escalated by Admin for investigation' },
      });
      onMessage(`Refund #${refundId} marked disputed.`);
      await onRefresh();
    } catch (err) {
      onError(err.message);
    }
  };

  const handleSweepExpired = async () => {
    onError(null);
    try {
      const res = await apiFetch('/api/admin/refunds/sweep-expired', {
        method: 'POST',
        token,
        body: {},
      });
      onMessage(
        `Sweep completed: ${res.expiredCount ?? 0} expired refund(s) unlocked, ${res.remindersSentCount ?? 0} reminder(s) sent.`
      );
      await onRefresh();
    } catch (err) {
      onError(err.message);
    }
  };

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-slate-900">Daily Simulated CCP Payout Batches (O-08)</h2>
            <p className="text-xs text-slate-600">Minimum threshold: 1,000 DZD (configurable in Config tab). All transfers are simulated.</p>
          </div>
          <form onSubmit={handlePrepareBatch} className="flex gap-2">
            <input type="date" value={cutoffDate} onChange={(e) => setCutoffDate(e.target.value)} className="min-h-10 rounded-lg border border-slate-300 px-3 text-xs" />
            <button type="submit" disabled={submitting} className="min-h-10 rounded-lg bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-700">
              Prepare Daily Batch
            </button>
          </form>
        </div>

        {batches.length === 0 ? (
          <p className="text-sm text-slate-500">No CCP payout batches prepared yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-start text-sm">
              <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
                <tr>
                  <th className="py-2 pe-4 text-start">Cutoff Key</th>
                  <th className="py-2 pe-4 text-start">Merchants</th>
                  <th className="py-2 pe-4 text-start">Total Net</th>
                  <th className="py-2 pe-4 text-start">Status</th>
                  <th className="py-2 text-end">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {batches.map((b) => (
                  <tr key={b.id}>
                    <td className="py-3 pe-4 font-mono text-xs font-bold">{b.cutoffKey}</td>
                    <td className="py-3 pe-4 text-xs">{b.totalMerchantsCount}</td>
                    <td className="py-3 pe-4 font-semibold">{formatDzd(b.totalNetDinars)}</td>
                    <td className="py-3 pe-4"><StatusBadge status={b.status} /></td>
                    <td className="py-3 text-end whitespace-nowrap space-x-2">
                      <button type="button" onClick={() => openBatch(b.id)} className="min-h-8 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-semibold">
                        View Items
                      </button>
                      {b.status !== 'settled' && (
                        <button type="button" disabled={submitting} onClick={() => handleSettleBatch(b.id)} className="min-h-8 rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white">
                          Settle Batch
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-slate-900">Customer Cash Refunds &amp; 72h Expiry Sweep (O-09 / O-10)</h2>
            <p className="text-xs text-slate-600">Fund scheduled next-day pickups to emit customer ready_for_pickup alerts.</p>
          </div>
          <button type="button" onClick={handleSweepExpired} className="min-h-10 rounded-lg border border-indigo-300 bg-indigo-50 px-4 text-xs font-semibold text-indigo-900 hover:bg-indigo-100">
            Run 72h Expiry &amp; Reminder Sweep
          </button>
        </div>

        {refunds.length === 0 ? (
          <p className="text-sm text-slate-500">No customer refund requests yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-start text-sm">
              <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
                <tr>
                  <th className="py-2 pe-4 text-start">Code</th>
                  <th className="py-2 pe-4 text-start">Amount</th>
                  <th className="py-2 pe-4 text-start">Office</th>
                  <th className="py-2 pe-4 text-start">Status</th>
                  <th className="py-2 text-end">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {refunds.map((r) => (
                  <tr key={r.id}>
                    <td className="py-3 pe-4 font-mono text-xs font-bold">{r.pickupCode}</td>
                    <td className="py-3 pe-4 font-semibold">{formatDzd(r.amountDinars)}</td>
                    <td className="py-3 pe-4 text-xs">{r.office?.name || `Office #${r.officeId}`}</td>
                    <td className="py-3 pe-4"><StatusBadge status={r.status} /></td>
                    <td className="py-3 text-end whitespace-nowrap space-x-1.5">
                      {(r.status === 'scheduled_next_day_pickup' || r.status === 'locked_refund') && (
                        <button type="button" onClick={() => handleFundRefund(r.id)} className="min-h-8 rounded-lg bg-sky-600 px-2.5 py-1 text-xs font-semibold text-white">
                          Mark Ready
                        </button>
                      )}
                      {r.status !== 'disputed' && r.status !== 'cancelled' && r.status !== 'expired' && (
                        <button type="button" onClick={() => handleDisputeRefund(r.id)} className="min-h-8 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-800">
                          Dispute
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <Modal open={Boolean(batchDetail)} title={`Payout Batch — ${batchDetail?.batch?.cutoffKey || ''}`} maxWidth="max-w-2xl" onClose={() => setBatchDetail(null)}>
        {batchDetail && (
          <div className="space-y-3 text-xs">
            {(batchDetail.payouts || []).map((p) => (
              <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 p-3">
                <div>
                  <p className="font-bold text-slate-900">Payout #{p.id} • Merchant #{p.merchantId}</p>
                  <p className="font-mono text-slate-600">{p.ccpAccountSnapshot} • Net: {formatDzd(p.netAmountDinars)}</p>
                </div>
                <div className="flex items-center gap-1.5">
                  <StatusBadge status={p.status} />
                  {(p.status === 'prepared' || p.status === 'delayed') && (
                    <button type="button" onClick={() => handleSettleSingle(p.id, p.batchId)} className="min-h-8 rounded bg-emerald-600 px-2 text-white font-semibold">Settle</button>
                  )}
                  <button type="button" onClick={() => { setStatusTarget(p); setNewStatus('delayed'); setStatusReason(''); }} className="min-h-8 rounded border border-slate-300 px-2 font-semibold">Status</button>
                  <button type="button" onClick={() => openPayoutAudits(p.id)} className="min-h-8 rounded border border-slate-300 px-2">Audits</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Modal>

      <Modal open={Boolean(statusTarget)} title={`Update Payout #${statusTarget?.id || ''} Status`} onClose={() => setStatusTarget(null)}>
        <form onSubmit={handlePayoutStatus} className="space-y-4 text-sm">
          <select value={newStatus} onChange={(e) => setNewStatus(e.target.value)} className="block w-full min-h-11 rounded-xl border border-slate-300 px-3 text-sm">
            <option value="delayed">delayed</option>
            <option value="failed">failed</option>
            <option value="disputed">disputed</option>
            <option value="reversed">reversed (append-only re-credit)</option>
          </select>
          <input required value={statusReason} onChange={(e) => setStatusReason(e.target.value)} placeholder="Mandatory reason..." className="block w-full min-h-11 rounded-xl border border-slate-300 px-3 text-sm" />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setStatusTarget(null)} className="min-h-10 rounded-lg border border-slate-300 px-4 text-sm">Cancel</button>
            <button type="submit" disabled={submitting} className="min-h-10 rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white">Apply Status</button>
          </div>
        </form>
      </Modal>

      <Modal open={Boolean(payoutAudits)} title={`Payout Audits #${payoutAudits?.payoutId || ''}`} onClose={() => setPayoutAudits(null)}>
        <ul className="space-y-2 text-xs">
          {(payoutAudits?.audits || []).map((a) => (
            <li key={a.id} className="rounded-lg border border-slate-200 p-2.5">
              <p className="font-semibold">{a.previousStatus} → {a.newStatus}</p>
              <p className="text-slate-600">{a.reason}</p>
              <p className="text-slate-400">{formatDateTime(a.createdAt)}</p>
            </li>
          ))}
        </ul>
      </Modal>
    </div>
  );
}
