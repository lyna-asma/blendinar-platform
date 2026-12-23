import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { translations } from '../lib/translations.js';

const LANG_KEY = 'blendinar_lang_v1';

function readInitialLang() {
  try {
    const saved = window.sessionStorage.getItem(LANG_KEY);
    if (saved === 'fr' || saved === 'en') return saved;
  } catch {
    // Ignore storage access errors
  }
  return 'en';
}

const LanguageContext = createContext(null);

export function LanguageProvider({ children }) {
  const [lang, setLangState] = useState(readInitialLang);

  useEffect(() => {
    try {
      document.documentElement.lang = lang;
    } catch {
      // Ignore outside browser DOM
    }
  }, [lang]);

  const setLang = useCallback((nextLang) => {
    const clean = nextLang === 'fr' ? 'fr' : 'en';
    setLangState(clean);
    try {
      window.sessionStorage.setItem(LANG_KEY, clean);
    } catch {
      // Ignore storage errors
    }
  }, []);

  const toggleLang = useCallback(() => {
    setLang(lang === 'en' ? 'fr' : 'en');
  }, [lang, setLang]);

  const t = useCallback(
    (key, fallback = null) => {
      const entry = translations[key];
      if (!entry) return fallback ?? key;
      return entry[lang] ?? entry.en ?? fallback ?? key;
    },
    [lang]
  );

  const value = useMemo(
    () => ({ lang, setLang, toggleLang, t }),
    [lang, setLang, toggleLang, t]
  );

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useLanguage() {
  const ctx = useContext(LanguageContext);
  if (!ctx) {
    throw new Error('useLanguage must be used inside LanguageProvider');
  }
  return ctx;
}
