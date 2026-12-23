import React, { useState } from 'react';
import Modal from '../../components/Modal.jsx';
import StatusBadge from '../../components/StatusBadge.jsx';
import { apiFetch } from '../../lib/api.js';
import { formatDzd } from '../../lib/format.js';

export default function AgentsOfficesTab({ token, offices, agents, onRefresh, onMessage, onError }) {
  const [submitting, setSubmitting] = useState(false);

  // Create Office
  const [officeForm, setOfficeForm] = useState({
    name: '',
    address: '',
    city: '',
    openingHours: '09:00-17:00',
    contactInfo: '',
    cashExposureLimitDinars: '250000',
  });

  // Create Agent
  const [agentForm, setAgentForm] = useState({
    name: '',
    email: '',
    password: '',
    agentType: 'fixed_office',
    officeId: '',
    verificationCode: '',
    areaOrAddress: '',
    openingHours: '09:00-17:00',
    contactInfo: '',
  });

  // Fund Petty Refund Float
  const [floatTarget, setFloatTarget] = useState(null);
  const [floatAmount, setFloatAmount] = useState('50000');
  const [floatNotes, setFloatNotes] = useState('');

  const handleCreateOffice = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    onError(null);
    try {
      await apiFetch('/api/admin/offices', {
        method: 'POST',
        token,
        body: {
          ...officeForm,
          cashExposureLimitDinars: Number(officeForm.cashExposureLimitDinars),
        },
      });
      setOfficeForm({
        name: '',
        address: '',
        city: '',
        openingHours: '09:00-17:00',
        contactInfo: '',
        cashExposureLimitDinars: '250000',
      });
      onMessage('Fixed-Location Office created.');
      await onRefresh();
    } catch (err) {
      onError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleOffice = async (office) => {
    onError(null);
    try {
      await apiFetch(`/api/admin/offices/${office.id}`, {
        method: 'PATCH',
        token,
        body: { active: !office.active },
      });
      onMessage(`Office "${office.name}" marked ${office.active ? 'inactive' : 'active'}.`);
      await onRefresh();
    } catch (err) {
      onError(err.message);
    }
  };

  const handleFundFloat = async (e) => {
    e.preventDefault();
    if (!floatTarget) return;
    setSubmitting(true);
    onError(null);
    try {
      await apiFetch(`/api/admin/offices/${floatTarget.id}/refund-float`, {
        method: 'POST',
        token,
        body: {
          amountDinars: Number(floatAmount),
          notes: floatNotes.trim() || undefined,
        },
      });
      setFloatTarget(null);
      onMessage(`Added ${formatDzd(floatAmount)} petty-cash refund float to ${floatTarget.name}.`);
      await onRefresh();
    } catch (err) {
      onError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateAgent = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    onError(null);
    try {
      const body = {
        name: agentForm.name.trim(),
        email: agentForm.email.trim(),
        password: agentForm.password,
        agentType: agentForm.agentType,
        verificationCode: agentForm.verificationCode.trim().toUpperCase(),
        openingHours: agentForm.openingHours.trim() || undefined,
        contactInfo: agentForm.contactInfo.trim() || undefined,
      };
      if (agentForm.agentType === 'fixed_office') {
        body.officeId = Number(agentForm.officeId || offices[0]?.id);
      } else {
        body.areaOrAddress = agentForm.areaOrAddress.trim();
      }
      await apiFetch('/api/admin/agents', { method: 'POST', token, body });
      setAgentForm({
        name: '',
        email: '',
        password: '',
        agentType: 'fixed_office',
        officeId: '',
        verificationCode: '',
        areaOrAddress: '',
        openingHours: '09:00-17:00',
        contactInfo: '',
      });
      onMessage('Employee Agent account created.');
      await onRefresh();
    } catch (err) {
      onError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleAgent = async (ag) => {
    onError(null);
    try {
      await apiFetch(`/api/admin/agents/${ag.id}`, {
        method: 'PATCH',
        token,
        body: { active: !ag.active },
      });
      onMessage(`Agent ${ag.verificationCode} marked ${ag.active ? 'inactive' : 'active'}.`);
      await onRefresh();
    } catch (err) {
      onError(err.message);
    }
  };

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs space-y-5">
        <h2 className="text-lg font-bold text-slate-900">Fixed-Location Offices &amp; Refund Petty Float (O-09)</h2>

        <form onSubmit={handleCreateOffice} className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:grid-cols-3">
          <input required placeholder="Office name" value={officeForm.name} onChange={(e) => setOfficeForm({ ...officeForm, name: e.target.value })} className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm" />
          <input required placeholder="Address" value={officeForm.address} onChange={(e) => setOfficeForm({ ...officeForm, address: e.target.value })} className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm" />
          <input placeholder="City" value={officeForm.city} onChange={(e) => setOfficeForm({ ...officeForm, city: e.target.value })} className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm" />
          <input required placeholder="Opening hours" value={officeForm.openingHours} onChange={(e) => setOfficeForm({ ...officeForm, openingHours: e.target.value })} className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm" />
          <input required placeholder="Contact info" value={officeForm.contactInfo} onChange={(e) => setOfficeForm({ ...officeForm, contactInfo: e.target.value })} className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm" />
          <button type="submit" disabled={submitting} className="min-h-10 rounded-lg bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-700">
            Create Office
          </button>
        </form>

        <div className="overflow-x-auto">
          <table className="w-full text-start text-sm">
            <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
              <tr>
                <th className="py-2 pe-4 text-start">Office</th>
                <th className="py-2 pe-4 text-start">Exposure Cap</th>
                <th className="py-2 pe-4 text-start">Refund Petty Float</th>
                <th className="py-2 pe-4 text-start">Status</th>
                <th className="py-2 text-end">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {offices.map((o) => (
                <tr key={o.id}>
                  <td className="py-3 pe-4">
                    <p className="font-semibold text-slate-900">{o.name}</p>
                    <p className="text-xs text-slate-500">{o.address}</p>
                  </td>
                  <td className="py-3 pe-4 text-xs font-semibold">{formatDzd(o.cashExposureLimitDinars)}</td>
                  <td className="py-3 pe-4 text-xs font-bold text-indigo-800">{formatDzd(o.refundPettyFloatDinars)}</td>
                  <td className="py-3 pe-4">
                    <StatusBadge status={o.active ? 'active' : 'cancelled'} labelOverride={o.active ? 'Active' : 'Inactive'} />
                  </td>
                  <td className="py-3 text-end whitespace-nowrap space-x-2">
                    <button
                      type="button"
                      onClick={() => {
                        setFloatTarget(o);
                        setFloatAmount('50000');
                        setFloatNotes('');
                      }}
                      className="min-h-8 rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-semibold text-white"
                    >
                      Fund Float
                    </button>
                    <button
                      type="button"
                      onClick={() => handleToggleOffice(o)}
                      className="min-h-8 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-semibold"
                    >
                      {o.active ? 'Deactivate' : 'Activate'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs space-y-5">
        <h2 className="text-lg font-bold text-slate-900">Employee Agents (O-04)</h2>
        <form onSubmit={handleCreateAgent} className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:grid-cols-3">
          <input required placeholder="Full name" value={agentForm.name} onChange={(e) => setAgentForm({ ...agentForm, name: e.target.value })} className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm" />
          <input required type="email" placeholder="Email" value={agentForm.email} onChange={(e) => setAgentForm({ ...agentForm, email: e.target.value })} className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm" />
          <input required type="password" minLength={6} placeholder="Password (min 6)" value={agentForm.password} onChange={(e) => setAgentForm({ ...agentForm, password: e.target.value })} className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm" />
          <input required placeholder="Code (e.g. AG-014)" value={agentForm.verificationCode} onChange={(e) => setAgentForm({ ...agentForm, verificationCode: e.target.value })} className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 font-mono text-sm" />
          <select value={agentForm.agentType} onChange={(e) => setAgentForm({ ...agentForm, agentType: e.target.value })} className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm">
            <option value="fixed_office">Fixed Office (250k cap)</option>
            <option value="individual">Individual (50k cap)</option>
          </select>
          {agentForm.agentType === 'fixed_office' ? (
            <select value={agentForm.officeId} onChange={(e) => setAgentForm({ ...agentForm, officeId: e.target.value })} className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm">
              {offices.map((o) => (
                <option key={o.id} value={o.id}>{o.name}</option>
              ))}
            </select>
          ) : (
            <input required placeholder="Area / address" value={agentForm.areaOrAddress} onChange={(e) => setAgentForm({ ...agentForm, areaOrAddress: e.target.value })} className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm" />
          )}
          <input placeholder="Contact info" value={agentForm.contactInfo} onChange={(e) => setAgentForm({ ...agentForm, contactInfo: e.target.value })} className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm" />
          <input placeholder="Hours" value={agentForm.openingHours} onChange={(e) => setAgentForm({ ...agentForm, openingHours: e.target.value })} className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm" />
          <button type="submit" disabled={submitting} className="min-h-10 rounded-lg bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-700">
            Create Employee Agent
          </button>
        </form>

        <div className="overflow-x-auto">
          <table className="w-full text-start text-sm">
            <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
              <tr>
                <th className="py-2 pe-4 text-start">Agent</th>
                <th className="py-2 pe-4 text-start">Code</th>
                <th className="py-2 pe-4 text-start">Type</th>
                <th className="py-2 pe-4 text-start">Exposure</th>
                <th className="py-2 pe-4 text-start">Status</th>
                <th className="py-2 text-end">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {agents.map((ag) => (
                <tr key={ag.id}>
                  <td className="py-3 pe-4">
                    <p className="font-semibold text-slate-900">{ag.name}</p>
                    <p className="text-xs text-slate-500">{ag.email}</p>
                  </td>
                  <td className="py-3 pe-4 font-mono text-xs font-bold">{ag.verificationCode}</td>
                  <td className="py-3 pe-4 text-xs">{ag.agentType}</td>
                  <td className="py-3 pe-4 text-xs">
                    {formatDzd(ag.currentExposureDinars)} / {formatDzd(ag.cashExposureLimitDinars)}
                  </td>
                  <td className="py-3 pe-4">
                    <StatusBadge status={ag.active ? 'active' : 'cancelled'} labelOverride={ag.active ? 'Active' : 'Inactive'} />
                  </td>
                  <td className="py-3 text-end">
                    <button
                      type="button"
                      onClick={() => handleToggleAgent(ag)}
                      className="min-h-8 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-semibold"
                    >
                      {ag.active ? 'Deactivate' : 'Activate'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <Modal open={Boolean(floatTarget)} title="Fund Office Refund Petty Float" onClose={() => !submitting && setFloatTarget(null)}>
        {floatTarget && (
          <form onSubmit={handleFundFloat} className="space-y-4 text-sm">
            <p className="text-xs text-slate-600">
              Adding petty-cash float to <strong>{floatTarget.name}</strong> (current:{' '}
              {formatDzd(floatTarget.refundPettyFloatDinars)}).
            </p>
            <input
              type="number"
              min={1}
              step={1}
              required
              value={floatAmount}
              onChange={(e) => setFloatAmount(e.target.value)}
              className="block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 text-sm"
            />
            <input
              value={floatNotes}
              onChange={(e) => setFloatNotes(e.target.value)}
              placeholder="Replenishment note..."
              className="block w-full min-h-11 rounded-xl border border-slate-300 px-3.5 text-sm"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setFloatTarget(null)} className="min-h-10 rounded-lg border border-slate-300 px-4 text-sm">
                Cancel
              </button>
              <button type="submit" disabled={submitting} className="min-h-10 rounded-lg bg-indigo-600 px-4 text-sm font-semibold text-white">
                {submitting ? 'Funding...' : 'Confirm Replenishment'}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
