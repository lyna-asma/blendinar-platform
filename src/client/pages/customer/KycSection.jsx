import React, { useState } from 'react';
import { AlertCircle, CheckCircle2, FileBadge2, Sparkles } from 'lucide-react';
import StatusBadge from '../../components/StatusBadge.jsx';
import { apiFetch } from '../../lib/api.js';
import { buildSampleTd3Mrz } from '../../lib/mrzDemo.js';
import { formatDateTime } from '../../lib/format.js';

export default function KycSection({ token, user, kyc, readOnly, onRefresh }) {
  const [mrzLine1, setMrzLine1] = useState('');
  const [mrzLine2, setMrzLine2] = useState('');
  const [issuingCountry, setIssuingCountry] = useState('FRA');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(null);

  const canSubmit =
    !readOnly &&
    kyc?.kycStatus !== 'verified' &&
    kyc?.kycStatus !== 'prechecked_pending_agent' &&
    kyc?.kycStatus !== 'pending_admin_review';

  const handleGenerateSample = () => {
    const sample = buildSampleTd3Mrz({
      fullName: user?.name || 'AMIRA BENALI',
      issuingCountry: issuingCountry || 'FRA',
    });
    setMrzLine1(sample.line1);
    setMrzLine2(sample.line2);
    setError(null);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      const data = await apiFetch('/api/customer/kyc/passport/precheck', {
        method: 'POST',
        token,
        body: { mrzLine1: mrzLine1.trim(), mrzLine2: mrzLine2.trim() },
      });
      setSuccess(
        data.message ||
          'Passport MRZ pre-check submitted. Bring your physical passport to an active Blendinar Agent at first cash top-up.'
      );
      setMrzLine1('');
      setMrzLine2('');
      await onRefresh();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const verification = kyc?.verification;

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
              <FileBadge2 className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <h2 className="text-lg font-bold text-slate-900">
                Two-Step Hybrid Passport KYC (O-02)
              </h2>
              <p className="text-sm text-slate-600">
                Step 1 validates your 2-line ICAO TD3 MRZ (no passport photos stored). Step 2 is an
                in-person Agent Approve/Reject check at your first cash top-up.
              </p>
            </div>
          </div>
          <StatusBadge status={kyc?.kycStatus || 'unverified_passport'} />
        </div>

        <dl className="mt-5 grid gap-4 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt className="text-xs font-medium text-slate-500">Top-Up Eligible</dt>
            <dd className="mt-1 font-semibold text-slate-900">
              {kyc?.topUpEligible ? 'Yes — Unlocked' : 'Not Yet'}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-slate-500">Masked Passport Hint</dt>
            <dd className="mt-1 font-mono font-semibold text-slate-900">
              {verification?.maskedHint || '—'}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-slate-500">Issuing Country</dt>
            <dd className="mt-1 font-semibold text-slate-900">
              {verification?.issuingCountry || '—'}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-slate-500">Expires</dt>
            <dd className="mt-1 font-semibold text-slate-900">
              {verification?.expiresAt ? formatDateTime(verification.expiresAt) : '—'}
            </dd>
          </div>
        </dl>

        {verification?.rejectionReason && (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900"
          >
            <span className="font-semibold">Rejection reason: </span>
            {verification.rejectionReason}
          </div>
        )}
        {verification?.anomalyReason && (
          <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
            <span className="font-semibold">Review note: </span>
            {verification.anomalyReason}
          </div>
        )}
      </section>

      {canSubmit && (
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-base font-bold text-slate-900">
              Step 1: Submit ICAO TD3 Passport MRZ Pre-Scan
            </h3>
            <div className="flex items-center gap-2">
              <label htmlFor="sample-country" className="sr-only">
                Sample issuing country
              </label>
              <input
                id="sample-country"
                maxLength={3}
                value={issuingCountry}
                onChange={(e) => setIssuingCountry(e.target.value.toUpperCase())}
                className="w-16 rounded-lg border border-slate-300 px-2 py-1.5 text-center font-mono text-xs uppercase"
                title="3-letter ISO country code"
              />
              <button
                type="button"
                onClick={handleGenerateSample}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 focus-visible:outline-2 focus-visible:outline-emerald-600"
              >
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                Fill Sample Valid MRZ
              </button>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="mt-4 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-3 text-sm text-rose-800"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}
          {success && (
            <div
              role="status"
              className="mt-4 flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-3 text-sm text-emerald-900"
            >
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{success}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-4 space-y-4">
            <div>
              <label htmlFor="mrz-line-1" className="block text-sm font-medium text-slate-800">
                MRZ Line 1 (44 characters)
              </label>
              <input
                id="mrz-line-1"
                required
                value={mrzLine1}
                onChange={(e) => setMrzLine1(e.target.value.toUpperCase())}
                placeholder="P<FRABENALI<<AMIRA<<<<<<<<<<<<<<<<<<<<<<<<<<"
                className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 font-mono text-xs sm:text-sm focus-visible:outline-2 focus-visible:outline-emerald-600"
              />
            </div>
            <div>
              <label htmlFor="mrz-line-2" className="block text-sm font-medium text-slate-800">
                MRZ Line 2 (44 characters)
              </label>
              <input
                id="mrz-line-2"
                required
                value={mrzLine2}
                onChange={(e) => setMrzLine2(e.target.value.toUpperCase())}
                placeholder="DM123456<8FRA9506150F3212316<<<<<<<<<<<<<<02"
                className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 font-mono text-xs sm:text-sm focus-visible:outline-2 focus-visible:outline-emerald-600"
              />
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex min-h-11 items-center justify-center rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 disabled:opacity-60"
            >
              {submitting ? 'Validating MRZ...' : 'Submit Passport MRZ Pre-Scan'}
            </button>
          </form>
        </section>
      )}
    </div>
  );
}
