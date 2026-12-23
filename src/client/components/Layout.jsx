import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Activity, Globe, LogOut, Shield, Wallet } from 'lucide-react';
import { useAuth, getHomePathForRole } from '../context/AuthContext.jsx';
import { useLanguage } from '../context/LanguageContext.jsx';
import { apiFetch } from '../lib/api.js';

export function SimulatedMoneyBanner() {
  const { t } = useLanguage();
  return (
    <div
      role="note"
      aria-label={t('banner.simulated')}
      className="w-full border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-center text-xs sm:text-sm text-amber-950"
    >
      <p className="font-medium leading-snug">{t('banner.simulated')}</p>
    </div>
  );
}

export function EssentialStorageFooter() {
  const { t } = useLanguage();
  return (
    <footer className="w-full border-t border-slate-200 bg-white px-4 py-3.5 text-center text-xs text-slate-600">
      {t('footer.notice')}
    </footer>
  );
}

export function LanguageToggle() {
  const { lang, setLang } = useLanguage();
  return (
    <div
      className="inline-flex items-center rounded-lg border border-slate-300 bg-white p-0.5 text-xs font-semibold"
      role="group"
      aria-label="Language selector"
    >
      <Globe className="ms-1.5 me-1 h-3.5 w-3.5 text-slate-500 hidden sm:block" aria-hidden="true" />
      <button
        type="button"
        onClick={() => setLang('en')}
        aria-pressed={lang === 'en'}
        className={`min-h-8 rounded-md px-2 py-1 focus-visible:outline-2 focus-visible:outline-emerald-600 ${
          lang === 'en' ? 'bg-emerald-600 text-white' : 'text-slate-700 hover:bg-slate-100'
        }`}
      >
        EN
      </button>
      <button
        type="button"
        onClick={() => setLang('fr')}
        aria-pressed={lang === 'fr'}
        className={`min-h-8 rounded-md px-2 py-1 focus-visible:outline-2 focus-visible:outline-emerald-600 ${
          lang === 'fr' ? 'bg-emerald-600 text-white' : 'text-slate-700 hover:bg-slate-100'
        }`}
      >
        FR
      </button>
    </div>
  );
}

export function ApiHealthBadge() {
  const { t } = useLanguage();
  const [status, setStatus] = useState('checking');

  useEffect(() => {
    let active = true;
    apiFetch('/api/health')
      .then((res) => {
        if (active) setStatus(res?.status === 'ok' ? 'online' : 'degraded');
      })
      .catch(() => {
        if (active) setStatus('offline');
      });
    return () => {
      active = false;
    };
  }, []);

  const styles =
    status === 'online'
      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
      : status === 'offline'
        ? 'border-rose-200 bg-rose-50 text-rose-800'
        : 'border-slate-200 bg-slate-100 text-slate-600';

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${styles}`}
      title="Backend API /api/health status"
    >
      <Activity className="h-3.5 w-3.5" aria-hidden="true" />
      <span>
        {status === 'online'
          ? t('api.online')
          : status === 'offline'
            ? t('api.offline')
            : t('api.checking')}
      </span>
    </span>
  );
}

export default function Layout({ children, rightSlot = null }) {
  const { isAuthenticated, user, logout } = useAuth();
  const { t } = useLanguage();
  const navigate = useNavigate();

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900">
      <SimulatedMoneyBanner />

      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <Link
              to={isAuthenticated ? getHomePathForRole(user?.role) : '/login'}
              className="inline-flex items-center gap-2 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600"
            >
              <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-600 text-white shadow-xs">
                <Wallet className="h-5 w-5" aria-hidden="true" />
              </span>
              <span className="text-lg font-bold tracking-tight text-slate-900">Blendinar</span>
            </Link>
            <div className="hidden sm:block">
              <ApiHealthBadge />
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3">
            <LanguageToggle />
            {rightSlot}

            {isAuthenticated ? (
              <>
                <div className="hidden md:flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs">
                  <Shield className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
                  <span className="font-semibold text-slate-800">{user?.name}</span>
                  <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-bold uppercase text-slate-700">
                    {user?.role}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600"
                >
                  <LogOut className="h-4 w-4" aria-hidden="true" />
                  <span className="hidden sm:inline">{t('nav.signOut')}</span>
                </button>
              </>
            ) : (
              <nav className="flex items-center gap-2" aria-label="Authentication navigation">
                <Link
                  to="/login"
                  className="inline-flex min-h-10 items-center rounded-lg px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600"
                >
                  {t('nav.signIn')}
                </Link>
                <Link
                  to="/register"
                  className="inline-flex min-h-10 items-center rounded-lg bg-emerald-600 px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-emerald-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600"
                >
                  {t('nav.createAccount')}
                </Link>
              </nav>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6">{children}</main>

      <EssentialStorageFooter />
    </div>
  );
}
