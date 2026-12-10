import React, { useCallback, useEffect, useState } from 'react';
import { apiRequest, setAuthToken, type AuthStatusResponse } from './lib/api.ts';
import { startLiveSync, stopLiveSync, useLiveSync } from './lib/liveSync.ts';
import type {
  AuthUser,
  BranchRecord,
  NotificationRecord,
} from './shared/types.ts';
import { AuthScreen } from './components/AuthScreen.tsx';
import { AppShell, type NavSection } from './components/AppShell.tsx';
import { OwnerDashboard } from './components/OwnerDashboard.tsx';
import { BranchesDevicesView } from './components/BranchesDevicesView.tsx';
import { InventoryWarehouseView } from './components/InventoryWarehouseView.tsx';
import { FinanceCapitalView } from './components/FinanceCapitalView.tsx';
import { LegalGameConfigView } from './components/LegalGameConfigView.tsx';
import { CashierPosView } from './components/CashierPosView.tsx';
import { ReportsBackupView } from './components/ReportsBackupView.tsx';
import { AdminControlView } from './components/AdminControlView.tsx';
import { BusinessCalendarView } from './components/BusinessCalendarView.tsx';
import { ScratchToRevealView } from './components/ScratchToRevealView.tsx';
import { ThemeToggle, useThemeMode } from './components/ThemeToggle.tsx';
import { useLanguage } from './lib/i18n.tsx';
import {
  ChristmasThemeOverlay,
  ChristmasToggle,
  useChristmasMode,
} from './components/ChristmasThemeOverlay.tsx';

