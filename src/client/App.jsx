import React from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { AuthProvider, getHomePathForRole, useAuth } from './context/AuthContext.jsx';
import {
  LoginPage,
  RecoverPasswordPage,
  RegisterPage,
  VerifyOtpPage,
} from './pages/AuthPages.jsx';
import CustomerPortal from './pages/CustomerPortal.jsx';
import PortalPlaceholder from './pages/PortalPlaceholder.jsx';

function ProtectedRoute({ allowedRoles, children }) {
  const { isAuthenticated, user } = useAuth();
  const location = useLocation();

  if (!isAuthenticated) {
    return (
      <Navigate
        to="/login"
        replace
        state={{ from: `${location.pathname}${location.search}` }}
      />
    );
  }

  if (allowedRoles && !allowedRoles.includes(user?.role)) {
    return <Navigate to={getHomePathForRole(user?.role)} replace />;
  }

  return children;
}

function RootRedirect() {
  const { isAuthenticated, user } = useAuth();
  return <Navigate to={isAuthenticated ? getHomePathForRole(user?.role) : '/login'} replace />;
}

function CheckoutPlaceholderRoute() {
  const { sessionId } = useParams();
  return (
    <PortalPlaceholder
      title="Blendinar Hosted Checkout"
      milestoneLabel="Task 13B — Next Stop Point"
      description="This page will display the external merchant name, website domain, manual verification badge, gross DZD amount, 0 DZD customer fee, and live password confirmation modal."
      detail={`Checkout Session Token: ${sessionId}`}
    />
  );
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<RootRedirect />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/verify-otp" element={<VerifyOtpPage />} />
          <Route path="/recover-password" element={<RecoverPasswordPage />} />

          <Route
            path="/customer"
            element={
              <ProtectedRoute allowedRoles={['customer']}>
                <CustomerPortal />
              </ProtectedRoute>
            }
          />
          <Route
            path="/checkout/:sessionId"
            element={
              <ProtectedRoute allowedRoles={['customer']}>
                <CheckoutPlaceholderRoute />
              </ProtectedRoute>
            }
          />
          <Route
            path="/agent"
            element={
              <ProtectedRoute allowedRoles={['agent', 'admin']}>
                <PortalPlaceholder
                  title="Blendinar Employee Agent Portal"
                  milestoneLabel="Task 14A — Queued"
                  description="Will show Cash Exposure Cap meter (50,000 / 250,000 DZD), pending passport checks (side-by-side Approve/Reject), fixed-preset cash top-ups, hand-in batch submission, and office refund payouts."
                />
              </ProtectedRoute>
            }
          />
          <Route
            path="/merchant"
            element={
              <ProtectedRoute allowedRoles={['merchant']}>
                <PortalPlaceholder
                  title="Blendinar Merchant Portal"
                  milestoneLabel="Task 14B — Queued"
                  description="Will show store verification & monthly B2B subscription status, API key management, payable balance, sales/2% fee history, daily CCP payout history, and a built-in Test Checkout Session generator."
                />
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <PortalPlaceholder
                  title="Blendinar Administrator Dashboard"
                  milestoneLabel="Task 14C — Queued"
                  description="Will show live Two-Part Financial Conservation, risk queue, Option B hand-in & shortage reconciliation, offices/agents/petty float, merchant verification/subscriptions, daily CCP payouts, refunds, users & suspensions, platform config, and append-only ledger search."
                />
              </ProtectedRoute>
            }
          />
          <Route path="*" element={<RootRedirect />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}
