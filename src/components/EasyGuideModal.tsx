import React, { useEffect, useState } from 'react';
import { ArrowRight, BookOpen, CheckCircle2, X } from 'lucide-react';
import {
  PLAYBOOK_TOPICS,
  SECTION_GUIDES,
  type FriendlyNavSection,
  type StaffRole,
} from '../shared/friendlyGuides.ts';
import { useLanguage } from '../lib/i18n.tsx';

interface EasyGuideModalProps {
  open: boolean;
  role: StaffRole;
  activeSection: FriendlyNavSection;
  activeSectionLabel: string;
  onClose: () => void;
  onNavigate: (section: FriendlyNavSection) => void;
}

const UI_COPY = {
  en: {
    heading: 'Easy Step-by-Step Guide',
    subheading: 'Simple instructions anyone can follow — no tech experience needed.',
    thisPageTab: 'This Page',
    thisPageHint: '3 quick steps for where you are right now',
    topicsLabel: 'Everyday Tasks',
    openPage: 'Go to this page',
    alreadyHere: 'You are on this page',
    tipLabel: 'Helpful note',
    done: 'Got it, close guide',
  },
  tl: {
    heading: 'Simpleng Gabay (Step-by-Step)',
    subheading: 'Madaling sundan na hakbang para sa lahat.',
    thisPageTab: 'Page na Ito',
    thisPageHint: '3 mabilis na hakbang para sa kinaroroonan mo ngayon',
    topicsLabel: 'Araw-araw na Gawain',
    openPage: 'Pumunta sa page na ito',
    alreadyHere: 'Nandito ka na ngayon',
    tipLabel: 'Paalala',
    done: 'Naintindihan ko, isara',
  },
  ceb: {
    heading: 'Sayon nga Giya (Step-by-Step)',
    subheading: 'Dali masabtan nga mga lakang para sa tanan.',
    thisPageTab: 'Kini nga Page',
    thisPageHint: '3 ka paspas nga lakang para sa imong giablihan karon',
    topicsLabel: 'Matag Adlaw nga Buhaton',
    openPage: 'Adto sa kini nga page',
    alreadyHere: 'Naa na ka dinhi karon',
    tipLabel: 'Pahibalo',
    done: 'Nasabtan nako, isira',
  },
} as const;

