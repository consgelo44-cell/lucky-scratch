import React, { useRef, useState } from 'react';
import {
  LayoutDashboard,
  Building2,
  Package,
  Wallet,
  Scale,
  Store,
  FileBarChart,
  LogOut,
  Menu,
  X,
  WifiOff,
  PauseCircle,
  Receipt,
  Settings,
  CalendarDays,
  Sparkles,
  BookOpen,
  ChevronDown,
  ChevronUp,
  Camera,
} from 'lucide-react';
import type { AuthUser, BranchRecord } from '../shared/types.ts';
import { ThemeToggle, type ThemeMode } from './ThemeToggle.tsx';
import { ChristmasToggle } from './ChristmasThemeOverlay.tsx';
import { InstallAppButton } from './InstallAppButton.tsx';
import { LanguageSwitcher } from './LanguageSwitcher.tsx';
import { EasyGuideModal } from './EasyGuideModal.tsx';
import { useLanguage } from '../lib/i18n.tsx';
import type { TranslationKey } from '../shared/translations.ts';
import { SECTION_GUIDES, partitionNavSections } from '../shared/friendlyGuides.ts';

export type NavSection =
  | 'overview'
  | 'branches'
  | 'inventory'
  | 'finance'
  | 'transactions'
  | 'legal'
  | 'cashier'
  | 'scratch'
  | 'calendar'
  | 'reports'
  | 'settings';

async function prepareProfilePicture(file: File): Promise<string> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    throw new Error('Choose a JPG, PNG, or WebP image.');
  }
  if (file.size > 5 * 1024 * 1024) {
    throw new Error('Image must be 5 MB or smaller.');
  }

  const bitmap = await createImageBitmap(file);
  const size = 320;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Unable to prepare this image.');

  const sourceSize = Math.min(bitmap.width, bitmap.height);
  const sx = (bitmap.width - sourceSize) / 2;
  const sy = (bitmap.height - sourceSize) / 2;
  context.drawImage(bitmap, sx, sy, sourceSize, sourceSize, 0, 0, size, size);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.82);
}

function getInitials(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  return parts.slice(0, 2).map((part) => part[0]?.toUpperCase()).join('') || 'RS';
}

interface AppShellProps {
  user: AuthUser;
  businessName: string;
  isDemoData: boolean;
  isOnline: boolean;
  emergencyPaused: boolean;
  emergencyPauseReason: string;
  activeSection: NavSection;
  onSelectSection: (section: NavSection) => void;
  branches: BranchRecord[];
  selectedBranchId: number | null;
  onSelectBranchId: (id: number | null) => void;
  unreadNotifications: number;
  theme: ThemeMode;
  onToggleTheme: () => void;
  christmasEnabled: boolean;
  onToggleChristmas: () => void;
  onLogout: () => void;
  onProfilePictureChange: (profilePictureUrl: string | null) => Promise<void>;
  children: React.ReactNode;
}

type NavGroupId = 'executive' | 'operations' | 'finance' | 'inventory' | 'admin';

interface NavGroupDef {
  id: NavGroupId;
  labelKey: TranslationKey;
}

const NAV_GROUPS: NavGroupDef[] = [
  { id: 'executive', labelKey: 'nav.group.executive' },
  { id: 'operations', labelKey: 'nav.group.operations' },
  { id: 'finance', labelKey: 'nav.group.finance' },
  { id: 'inventory', labelKey: 'nav.group.inventory' },
  { id: 'admin', labelKey: 'nav.group.admin' },
];

interface NavItem {
  id: NavSection;
  group: NavGroupId;
  labelKey: TranslationKey;
  icon: React.ComponentType<{ className?: string }>;
  roles: Array<'OWNER' | 'MANAGER' | 'CASHIER'>;
}

