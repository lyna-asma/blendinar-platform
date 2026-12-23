import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Banknote,
  Building2,
  CheckCircle2,
  ClipboardCheck,
  RefreshCw,
  Settings,
  ShieldCheck,
  Store,
  Users,
} from 'lucide-react';
import Layout, { ApiHealthBadge } from '../components/Layout.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useLanguage } from '../context/LanguageContext.jsx';
import { apiFetch } from '../lib/api.js';
import OverviewTab from './admin/OverviewTab.jsx';
import HandInsTab from './admin/HandInsTab.jsx';
import AgentsOfficesTab from './admin/AgentsOfficesTab.jsx';
import MerchantsTab from './admin/MerchantsTab.jsx';
import PayoutsRefundsTab from './admin/PayoutsRefundsTab.jsx';
import UsersKycTab from './admin/UsersKycTab.jsx';
import ConfigLedgerTab from './admin/ConfigLedgerTab.jsx';

const TABS = [
  { id: 'overview', labelKey: 'admin.tab.overview', Icon: ShieldCheck },
  { id: 'handins', labelKey: 'admin.tab.handins', Icon: ClipboardCheck },
  { id: 'offices', labelKey: 'admin.tab.offices', Icon: Building2 },
  { id: 'merchants', labelKey: 'admin.tab.merchants', Icon: Store },
  { id: 'payouts', labelKey: 'admin.tab.payouts', Icon: Banknote },
  { id: 'users', labelKey: 'admin.tab.users', Icon: Users },
  { id: 'config', labelKey: 'admin.tab.config', Icon: Settings },
];

