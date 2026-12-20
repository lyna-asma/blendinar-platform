import React from 'react';
import { Clock } from 'lucide-react';
import Layout from '../components/Layout.jsx';

export default function PortalPlaceholder({ title, milestoneLabel, description, detail = null }) {
  return (
    <Layout>
      <div className="mx-auto max-w-2xl py-10">
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-200 bg-sky-50 px-3 py-1 text-xs font-semibold text-sky-900">
            <Clock className="h-3.5 w-3.5" aria-hidden="true" />
            {milestoneLabel}
          </span>
          <h1 className="mt-4 text-2xl font-bold tracking-tight text-slate-900">{title}</h1>
          <p className="mt-2 text-sm text-slate-600 leading-relaxed">{description}</p>
          {detail && (
            <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 font-mono text-xs text-slate-700">
              {detail}
            </div>
          )}
          <p className="mt-5 text-xs text-slate-500">
            All backend APIs for this area are already implemented and tested. This UI screen is
            queued right after the Task 13A review stop point.
          </p>
        </div>
      </div>
    </Layout>
  );
}
