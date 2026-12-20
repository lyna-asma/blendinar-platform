import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Activity, LogOut, Shield, Wallet } from 'lucide-react';
import { useAuth, getHomePathForRole } from '../context/AuthContext.jsx';
import { apiFetch } from '../lib/api.js';

export function SimulatedMoneyBanner() {
  return (
    <div
      role="note"
      aria-label="Simulated money notice"
      className="w-full border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-center text-xs sm:text-sm text-amber-950"
    >
      <p className="font-medium leading-snug">
        Simulated Money Notice: All balances, cash top-ups, merchant payouts, and cash refunds on{' '}
        <span className="font-bold">Blendinar</span> are 100% fake / simulated DZD for educational
        demonstration — not real banking or payment processing.
      </p>
    </div>
  );
}

export function EssentialStorageFooter() {
  return (
    <footer className="w-full border-t border-slate-200 bg-white px-4 py-3.5 text-center text-xs text-slate-600">
      Essential session storage only — no tracking cookies. Simulated DZD educational prototype.
    </footer>
  );
}

export function ApiHealthBadge() {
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
        {status === 'online' ? 'API Online' : status === 'offline' ? 'API Offline' : 'Checking API'}
      </span>
    </span>
  );
}

export default function Layout({ children, rightSlot = null }) {
  const { isAuthenticated, user, logout } = useAuth();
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
                  <span className="hidden sm:inline">Sign Out</span>
                </button>
              </>
            ) : (
              <nav className="flex items-center gap-2" aria-label="Authentication navigation">
                <Link
                  to="/login"
                  className="inline-flex min-h-10 items-center rounded-lg px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600"
                >
                  Sign In
                </Link>
                <Link
                  to="/register"
                  className="inline-flex min-h-10 items-center rounded-lg bg-emerald-600 px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-emerald-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600"
                >
                  Create Account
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