export default function AdminDashboard() {
  const { token, logout } = useAuth();
  const { t } = useLanguage();
  const [activeTab, setActiveTab] = useState('overview');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [message, setMessage] = useState(null);

  const [conservation, setConservation] = useState(null);
  const [riskQueue, setRiskQueue] = useState(null);
  const [riskFlags, setRiskFlags] = useState([]);
  const [handIns, setHandIns] = useState([]);
  const [shortageAudits, setShortageAudits] = useState([]);
  const [offices, setOffices] = useState([]);
  const [agents, setAgents] = useState([]);
  const [merchants, setMerchants] = useState([]);
  const [batches, setBatches] = useState([]);
  const [refunds, setRefunds] = useState([]);
  const [users, setUsers] = useState([]);
  const [kycReviews, setKycReviews] = useState([]);
  const [config, setConfig] = useState(null);
  const [configAudits, setConfigAudits] = useState([]);

  const loadData = useCallback(
    async ({ silent = false } = {}) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const [
          consRes,
          queueRes,
          flagsRes,
          hiRes,
          saRes,
          offRes,
          agRes,
          merchRes,
          batchRes,
          refRes,
          userRes,
          kycRes,
          cfgRes,
          cfgAudRes,
        ] = await Promise.all([
          apiFetch('/api/admin/conservation', { token }),
          apiFetch('/api/admin/risk-queue', { token }),
          apiFetch('/api/admin/risk-flags', { token }),
          apiFetch('/api/admin/hand-ins', { token }),
          apiFetch('/api/admin/shortage-audits', { token }),
          apiFetch('/api/admin/offices', { token }),
          apiFetch('/api/admin/agents', { token }),
          apiFetch('/api/admin/merchants', { token }),
          apiFetch('/api/admin/payout-batches', { token }),
          apiFetch('/api/admin/refunds', { token }),
          apiFetch('/api/admin/users', { token }),
          apiFetch('/api/admin/kyc/reviews?status=all', { token }),
          apiFetch('/api/admin/config/limits', { token }),
          apiFetch('/api/admin/config/audits', { token }),
        ]);

        setConservation(consRes);
        setRiskQueue(queueRes);
        setRiskFlags(flagsRes?.riskFlags || []);
        setHandIns(hiRes?.handIns || []);
        setShortageAudits(saRes?.audits || saRes?.shortageAudits || []);
        setOffices(offRes?.offices || []);
        setAgents(agRes?.agents || []);
        setMerchants(merchRes?.merchants || []);
        setBatches(batchRes?.batches || []);
        setRefunds(refRes?.refunds || []);
        setUsers(userRes?.users || []);
        setKycReviews(kycRes?.reviews || []);
        setConfig(cfgRes?.config || null);
        setConfigAudits(cfgAudRes?.audits || []);
      } catch (err) {
        if (err.status === 401) {
          logout();
          return;
        }
        setError(err.message);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [token, logout]
  );

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleAcknowledgeFlag = async (flagId) => {
    setError(null);
    try {
      await apiFetch(`/api/admin/risk-flags/${flagId}/acknowledge`, {
        method: 'POST',
        token,
        body: {},
      });
      setMessage(`Risk flag #${flagId} acknowledged.`);
      await loadData({ silent: true });
    } catch (err) {
      setError(err.message);
    }
  };

  const counts = riskQueue?.counts || {};
  const badgeForTab = (id) => {
    if (id === 'handins') return (counts.pendingCashHandIns ?? 0) + (counts.shortageHoldBatches ?? 0);
    if (id === 'merchants') return (counts.unverifiedMerchants ?? 0) + (counts.pastDueSubscriptions ?? 0);
    if (id === 'payouts') return (counts.preparedOrDelayedPayouts ?? 0) + (counts.scheduledNextDayRefunds ?? 0);
    if (id === 'users') return counts.pendingKycAdminReviews ?? 0;
    if (id === 'overview') return counts.unacknowledgedRiskFlags ?? 0;
    return 0;
  };

  const rightSlot = (
    <button
      type="button"
      onClick={() => loadData({ silent: true })}
      disabled={refreshing}
      title="Refresh conservation audit, queues, hand-ins, payouts, refunds, users, and config"
      aria-label="Refresh admin dashboard"
      className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 text-sm font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-60"
    >
      <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
      <span className="hidden sm:inline">
        {refreshing ? t('common.refreshing') : t('common.refresh')}
      </span>
    </button>
  );

  return (
    <Layout rightSlot={rightSlot}>
      <div className="space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">{t('admin.title')}</h1>
            <p className="text-sm text-slate-600">{t('admin.subtitle')}</p>
          </div>
          <ApiHealthBadge />
        </div>

        {error && (
          <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}
        {message && (
          <div role="status" className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{message}</span>
          </div>
        )}

        <nav aria-label="Admin dashboard sections" className="flex gap-1.5 overflow-x-auto border-b border-slate-200 pb-2">
          {TABS.map(({ id, labelKey, Icon }) => {
            const active = activeTab === id;
            const count = badgeForTab(id);
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-emerald-600 ${
                  active ? 'bg-emerald-600 text-white shadow-xs' : 'text-slate-700 hover:bg-slate-200/70'
                }`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                <span>{t(labelKey)}</span>
                {count > 0 && (
                  <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${active ? 'bg-white/25 text-white' : 'bg-amber-200 text-amber-950'}`}>
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {loading ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
            Loading Administrator Dashboard...
          </div>
        ) : activeTab === 'overview' ? (
          <OverviewTab
            conservation={conservation}
            riskQueue={riskQueue}
            riskFlags={riskFlags}
            onAcknowledgeFlag={handleAcknowledgeFlag}
            onJumpTab={setActiveTab}
          />
        ) : activeTab === 'handins' ? (
          <HandInsTab
            token={token}
            handIns={handIns}
            shortageAudits={shortageAudits}
            onRefresh={() => loadData({ silent: true })}
            onMessage={setMessage}
            onError={setError}
          />
        ) : activeTab === 'offices' ? (
          <AgentsOfficesTab
            token={token}
            offices={offices}
            agents={agents}
            onRefresh={() => loadData({ silent: true })}
            onMessage={setMessage}
            onError={setError}
          />
        ) : activeTab === 'merchants' ? (
          <MerchantsTab
            token={token}
            merchants={merchants}
            onRefresh={() => loadData({ silent: true })}
            onMessage={setMessage}
            onError={setError}
          />
        ) : activeTab === 'payouts' ? (
          <PayoutsRefundsTab
            token={token}
            batches={batches}
            refunds={refunds}
            onRefresh={() => loadData({ silent: true })}
            onMessage={setMessage}
            onError={setError}
          />
        ) : activeTab === 'users' ? (
          <UsersKycTab
            token={token}
            users={users}
            kycReviews={kycReviews}
            onRefresh={() => loadData({ silent: true })}
            onMessage={setMessage}
            onError={setError}
          />
        ) : (
          <ConfigLedgerTab
            token={token}
            config={config}
            configAudits={configAudits}
            onRefresh={() => loadData({ silent: true })}
            onMessage={setMessage}
            onError={setError}
          />
        )}
      </div>
    </Layout>
  );
}
