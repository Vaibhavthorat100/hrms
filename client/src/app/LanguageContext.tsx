import React, { createContext, useContext, useEffect, useState } from 'react';
import { translations } from '@/lib/i18n/translations';

type TranslationDictionary = Record<string, string>;
const translationMap = translations as Record<string, TranslationDictionary>;

interface LanguageContextValue {
  locale: string;
  changeLanguage: (newLocale: string) => void;
  t: (key: string) => string;
}

const LanguageContext = createContext<LanguageContextValue | undefined>(undefined);

export const LanguageProvider = ({ children }: { children: React.ReactNode }) => {
  const [locale, setLocale] = useState<string>('en');

  // Load language preference from local storage on mount
  useEffect(() => {
    const savedLanguage = localStorage.getItem('appLanguage');
    if (savedLanguage && translationMap[savedLanguage]) {
      setLocale(savedLanguage);
    }
  }, []);

  const changeLanguage = (newLocale: string) => {
    if (translationMap[newLocale]) {
      setLocale(newLocale);
      localStorage.setItem('appLanguage', newLocale);
    }
  };

  const t = (key: string): string => {
    return translationMap[locale]?.[key] || key;
  };

  return (
    <LanguageContext.Provider value={{ locale, changeLanguage, t }}>
      {children}
    </LanguageContext.Provider>
  );
};

export const useLanguage = (): LanguageContextValue => {
  const context = useContext(LanguageContext);
  if (!context) {
    throw new Error('useLanguage must be used within a LanguageProvider');
  }
  return context;
};
