import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useLanguage } from '../lib/i18n.tsx';

export type ThemeMode = 'dark' | 'light';

const THEME_STORAGE_KEY = 'roleta_theme_mode';

export function getInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'dark';
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Ignore storage errors
  }
  return 'dark';
}

export function applyThemeToDocument(theme: ThemeMode, animate = false) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (animate) {
    root.classList.add('theme-transition');
    window.setTimeout(() => root.classList.remove('theme-transition'), 320);
  }
  if (theme === 'dark') {
    root.classList.add('dark');
    root.style.colorScheme = 'dark';
  } else {
    root.classList.remove('dark');
    root.style.colorScheme = 'light';
  }
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage errors
  }
}

export function useThemeMode() {
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);

  useEffect(() => {
    applyThemeToDocument(theme, false);
  }, []);

  const toggleTheme = () => {
    setTheme((prev) => {
      const next: ThemeMode = prev === 'dark' ? 'light' : 'dark';
      applyThemeToDocument(next, true);
      return next;
    });
  };

  return { theme, toggleTheme };
}

interface ThemeToggleProps {
  theme: ThemeMode;
  onToggle: () => void;
  compact?: boolean;
  className?: string;
}

/**
 * Entertaining animated Sun/Moon theme toggle with twinkling stars in dark mode
 * and radiating rotating rays in light mode.
 */
export function ThemeToggle({ theme, onToggle, compact = false, className = '' }: ThemeToggleProps) {
  const { t } = useLanguage();
  const isDark = theme === 'dark';
  const reduceMotion = useReducedMotion();

  return (
    <motion.button
      type="button"
      onClick={onToggle}
      aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
      aria-pressed={isDark}
      title={isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
      data-testid="theme-toggle-btn"
      whileHover={reduceMotion ? undefined : { y: -1 }}
      whileTap={reduceMotion ? undefined : { scale: 0.96 }}
      transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
      className={`group relative inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-all duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 ${
        isDark
          ? 'bg-slate-800/90 border-slate-700 text-amber-200 hover:bg-slate-800 hover:border-amber-400/50 shadow-[0_0_16px_rgba(251,191,36,0.08)]'
          : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50 hover:border-amber-400/70 shadow-xs'
      } ${className}`}
    >
      <span className="relative w-5 h-5 flex items-center justify-center overflow-visible">
        <AnimatePresence mode="wait" initial={false}>
        {isDark ? (
          <motion.span
            key="moon"
            initial={reduceMotion ? false : { opacity: 0, rotate: -18, scale: 0.82 }}
            animate={{ opacity: 1, rotate: 0, scale: 1 }}
            exit={reduceMotion ? undefined : { opacity: 0, rotate: 18, scale: 0.82 }}
            transition={{ duration: 0.18 }}
            className="absolute inset-0 flex items-center justify-center"
          >
          {/* Animated Crescent Moon + Twinkling Stars */}
          <svg
            viewBox="0 0 24 24"
            className="w-5 h-5 rs-moon-icon transition-transform duration-300 group-hover:-rotate-12 group-hover:scale-110"
            aria-hidden="true"
          >
            <path
              d="M20.2 14.4A8.2 8.2 0 0 1 9.6 3.8a8.4 8.4 0 1 0 10.6 10.6Z"
              fill="#FBBF24"
              stroke="#FEF3C7"
              strokeWidth="1.2"
              strokeLinejoin="round"
            />
            <path
              d="M17.5 3.5l.6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6.6-1.4Z"
              fill="#5EEAD4"
              className="rs-star-twinkle"
            />
            <circle cx="20.5" cy="9.2" r="1" fill="#FDE68A" className="rs-star-twinkle-delayed" />
            <circle cx="14" cy="7" r="0.7" fill="#FEF08A" className="rs-star-twinkle" />
          </svg>
          </motion.span>
        ) : (
          <motion.span
            key="sun"
            initial={reduceMotion ? false : { opacity: 0, rotate: 18, scale: 0.82 }}
            animate={{ opacity: 1, rotate: 0, scale: 1 }}
            exit={reduceMotion ? undefined : { opacity: 0, rotate: -18, scale: 0.82 }}
            transition={{ duration: 0.18 }}
            className="absolute inset-0 flex items-center justify-center"
          >
          {/* Animated Golden Sun with Rotating Rays */}
          <svg
            viewBox="0 0 24 24"
            className="w-5 h-5 rs-sun-icon transition-transform duration-500 group-hover:rotate-45 group-hover:scale-110"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="4.5" fill="#F59E0B" stroke="#D97706" strokeWidth="1.2" />
            <g stroke="#F59E0B" strokeWidth="2" strokeLinecap="round" className="rs-sun-rays">
              <line x1="12" y1="2.2" x2="12" y2="4.6" />
              <line x1="12" y1="19.4" x2="12" y2="21.8" />
              <line x1="2.2" y1="12" x2="4.6" y2="12" />
              <line x1="19.4" y1="12" x2="21.8" y2="12" />
              <line x1="5.1" y1="5.1" x2="6.8" y2="6.8" />
              <line x1="17.2" y1="17.2" x2="18.9" y2="18.9" />
              <line x1="18.9" y1="5.1" x2="17.2" y2="6.8" />
              <line x1="6.8" y1="17.2" x2="5.1" y2="18.9" />
            </g>
          </svg>
          </motion.span>
        )}
        </AnimatePresence>
      </span>
      {!compact && (
        <span className="hidden lg:inline whitespace-nowrap">
          {isDark ? t('common.dark') : t('common.light')}
        </span>
      )}
    </motion.button>
  );
}
