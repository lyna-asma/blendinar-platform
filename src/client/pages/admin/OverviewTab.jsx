import React from 'react';
import { AlertTriangle, CheckCircle2, ShieldAlert, ShieldCheck } from 'lucide-react';
import StatusBadge from '../../components/StatusBadge.jsx';
import { useLanguage } from '../../context/LanguageContext.jsx';
import { formatDateTime, formatDzd } from '../../lib/format.js';

export default function OverviewTab({ conservation, riskQueue, riskFlags, onAcknowledgeFlag, onJumpTab }) {
  const { t } = useLanguage();
  const isBalanced = conservation?.status === 'balanced';
  const counts = riskQueue?.counts || {};
  const b = conservation?.buckets || {};

  const queueCards = [
    { label: 'Pending Hand-Ins', count: counts.pendingCashHandIns ?? 0, tab: 'handins' },
    { label: 'Shortage Holds', count: counts.shortageHoldBatches ?? 0, tab: 'handins' },
    { label: 'KYC Reviews', count: counts.pendingKycAdminReviews ?? 0, tab: 'users' },
    { label: 'Unverified Merchants', count: counts.unverifiedMerchants ?? 0, tab: 'merchants' },
    { label: 'Past-Due Subscriptions', count: counts.pastDueSubscriptions ?? 0, tab: 'merchants' },
    { label: 'Prepared CCP Payouts', count: counts.preparedOrDelayedPayouts ?? 0, tab: 'payouts' },
    { label: 'Next-Day Refunds', count: counts.scheduledNextDayRefunds ?? 0, tab: 'payouts' },
    { label: 'Open Risk Flags', count: counts.unacknowledgedRiskFlags ?? 0, tab: 'overview' },
  ];

  return (
    <div className="space-y-6">
      {/* Live Two-Part Financial Conservation Card (Section 5.6) */}
      <section className={`rounded-2xl border p-6 shadow-xs ${isBalanced ? 'border-emerald-200 bg-white' : 'border-rose-300 bg-rose-50'}`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            {isBalanced ? (
              <ShieldCheck className="h-6 w-6 text-emerald-700" aria-hidden="true" />
            ) : (
              <ShieldAlert className="h-6 w-6 text-rose-700" aria-hidden="true" />
            )}
            <div>
              <h2 className="text-lg font-bold text-slate-900">
                Two-Part Financial Conservation Audit (Live PostgreSQL)
              </h2>
              <p className="text-xs text-slate-600">
                Computed strictly in integer centimes. B2B subscriptions sit strictly outside customer funds.
              </p>
            </div>
          </div>
          <StatusBadge
            status={isBalanced ? 'confirmed' : 'disputed'}
            labelOverride={isBalanced ? t('admin.balanced') : t('admin.discrepancy')}
          />
        </div>

        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs space-y-1">
            <p className="font-bold text-slate-900">Part 1 — Digital Value Conservation</p>
            <p className="font-mono text-[11px] text-slate-600">{conservation?.part1Digital?.formula}</p>
            <p className="pt-1 text-sm font-semibold text-slate-900">
              {formatDzd(conservation?.part1Digital?.leftDinars)} = {formatDzd(conservation?.part1Digital?.rightDinars)}
              <span className={`ms-2 text-xs ${conservation?.digitalConserved ? 'text-emerald-700' : 'text-rose-700'}`}>
                (diff: {conservation?.part1Digital?.differenceCentimes ?? 0} centimes)
              </span>
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs space-y-1">
            <p className="font-bold text-slate-900">Part 2 — Cash Custody Conservation</p>
            <p className="font-mono text-[11px] text-slate-600">{conservation?.part2CashCustody?.formula}</p>
            <p className="pt-1 text-sm font-semibold text-slate-900">
              {formatDzd(conservation?.part2CashCustody?.leftDinars)} = {formatDzd(conservation?.part2CashCustody?.rightDinars)}
              <span className={`ms-2 text-xs ${conservation?.cashCustodyConserved ? 'text-emerald-700' : 'text-rose-700'}`}>
                (diff: {conservation?.part2CashCustody?.differenceCentimes ?? 0} centimes)
              </span>
            </p>
          </div>
        </div>

        <dl className="mt-4 grid grid-cols-2 gap-2.5 text-xs sm:grid-cols-3 lg:grid-cols-5">
          {[
            ['Spendable (C_spend)', b.cSpend],
            ['Locked Refund (C_locked)', b.cLocked],
            ['Merchant Payable (M_payable)', b.mPayable],
            ['Accumulated Fees (F_acc)', b.fAcc],
            ['Refunds Paid (R_paid)', b.rPaid],
            ['CCP Settled (P_settled)', b.pSettled],
            ['Pending Cash (T_pending)', b.tPending],
            ['Confirmed In (H_confirmed)', b.hConfirmed],
            ['Valid Collected (A_valid)', b.aCollectedValid],
          ].map(([label, pair]) => (
            <div key={label} className="rounded-lg border border-slate-200 bg-white px-3 py-2">
              <dt className="text-[11px] text-slate-500">{label}</dt>
              <dd className="mt-0.5 font-bold text-slate-900">{formatDzd(pair?.dinars, pair?.centimes)}</dd>
            </div>
          ))}
        </dl>
      </section>

      {/* Operational Queue Badges */}
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {queueCards.map((q) => (
          <button
            key={q.label}
            type="button"
            onClick={() => onJumpTab(q.tab)}
            className="rounded-xl border border-slate-200 bg-white p-4 text-start shadow-xs hover:border-emerald-300 hover:bg-emerald-50/30 focus-visible:outline-2 focus-visible:outline-emerald-600"
          >
            <p className="text-xs font-medium text-slate-500">{q.label}</p>
            <p className={`mt-1 text-2xl font-bold ${q.count > 0 ? 'text-amber-700' : 'text-slate-900'}`}>
              {q.count}
            </p>
          </button>
        ))}
      </section>

      {/* Informational Risk Flags */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex items-center gap-2">
          <AlertTriangle className="h-5 w-5 text-amber-700" aria-hidden="true" />
          <h2 className="text-lg font-bold text-slate-900">
            Informational Risk Flags (No Automated Bans)
          </h2>
        </div>
        {riskFlags.length === 0 ? (
          <p className="mt-4 rounded-xl border border-slate-200 bg-slate-50 px-4 py-5 text-center text-sm text-slate-500">
            No risk flags recorded.
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-start text-sm">
              <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
                <tr>
                  <th className="py-2 pe-4 text-start">Type</th>
                  <th className="py-2 pe-4 text-start">Message</th>
                  <th className="py-2 pe-4 text-start">Created</th>
                  <th className="py-2 text-end">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {riskFlags.map((f) => (
                  <tr key={f.id}>
                    <td className="py-3 pe-4 font-mono text-xs font-semibold">{f.flagType}</td>
                    <td className="py-3 pe-4 text-xs text-slate-700">{f.message}</td>
                    <td className="py-3 pe-4 text-xs text-slate-500 whitespace-nowrap">
                      {formatDateTime(f.createdAt)}
                    </td>
                    <td className="py-3 text-end whitespace-nowrap">
                      {f.acknowledged ? (
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                          Acknowledged
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onAcknowledgeFlag(f.id)}
                          className="min-h-8 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                        >
                          Acknowledge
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
    </div>
  );
}