const NAV_ITEMS: NavItem[] = [
  { id: 'overview', group: 'executive', labelKey: 'nav.overview', icon: LayoutDashboard, roles: ['OWNER', 'MANAGER'] },
  { id: 'scratch', group: 'operations', labelKey: 'nav.scratch', icon: Sparkles, roles: ['OWNER', 'MANAGER', 'CASHIER'] },
  { id: 'cashier', group: 'operations', labelKey: 'nav.cashier', icon: Store, roles: ['OWNER', 'MANAGER', 'CASHIER'] },
  { id: 'branches', group: 'operations', labelKey: 'nav.branches', icon: Building2, roles: ['OWNER', 'MANAGER'] },
  { id: 'calendar', group: 'operations', labelKey: 'nav.calendar', icon: CalendarDays, roles: ['OWNER', 'MANAGER', 'CASHIER'] },
  { id: 'finance', group: 'finance', labelKey: 'nav.finance', icon: Wallet, roles: ['OWNER', 'MANAGER', 'CASHIER'] },
  { id: 'transactions', group: 'finance', labelKey: 'nav.transactions', icon: Receipt, roles: ['OWNER', 'MANAGER'] },
  { id: 'inventory', group: 'inventory', labelKey: 'nav.inventory', icon: Package, roles: ['OWNER', 'MANAGER'] },
  { id: 'legal', group: 'inventory', labelKey: 'nav.legal', icon: Scale, roles: ['OWNER', 'MANAGER'] },
  { id: 'reports', group: 'admin', labelKey: 'nav.reports', icon: FileBarChart, roles: ['OWNER', 'MANAGER'] },
  { id: 'settings', group: 'admin', labelKey: 'nav.settings', icon: Settings, roles: ['OWNER'] },
];

