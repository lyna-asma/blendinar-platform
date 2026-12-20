import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import {
  clearStoredSession,
  readStoredSession,
  writeStoredSession,
} from '../lib/api.js';

const AuthContext = createContext(null);

export function getHomePathForRole(role) {
  switch (role) {
    case 'customer':
      return '/customer';
    case 'agent':
      return '/agent';
    case 'merchant':
      return '/merchant';
    case 'admin':
      return '/admin';
    default:
      return '/login';
  }
}

export function AuthProvider({ children }) {
  const [session, setSessionState] = useState(() => readStoredSession());

  const setSession = useCallback((next) => {
    if (!next) {
      clearStoredSession();
      setSessionState(null);
      return;
    }
    const clean = {
      token: next.token,
      user: next.user,
      status: next.status || next.user?.status || 'active',
      readOnly: Boolean(next.readOnly || next.user?.status === 'suspended'),
      suspendedReason: next.suspendedReason ?? null,
      suspensionNotice: next.suspensionNotice ?? null,
    };
    writeStoredSession(clean);
    setSessionState(clean);
  }, []);

  const logout = useCallback(() => {
    clearStoredSession();
    setSessionState(null);
  }, []);

  const updateUserStatus = useCallback((statusUpdate) => {
    setSessionState((prev) => {
      if (!prev) return null;
      const next = {
        ...prev,
        status: statusUpdate.status ?? prev.status,
        readOnly: Boolean(statusUpdate.readOnly ?? statusUpdate.status === 'suspended'),
        suspendedReason:
          statusUpdate.suspendedReason !== undefined
            ? statusUpdate.suspendedReason
            : prev.suspendedReason,
        suspensionNotice:
          statusUpdate.suspensionNotice !== undefined
            ? statusUpdate.suspensionNotice
            : prev.suspensionNotice,
      };
      writeStoredSession(next);
      return next;
    });
  }, []);

  const value = useMemo(
    () => ({
      session,
      token: session?.token ?? null,
      user: session?.user ?? null,
      isAuthenticated: Boolean(session?.token && session?.user),
      setSession,
      updateUserStatus,
      logout,
    }),
    [session, setSession, updateUserStatus, logout]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
