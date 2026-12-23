import React, { useState } from 'react';
import Modal from '../../components/Modal.jsx';
import StatusBadge from '../../components/StatusBadge.jsx';
import { apiFetch } from '../../lib/api.js';
import { formatDateTime, formatDzd } from '../../lib/format.js';

export default function MerchantsTab({ token, merchants, onRefresh, onMessage, onError }) {
  const [subTarget, setSubTarget] = useState(null);
  const [subStatus, setSubStatus] = useState('active');
  const [subFee, setSubFee] = useState('2000');
  const [subNotes, setSubNotes] = useState('');
  const [auditsTarget, setAuditsTarget] = useState(null);
  const [audits, setAudits] = useState([]);
  const [submitting, setSubmitting] = useState(false);

  const handleToggleVerify = async (merchant) => {
    onError(null);
    const nextVerified = merchant.verificationStatus !== 'verified';
    try {
      await apiFetch(`/api/admin/merchants/${merchant.id}/verify`, {
        method: 'POST',
        token,
        body: {
          verified: nextVerified,
          notes: nextVerified ? 'Manually verified via Admin Dashboard' : 'Reverted to unverified',
        },
      });
      onMessage(
        nextVerified
          ? `Merchant verified! 30-day active B2B subscription clock started (O-07).`
          : 'Merchant marked unverified (0 DZD live payment block active).'
      );
      await onRefresh();
    } catch (err) {
      onError(err.message);
    }
  };

  const handleUpdateSubscription = async (e) => {
    e.preventDefault();
    if (!subTarget) return;
    setSubmitting(true);
    onError(null);
    try {
      await apiFetch(`/api/admin/merchants/${subTarget.id}/subscription`, {
        method: 'POST',
        token,
        body: {
          status: subStatus,
          monthlyFeeDinars: Number(subFee),
          notes: subNotes.trim() || undefined,
        },
      });
      setSubTarget(null);
      onMessage(`Merchant B2B subscription updated to "${subStatus}". Payable balance untouched.`);
      await onRefresh();
    } catch (err) {
      onError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const openAudits = async (merchant) => {
    setAuditsTarget(merchant);
    setAudits([]);
    try {
      const res = await apiFetch(`/api/admin/merchants/${merchant.id}/audits`, { token });
      setAudits(res?.audits || []);
    } catch (err) {
      onError(err.message);
    }
  };

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
      <h2 className="text-lg font-bold text-slate-900">
        Merchants, Manual Verification &amp; B2B Subscriptions (O-06b &amp; O-07)
      </h2>
      {merchants.length === 0 ? (
        <p className="mt-4 text-sm text-slate-500">No merchants registered yet.</p>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-start text-sm">
            <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
              <tr>
                <th className="py-2 pe-4 text-start">Store</th>
                <th className="py-2 pe-4 text-start">Payable</th>
                <th className="py-2 pe-4 text-start">Verification</th>
                <th className="py-2 pe-4 text-start">B2B Subscription</th>
                <th className="py-2 text-end">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {merchants.map((m) => (
                <tr key={m.id}>
                  <td className="py-3 pe-4">
                    <p className="font-semibold text-slate-900">{m.profile?.businessName || m.name}</p>
                    <p className="font-mono text-xs text-slate-500">{m.profile?.websiteDomain || m.email}</p>
                  </td>
                  <td className="py-3 pe-4 font-semibold">{formatDzd(m.payableBalanceDinars)}</td>
                  <td className="py-3 pe-4">
                    <StatusBadge status={m.verificationStatus === 'verified' ? 'verified' : 'unverified'} />
                  </td>
                  <td className="py-3 pe-4">
                    {m.subscription ? (
                      <StatusBadge
                        status={
                          m.subscription.status === 'active'
                            ? 'subscription_active'
                            : m.subscription.status === 'past_due'
                              ? 'subscription_past_due'
                              : m.subscription.status
                        }
                      />
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="py-3 text-end whitespace-nowrap space-x-1.5">
                    <button
                      type="button"
                      disabled={!m.onboarded}
                      onClick={() => handleToggleVerify(m)}
                      className="min-h-8 rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white disabled:opacity-40"
                    >
                      {m.verificationStatus === 'verified' ? 'Unverify' : 'Verify Store'}
                    </button>
                    <button
                      type="button"
                      disabled={!m.onboarded}
                      onClick={() => {
                        setSubTarget(m);
                        setSubStatus('active');
                        setSubFee(String(m.subscription?.monthlyFeeDinars ?? 2000));
                        setSubNotes('');
                      }}
                      className="min-h-8 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-semibold disabled:opacity-40"
                    >
                      Subscription
                    </button>
                    <button
                      type="button"
                      onClick={() => openAudits(m)}
                      className="min-h-8 rounded-lg border border-slate-300 px-2.5 py-1 text-xs"
                    >
                      Audits
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal open={Boolean(subTarget)} title="Confirm / Update B2B Subscription" onClose={() => !submitting && setSubTarget(null)}>
        {subTarget && (
          <form onSubmit={handleUpdateSubscription} className="space-y-4 text-sm">
            <p className="text-xs text-slate-600">
              Updating Stream 1 subscription for <strong>{subTarget.profile?.businessName || subTarget.name}</strong>.
              Merchant Payable Balance ({formatDzd(subTarget.payableBalanceDinars)}) is never deducted.
            </p>
            <select value={subStatus} onChange={(e) => setSubStatus(e.target.value)} className="block w-full min-h-11 rounded-xl border border-slate-300 px-3 text-sm">
              <option value="active">active (30-day renewal)</option>
              <option value="past_due">past_due (blocks new checkouts)</option>
              <option value="canceled">canceled</option>
            </select>
            <input type="number" min={0} step={1} required value={subFee} onChange={(e) => setSubFee(e.target.value)} className="block w-full min-h-11 rounded-xl border border-slate-300 px-3 text-sm" />
            <input value={subNotes} onChange={(e) => setSubNotes(e.target.value)} placeholder="Admin note..." className="block w-full min-h-11 rounded-xl border border-slate-300 px-3 text-sm" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setSubTarget(null)} className="min-h-10 rounded-lg border border-slate-300 px-4 text-sm">Cancel</button>
              <button type="submit" disabled={submitting} className="min-h-10 rounded-lg bg-emerald-600 px-4 text-sm font-semibold text-white">Save Subscription</button>
            </div>
          </form>
        )}
      </Modal>

      <Modal open={Boolean(auditsTarget)} title={`Merchant Audits — ${auditsTarget?.name || ''}`} onClose={() => setAuditsTarget(null)}>
        {audits.length === 0 ? (
          <p className="text-sm text-slate-500">No audit entries yet.</p>
        ) : (
          <ul className="space-y-2 text-xs">
            {audits.map((a) => (
              <li key={a.id} className="rounded-lg border border-slate-200 p-3">
                <p className="font-semibold text-slate-900">{a.eventType || a.action || 'update'}</p>
                <p className="text-slate-600">{a.notes || '—'}</p>
                <p className="mt-1 text-slate-400">{formatDateTime(a.createdAt)}</p>
              </li>
            ))}
          </ul>
        )}
      </Modal>
    </section>
  );
}
