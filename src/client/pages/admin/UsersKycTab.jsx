import React, { useState } from 'react';
import Modal from '../../components/Modal.jsx';
import StatusBadge from '../../components/StatusBadge.jsx';
import { apiFetch } from '../../lib/api.js';
import { formatDateTime } from '../../lib/format.js';

export default function UsersKycTab({ token, users, kycReviews, onRefresh, onMessage, onError }) {
  const [suspendTarget, setSuspendTarget] = useState(null);
  const [reason, setReason] = useState('');
  const [auditsModal, setAuditsModal] = useState(null);
  const [kycRejectTarget, setKycRejectTarget] = useState(null);
  const [kycRejectReason, setKycRejectReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleToggleSuspend = async (e) => {
    e.preventDefault();
    if (!suspendTarget) return;
    setSubmitting(true);
    onError(null);
    const isCurrentlySuspended = suspendTarget.status === 'suspended';
    const endpoint = isCurrentlySuspended
      ? `/api/admin/users/${suspendTarget.id}/reactivate`
      : `/api/admin/users/${suspendTarget.id}/suspend`;
    try {
      await apiFetch(endpoint, {
        method: 'POST',
        token,
        body: { reason: reason.trim() },
      });
      setSuspendTarget(null);
      setReason('');
      onMessage(
        isCurrentlySuspended
          ? `User #${suspendTarget.id} reactivated.`
          : `User #${suspendTarget.id} suspended (Read-Only Mode). Balances preserved.`
      );
      await onRefresh();
    } catch (err) {
      onError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const openStatusAudits = async (u) => {
    try {
      const res = await apiFetch(`/api/admin/users/${u.id}/status-audits`, { token });
      setAuditsModal(res);
    } catch (err) {
      onError(err.message);
    }
  };

  const handleKycApprove = async (userId) => {
    onError(null);
    try {
      await apiFetch(`/api/admin/kyc/customers/${userId}/review`, {
        method: 'POST',
        token,
        body: { decision: 'approve' },
      });
      onMessage(`Passport KYC approved for customer #${userId}.`);
      await onRefresh();
    } catch (err) {
      onError(err.message);
    }
  };

  const handleKycReject = async (e) => {
    e.preventDefault();
    if (!kycRejectTarget) return;
    setSubmitting(true);
    onError(null);
    try {
      await apiFetch(`/api/admin/kyc/customers/${kycRejectTarget.userId}/review`, {
        method: 'POST',
        token,
        body: { decision: 'reject', rejectionReason: kycRejectReason.trim() },
      });
      setKycRejectTarget(null);
      setKycRejectReason('');
      onMessage(`Passport KYC rejected for customer #${kycRejectTarget.userId}.`);
      await onRefresh();
    } catch (err) {
      onError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <h2 className="text-lg font-bold text-slate-900">Passport KYC Review Queue</h2>
        {kycReviews.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">No passport KYC records pending review.</p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-start text-sm">
              <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
                <tr>
                  <th className="py-2 pe-4 text-start">Customer</th>
                  <th className="py-2 pe-4 text-start">Hint / Country</th>
                  <th className="py-2 pe-4 text-start">Status</th>
                  <th className="py-2 text-end">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {kycReviews.map((r) => (
                  <tr key={r.userId}>
                    <td className="py-3 pe-4 text-xs">
                      <p className="font-semibold text-slate-900">{r.name}</p>
                      <p className="text-slate-500">{r.email}</p>
                    </td>
                    <td className="py-3 pe-4 font-mono text-xs">
                      {r.verification?.maskedHint} ({r.verification?.issuingCountry})
                    </td>
                    <td className="py-3 pe-4">
                      <StatusBadge status={r.verification?.verificationStatus || r.kycStatus} />
                    </td>
                    <td className="py-3 text-end whitespace-nowrap space-x-1.5">
                      {r.verification?.verificationStatus !== 'verified' && (
                        <>
                          <button type="button" onClick={() => handleKycApprove(r.userId)} className="min-h-8 rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white">
                            Approve
                          </button>
                          <button type="button" onClick={() => { setKycRejectTarget(r); setKycRejectReason(''); }} className="min-h-8 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-800">
                            Reject
                          </button>
                        </>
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
        <h2 className="text-lg font-bold text-slate-900">All Users &amp; Read-Only Suspension (O-03)</h2>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-start text-sm">
            <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
              <tr>
                <th className="py-2 pe-4 text-start">User</th>
                <th className="py-2 pe-4 text-start">Role</th>
                <th className="py-2 pe-4 text-start">Status</th>
                <th className="py-2 text-end">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {users.map((u) => (
                <tr key={u.id}>
                  <td className="py-3 pe-4 text-xs">
                    <p className="font-semibold text-slate-900">#{u.id} {u.name}</p>
                    <p className="text-slate-500">{u.email}</p>
                  </td>
                  <td className="py-3 pe-4 font-mono text-xs uppercase">{u.role}</td>
                  <td className="py-3 pe-4"><StatusBadge status={u.status} /></td>
                  <td className="py-3 text-end whitespace-nowrap space-x-1.5">
                    {u.role !== 'admin' && (
                      <button
                        type="button"
                        onClick={() => { setSuspendTarget(u); setReason(''); }}
                        className={`min-h-8 rounded-lg px-2.5 py-1 text-xs font-semibold ${
                          u.status === 'suspended'
                            ? 'bg-emerald-600 text-white'
                            : 'border border-rose-300 bg-rose-50 text-rose-800'
                        }`}
                      >
                        {u.status === 'suspended' ? 'Reactivate' : 'Suspend'}
                      </button>
                    )}
                    <button type="button" onClick={() => openStatusAudits(u)} className="min-h-8 rounded-lg border border-slate-300 px-2.5 py-1 text-xs">
                      Audits
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <Modal open={Boolean(suspendTarget)} title={suspendTarget?.status === 'suspended' ? 'Reactivate Account' : 'Suspend Account (Read-Only Mode)'} onClose={() => setSuspendTarget(null)}>
        {suspendTarget && (
          <form onSubmit={handleToggleSuspend} className="space-y-4 text-sm">
            <p className="text-xs text-slate-600">
              Target: <strong>{suspendTarget.name}</strong> ({suspendTarget.email}). Existing
              balances and ledger history are always preserved.
            </p>
            <textarea
              required={suspendTarget.status !== 'suspended'}
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Reason (required for suspension)..."
              className="block w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setSuspendTarget(null)} className="min-h-10 rounded-lg border border-slate-300 px-4 text-sm">Cancel</button>
              <button type="submit" disabled={submitting} className={`min-h-10 rounded-lg px-4 text-sm font-semibold text-white ${suspendTarget.status === 'suspended' ? 'bg-emerald-600' : 'bg-rose-600'}`}>
                {suspendTarget.status === 'suspended' ? 'Confirm Reactivation' : 'Confirm Suspension'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      <Modal open={Boolean(kycRejectTarget)} title="Reject Passport KYC" onClose={() => setKycRejectTarget(null)}>
        <form onSubmit={handleKycReject} className="space-y-4 text-sm">
          <textarea required rows={3} value={kycRejectReason} onChange={(e) => setKycRejectReason(e.target.value)} placeholder="Mandatory rejection reason..." className="block w-full rounded-xl border border-rose-300 px-3 py-2 text-sm" />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setKycRejectTarget(null)} className="min-h-10 rounded-lg border border-slate-300 px-4 text-sm">Cancel</button>
            <button type="submit" disabled={submitting} className="min-h-10 rounded-lg bg-rose-600 px-4 text-sm font-semibold text-white">Confirm Reject</button>
          </div>
        </form>
      </Modal>

      <Modal open={Boolean(auditsModal)} title={`Status Audits — User #${auditsModal?.user?.id || ''}`} onClose={() => setAuditsModal(null)}>
        <ul className="space-y-2 text-xs">
          {(auditsModal?.audits || []).length === 0 ? (
            <p className="text-slate-500">No suspension/reactivation events yet.</p>
          ) : (
            auditsModal.audits.map((a) => (
              <li key={a.id} className="rounded-lg border border-slate-200 p-2.5">
                <p className="font-semibold">{a.previousStatus} → {a.newStatus}</p>
                <p className="text-slate-600">{a.reason}</p>
                <p className="text-slate-400">{formatDateTime(a.createdAt)}</p>
              </li>
            ))
          )}
        </ul>
      </Modal>
    </div>
  );
}
