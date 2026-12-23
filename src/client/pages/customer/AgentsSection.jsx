import React, { useState } from 'react';
import { AlertTriangle, Building2, CheckCircle2, MapPin, Search, ShieldCheck, UserCheck } from 'lucide-react';
import StatusBadge from '../../components/StatusBadge.jsx';
import { apiFetch } from '../../lib/api.js';
import { formatDateTime, formatDzd } from '../../lib/format.js';
import { useLanguage } from '../../context/LanguageContext.jsx';

export default function AgentsSection({ token, directory, topUps, readOnly }) {
  const { t } = useLanguage();
  const [lookupCode, setLookupCode] = useState('');
  const [checking, setChecking] = useState(false);
  const [verifyResult, setVerifyResult] = useState(null);
  const [verifyError, setVerifyError] = useState(null);

  const handleVerify = async (e) => {
    e.preventDefault();
    if (!lookupCode.trim()) return;
    setChecking(true);
    setVerifyResult(null);
    setVerifyError(null);
    try {
      const data = await apiFetch(
        `/api/customer/agents/verify/${encodeURIComponent(lookupCode.trim())}`,
        { token }
      );
      setVerifyResult(data);
    } catch (err) {
      setVerifyError(err.message);
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
        <div className="flex items-start gap-2.5">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" aria-hidden="true" />
          <p>
            <span className="font-semibold">Agent Trust Rule: </span>
            {directory?.antiImpersonationNotice ||
              'Always verify the agent identity and your pending top-up directly inside your own logged-in Blendinar account. Screenshots or physical badges alone are not proof.'}
          </p>
        </div>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <h2 className="text-lg font-bold text-slate-900">{t('agentDir.verifyTitle')}</h2>
        <p className="mt-1 text-sm text-slate-600">
          Enter an agent verification code (for example <span className="font-mono">AG-014</span>)
          or numeric ID to confirm they are an active Blendinar employee before handing over cash.
        </p>

        {readOnly ? (
          <p className="mt-3 text-xs text-slate-500">
            In-app verification lookup is disabled while account is in Read-Only suspended mode.
          </p>
        ) : (
          <form onSubmit={handleVerify} className="mt-4 flex flex-col gap-3 sm:flex-row">
            <label htmlFor="verify-agent-input" className="sr-only">
              Agent verification code or ID
            </label>
            <input
              id="verify-agent-input"
              value={lookupCode}
              onChange={(e) => setLookupCode(e.target.value)}
              placeholder="e.g. AG-014"
              className="flex-1 min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus-visible:outline-2 focus-visible:outline-emerald-600"
            />
            <button
              type="submit"
              disabled={checking}
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-700 focus-visible:outline-2 focus-visible:outline-emerald-600 disabled:opacity-60"
            >
              <Search className="h-4 w-4" aria-hidden="true" />
              {checking ? t('common.loading') : t('agentDir.verifyBtn')}
            </button>
          </form>
        )}

        {verifyError && (
          <p role="alert" className="mt-3 text-sm text-rose-700">
            {verifyError}
          </p>
        )}

        {verifyResult && (
          <div
            className={`mt-4 rounded-xl border p-4 text-sm ${
              verifyResult.valid
                ? 'border-emerald-200 bg-emerald-50 text-emerald-950'
                : 'border-rose-200 bg-rose-50 text-rose-900'
            }`}
          >
            {verifyResult.valid ? (
              <div className="space-y-1">
                <div className="flex items-center gap-2 font-bold">
                  <CheckCircle2 className="h-5 w-5 text-emerald-700" aria-hidden="true" />
                  <span>{verifyResult.agent?.displaySummary || 'Verified Active Agent'}</span>
                </div>
                <p className="text-xs">
                  Name: <strong>{verifyResult.agent?.name}</strong> • Code:{' '}
                  <strong className="font-mono">{verifyResult.agent?.verificationCode}</strong> •{' '}
                  Type: <strong>{verifyResult.agent?.roleLabel}</strong>
                </p>
                <p className="text-xs text-emerald-900">
                  Contact: {verifyResult.agent?.contactInfo} • Hours:{' '}
                  {verifyResult.agent?.openingHours}
                </p>
              </div>
            ) : (
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
                <div>
                  <p className="font-bold">Agent Not Valid for Cash Transactions</p>
                  <p className="text-xs">{verifyResult.warning}</p>
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex items-center gap-2">
          <Building2 className="h-5 w-5 text-emerald-700" aria-hidden="true" />
          <h2 className="text-lg font-bold text-slate-900">{t('agentDir.listTitle')}</h2>
        </div>

        {(directory?.agents || []).length === 0 ? (
          <p className="mt-4 rounded-xl border border-slate-200 bg-slate-50 px-4 py-6 text-center text-sm text-slate-500">
            No active agents or offices are listed yet.
          </p>
        ) : (
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            {directory.agents.map((ag) => (
              <article
                key={ag.id}
                className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 text-sm"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="font-bold text-slate-900">{ag.name}</h3>
                    <p className="text-xs text-slate-600">{ag.roleLabel}</p>
                  </div>
                  <span className="rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-mono text-xs font-bold text-emerald-800">
                    {ag.verificationCode}
                  </span>
                </div>
                <div className="mt-3 space-y-1 text-xs text-slate-700">
                  <p className="flex items-center gap-1.5">
                    <MapPin className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                    <span>{ag.office?.name ? `${ag.office.name} — ` : ''}{ag.areaOrAddress}</span>
                  </p>
                  <p>Hours: {ag.openingHours}</p>
                  <p>Contact: {ag.contactInfo}</p>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex items-center gap-2">
          <UserCheck className="h-5 w-5 text-emerald-700" aria-hidden="true" />
          <h2 className="text-lg font-bold text-slate-900">{t('agentDir.topUpHistory')}</h2>
        </div>

        {(topUps?.topUps || []).length === 0 ? (
          <p className="mt-4 rounded-xl border border-slate-200 bg-slate-50 px-4 py-6 text-center text-sm text-slate-500">
            No cash top-ups recorded yet.
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-start text-sm">
              <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
                <tr>
                  <th className="py-2.5 pe-4 text-start">Date</th>
                  <th className="py-2.5 pe-4 text-start">Amount</th>
                  <th className="py-2.5 pe-4 text-start">Agent</th>
                  <th className="py-2.5 text-start">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {topUps.topUps.map((tu) => (
                  <tr key={tu.id}>
                    <td className="py-3 pe-4 text-xs text-slate-600 whitespace-nowrap">
                      {formatDateTime(tu.createdAt)}
                    </td>
                    <td className="py-3 pe-4 font-semibold text-slate-900 whitespace-nowrap">
                      {formatDzd(tu.amountDinars, tu.amountCentimes)}
                    </td>
                    <td className="py-3 pe-4 text-xs text-slate-700">
                      {tu.agent?.name}{' '}
                      {tu.agent?.verificationCode && (
                        <span className="font-mono text-slate-500">
                          ({tu.agent.verificationCode})
                        </span>
                      )}
                    </td>
                    <td className="py-3">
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
  );
}
