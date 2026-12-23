import React, { useEffect, useState } from 'react';
import StatusBadge from '../../components/StatusBadge.jsx';
import { apiFetch } from '../../lib/api.js';
import { formatDateTime, formatDzd } from '../../lib/format.js';

export default function ConfigLedgerTab({ token, config, configAudits, onRefresh, onMessage, onError }) {
  const [form, setForm] = useState({
    customerTxLimitDinars: '50000',
    customerDailyLimitDinars: '100000',
    customerMaxBalanceDinars: '200000',
    unverifiedMerchantTxLimitDinars: '0',
    verifiedMerchantTxLimitDinars: '50000',
    merchantFeeBps: '200',
    merchantMonthlySubscriptionDinars: '2000',
    minPayoutDinars: '1000',
    reason: '',
  });
  const [presetsRaw, setPresetsRaw] = useState('1000, 2000, 5000, 10000, 20000');
  const [ledgerType, setLedgerType] = useState('');
  const [ledgerRows, setLedgerRows] = useState([]);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!config) return;
    setForm((prev) => ({
      ...prev,
      customerTxLimitDinars: String(config.customerTxLimitDinars ?? 50000),
      customerDailyLimitDinars: String(config.customerDailyLimitDinars ?? 100000),
      customerMaxBalanceDinars: String(config.customerMaxBalanceDinars ?? 200000),
      unverifiedMerchantTxLimitDinars: String(config.unverifiedMerchantTxLimitDinars ?? 0),
      verifiedMerchantTxLimitDinars: String(config.verifiedMerchantTxLimitDinars ?? 50000),
      merchantFeeBps: String(config.merchantFeeBps ?? 200),
      merchantMonthlySubscriptionDinars: String(config.merchantMonthlySubscriptionDinars ?? 2000),
      minPayoutDinars: String(config.minPayoutDinars ?? 1000),
    }));
    if (Array.isArray(config.topUpPresetsDinars)) {
      setPresetsRaw(config.topUpPresetsDinars.join(', '));
    }
  }, [config]);

  const handleSaveLimits = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    onError(null);
    try {
      await apiFetch('/api/admin/config/limits', {
        method: 'PUT',
        token,
        body: {
          customerTxLimitDinars: Number(form.customerTxLimitDinars),
          customerDailyLimitDinars: Number(form.customerDailyLimitDinars),
          customerMaxBalanceDinars: Number(form.customerMaxBalanceDinars),
          unverifiedMerchantTxLimitDinars: Number(form.unverifiedMerchantTxLimitDinars),
          verifiedMerchantTxLimitDinars: Number(form.verifiedMerchantTxLimitDinars),
          merchantFeeBps: Number(form.merchantFeeBps),
          merchantMonthlySubscriptionDinars: Number(form.merchantMonthlySubscriptionDinars),
          minPayoutDinars: Number(form.minPayoutDinars),
          reason: form.reason.trim() || 'Updated via Admin Dashboard',
        },
      });
      onMessage('Centralized platform limits & fee config saved (applies to future transactions only).');
      await onRefresh();
    } catch (err) {
      onError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSavePresets = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    onError(null);
    try {
      const presetsDinars = presetsRaw
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n));
      await apiFetch('/api/admin/config/top-up-presets', {
        method: 'PUT',
        token,
        body: { presetsDinars },
      });
      onMessage('Fixed cash top-up presets updated.');
      await onRefresh();
    } catch (err) {
      onError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSearchLedger = async (e) => {
    e.preventDefault();
    onError(null);
    try {
      const qs = ledgerType ? `?type=${encodeURIComponent(ledgerType)}&limit=50` : '?limit=50';
      const res = await apiFetch(`/api/admin/transactions${qs}`, { token });
      setLedgerRows(res?.transactions || []);
    } catch (err) {
      onError(err.message);
    }
  };

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs space-y-4">
        <h2 className="text-lg font-bold text-slate-900">Centralized Limits &amp; Fee Rules (Task 8)</h2>
        <form onSubmit={handleSaveLimits} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs">
          {[
            ['customerTxLimitDinars', 'Customer / Tx (DZD)'],
            ['customerDailyLimitDinars', 'Customer / Day (DZD)'],
            ['customerMaxBalanceDinars', 'Customer Max Balance (DZD)'],
            ['unverifiedMerchantTxLimitDinars', 'Unverified Merchant Cap (DZD)'],
            ['verifiedMerchantTxLimitDinars', 'Verified Merchant Cap (DZD)'],
            ['merchantFeeBps', 'Merchant Fee (bps; 200 = 2%)'],
            ['merchantMonthlySubscriptionDinars', 'B2B Subscription (DZD/mo)'],
            ['minPayoutDinars', 'Min CCP Payout (DZD)'],
          ].map(([key, label]) => (
            <label key={key} className="block space-y-1">
              <span className="font-semibold text-slate-700">{label}</span>
              <input
                type="number"
                min={0}
                step={1}
                value={form[key]}
                onChange={(e) => setForm({ ...form, [key]: e.target.value })}
                className="block w-full min-h-10 rounded-lg border border-slate-300 px-3 text-sm"
              />
            </label>
          ))}
          <input
            placeholder="Reason for config change..."
            value={form.reason}
            onChange={(e) => setForm({ ...form, reason: e.target.value })}
            className="sm:col-span-2 lg:col-span-3 min-h-10 rounded-lg border border-slate-300 px-3 text-sm"
          />
          <button type="submit" disabled={submitting} className="min-h-10 rounded-lg bg-emerald-600 px-4 text-sm font-semibold text-white">
            Save Config
          </button>
        </form>

        <form onSubmit={handleSavePresets} className="flex flex-wrap items-center gap-2 border-t border-slate-200 pt-4">
          <label htmlFor="presets-raw" className="text-xs font-semibold text-slate-700">
            Fixed Top-Up Presets (DZD):
          </label>
          <input id="presets-raw" value={presetsRaw} onChange={(e) => setPresetsRaw(e.target.value)} className="flex-1 min-w-48 min-h-10 rounded-lg border border-slate-300 px-3 font-mono text-xs" />
          <button type="submit" disabled={submitting} className="min-h-10 rounded-lg border border-slate-300 bg-white px-4 text-xs font-semibold hover:bg-slate-50">
            Update Presets
          </button>
        </form>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-bold text-slate-900">Append-Only Platform Ledger Search</h2>
          <form onSubmit={handleSearchLedger} className="flex gap-2">
            <select value={ledgerType} onChange={(e) => setLedgerType(e.target.value)} className="min-h-10 rounded-lg border border-slate-300 px-3 text-xs">
              <option value="">All types</option>
              <option value="top_up">top_up</option>
              <option value="payment">payment</option>
              <option value="payout">payout</option>
              <option value="payout_reversal">payout_reversal</option>
              <option value="refund_lock">refund_lock</option>
              <option value="refund_unlock">refund_unlock</option>
              <option value="refund_payout">refund_payout</option>
            </select>
            <button type="submit" className="min-h-10 rounded-lg bg-slate-900 px-4 text-xs font-semibold text-white">
              Search Ledger
            </button>
          </form>
        </div>

        {ledgerRows.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-start text-xs">
              <thead className="border-b border-slate-200 uppercase text-slate-500">
                <tr>
                  <th className="py-2 pe-4 text-start">ID</th>
                  <th className="py-2 pe-4 text-start">Type</th>
                  <th className="py-2 pe-4 text-start">Amount</th>
                  <th className="py-2 pe-4 text-start">Fee</th>
                  <th className="py-2 pe-4 text-start">Status</th>
                  <th className="py-2 text-start">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {ledgerRows.map((tx) => (
                  <tr key={tx.id}>
                    <td className="py-2 pe-4 font-mono">#{tx.id}</td>
                    <td className="py-2 pe-4 font-semibold">{tx.type}</td>
                    <td className="py-2 pe-4 font-semibold">{formatDzd(tx.amountDinars, tx.amountCentimes)}</td>
                    <td className="py-2 pe-4">{formatDzd(tx.feeAmountDinars, tx.feeAmountCentimes)}</td>
                    <td className="py-2 pe-4"><StatusBadge status={tx.status} /></td>
                    <td className="py-2 text-slate-500 whitespace-nowrap">{formatDateTime(tx.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <h3 className="text-base font-bold text-slate-900">Config Change Audits</h3>
        <ul className="mt-3 space-y-2 text-xs">
          {(configAudits || []).length === 0 ? (
            <p className="text-slate-500">No config changes logged yet.</p>
          ) : (
            configAudits.slice(0, 10).map((a) => (
              <li key={a.id} className="rounded-lg border border-slate-200 p-2.5">
                <p className="font-semibold">{a.reason || 'Config update'}</p>
                <p className="text-slate-500">{formatDateTime(a.createdAt)}</p>
              </li>
            ))
          )}
        </ul>
      </section>
    </div>
  );
}
