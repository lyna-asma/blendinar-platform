import React, { useState } from 'react';
import { AlertCircle, CheckCircle2, Phone } from 'lucide-react';
import DemoOtpHint from '../../components/DemoOtpHint.jsx';
import { apiFetch } from '../../lib/api.js';

export default function SecuritySection({ token, profile, readOnly, onRefresh }) {
  const [phone, setPhone] = useState(profile?.phone || '');
  const [otpSent, setOtpSent] = useState(false);
  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(null);

  const handleSendOtp = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await apiFetch('/api/auth/phone/send-otp', {
        method: 'POST',
        token,
        body: { phone: phone.trim() },
      });
      setOtpSent(true);
      setSuccess(res.message || 'Verification OTP sent to your optional backup phone.');
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyPhone = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await apiFetch('/api/auth/verify-phone', {
        method: 'POST',
        token,
        body: { phone: phone.trim(), code: code.trim() },
      });
      setSuccess(res.message || 'Backup phone verified. You can now use it for password recovery.');
      setOtpSent(false);
      setCode('');
      await onRefresh();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
      <div className="flex items-start gap-3">
        <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-sky-50 text-sky-700">
          <Phone className="h-5 w-5" aria-hidden="true" />
        </span>
        <div>
          <h2 className="text-lg font-bold text-slate-900">
            Optional Backup Phone Recovery (O-01)
          </h2>
          <p className="text-sm text-slate-600">
            Phone is never required for tourists. Adding and verifying a backup phone lets you reset
            your password if you ever lose email access.
          </p>
        </div>
      </div>

      <dl className="mt-4 grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-xs text-slate-500">Email</dt>
          <dd className="font-semibold text-slate-900">{profile?.email || '—'}</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">Backup Phone</dt>
          <dd className="font-semibold text-slate-900">{profile?.phone || 'Not added'}</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">Phone Verified</dt>
          <dd className="font-semibold text-slate-900">
            {profile?.phoneVerified ? 'Yes — Recovery Enabled' : 'No'}
          </dd>
        </div>
      </dl>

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

      {!readOnly && (
        <div className="mt-5 max-w-md space-y-4">
          <form onSubmit={handleSendOtp} className="space-y-3">
            <div>
              <label htmlFor="sec-phone" className="block text-sm font-medium text-slate-800">
                Phone number
              </label>
              <input
                id="sec-phone"
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="0550112233"
                className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus-visible:outline-2 focus-visible:outline-emerald-600"
              />
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="min-h-10 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60"
            >
              {submitting ? 'Sending...' : 'Send Phone Verification OTP'}
            </button>
          </form>

          {otpSent && (
            <form onSubmit={handleVerifyPhone} className="space-y-3 border-t border-slate-200 pt-4">
              <DemoOtpHint target={phone} purpose="verify_phone" onFill={(c) => setCode(c)} />
              <div>
                <label htmlFor="sec-code" className="block text-sm font-medium text-slate-800">
                  6-digit code
                </label>
                <input
                  id="sec-code"
                  required
                  maxLength={6}
                  inputMode="numeric"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 font-mono tracking-widest focus-visible:outline-2 focus-visible:outline-emerald-600"
                />
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="min-h-10 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
              >
                {submitting ? 'Verifying...' : 'Confirm Backup Phone'}
              </button>
            </form>
          )}
        </div>
      )}
    </section>
  );
}
