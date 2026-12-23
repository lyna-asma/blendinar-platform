import React, { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Mail, Phone, ShieldCheck, Store, User } from 'lucide-react';
import Layout from '../components/Layout.jsx';
import DemoOtpHint from '../components/DemoOtpHint.jsx';
import { apiFetch } from '../lib/api.js';
import { getHomePathForRole, useAuth } from '../context/AuthContext.jsx';
import { useLanguage } from '../context/LanguageContext.jsx';

export function LoginPage() {
  const { setSession } = useAuth();
  const { t } = useLanguage();
  const navigate = useNavigate();
  const location = useLocation();
  const fromPath = location.state?.from || null;

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const data = await apiFetch('/api/auth/login', {
        method: 'POST',
        body: { email: email.trim(), password },
      });
      setSession({
        token: data.token,
        user: data.user,
        status: data.status || data.user?.status || 'active',
        readOnly: Boolean(data.readOnly),
        suspendedReason: data.suspendedReason ?? null,
        suspensionNotice: data.suspensionNotice ?? null,
      });
      navigate(fromPath || getHomePathForRole(data.user?.role), { replace: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Layout>
      <div className="mx-auto max-w-md py-6">
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
          <div className="mb-6 text-center">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-800">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              {t('auth.badge')}
            </span>
            <h1 className="mt-3 text-2xl font-bold tracking-tight text-slate-900">
              {t('auth.loginTitle')}
            </h1>
            <p className="mt-1.5 text-sm text-slate-600">{t('auth.loginSubtitle')}</p>
          </div>

          {fromPath && (
            <div className="mb-4 rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2.5 text-xs text-sky-900">
              Sign in first to continue to <span className="font-mono font-semibold">{fromPath}</span>.
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="mb-4 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-3 text-sm text-rose-800"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="login-email" className="block text-sm font-medium text-slate-800">
                {t('auth.email')}
              </label>
              <input
                id="login-email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 shadow-xs focus-visible:border-emerald-600 focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-emerald-600"
              />
            </div>

            <div>
              <div className="flex items-center justify-between">
                <label htmlFor="login-password" className="block text-sm font-medium text-slate-800">
                  {t('auth.password')}
                </label>
                <Link
                  to="/recover-password"
                  className="text-xs font-semibold text-emerald-700 hover:underline focus-visible:outline-2 focus-visible:outline-emerald-600"
                >
                  {t('auth.forgotPassword')}
                </Link>
              </div>
              <input
                id="login-password"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password"
                className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 shadow-xs focus-visible:border-emerald-600 focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-emerald-600"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="flex w-full min-h-11 items-center justify-center rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 disabled:opacity-60"
            >
              {submitting ? t('auth.signingIn') : t('nav.signIn')}
            </button>
          </form>

          <div className="mt-6 border-t border-slate-200 pt-4 text-center text-sm text-slate-600">
            {t('auth.newTo')}{' '}
            <Link to="/register" className="font-semibold text-emerald-700 hover:underline">
              {t('auth.createLink')}
            </Link>
          </div>
          <div className="mt-2 text-center text-xs text-slate-500">
            {t('auth.needVerify')}{' '}
            <Link to="/verify-otp" className="font-medium text-slate-700 hover:underline">
              {t('auth.verifyOtpLink')}
            </Link>
          </div>
        </div>
      </div>
    </Layout>
  );
}

export function RegisterPage() {
  const { t } = useLanguage();
  const navigate = useNavigate();
  const [role, setRole] = useState('customer');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');

  // Merchant onboarding fields
  const [businessName, setBusinessName] = useState('');
  const [websiteUrl, setWebsiteUrl] = useState('');
  const [category, setCategory] = useState('Retail');
  const [ccpAccountDetails, setCcpAccountDetails] = useState('');
  const [instagramHandle, setInstagramHandle] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const payload = {
        role,
        name: name.trim(),
        email: email.trim(),
        password,
        phone: phone.trim() === '' ? undefined : phone.trim(),
      };
      if (role === 'merchant') {
        payload.businessName = businessName.trim() || name.trim();
        payload.websiteUrl = websiteUrl.trim();
        payload.category = category.trim();
        payload.ccpAccountDetails = ccpAccountDetails.trim();
        if (instagramHandle.trim() !== '') {
          payload.instagramHandle = instagramHandle.trim();
        }
      }
      await apiFetch('/api/auth/register', { method: 'POST', body: payload });
      navigate(`/verify-otp?email=${encodeURIComponent(email.trim())}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Layout>
      <div className="mx-auto max-w-xl py-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            {t('auth.registerTitle')}
          </h1>
          <p className="mt-1 text-sm text-slate-600">{t('auth.registerSubtitle')}</p>

          <div className="mt-5 space-y-2">
            <p className="text-sm font-semibold text-slate-800">{t('auth.chooseType')}</p>
            <div className="grid grid-cols-2 gap-3" role="group" aria-label="Account type">
            <button
              type="button"
              onClick={() => setRole('customer')}
              className={`flex min-h-12 items-center justify-center gap-2 rounded-xl border px-4 py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 ${
                role === 'customer'
                  ? 'border-emerald-600 bg-emerald-50 text-emerald-900'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <User className="h-4 w-4" aria-hidden="true" />
              {t('auth.customerType')}
            </button>
            <button
              type="button"
              onClick={() => setRole('merchant')}
              className={`flex min-h-12 items-center justify-center gap-2 rounded-xl border px-4 py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 ${
                role === 'merchant'
                  ? 'border-emerald-600 bg-emerald-50 text-emerald-900'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Store className="h-4 w-4" aria-hidden="true" />
              {t('auth.merchantType')}
            </button>
            </div>
            <p className="text-xs text-slate-500">
              {t('auth.selectedLabel')}{' '}
              <strong>
                {role === 'merchant' ? t('auth.merchantType') : t('auth.customerType')}
              </strong>
              . {t('auth.roleHint')}
            </p>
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

          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="reg-name" className="block text-sm font-medium text-slate-800">
                  Full name
                </label>
                <input
                  id="reg-name"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Amira Benali"
                  className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus-visible:border-emerald-600 focus-visible:outline-2 focus-visible:outline-emerald-600"
                />
              </div>
              <div>
                <label htmlFor="reg-email" className="block text-sm font-medium text-slate-800">
                  Email address
                </label>
                <input
                  id="reg-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="amira@example.com"
                  className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus-visible:border-emerald-600 focus-visible:outline-2 focus-visible:outline-emerald-600"
                />
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="reg-password" className="block text-sm font-medium text-slate-800">
                  Password (min 6 characters)
                </label>
                <input
                  id="reg-password"
                  type="password"
                  minLength={6}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="At least 6 characters"
                  className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus-visible:border-emerald-600 focus-visible:outline-2 focus-visible:outline-emerald-600"
                />
              </div>
              <div>
                <label htmlFor="reg-phone" className="block text-sm font-medium text-slate-800">
                  Optional backup phone
                </label>
                <input
                  id="reg-phone"
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="Leave blank if no Algerian SIM"
                  className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus-visible:border-emerald-600 focus-visible:outline-2 focus-visible:outline-emerald-600"
                />
              </div>
            </div>

            {role === 'merchant' && (
              <div className="space-y-4 rounded-xl border border-slate-200 bg-slate-50 p-4">
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                  External Store Onboarding (Required for Merchants)
                </p>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="merch-biz" className="block text-sm font-medium text-slate-800">
                      Business name
                    </label>
                    <input
                      id="merch-biz"
                      required
                      value={businessName}
                      onChange={(e) => setBusinessName(e.target.value)}
                      placeholder="Sahara Crafts"
                      className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm focus-visible:outline-2 focus-visible:outline-emerald-600"
                    />
                  </div>
                  <div>
                    <label htmlFor="merch-cat" className="block text-sm font-medium text-slate-800">
                      Category
                    </label>
                    <input
                      id="merch-cat"
                      required
                      value={category}
                      onChange={(e) => setCategory(e.target.value)}
                      placeholder="Retail"
                      className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm focus-visible:outline-2 focus-visible:outline-emerald-600"
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor="merch-url" className="block text-sm font-medium text-slate-800">
                    Website URL (http:// or https://)
                  </label>
                  <input
                    id="merch-url"
                    type="url"
                    required
                    value={websiteUrl}
                    onChange={(e) => setWebsiteUrl(e.target.value)}
                    placeholder="https://saharacrafts.dz"
                    className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm focus-visible:outline-2 focus-visible:outline-emerald-600"
                  />
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="merch-ccp" className="block text-sm font-medium text-slate-800">
                      CCP payout account details
                    </label>
                    <input
                      id="merch-ccp"
                      required
                      value={ccpAccountDetails}
                      onChange={(e) => setCcpAccountDetails(e.target.value)}
                      placeholder="007999990000123456"
                      className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm focus-visible:outline-2 focus-visible:outline-emerald-600"
                    />
                  </div>
                  <div>
                    <label htmlFor="merch-ig" className="block text-sm font-medium text-slate-800">
                      Instagram handle (optional)
                    </label>
                    <input
                      id="merch-ig"
                      value={instagramHandle}
                      onChange={(e) => setInstagramHandle(e.target.value)}
                      placeholder="@saharacrafts"
                      className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm focus-visible:outline-2 focus-visible:outline-emerald-600"
                    />
                  </div>
                </div>
                <p className="text-xs text-slate-600">
                  New merchants start as <strong>Unverified</strong> (live payments blocked until
                  Admin verifies the store). The separate 2,000 DZD/month B2B subscription clock
                  starts on the day Admin marks your store Verified.
                </p>
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="flex w-full min-h-11 items-center justify-center rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 disabled:opacity-60"
            >
              {submitting ? t('auth.creatingAccount') : t('auth.registerSubmit')}
            </button>
          </form>

          <p className="mt-5 text-center text-sm text-slate-600">
            {t('auth.alreadyRegistered')}{' '}
            <Link to="/login" className="font-semibold text-emerald-700 hover:underline">
              {t('nav.signIn')}
            </Link>
          </p>
        </div>
      </div>
    </Layout>
  );
}

export function VerifyOtpPage() {
  const { t } = useLanguage();
  const location = useLocation();
  const initialEmail = new URLSearchParams(location.search).get('email') || '';

  const [email, setEmail] = useState(initialEmail);
  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(null);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      const data = await apiFetch('/api/auth/verify-otp', {
        method: 'POST',
        body: { email: email.trim(), code: code.trim() },
      });
      setSuccess(data.message || 'Email verified successfully. Your 0 DZD wallet is ready.');
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Layout>
      <div className="mx-auto max-w-md py-6">
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
          <div className="mb-5 flex items-center gap-3">
            <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
              <Mail className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <h1 className="text-xl font-bold text-slate-900">{t('auth.verifyTitle')}</h1>
              <p className="text-xs text-slate-600">{t('auth.verifySubtitle')}</p>
            </div>
          </div>

          {success && (
            <div
              role="status"
              className="mb-4 space-y-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-900"
            >
              <div className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{success}</span>
              </div>
              <Link
                to="/login"
                className="inline-flex min-h-10 items-center rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
              >
                Continue to Sign In
              </Link>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="mb-4 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-3 text-sm text-rose-800"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="otp-email" className="block text-sm font-medium text-slate-800">
                Registered email
              </label>
              <input
                id="otp-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="amira@example.com"
                className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus-visible:outline-2 focus-visible:outline-emerald-600"
              />
            </div>

            <DemoOtpHint target={email} purpose="register" onFill={(c) => setCode(c)} />

            <div>
              <label htmlFor="otp-code" className="block text-sm font-medium text-slate-800">
                6-digit verification code
              </label>
              <input
                id="otp-code"
                required
                maxLength={6}
                inputMode="numeric"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="123456"
                className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 font-mono text-base tracking-widest focus-visible:outline-2 focus-visible:outline-emerald-600"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="flex w-full min-h-11 items-center justify-center rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 disabled:opacity-60"
            >
              {submitting ? 'Verifying...' : 'Verify Email & Initialize Wallet'}
            </button>
          </form>

          <p className="mt-5 text-center text-sm text-slate-600">
            <Link to="/login" className="font-semibold text-emerald-700 hover:underline">
              Back to Sign In
            </Link>
          </p>
        </div>
      </div>
    </Layout>
  );
}

export function RecoverPasswordPage() {
  const { t } = useLanguage();
  const [phone, setPhone] = useState('');
  const [otpRequested, setOtpRequested] = useState(false);
  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(null);

  const handleRequestOtp = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      const data = await apiFetch('/api/auth/recover-password/request', {
        method: 'POST',
        body: { phone: phone.trim() },
      });
      setOtpRequested(true);
      setSuccess(data.message || 'Recovery OTP sent to verified backup phone.');
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleReset = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      const data = await apiFetch('/api/auth/recover-password', {
        method: 'POST',
        body: { phone: phone.trim(), code: code.trim(), newPassword },
      });
      setSuccess(data.message || 'Password updated. You can now sign in with your new password.');
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Layout>
      <div className="mx-auto max-w-md py-6">
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
          <div className="mb-5 flex items-center gap-3">
            <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-sky-50 text-sky-700">
              <Phone className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <h1 className="text-xl font-bold text-slate-900">{t('auth.recoverTitle')}</h1>
              <p className="text-xs text-slate-600">{t('auth.recoverSubtitle')}</p>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="mb-4 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-3 text-sm text-rose-800"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          {success && (
            <div
              role="status"
              className="mb-4 flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-3 text-sm text-emerald-900"
            >
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{success}</span>
            </div>
          )}

          <form onSubmit={handleRequestOtp} className="space-y-4">
            <div>
              <label htmlFor="rec-phone" className="block text-sm font-medium text-slate-800">
                Verified backup phone number
              </label>
              <input
                id="rec-phone"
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
              className="flex w-full min-h-11 items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-emerald-600 disabled:opacity-60"
            >
              {submitting ? 'Sending...' : 'Send Recovery OTP'}
            </button>
          </form>

          {otpRequested && (
            <form onSubmit={handleReset} className="mt-5 space-y-4 border-t border-slate-200 pt-5">
              <DemoOtpHint target={phone} purpose="recovery" onFill={(c) => setCode(c)} />
              <div>
                <label htmlFor="rec-code" className="block text-sm font-medium text-slate-800">
                  6-digit recovery code
                </label>
                <input
                  id="rec-code"
                  required
                  maxLength={6}
                  inputMode="numeric"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 font-mono tracking-widest focus-visible:outline-2 focus-visible:outline-emerald-600"
                />
              </div>
              <div>
                <label htmlFor="rec-newpass" className="block text-sm font-medium text-slate-800">
                  New password (min 6 characters)
                </label>
                <input
                  id="rec-newpass"
                  type="password"
                  required
                  minLength={6}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="mt-1.5 block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus-visible:outline-2 focus-visible:outline-emerald-600"
                />
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="flex w-full min-h-11 items-center justify-center rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
              >
                {submitting ? 'Updating...' : 'Reset Password'}
              </button>
            </form>
          )}

          <p className="mt-5 text-center text-sm text-slate-600">
            <Link to="/login" className="font-semibold text-emerald-700 hover:underline">
              Back to Sign In
            </Link>
          </p>
        </div>
      </div>
    </Layout>
  );
}
