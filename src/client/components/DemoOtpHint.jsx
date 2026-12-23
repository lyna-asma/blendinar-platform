import React, { useState } from 'react';
import { KeyRound, RefreshCw } from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { useLanguage } from '../context/LanguageContext.jsx';

export default function DemoOtpHint({ target, purpose = 'register', onFill }) {
  const { t } = useLanguage();
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);

  if (!target) return null;

  const fetchOtp = async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = purpose ? `?purpose=${encodeURIComponent(purpose)}` : '';
      const data = await apiFetch(`/api/auth/otp/${encodeURIComponent(target.trim())}${qs}`);
      setResult(data);
    } catch (err) {
      setResult(null);
      setError(
        err.status === 404
          ? 'Demo verification code helper is unavailable right now.'
          : err.message
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5 text-sm text-amber-950">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-medium">
          <KeyRound className="h-4 w-4 text-amber-700" aria-hidden="true" />
          <span>{t('otp.helperTitle')}</span>
        </div>
        <button
          type="button"
          onClick={fetchOtp}
          disabled={loading}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-3 py-1 text-xs font-semibold text-amber-900 hover:bg-amber-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600 disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          {loading ? t('otp.checking') : t('otp.fetchBtn')}
        </button>
      </div>
      {result && (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-white px-3 py-2">
          <div>
            <span className="text-xs text-slate-600">{t('otp.latestLabel')} </span>
            <span className="font-mono text-base font-bold tracking-widest text-slate-900">
              {result.code}
            </span>
          </div>
          {onFill && (
            <button
              type="button"
              onClick={() => onFill(result.code)}
              className="rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600"
            >
              {t('otp.fillBtn')}
            </button>
          )}
        </div>
      )}
      {error && (
        <p className="mt-2 text-xs text-rose-700" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