export function AppShell({
  user,
  businessName,
  isDemoData,
  isOnline,
  emergencyPaused,
  emergencyPauseReason,
  activeSection,
  onSelectSection,
  branches,
  selectedBranchId,
  onSelectBranchId,
  unreadNotifications,
  theme,
  onToggleTheme,
  christmasEnabled,
  onToggleChristmas,
  onLogout,
  onProfilePictureChange,
  children,
}: AppShellProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [profilePictureBusy, setProfilePictureBusy] = useState(false);
  const [profilePictureDraft, setProfilePictureDraft] = useState<string | null>(null);
  const [profilePictureError, setProfilePictureError] = useState<string | null>(null);
  const profilePictureInputRef = useRef<HTMLInputElement | null>(null);
  const [showAllNav, setShowAllNav] = useState<boolean>(() => {
    try {
      return localStorage.getItem('rs_show_all_nav') === '1';
    } catch {
      return false;
    }
  });
  const [showPageTip, setShowPageTip] = useState<boolean>(() => {
    try {
      return localStorage.getItem('rs_hide_page_tips') !== '1';
    } catch {
      return true;
    }
  });
  const { t, language } = useLanguage();

  function toggleAllNav() {
    setShowAllNav((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('rs_show_all_nav', next ? '1' : '0');
      } catch {
        // ignore storage restrictions
      }
      return next;
    });
  }

  function hidePageTip() {
    setShowPageTip(false);
    try {
      localStorage.setItem('rs_hide_page_tips', '1');
    } catch {
      // ignore storage restrictions
    }
  }

  async function saveProfilePicture() {
    if (!profilePictureDraft) return;
    setProfilePictureError(null);
    setProfilePictureBusy(true);
    try {
      await onProfilePictureChange(profilePictureDraft);
      setProfilePictureDraft(null);
    } catch (error) {
      setProfilePictureError(error instanceof Error ? error.message : 'Unable to save profile picture.');
    } finally {
      setProfilePictureBusy(false);
    }
  }

  async function handleProfilePicture(file: File | undefined) {
    if (!file) return;
    setProfilePictureError(null);
    setProfilePictureBusy(true);
    try {
      const prepared = await prepareProfilePicture(file);
      setProfilePictureDraft(prepared);
    } catch (error) {
      setProfilePictureError(error instanceof Error ? error.message : 'Unable to update profile picture.');
    } finally {
      setProfilePictureBusy(false);
      if (profilePictureInputRef.current) profilePictureInputRef.current.value = '';
    }
  }

  const visibleNav = NAV_ITEMS.filter((item) => item.roles.includes(user.role));
  const { primary: simpleNav, more: extraNav } = partitionNavSections(
    NAV_ITEMS,
    user.role,
    activeSection
  );
  const activeItem = visibleNav.find((i) => i.id === activeSection) ?? visibleNav[0];
  const activeGuide = SECTION_GUIDES[activeSection][language];
  const mobileQuickTabs = simpleNav.slice(0, 4);

  const guideBtnLabel =
    language === 'tl' ? 'Gabay' : language === 'ceb' ? 'Giya' : 'Guide';
  const seeStepsLabel =
    language === 'tl' ? 'Tingnan ang 1-2-3' : language === 'ceb' ? 'Tan-awa ang 1-2-3' : 'See 1-2-3 steps';
  const hideTipLabel =
    language === 'tl' ? 'Itago' : language === 'ceb' ? 'Tagoa' : 'Hide';
  const moreToolsLabel =
    language === 'tl'
      ? `Iba pang tools (${extraNav.length})`
      : language === 'ceb'
      ? `Ubang tools (${extraNav.length})`
      : `More tools (${extraNav.length})`;
  const lessToolsLabel =
    language === 'tl'
      ? 'Simpleng menu lang'
      : language === 'ceb'
      ? 'Sayon nga menu lang'
      : 'Simple menu';

  return (
    <div className="rs-iphone-canvas min-h-screen text-[#24262b] flex flex-col md:flex-row dark:bg-slate-950">
      <input
        ref={profilePictureInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={(event) => void handleProfilePicture(event.target.files?.[0])}
      />
      {/* Desktop Sidebar */}
      <aside className="hidden md:flex md:w-64 md:flex-col md:fixed md:inset-y-0 bg-[#13181F] text-slate-200 border-r border-[#2B3139] z-30">
        <div className="px-5 py-4 border-b border-[#2B3139] flex flex-col items-center text-center group">
          <button
            type="button"
            onClick={() => profilePictureInputRef.current?.click()}
            disabled={profilePictureBusy}
            className="relative mb-2.5 h-12 w-12 rounded-full transition-transform duration-180 hover:scale-[1.03] active:scale-95 disabled:opacity-60"
            aria-label="Change profile picture"
          >
            {profilePictureDraft || user.profilePictureUrl ? (
              <img
                src={profilePictureDraft || user.profilePictureUrl || ''}
                alt="Profile"
                className="h-full w-full rounded-full object-cover ring-2 ring-slate-700 shadow-[0_6px_18px_-12px_rgba(0,0,0,0.8)]"
              />
            ) : (
              <span className="flex h-full w-full items-center justify-center rounded-full bg-teal-700 text-sm font-bold text-white ring-2 ring-teal-600/50">
                {getInitials(user.fullName)}
              </span>
            )}
            <span className="absolute -bottom-0.5 -right-0.5 flex h-5 w-5 items-center justify-center rounded-full border-2 border-[#13181F] bg-slate-700 text-slate-200">
              <Camera className="h-3 w-3" />
            </span>
          </button>
          <div className="min-w-0 w-full">
            <div className="font-display text-[13px] lg:text-sm leading-tight font-bold text-white whitespace-nowrap">{businessName}</div>
            <div className="mt-0.5 text-xs text-slate-400 truncate">
              {user.role === 'OWNER'
                ? 'Super Admin'
                : user.role === 'MANAGER'
                ? 'Manager'
                : 'Cashier'}
            </div>
          </div>
          {profilePictureDraft && (
            <div className="mt-3 grid w-full grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => void saveProfilePicture()}
                disabled={profilePictureBusy}
                className="min-h-9 rounded-lg bg-teal-700 px-3 text-xs font-semibold text-white hover:bg-teal-600 disabled:opacity-60"
              >
                {profilePictureBusy ? 'Saving...' : 'Save photo'}
              </button>
              <button
                type="button"
                onClick={() => setProfilePictureDraft(null)}
                disabled={profilePictureBusy}
                className="min-h-9 rounded-lg border border-slate-700 px-3 text-xs font-semibold text-slate-300 hover:bg-slate-800 disabled:opacity-60"
              >
                Cancel
              </button>
            </div>
          )}
          {profilePictureError && (
            <p role="alert" className="mt-2 text-[11px] leading-snug text-rose-300">{profilePictureError}</p>
          )}
        </div>

        <nav aria-label="Main navigation" className="flex-1 px-3 py-4 space-y-4 overflow-y-auto">
          {showAllNav ? (
            NAV_GROUPS.map((group) => {
              const groupItems = visibleNav.filter((item) => item.group === group.id);
              if (groupItems.length === 0) return null;
              return (
                <div key={group.id} className="space-y-0.5">
                  <div className="px-3 pb-1 text-[11px] font-semibold text-slate-400">
                    {t(group.labelKey)}
                  </div>
                  {groupItems.map((item) => {
                    const Icon = item.icon;
                    const active = item.id === activeSection;
                    const showAlertCount = item.id === 'reports' && unreadNotifications > 0;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => onSelectSection(item.id)}
                        className={`group w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg text-sm font-medium transition-all duration-200 whitespace-nowrap shrink-0 cursor-pointer ${
                          active
                            ? 'bg-[#0F766E] text-white shadow-[0_4px_14px_-10px_rgba(15,118,110,0.55)]'
                            : 'text-slate-300 hover:bg-slate-800/70 hover:text-white hover:translate-x-0.5'
                        }`}
                      >
                        <span className="flex items-center gap-3 min-w-0">
                          <Icon
                            className={`w-4 h-4 shrink-0 transition-transform duration-300 ${
                              item.id === 'scratch'
                                ? 'group-hover:scale-110 text-amber-300'
                                : 'group-hover:scale-110'
                            }`}
                          />
                          <span className="truncate">{t(item.labelKey)}</span>
                        </span>
                        {showAlertCount && (
                          <span
                            className={`text-[10px] font-bold px-1.5 py-0.5 rounded tabular-nums shrink-0 ${
                              active
                                ? 'bg-white/20 text-white'
                                : 'bg-amber-500/20 text-amber-300'
                            }`}
                          >
                            {unreadNotifications > 99 ? '99+' : unreadNotifications}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              );
            })
          ) : (
            <div className="space-y-1">
              <div className="px-3 pb-1 text-[11px] font-semibold text-slate-400">
                {language === 'tl' ? 'Madalas Gamitin' : language === 'ceb' ? 'Kanunay Gamiton' : 'Everyday Menu'}
              </div>
              {simpleNav.map((item) => {
                const Icon = item.icon;
                const active = item.id === activeSection;
                const showAlertCount = item.id === 'reports' && unreadNotifications > 0;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onSelectSection(item.id)}
                    className={`group w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg text-sm font-medium transition-all duration-200 whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? 'bg-[#0F766E] text-white shadow-[0_4px_14px_-10px_rgba(15,118,110,0.55)]'
                        : 'text-slate-200 hover:bg-slate-800/70 hover:text-white hover:translate-x-0.5'
                    }`}
                  >
                    <span className="flex items-center gap-3 min-w-0">
                      <Icon
                        className={`w-4 h-4 shrink-0 transition-transform duration-300 ${
                          item.id === 'scratch'
                            ? 'group-hover:scale-110 text-amber-300'
                            : 'group-hover:scale-110'
                        }`}
                      />
                      <span className="truncate">{t(item.labelKey)}</span>
                    </span>
                    {showAlertCount && (
                      <span
                        className={`text-[10px] font-bold px-1.5 py-0.5 rounded tabular-nums shrink-0 ${
                          active
                            ? 'bg-white/20 text-white'
                            : 'bg-amber-500/20 text-amber-300'
                        }`}
                      >
                        {unreadNotifications > 99 ? '99+' : unreadNotifications}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {extraNav.length > 0 && (
            <div className="pt-2 border-t border-slate-800/80">
              <button
                type="button"
                onClick={toggleAllNav}
                aria-expanded={showAllNav}
                className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800/80 transition-colors cursor-pointer"
              >
                <span>{showAllNav ? lessToolsLabel : moreToolsLabel}</span>
                {showAllNav ? (
                  <ChevronUp className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                )}
              </button>
            </div>
          )}
        </nav>

        <div className="p-4 border-t border-slate-800 space-y-3">
          {isDemoData && (
            <div className="px-2.5 py-2 rounded-lg bg-amber-950/60 border border-amber-800/70 text-xs text-amber-200">
              Development Demo Data Active
            </div>
          )}
          <InstallAppButton />
          <button
            type="button"
            onClick={onLogout}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-slate-700 hover:bg-slate-800 text-xs font-medium text-slate-200 transition-colors min-h-[40px]"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>{t('common.signOut')}</span>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 md:pl-64 flex flex-col min-w-0 pb-16 md:pb-0">
        {/* Top Bar Contract: Breadcrumb/Title — Branch Scope — Primary Action */}
        <header className="sticky top-0 z-20 h-14 sm:h-[60px] px-3 sm:px-6 flex items-center justify-between gap-2 sm:gap-4 border-b border-[#E1E3E7] dark:border-[#2B3139] bg-[#FCFCFD]/94 dark:bg-[#13181F]/94 backdrop-blur-xl shadow-[0_1px_10px_rgba(28,28,30,0.018)] dark:shadow-[0_1px_12px_rgba(0,0,0,0.12)]">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <button
              type="button"
              aria-label="Open navigation menu"
              onClick={() => setMobileMenuOpen(true)}
              className="md:hidden p-2 -ml-1 rounded-lg text-slate-600 hover:bg-slate-100 min-h-[44px] min-w-[44px] flex items-center justify-center shrink-0"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-1.5 sm:gap-2 text-sm min-w-0">
              <span className="font-display font-semibold text-slate-900 truncate">
                {activeItem ? t(activeItem.labelKey) : ''}
              </span>
              {unreadNotifications > 0 && (
                <>
                  <span aria-hidden="true" className="hidden xl:inline text-slate-300">
                    ·
                  </span>
                  <span className="hidden xl:inline text-xs font-medium text-amber-700 whitespace-nowrap">
                    {unreadNotifications} {unreadNotifications === 1 ? t('nav.unreadAlert') : t('nav.unreadAlerts')}
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {branches.length > 0 && (
              <div className="flex items-center">
                <label htmlFor="branch-scope-select" className="sr-only">
                  Branch Scope
                </label>
                <select
                  id="branch-scope-select"
                  value={selectedBranchId ?? ''}
                  onChange={(e) =>
                    onSelectBranchId(e.target.value ? Number(e.target.value) : null)
                  }
                  className="rs-iphone-control text-xs sm:text-sm border rounded-[12px] px-2 sm:px-2.5 py-1.5 max-w-[110px] sm:max-w-[140px] lg:max-w-[180px] focus:outline-none focus:border-[#0A84FF]/70 focus:ring-2 focus:ring-[#0A84FF]/12"
                >
                  {(user.role === 'OWNER' || user.canViewConsolidated) && (
                    <option value="">{t('common.allBranches')}</option>
                  )}
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <button
              type="button"
              onClick={() => setGuideOpen(true)}
              aria-label="Open step-by-step guide"
              className="rs-iphone-control inline-flex items-center gap-1.5 px-2.5 py-1.5 border hover:bg-[#F6F7F8] dark:hover:bg-slate-800 text-[#34363b] dark:text-slate-200 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer min-h-10"
            >
              <BookOpen className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
              <span>{guideBtnLabel}</span>
            </button>

            <div className="hidden sm:flex items-center gap-1.5 sm:gap-2">
              <LanguageSwitcher darkSurface={theme === 'dark'} />
              <ChristmasToggle enabled={christmasEnabled} onToggle={onToggleChristmas} />
              <ThemeToggle theme={theme} onToggle={onToggleTheme} />
            </div>

            <button
              type="button"
              onClick={() => onSelectSection('scratch')}
              className="group hidden sm:inline-flex items-center gap-1.5 min-h-10 px-2.5 lg:px-3 py-1.5 rounded-[12px] bg-teal-700 hover:bg-teal-600 active:bg-teal-800 text-white text-xs font-semibold transition-all duration-180 whitespace-nowrap shrink-0 shadow-[0_6px_18px_-14px_rgba(13,148,136,0.72)] cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5 text-amber-200 transition-transform duration-300 group-hover:scale-110" />
              <span className="hidden lg:inline">{t('nav.launchWheel')}</span>
              <span className="lg:hidden">{t('nav.wheelShort')}</span>
            </button>
          </div>
        </header>

        {/* System-Wide Connectivity / Emergency Pause Notices */}
        {!isOnline && (
          <div
            role="status"
            className="bg-red-700/90 text-white px-4 py-2.5 text-xs sm:text-sm flex items-center justify-center gap-2 border-b border-red-800/50"
          >
            <WifiOff className="w-4 h-4 shrink-0" />
            <span>{t('nav.offlineNotice')}</span>
          </div>
        )}
        {emergencyPaused && (
          <div
            role="status"
            className="bg-amber-600/90 text-white px-4 py-2.5 text-xs sm:text-sm flex items-center justify-center gap-2 border-b border-amber-700/50"
          >
            <PauseCircle className="w-4 h-4 shrink-0" />
            <span>
              {t('nav.emergencyNotice')}
              {emergencyPauseReason ? ` (${emergencyPauseReason})` : ''}
            </span>
          </div>
        )}

        <main key={activeSection} className="rs-view-enter flex-1 p-3 sm:p-5 lg:p-6 pb-20 max-w-[1360px] w-full mx-auto">
          {showPageTip && (
            <div className="rs-premium-card mb-4 sm:mb-5 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm leading-relaxed text-slate-600 dark:text-slate-300">
              <span className="min-w-0 leading-snug">{activeGuide.summary}</span>
              <div className="flex items-center gap-3 shrink-0">
                <button
                  type="button"
                  onClick={() => setGuideOpen(true)}
                  className="text-xs font-semibold text-teal-700 dark:text-teal-400 hover:underline whitespace-nowrap cursor-pointer"
                >
                  {seeStepsLabel}
                </button>
                <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                <button
                  type="button"
                  onClick={hidePageTip}
                  className="text-xs text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 whitespace-nowrap cursor-pointer"
                >
                  {hideTipLabel}
                </button>
              </div>
            </div>
          )}
          {children}
        </main>
      </div>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 md:hidden flex">
          <div
          className="fixed inset-0 bg-slate-950/35 backdrop-blur-[2px]"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="relative w-72 max-w-[85vw] bg-[#13181F] text-slate-100 flex flex-col h-full z-10 border-r border-[#2B3139]">
            <div className="p-4 border-b border-slate-800 flex items-center justify-between">
              <span className="font-display font-bold text-white">{businessName}</span>
              <button
                type="button"
                aria-label="Close navigation menu"
                onClick={() => setMobileMenuOpen(false)}
                className="p-2 rounded-lg text-slate-300 hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-4 overflow-y-auto">
              {NAV_GROUPS.map((group) => {
                const groupItems = visibleNav.filter((item) => item.group === group.id);
                if (groupItems.length === 0) return null;
                return (
                  <div key={group.id} className="space-y-0.5">
                    <div className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                      {t(group.labelKey)}
                    </div>
                    {groupItems.map((item) => {
                      const Icon = item.icon;
                      const active = item.id === activeSection;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            onSelectSection(item.id);
                            setMobileMenuOpen(false);
                          }}
                          className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg text-sm font-medium ${
                            active ? 'bg-teal-600 text-white' : 'text-slate-300 hover:bg-slate-800'
                          }`}
                        >
                          <span className="flex items-center gap-3 min-w-0">
                            <Icon className="w-4 h-4 shrink-0" />
                            <span className="truncate">{t(item.labelKey)}</span>
                          </span>
                          {item.id === 'reports' && unreadNotifications > 0 && (
                            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 tabular-nums">
                              {unreadNotifications > 99 ? '99+' : unreadNotifications}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </nav>
            <div className="p-4 border-t border-slate-800 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => profilePictureInputRef.current?.click()}
                  disabled={profilePictureBusy}
                  className="flex min-w-0 items-center gap-2 text-left disabled:opacity-60"
                  aria-label="Change profile picture"
                >
                  {profilePictureDraft || user.profilePictureUrl ? (
                    <img src={profilePictureDraft || user.profilePictureUrl || ''} alt="Profile" className="h-9 w-9 shrink-0 rounded-full object-cover ring-1 ring-slate-600" />
                  ) : (
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-teal-700 text-xs font-bold text-white">
                      {getInitials(user.fullName)}
                    </span>
                  )}
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-semibold text-slate-100">{user.fullName}</span>
                    <span className="block truncate text-[10px] text-slate-400">{profilePictureBusy ? 'Saving...' : user.role}</span>
                  </span>
                </button>
                <div className="flex items-center gap-1.5">
                  <LanguageSwitcher compact darkSurface />
                  <ChristmasToggle enabled={christmasEnabled} onToggle={onToggleChristmas} compact />
                  <ThemeToggle theme={theme} onToggle={onToggleTheme} compact />
                </div>
              </div>
              {profilePictureDraft && (
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => void saveProfilePicture()}
                    disabled={profilePictureBusy}
                    className="min-h-10 rounded-lg bg-teal-700 px-3 text-xs font-semibold text-white hover:bg-teal-600 disabled:opacity-60"
                  >
                    {profilePictureBusy ? 'Saving...' : 'Save photo'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setProfilePictureDraft(null)}
                    disabled={profilePictureBusy}
                    className="min-h-10 rounded-lg border border-slate-700 px-3 text-xs font-semibold text-slate-300 hover:bg-slate-800 disabled:opacity-60"
                  >
                    Cancel
                  </button>
                </div>
              )}
              {profilePictureError && (
                <p role="alert" className="text-[11px] leading-snug text-rose-300">{profilePictureError}</p>
              )}
              <InstallAppButton />
              <button
                type="button"
                onClick={onLogout}
                className="w-full py-2.5 px-3 rounded-lg border border-slate-700 text-xs font-medium text-white flex items-center justify-center gap-2 min-h-[44px]"
              >
                <LogOut className="w-4 h-4" />
                <span>{t('common.signOut')}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mobile Bottom Quick Tab Bar (<= 64px height + safe-area inset for notched phones) */}
      <nav
        aria-label="Mobile quick navigation"
        className={`pb-safe md:hidden fixed bottom-0 left-0 right-0 z-30 bg-[#FCFCFD]/96 dark:bg-[#13181F]/96 backdrop-blur-xl border-t border-[#E1E3E7] dark:border-[#2B3139] grid min-h-[58px] ${
          mobileQuickTabs.length === 3 ? 'grid-cols-3' : 'grid-cols-4'
        }`}
      >
        {mobileQuickTabs.map((item) => {
          const Icon = item.icon;
          const active = item.id === activeSection;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectSection(item.id)}
              className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
                active ? 'text-teal-700' : 'text-slate-500'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span className="truncate max-w-[78px]">{t(item.labelKey).split(' ')[0]}</span>
            </button>
          );
        })}
      </nav>
      <EasyGuideModal
        open={guideOpen}
        role={user.role}
        activeSection={activeSection}
        activeSectionLabel={activeItem ? t(activeItem.labelKey) : ''}
        onClose={() => setGuideOpen(false)}
        onNavigate={(sec) => {
          onSelectSection(sec);
          setMobileMenuOpen(false);
        }}
      />
    </div>
  );
}
