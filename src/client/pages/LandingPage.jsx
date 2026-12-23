import React from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Banknote,
  Building2,
  CheckCircle2,
  Lock,
  ShieldCheck,
  Store,
  UserCheck,
  Wallet,
} from 'lucide-react';
import Layout from '../components/Layout.jsx';
import { useLanguage } from '../context/LanguageContext.jsx';

export default function LandingPage() {
  const { t } = useLanguage();

  const steps = [
    {
      num: '01',
      Icon: Banknote,
      title: t('land.step1Title'),
      desc: t('land.step1Desc'),
    },
    {
      num: '02',
      Icon: ShieldCheck,
      title: t('land.step2Title'),
      desc: t('land.step2Desc'),
    },
    {
      num: '03',
      Icon: Wallet,
      title: t('land.step3Title'),
      desc: t('land.step3Desc'),
    },
  ];

  const roles = [
    {
      Icon: Wallet,
      title: t('land.roleCustTitle'),
      desc: t('land.roleCustDesc'),
      accent: 'bg-emerald-50 text-emerald-700',
    },
    {
      Icon: UserCheck,
      title: t('land.roleAgentTitle'),
      desc: t('land.roleAgentDesc'),
      accent: 'bg-sky-50 text-sky-700',
    },
    {
      Icon: Store,
      title: t('land.roleMerchTitle'),
      desc: t('land.roleMerchDesc'),
      accent: 'bg-indigo-50 text-indigo-700',
    },
    {
      Icon: Building2,
      title: t('land.roleAdminTitle'),
      desc: t('land.roleAdminDesc'),
      accent: 'bg-amber-50 text-amber-800',
    },
  ];

  const trustItems = [
    t('land.trust1'),
    t('land.trust2'),
    t('land.trust3'),
    t('land.trust4'),
  ];

  return (
    <Layout>
      <div className="space-y-14 py-6 sm:py-10">
        {/* Hero */}
        <section className="mx-auto max-w-3xl text-center">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3.5 py-1 text-xs font-semibold text-emerald-800">
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            {t('land.eyebrow')}
          </span>
          <h1 className="mt-5 text-3xl font-bold tracking-tight text-slate-900 sm:text-5xl sm:leading-tight">
            {t('land.heroTitle')}
          </h1>
          <p className="mx-auto mt-4 max-w-2xl text-base leading-relaxed text-slate-600 sm:text-lg">
            {t('land.heroSubtitle')}
          </p>

          <div className="mt-7 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <Link
              to="/register"
              className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-6 py-3 text-sm font-semibold text-white shadow-xs hover:bg-emerald-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 sm:w-auto"
            >
              {t('land.ctaPrimary')}
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
            <Link
              to="/login"
              className="inline-flex min-h-12 w-full items-center justify-center rounded-xl border border-slate-300 bg-white px-6 py-3 text-sm font-semibold text-slate-800 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 sm:w-auto"
            >
              {t('nav.signIn')}
            </Link>
          </div>
          <p className="mt-4 text-xs text-slate-500">{t('land.heroFootnote')}</p>
        </section>

        {/* How It Works */}
        <section aria-labelledby="how-it-works-heading" className="space-y-6">
          <div className="text-center">
            <h2 id="how-it-works-heading" className="text-2xl font-bold tracking-tight text-slate-900">
              {t('land.howTitle')}
            </h2>
            <p className="mt-1.5 text-sm text-slate-600">{t('land.howSubtitle')}</p>
          </div>
          <div className="grid gap-5 md:grid-cols-3">
            {steps.map(({ num, Icon, title, desc }) => (
              <article
                key={num}
                className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs"
              >
                <div className="flex items-center justify-between">
                  <span className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
                    <Icon className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <span className="font-mono text-xs font-bold text-slate-400">{num}</span>
                </div>
                <h3 className="mt-4 text-base font-bold text-slate-900">{title}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-slate-600">{desc}</p>
              </article>
            ))}
          </div>
        </section>

        {/* 4 Connected Portals */}
        <section aria-labelledby="portals-heading" className="space-y-6">
          <div className="text-center">
            <h2 id="portals-heading" className="text-2xl font-bold tracking-tight text-slate-900">
              {t('land.rolesTitle')}
            </h2>
            <p className="mt-1.5 text-sm text-slate-600">{t('land.rolesSubtitle')}</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {roles.map(({ Icon, title, desc, accent }) => (
              <article
                key={title}
                className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
              >
                <span className={`inline-flex h-10 w-10 items-center justify-center rounded-xl ${accent}`}>
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </span>
                <h3 className="mt-3 text-sm font-bold text-slate-900">{title}</h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">{desc}</p>
              </article>
            ))}
          </div>
        </section>

        {/* Built For Trust */}
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
          <div className="flex flex-col gap-6 md:flex-row md:items-center md:justify-between">
            <div className="max-w-lg">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-emerald-700">
                <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                {t('land.trustEyebrow')}
              </span>
              <h2 className="mt-2 text-2xl font-bold tracking-tight text-slate-900">
                {t('land.trustTitle')}
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">
                {t('land.trustSubtitle')}
              </p>
            </div>
            <ul className="grid gap-2.5 sm:grid-cols-2 md:max-w-md">
              {trustItems.map((item) => (
                <li
                  key={item}
                  className="flex items-start gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs font-medium text-slate-800"
                >
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </div>
    </Layout>
  );
}
