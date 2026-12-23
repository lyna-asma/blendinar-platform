import React, { useState } from 'react';
import Modal from '../../components/Modal.jsx';
import StatusBadge from '../../components/StatusBadge.jsx';
import { apiFetch } from '../../lib/api.js';
import { formatDateTime, formatDzd } from '../../lib/format.js';

export default function HandInsTab({ token, handIns, shortageAudits, onRefresh, onMessage, onError }) {
  const [confirmTarget, setConfirmTarget] = useState(null);
  const [receivedDinars, setReceivedDinars] = useState('');
  const [confirmNotes, setConfirmNotes] = useState('');

  const [reconcileTarget, setReconcileTarget] = useState(null);
  const [confirmedIdsRaw, setConfirmedIdsRaw] = useState('');
  const [reconcileNotes, setReconcileNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleConfirm = async (e) => {
    e.preventDefault();
    if (!confirmTarget) return;
    setSubmitting(true);
    onError(null);
    try {
      const res = await apiFetch(`/api/admin/hand-ins/${confirmTarget.id}/confirm`, {
        method: 'POST',
        token,
        body: {
          receivedAmountDinars: Number(receivedDinars),
          notes: confirmNotes.trim() || undefined,
        },
      });
      setConfirmTarget(null);
      onMessage(res.message || `Hand-in #${confirmTarget.id} processed.`);
      await onRefresh();
    } catch (err) {
      onError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleReconcile = async (e) => {
    e.preventDefault();
    if (!reconcileTarget) return;
    setSubmitting(true);
    onError(null);
    try {
      const ids = confirmedIdsRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => Number(s));
      const res = await apiFetch(`/api/admin/hand-ins/${reconcileTarget.id}/reconcile-shortage`, {
        method: 'POST',
        token,
        body: {
          confirmedTopUpIds: ids,
          notes: reconcileNotes.trim() || undefined,
        },
      });
      setReconcileTarget(null);
      onMessage(res.message || `Shortage hand-in #${reconcileTarget.id} reconciled.`);
      await onRefresh();
    } catch (err) {
      onError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const isShortagePreview =
    confirmTarget &&
    receivedDinars !== '' &&
    Number(receivedDinars) < Number(confirmTarget.expectedAmountDinars);

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <h2 className="text-lg font-bold text-slate-900">Option B Cash Hand-In Batches</h2>
        <p className="mt-1 text-xs text-slate-600">
          Exact match releases customer Spendable Balances atomically. Any shortage places the
          entire batch into <code>shortage_hold</code> (0 ambiguous releases, O-05).
        </p>

        {handIns.length === 0 ? (
          <p className="mt-4 rounded-xl border border-slate-200 bg-slate-50 px-4 py-6 text-center text-sm text-slate-500">
            No cash hand-in batches submitted yet.
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-start text-sm">
              <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
                <tr>
                  <th className="py-2 pe-4 text-start">Batch</th>
                  <th className="py-2 pe-4 text-start">Agent</th>
                  <th className="py-2 pe-4 text-start">Expected</th>
                  <th className="py-2 pe-4 text-start">Confirmed</th>
                  <th className="py-2 pe-4 text-start">Shortage</th>
                  <th className="py-2 pe-4 text-start">Status</th>
                  <th className="py-2 text-end">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {handIns.map((h) => (
                  <tr key={h.id}>
                    <td className="py-3 pe-4 font-mono text-xs font-bold">#{h.id}</td>
                    <td className="py-3 pe-4 text-xs">Agent #{h.agentId}</td>
                    <td className="py-3 pe-4 font-semibold">{formatDzd(h.expectedAmountDinars)}</td>
                    <td className="py-3 pe-4 text-xs">
                      {h.confirmedAmountDinars !== null ? formatDzd(h.confirmedAmountDinars) : '—'}
                    </td>
                    <td className="py-3 pe-4 text-xs font-semibold text-orange-800">
                      {h.shortageAmountDinars > 0 ? formatDzd(h.shortageAmountDinars) : '0 DZD'}
                    </td>
                    <td className="py-3 pe-4">
                      <StatusBadge status={h.status} />
                    </td>
                    <td className="py-3 text-end whitespace-nowrap">
                      {h.status === 'submitted' && (
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmTarget(h);
                            setReceivedDinars(String(h.expectedAmountDinars));
                            setConfirmNotes('');
                          }}
                          className="min-h-9 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                        >
                          Confirm Cash
                        </button>
                      )}
                      {h.status === 'shortage_hold' && (
                        <button
                          type="button"
                          onClick={() => {
                            setReconcileTarget(h);
                            setConfirmedIdsRaw('');
                            setReconcileNotes('');
                          }}
                          className="min-h-9 rounded-lg bg-orange-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-orange-700"
                        >
                          Reconcile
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

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <h3 className="text-base font-bold text-slate-900">Immutable Shortage Audits</h3>
        {shortageAudits.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">No cash shortage audits recorded.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-start text-xs">
              <thead className="border-b border-slate-200 uppercase text-slate-500">
                <tr>
                  <th className="py-2 pe-4 text-start">Date</th>
                  <th className="py-2 pe-4 text-start">Hand-In</th>
                  <th className="py-2 pe-4 text-start">Event</th>
                  <th className="py-2 text-start">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {shortageAudits.map((a) => (
                  <tr key={a.id}>
                    <td className="py-2 pe-4 whitespace-nowrap">{formatDateTime(a.createdAt)}</td>
                    <td className="py-2 pe-4 font-mono">#{a.handInId}</td>
                    <td className="py-2 pe-4 font-semibold">{a.eventType || a.status || 'audit'}</td>
                    <td className="py-2 text-slate-700">{a.notes || a.reason || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <Modal open={Boolean(confirmTarget)} title="Confirm Cash Hand-In Receipt" onClose={() => !submitting && setConfirmTarget(null)}>
        {confirmTarget && (
          <form onSubmit={handleConfirm} className="space-y-4 text-sm">
            <p className="text-xs text-slate-600">
              Expected batch total: <strong>{formatDzd(confirmTarget.expectedAmountDinars)}</strong>
            </p>
            <div>
              <label htmlFor="hi-recv" className="block text-sm font-medium text-slate-800">
                Actual physical cash received (whole DZD)
              </label>
              <input
                id="hi-recv"
                type="number"
                min={0}
                step={1}
                required
                value={receivedDinars}
                onChange={(e) => setReceivedDinars(e.target.value)}
                className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 text-sm"
              />
            </div>
            {isShortagePreview && (
              <div role="alert" className="rounded-xl border border-orange-300 bg-orange-50 p-3 text-xs text-orange-950">
                <strong>Shortage Warning ({formatDzd(confirmTarget.expectedAmountDinars - Number(receivedDinars))}):</strong>{' '}
                The entire batch will be placed into <code>shortage_hold</code> with 0 DZD released
                until explicitly reconciled.
              </div>
            )}
            <input
              value={confirmNotes}
              onChange={(e) => setConfirmNotes(e.target.value)}
              placeholder="Optional Admin verification note..."
              className="block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 text-sm"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setConfirmTarget(null)} className="min-h-10 rounded-lg border border-slate-300 px-4 text-sm">
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className={`min-h-10 rounded-lg px-4 text-sm font-semibold text-white ${isShortagePreview ? 'bg-orange-600 hover:bg-orange-700' : 'bg-emerald-600 hover:bg-emerald-700'}`}
              >
                {submitting ? 'Processing...' : isShortagePreview ? 'Place Batch in Shortage Hold' : 'Confirm & Release Spendable'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      <Modal open={Boolean(reconcileTarget)} title="Reconcile Shortage Hold Batch" onClose={() => !submitting && setReconcileTarget(null)}>
        {reconcileTarget && (
          <form onSubmit={handleReconcile} className="space-y-4 text-sm">
            <p className="text-xs text-slate-600">
              Received cash cap: <strong>{formatDzd(reconcileTarget.confirmedAmountDinars)}</strong>.
              Enter comma-separated cash-backed top-up IDs to release; remaining items become{' '}
              <code>disputed</code>.
            </p>
            <div>
              <label htmlFor="rec-ids" className="block text-sm font-medium text-slate-800">
                Confirmed Top-Up IDs (comma-separated, or blank for 0)
              </label>
              <input
                id="rec-ids"
                value={confirmedIdsRaw}
                onChange={(e) => setConfirmedIdsRaw(e.target.value)}
                placeholder="e.g. 12, 13"
                className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 font-mono text-sm"
              />
            </div>
            <input
              value={reconcileNotes}
              onChange={(e) => setReconcileNotes(e.target.value)}
              placeholder="Reconciliation notes..."
              className="block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 text-sm"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setReconcileTarget(null)} className="min-h-10 rounded-lg border border-slate-300 px-4 text-sm">
                Cancel
              </button>
              <button type="submit" disabled={submitting} className="min-h-10 rounded-lg bg-orange-600 px-4 text-sm font-semibold text-white">
                {submitting ? 'Reconciling...' : 'Reconcile Batch'}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