export default function App() {
  const { t } = useLanguage();
  const { theme, toggleTheme } = useThemeMode();
  const { christmasEnabled, toggleChristmas } = useChristmasMode();
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [branches, setBranches] = useState<BranchRecord[]>([]);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [selectedBranchId, setSelectedBranchId] = useState<number | null>(null);
  const [activeSection, setActiveSection] = useState<NavSection>('overview');
  const [emergencyPaused, setEmergencyPaused] = useState(false);
  const [emergencyPauseReason, setEmergencyPauseReason] = useState('');
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  const loadAuthStatus = useCallback(async (): Promise<AuthStatusResponse | null> => {
    try {
      const st = await apiRequest<AuthStatusResponse>('/api/auth/status');
      setAuthStatus(st);
      return st;
    } catch {
      setIsOnline(false);
      return null;
    }
  }, []);

  const loadWorkspaceContext = useCallback(async (currentUser: AuthUser) => {
    try {
      const [brRes, notifRes, pauseRes] = await Promise.all([
        apiRequest<{ branches: BranchRecord[] }>('/api/branches'),
        apiRequest<{ notifications: NotificationRecord[] }>('/api/notifications'),
        apiRequest<{ emergencyPaused: boolean; emergencyPauseReason: string }>(
          '/api/system/pause-state'
        ),
      ]);
      setBranches(brRes.branches);
      setNotifications(notifRes.notifications);
      setEmergencyPaused(pauseRes.emergencyPaused);
      setEmergencyPauseReason(pauseRes.emergencyPauseReason);

      if (currentUser.role !== 'OWNER' && !currentUser.canViewConsolidated) {
        setSelectedBranchId(brRes.branches[0]?.id ?? null);
      }
    } catch {
      // Handled by online/offline check
    }
  }, []);

  useEffect(() => {
    const currentPath =
      typeof window !== 'undefined' ? window.location.pathname.replace(/\/+$/, '') || '/' : '/';
    void loadAuthStatus().then((st) => {
      if (st?.hasActiveSession && currentPath !== '/reset-password') {
        apiRequest<{ user: AuthUser }>('/api/auth/me')
          .then((res) => {
            if (res?.user && !res.user.mustChangePassword) {
              setUser(res.user);
              setActiveSection(res.user.role === 'CASHIER' ? 'cashier' : 'overview');
              void loadWorkspaceContext(res.user);
            }
          })
          .catch(() => {
            // Session expired — show login screen
          });
      }
    });
  }, [loadAuthStatus, loadWorkspaceContext]);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    const interval = window.setInterval(async () => {
      try {
        await fetch('/api/health');
        setIsOnline(true);
      } catch {
        setIsOnline(false);
      }
    }, 20000);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.clearInterval(interval);
    };
  }, []);

  useEffect(() => {
    if (user) {
      startLiveSync();
      return () => stopLiveSync();
    }
    stopLiveSync();
    return undefined;
  }, [user]);

  useLiveSync(['branches', 'notifications', 'legal', 'system', 'play'], () => {
    if (user) {
      void loadWorkspaceContext(user);
    }
  });

  function handleAuthenticated(loggedInUser: AuthUser) {
    setUser(loggedInUser);
    setActiveSection(loggedInUser.role === 'CASHIER' ? 'cashier' : 'overview');
    if (typeof window !== 'undefined') {
      const authPaths = new Set([
        '/login',
        '/register',
        '/verify-email',
        '/forgot-password',
        '/reset-password',
      ]);
      const normalized = window.location.pathname.replace(/\/+$/, '') || '/';
      if (authPaths.has(normalized)) {
        window.history.replaceState(null, '', '/');
      }
    }
    loadWorkspaceContext(loggedInUser);
  }

  async function handleLogout() {
    stopLiveSync();
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // Ignore network errors on logout
    }
    setAuthToken(null);
    setUser(null);
    setBranches([]);
    setNotifications([]);
    setSelectedBranchId(null);
    if (typeof window !== 'undefined') {
      window.history.replaceState(null, '', '/login');
    }
  }

  if (!authStatus) {
    return (
      <div className="rs-iphone-canvas min-h-screen flex items-center justify-center p-6">
        <div className="rs-premium-card px-5 py-3 text-sm font-medium text-slate-600 dark:text-slate-300 animate-pulse">
          {t('common.connecting')}
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="relative min-h-screen">
        <ChristmasThemeOverlay enabled={christmasEnabled} />
        <div className="fixed top-4 right-4 z-50 flex items-center gap-2">
          <ChristmasToggle enabled={christmasEnabled} onToggle={toggleChristmas} />
          <ThemeToggle theme={theme} onToggle={toggleTheme} />
        </div>
        <AuthScreen
          status={authStatus}
          onAuthenticated={handleAuthenticated}
          onRefreshStatus={loadAuthStatus}
        />
      </div>
    );
  }

  const unreadCount = notifications.filter((n) => !n.isRead).length;

  return (
    <>
      <ChristmasThemeOverlay enabled={christmasEnabled} compactCorner />
      <AppShell
        user={user}
        businessName={authStatus.businessName}
        isDemoData={authStatus.isDemoData}
        isOnline={isOnline}
        emergencyPaused={emergencyPaused}
        emergencyPauseReason={emergencyPauseReason}
        activeSection={activeSection}
        onSelectSection={(sec) => {
          setActiveSection(sec);
        }}
        branches={branches}
        selectedBranchId={selectedBranchId}
        onSelectBranchId={setSelectedBranchId}
        unreadNotifications={unreadCount}
        theme={theme}
        onToggleTheme={toggleTheme}
        christmasEnabled={christmasEnabled}
        onToggleChristmas={toggleChristmas}
        onLogout={handleLogout}
        onProfilePictureChange={async (profilePictureUrl) => {
          const res = await apiRequest<{ user: AuthUser }>('/api/auth/profile-picture', {
            method: 'PATCH',
            body: { profilePictureUrl },
          });
          setUser(res.user);
        }}
      >
      {activeSection === 'overview' && (
        <OwnerDashboard
          user={user}
          selectedBranchId={selectedBranchId}
          branches={branches}
          notifications={notifications}
          onRefreshGlobal={() => loadWorkspaceContext(user)}
          onNavigateSection={(sec) => {
            setActiveSection(sec);
          }}
        />
      )}

      {activeSection === 'branches' && (
        <BranchesDevicesView
          user={user}
          branches={branches}
          onRefreshGlobal={() => loadWorkspaceContext(user)}
        />
      )}

      {activeSection === 'inventory' && (
        <InventoryWarehouseView
          user={user}
          branches={branches}
          selectedBranchId={selectedBranchId}
        />
      )}

      {activeSection === 'finance' && (
        <FinanceCapitalView
          user={user}
          branches={branches}
          selectedBranchId={selectedBranchId}
          onRefreshGlobal={() => loadWorkspaceContext(user)}
        />
      )}

      {activeSection === 'transactions' && (
        <AdminControlView
          mode="transactions"
          user={user}
          branches={branches}
          selectedBranchId={selectedBranchId}
        />
      )}

      {activeSection === 'legal' && (
        <LegalGameConfigView
          user={user}
          branches={branches}
          emergencyPaused={emergencyPaused}
          emergencyPauseReason={emergencyPauseReason}
          onRefreshGlobal={() => loadWorkspaceContext(user)}
        />
      )}

      {activeSection === 'cashier' && (
        <CashierPosView
          user={user}
          branches={branches}
          selectedBranchId={selectedBranchId}
          isOnline={isOnline}
          onOpenScratchBoard={() => setActiveSection('scratch')}
        />
      )}

      {activeSection === 'scratch' && (
        <ScratchToRevealView
          user={user}
          branches={branches}
          selectedBranchId={selectedBranchId}
        />
      )}

      {activeSection === 'calendar' && (
        <BusinessCalendarView
          user={user}
          branches={branches}
          selectedBranchId={selectedBranchId}
          onRefreshGlobal={() => loadWorkspaceContext(user)}
        />
      )}

      {activeSection === 'reports' && (
        <ReportsBackupView
          user={user}
          branches={branches}
          selectedBranchId={selectedBranchId}
          isDemoData={authStatus.isDemoData}
          onAfterProductionReset={(_token, newOwner) => {
            loadAuthStatus();
            handleAuthenticated(newOwner);
          }}
        />
      )}

      {activeSection === 'settings' && (
        <AdminControlView
          mode="settings"
          user={user}
          branches={branches}
          selectedBranchId={selectedBranchId}
          onSettingsUpdated={() => {
            void loadAuthStatus();
            void loadWorkspaceContext(user);
          }}
        />
      )}
      </AppShell>
    </>
  );
}