export function EasyGuideModal({
  open,
  role,
  activeSection,
  activeSectionLabel,
  onClose,
  onNavigate,
}: EasyGuideModalProps) {
  const { language } = useLanguage();
  const copy = UI_COPY[language];
  const visibleTopics = PLAYBOOK_TOPICS.filter((topic) => topic.roles.includes(role));
  const [selectedId, setSelectedId] = useState<string>('current-page');

  useEffect(() => {
    if (!open) return;
    setSelectedId('current-page');
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, activeSection, onClose]);

  if (!open) return null;

  const currentGuide = SECTION_GUIDES[activeSection][language];
  const selectedTopic = visibleTopics.find((t) => t.id === selectedId) ?? null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/45 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="easy-guide-title"
      onClick={onClose}
    >
      <div
        className="rs-premium-card rs-iphone-card w-full max-w-3xl max-h-[88vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2
              id="easy-guide-title"
              className="font-display text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2"
            >
              <BookOpen className="w-5 h-5 text-teal-600 shrink-0" />
              <span>{copy.heading}</span>
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-0.5">{copy.subheading}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close guide"
            className="p-2 rounded-[10px] text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors min-h-11 min-w-11 flex items-center justify-center cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto grid grid-cols-1 md:grid-cols-12">
          {/* Topic list */}
          <div className="md:col-span-5 border-b md:border-b-0 md:border-r border-slate-200 dark:border-slate-800 p-4 space-y-1.5 bg-slate-50/70 dark:bg-slate-950/40">
            <button
              type="button"
              onClick={() => setSelectedId('current-page')}
              className={`w-full text-left px-3.5 py-2.5 rounded-xl text-sm font-medium transition-colors cursor-pointer ${
                selectedId === 'current-page'
                  ? 'bg-teal-600 text-white'
                  : 'text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800'
              }`}
            >
              <div className="font-semibold">
                {copy.thisPageTab}: {activeSectionLabel}
              </div>
              <div
                className={`text-xs mt-0.5 ${
                  selectedId === 'current-page'
                    ? 'text-teal-100'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                {copy.thisPageHint}
              </div>
            </button>

            <div className="pt-3 pb-1 px-2 text-xs font-semibold text-slate-500 dark:text-slate-400">
              {copy.topicsLabel}
            </div>

            {visibleTopics.map((topic) => {
              const active = selectedId === topic.id;
              return (
                <button
                  key={topic.id}
                  type="button"
                  onClick={() => setSelectedId(topic.id)}
                  className={`w-full text-left px-3.5 py-2.5 rounded-xl text-sm transition-colors cursor-pointer ${
                    active
                      ? 'bg-teal-600 text-white font-semibold'
                      : 'text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 font-medium'
                  }`}
                >
                  <div>{topic.title[language]}</div>
                  <div
                    className={`text-xs mt-0.5 font-normal ${
                      active ? 'text-teal-100' : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {topic.subtitle[language]}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Step details */}
          <div className="md:col-span-7 p-6 space-y-5">
            {selectedId === 'current-page' || !selectedTopic ? (
              <>
                <div>
                  <h3 className="font-display text-xl font-bold text-slate-900 dark:text-white">
                    {activeSectionLabel}
                  </h3>
                  <p className="text-sm text-slate-600 dark:text-slate-300 mt-1 leading-relaxed">
                    {currentGuide.summary}
                  </p>
                </div>

                <ol className="space-y-3">
                  {currentGuide.steps.map((stepText, idx) => (
                    <li key={idx} className="flex items-start gap-3.5">
                      <span className="w-7 h-7 rounded-full bg-teal-600 text-white text-sm font-bold flex items-center justify-center shrink-0 tabular-nums mt-0.5">
                        {idx + 1}
                      </span>
                      <span className="text-sm sm:text-[15px] text-slate-800 dark:text-slate-100 leading-relaxed">
                        {stepText}
                      </span>
                    </li>
                  ))}
                </ol>
              </>
            ) : (
              <>
                <div>
                  <h3 className="font-display text-xl font-bold text-slate-900 dark:text-white">
                    {selectedTopic.title[language]}
                  </h3>
                  <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">
                    {selectedTopic.subtitle[language]}
                  </p>
                </div>

                <ol className="space-y-3.5">
                  {selectedTopic.steps[language].map((stepText, idx) => (
                    <li key={idx} className="flex items-start gap-3.5">
                      <span className="w-7 h-7 rounded-full bg-teal-600 text-white text-sm font-bold flex items-center justify-center shrink-0 tabular-nums mt-0.5">
                        {idx + 1}
                      </span>
                      <span className="text-sm sm:text-[15px] text-slate-800 dark:text-slate-100 leading-relaxed">
                        {stepText}
                      </span>
                    </li>
                  ))}
                </ol>

                <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-sm text-slate-700 dark:text-slate-200 leading-relaxed">
                  <span className="font-semibold text-slate-900 dark:text-white">
                    {copy.tipLabel}:{' '}
                  </span>
                  {selectedTopic.tip[language]}
                </div>

                <div className="pt-1">
                  {selectedTopic.targetSection === activeSection ? (
                    <div className="inline-flex items-center gap-2 text-sm font-medium text-emerald-700 dark:text-emerald-400">
                      <CheckCircle2 className="w-4 h-4" />
                      <span>{copy.alreadyHere}</span>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        onNavigate(selectedTopic.targetSection);
                        onClose();
                      }}
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-sm font-semibold transition-colors cursor-pointer"
                    >
                      <span>{copy.openPage}</span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end bg-slate-50/70 dark:bg-slate-950/40">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-sm font-semibold transition-colors cursor-pointer"
          >
            {copy.done}
          </button>
        </div>
      </div>
    </div>
  );
}
