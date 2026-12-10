import React from 'react';
import { Globe } from 'lucide-react';
import { useLanguage } from '../lib/i18n.tsx';
import { LANGUAGE_OPTIONS, type AppLanguage } from '../shared/translations.ts';

interface LanguageSwitcherProps {
  compact?: boolean;
  darkSurface?: boolean;
  className?: string;
}

export function LanguageSwitcher({
  compact = false,
  darkSurface = false,
  className = '',
}: LanguageSwitcherProps) {
  const { language, setLanguage, t } = useLanguage();

  return (
    <label
      className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-xs font-medium transition-colors cursor-pointer focus-within:ring-2 focus-within:ring-teal-500 ${
        darkSurface
          ? 'bg-slate-800 border-slate-700 text-slate-100 hover:border-slate-500'
          : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50 shadow-xs'
      } ${className}`}
    >
      <Globe className="w-3.5 h-3.5 text-teal-600 shrink-0" aria-hidden="true" />
      <span className="sr-only">{t('common.language')}</span>
      <select
        aria-label={t('common.language')}
        data-testid="language-switcher"
        value={language}
        onChange={(e) => setLanguage(e.target.value as AppLanguage)}
        className={`bg-transparent text-xs font-medium focus:outline-none cursor-pointer pr-0.5 ${
          darkSurface ? 'text-slate-100' : 'text-slate-700'
        }`}
      >
        {LANGUAGE_OPTIONS.map((opt) => (
          <option
            key={opt.code}
            value={opt.code}
            className="bg-white text-slate-900"
          >
            {compact ? opt.shortLabel : opt.label}
          </option>
        ))}
      </select>
    </label>
  );
}
