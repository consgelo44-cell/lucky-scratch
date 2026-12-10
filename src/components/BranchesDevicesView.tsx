import React, { useEffect, useState } from 'react';
import {
  Building2,
  Plus,
  Tablet,
  UserPlus,
  CheckCircle2,
  XCircle,
  Pencil,
  Trash2,
  X,
  MailCheck,
  MailWarning,
  Send,
  Monitor,
  LogOut,
  Clock,
  UserCheck,
  AlertTriangle,
  Download,
  ShieldCheck,
  Activity,
} from 'lucide-react';
import { BranchIntelligencePanel } from './BranchIntelligencePanel.tsx';
import {
  apiRequest,
  downloadAuthorizedFile,
  type EmailVerificationDelivery,
} from '../lib/api.ts';
import { useLanguage } from '../lib/i18n.tsx';
import { useLiveSync } from '../lib/liveSync.ts';
import {
  formatRoleDisplay,
  type ActiveSessionRecord,
  type AuthUser,
  type BranchDeviceRecord,
  type BranchRecord,
  type UserRole,
} from '../shared/types.ts';

function formatBrowserLabel(ua: string): string {
  if (!ua) return 'Web Browser';
  if (ua.includes('Edg/')) return 'Microsoft Edge';
  if (ua.includes('Chrome/')) return 'Google Chrome';
  if (ua.includes('Firefox/')) return 'Mozilla Firefox';
  if (ua.includes('Safari/') && !ua.includes('Chrome/')) return 'Safari';
  return ua.slice(0, 32);
}

interface BranchesDevicesViewProps {
  user: AuthUser;
  branches: BranchRecord[];
  onRefreshGlobal: () => void;
}

export function BranchesDevicesView({
  user,
  branches,
  onRefreshGlobal,
}: BranchesDevicesViewProps) {
  const { t } = useLanguage();
  const [viewTab, setViewTab] = useState<'management' | 'intelligence'>('management');
  const [staff, setStaff] = useState<AuthUser[]>([]);
  const [devices, setDevices] = useState<BranchDeviceRecord[]>([]);
  const [sessions, setSessions] = useState<ActiveSessionRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [verificationNotice, setVerificationNotice] = useState<EmailVerificationDelivery | null>(
    null
  );
  const [sendingVerifUserId, setSendingVerifUserId] = useState<number | null>(null);

  // New Branch Form
  const [branchCode, setBranchCode] = useState('');
  const [branchName, setBranchName] = useState('');
  const [branchAddress, setBranchAddress] = useState('');
  const [branchPhone, setBranchPhone] = useState('');
  const [openingDate, setOpeningDate] = useState('2026-12-01');
  const [inventoryModel, setInventoryModel] = useState<'CENTRAL_AND_BRANCH' | 'BRANCH_ONLY'>(
    'CENTRAL_AND_BRANCH'
  );

  // New Staff Form
  const [staffName, setStaffName] = useState('');
  const [staffEmail, setStaffEmail] = useState('');
  const [staffPassword, setStaffPassword] = useState('');
  const [staffRole, setStaffRole] = useState<UserRole>('CASHIER');
  const [staffBranchId, setStaffBranchId] = useState<number>(branches[0]?.id ?? 1);
  const [requirePasswordChange, setRequirePasswordChange] = useState(false);

  // New Device Form
  const [devBranchId, setDevBranchId] = useState<number>(branches[0]?.id ?? 1);
  const [devCode, setDevCode] = useState('');
  const [devName, setDevName] = useState('');

  // Edit / Delete CRUD State (Owner only)
  const [editingBranch, setEditingBranch] = useState<{
    id: number;
    code: string;
    name: string;
    address: string;
    contactPhone: string;
    status: 'ACTIVE' | 'PAUSED' | 'CLOSED';
    managerUserId: number | null;
    inventoryModel: 'CENTRAL_AND_BRANCH' | 'BRANCH_ONLY';
  } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<
    | { kind: 'branch'; id: number; name: string; code: string }
    | { kind: 'staff'; id: number; name: string; email: string }
    | null
  >(null);
  const [forceConfirmText, setForceConfirmText] = useState('');
  const [deletingTarget, setDeletingTarget] = useState(false);
  const [downloadingBackup, setDownloadingBackup] = useState(false);
  const [lastBackupFile, setLastBackupFile] = useState<string | null>(null);

  useEffect(() => {
    if (branches.length === 0) return;
    if (!branches.some((b) => b.id === staffBranchId)) {
      setStaffBranchId(branches[0].id);
    }
    if (!branches.some((b) => b.id === devBranchId)) {
      setDevBranchId(branches[0].id);
    }
  }, [branches, staffBranchId, devBranchId]);

  const [editingStaff, setEditingStaff] = useState<{
    id: number;
    fullName: string;
    email: string;
    role: 'MANAGER' | 'CASHIER';
    branchId: number;
    newPassword: string;
  } | null>(null);

  const [editingDevice, setEditingDevice] = useState<{
    id: number;
    branchId: number;
    deviceCode: string;
    deviceName: string;
  } | null>(null);
  const [confirmDeleteDeviceId, setConfirmDeleteDeviceId] = useState<number | null>(null);

  async function loadAll() {
    try {
      const sessionsUrl =
        user.role === 'OWNER' ? '/api/auth/sessions?scope=all' : '/api/auth/sessions';
      const [uRes, dRes, sRes] = await Promise.all([
        apiRequest<{ users: AuthUser[] }>('/api/users'),
        apiRequest<{ devices: BranchDeviceRecord[] }>('/api/devices'),
        apiRequest<{ sessions: ActiveSessionRecord[] }>(sessionsUrl),
      ]);
      setStaff(uRes.users);
      setDevices(dRes.devices);
      setSessions(sRes.sessions);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load branch details.');
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  useLiveSync(['branches', 'play', 'system'], () => {
    void loadAll();
  });

  async function handleCreateBranch(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    try {
      await apiRequest('/api/branches', {
        method: 'POST',
        body: {
          code: branchCode,
          name: branchName,
          address: branchAddress,
          contactPhone: branchPhone,
          openingDate,
          inventoryModel,
        },
      });
      setBranchCode('');
      setBranchName('');
      setBranchAddress('');
      setBranchPhone('');
      setFeedback('New branch added successfully.');
      onRefreshGlobal();
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create branch.');
    }
  }

  async function handleToggleBranchStatus(branch: BranchRecord) {
    setError(null);
    const nextStatus = branch.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE';
    try {
      await apiRequest(`/api/branches/${branch.id}`, {
        method: 'PATCH',
        body: { status: nextStatus },
      });
      setFeedback(`${branch.name} status updated to ${nextStatus}.`);
      onRefreshGlobal();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update branch.');
    }
  }

  async function handleCreateStaff(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    setVerificationNotice(null);
    try {
      const targetRole =
        user.role === 'MANAGER' && staffRole === 'OWNER' ? 'CASHIER' : staffRole;
      const res = await apiRequest<{
        user: AuthUser;
        emailVerification?: EmailVerificationDelivery;
        pendingApproval?: boolean;
      }>('/api/users', {
        method: 'POST',
        body: {
          fullName: staffName,
          email: staffEmail,
          password: staffPassword,
          role: targetRole,
          requirePasswordChange,
          branchIds: targetRole === 'OWNER' ? [] : [staffBranchId],
        },
      });
      setStaffName('');
      setStaffEmail('');
      setStaffPassword('');
      if (res.pendingApproval) {
        setFeedback(
          `${formatRoleDisplay(res.user.role)} account created for ${res.user.email}. Sent to Super Admin for approval.`
        );
      } else {
        setFeedback(
          res.emailVerification?.delivered
            ? `Account created & approved. Verification email sent to ${res.user.email}.`
            : `Account created & approved for ${res.user.email}. Email verification is required before first sign-in.`
        );
      }
      if (res.emailVerification) {
        setVerificationNotice(res.emailVerification);
      }
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create staff account.');
    }
  }

  async function handleApproveUser(target: AuthUser, alsoVerifyEmail = false) {
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/users/${target.id}/approve`, {
        method: 'POST',
        body: { alsoVerifyEmail },
      });
      setFeedback(
        alsoVerifyEmail
          ? `Approved and verified ${target.fullName} (${formatRoleDisplay(target.role)}). They can sign in now.`
          : `Approved ${target.fullName} (${formatRoleDisplay(target.role)}).`
      );
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to approve account.');
    }
  }

  async function handleRejectUser(target: AuthUser) {
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/users/${target.id}/reject`, {
        method: 'POST',
      });
      setFeedback(`Declined account request for ${target.fullName}.`);
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to decline account.');
    }
  }

  async function handleResendStaffVerification(target: AuthUser) {
    setError(null);
    setFeedback(null);
    setVerificationNotice(null);
    setSendingVerifUserId(target.id);
    try {
      const res = await apiRequest<{
        ok: boolean;
        emailVerification: EmailVerificationDelivery;
      }>(`/api/users/${target.id}/send-verification`, {
        method: 'POST',
      });
      setVerificationNotice(res.emailVerification);
      setFeedback(
        res.emailVerification.delivered
          ? `Verification code sent to ${target.email}.`
          : `Generated a new verification code for ${target.email}.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to send verification code.');
    } finally {
      setSendingVerifUserId(null);
    }
  }

  async function handleManualVerifyEmail(target: AuthUser) {
    setError(null);
    setFeedback(null);
    setVerificationNotice(null);
    try {
      await apiRequest(`/api/users/${target.id}/verify-email`, {
        method: 'POST',
      });
      setFeedback(`Marked ${target.email} as verified.`);
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to verify email.');
    }
  }

  async function handleRevokeSession(sessionId: number) {
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/auth/sessions/${sessionId}`, { method: 'DELETE' });
      setFeedback('Active web session signed out.');
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to revoke session.');
    }
  }

  async function handleLogoutOtherSessions() {
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ ok: boolean; revokedCount: number }>('/api/auth/logout-all', {
        method: 'POST',
        body: { includeCurrent: false },
      });
      setFeedback(
        res.revokedCount > 0
          ? `Signed out ${res.revokedCount} other active session(s).`
          : 'No other active sessions found for your account.'
      );
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign out other devices.');
    }
  }

  async function handleToggleUserActive(target: AuthUser) {
    try {
      await apiRequest(`/api/users/${target.id}`, {
        method: 'PATCH',
        body: { isActive: !target.isActive },
      });
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update user.');
    }
  }

  async function handleRegisterDevice(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    try {
      await apiRequest('/api/devices', {
        method: 'POST',
        body: {
          branchId: devBranchId,
          deviceCode: devCode,
          deviceName: devName,
        },
      });
      setDevCode('');
      setDevName('');
      setFeedback('Tablet device registered.');
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to register tablet.');
    }
  }

  async function handleDeviceStatus(id: number, status: 'ACTIVE' | 'REVOKED') {
    try {
      await apiRequest(`/api/devices/${id}/status`, {
        method: 'PATCH',
        body: { status },
      });
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update device status.');
    }
  }

  async function handleSaveBranchEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingBranch) return;
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/branches/${editingBranch.id}`, {
        method: 'PATCH',
        body: {
          code: editingBranch.code.trim().toUpperCase(),
          name: editingBranch.name.trim(),
          address: editingBranch.address.trim(),
          contactPhone: editingBranch.contactPhone.trim(),
          status: editingBranch.status,
          managerUserId: editingBranch.managerUserId,
          inventoryModel: editingBranch.inventoryModel,
        },
      });
      setFeedback(`Updated branch "${editingBranch.name}".`);
      setEditingBranch(null);
      onRefreshGlobal();
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update branch.');
    }
  }

  function openDeleteModal(
    target:
      | { kind: 'branch'; id: number; name: string; code: string }
      | { kind: 'staff'; id: number; name: string; email: string }
  ) {
    setForceConfirmText('');
    setDeleteTarget(target);
  }

  async function handleDownloadFullBackup() {
    setError(null);
    setDownloadingBackup(true);
    try {
      const dateStr = new Date().toISOString().slice(0, 10);
      await downloadAuthorizedFile(
        '/api/system/backup.json',
        `roletang_swerte_backup_${dateStr}.json`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to download backup.');
    } finally {
      setDownloadingBackup(false);
    }
  }

  async function handleDownloadAutoBackup(filename: string) {
    setError(null);
    try {
      await downloadAuthorizedFile(
        `/api/system/auto-backups/${encodeURIComponent(filename)}`,
        filename
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to download automatic backup.');
    }
  }

  async function handleConfirmDelete(force: boolean) {
    if (!deleteTarget) return;
    setError(null);
    setFeedback(null);
    setLastBackupFile(null);
    setDeletingTarget(true);
    try {
      const endpoint =
        deleteTarget.kind === 'branch'
          ? `/api/branches/${deleteTarget.id}${force ? '?force=true' : ''}`
          : `/api/users/${deleteTarget.id}${force ? '?force=true' : ''}`;
      const res = await apiRequest<{
        ok: boolean;
        mode?: string;
        backupFile?: string | null;
        message?: string;
      }>(endpoint, { method: 'DELETE' });
      const wasBranch = deleteTarget.kind === 'branch';
      setDeleteTarget(null);
      setForceConfirmText('');
      setFeedback(
        res.message || (wasBranch ? 'Branch removed.' : 'Staff account removed.')
      );
      if (res.backupFile) {
        setLastBackupFile(res.backupFile);
      }
      if (wasBranch) {
        onRefreshGlobal();
      }
      loadAll();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : deleteTarget.kind === 'branch'
            ? 'Unable to delete branch.'
            : 'Unable to delete staff account.'
      );
    } finally {
      setDeletingTarget(false);
    }
  }

  async function handleSaveStaffEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingStaff) return;
    setError(null);
    setFeedback(null);
    setVerificationNotice(null);
    try {
      const validBranchIds =
        editingStaff.branchId > 0 && branches.some((b) => b.id === editingStaff.branchId)
          ? [editingStaff.branchId]
          : [];
      const res = await apiRequest<{
        user: AuthUser;
        emailVerification?: EmailVerificationDelivery;
      }>(`/api/users/${editingStaff.id}`, {
        method: 'PATCH',
        body: {
          fullName: editingStaff.fullName.trim(),
          email: editingStaff.email.trim(),
          role: editingStaff.role,
          branchIds: validBranchIds,
          ...(editingStaff.newPassword.trim().length > 0
            ? { password: editingStaff.newPassword.trim() }
            : {}),
        },
      });
      if (res.emailVerification) {
        setVerificationNotice(res.emailVerification);
        setFeedback(
          `Updated "${editingStaff.fullName}". Email changed — re-verification code issued for ${res.user.email}.`
        );
      } else {
        setFeedback(`Updated staff account "${editingStaff.fullName}".`);
      }
      setEditingStaff(null);
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update staff account.');
    }
  }



  async function handleRevokeUserSessions(target: AuthUser) {
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/users/${target.id}/revoke-sessions`, { method: 'POST' });
      setFeedback(`Revoked all active sessions for ${target.fullName}.`);
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to revoke user sessions.');
    }
  }

  async function handleSaveDeviceEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingDevice) return;
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/devices/${editingDevice.id}`, {
        method: 'PATCH',
        body: {
          branchId: editingDevice.branchId,
          deviceCode: editingDevice.deviceCode,
          deviceName: editingDevice.deviceName,
        },
      });
      setFeedback(`Updated tablet "${editingDevice.deviceName}".`);
      setEditingDevice(null);
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update tablet.');
    }
  }

  async function handleDeleteDevice(deviceId: number) {
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ ok: boolean; message?: string }>(`/api/devices/${deviceId}`, {
        method: 'DELETE',
      });
      setConfirmDeleteDeviceId(null);
      setFeedback(res.message || 'Tablet removed.');
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete tablet.');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">
            {t('br.title')}
          </h1>
          <p className="text-sm text-slate-600 mt-0.5">
            {t('br.subtitle')}
          </p>
        </div>

        <div className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-100 p-0.5 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setViewTab('management')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
              viewTab === 'management'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Building2 className="w-3.5 h-3.5" />
            Management &amp; Devices
          </button>
          <button
            type="button"
            onClick={() => setViewTab('intelligence')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
              viewTab === 'intelligence'
                ? 'bg-white text-teal-700 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            Branch Intelligence
          </button>
        </div>
      </div>

      {viewTab === 'intelligence' ? (
        <BranchIntelligencePanel />
      ) : (
        <>

      {error && (
        <div role="alert" className="p-3 rounded-lg border border-red-200 bg-red-50 text-red-800 text-sm">
          {error}
        </div>
      )}
      {feedback && (
        <div
          role="status"
          className="p-3 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 text-sm flex flex-wrap items-center justify-between gap-3"
        >
          <span>{feedback}</span>
          {lastBackupFile && (
            <button
              type="button"
              onClick={() => handleDownloadAutoBackup(lastBackupFile)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{t('br.downloadAutoBackup')}</span>
            </button>
          )}
        </div>
      )}
      {verificationNotice && (
        <div className="p-4 rounded-xl border border-amber-200 bg-amber-50/80 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-amber-950 flex items-center gap-1.5">
              <MailWarning className="w-4 h-4 text-amber-700 shrink-0" />
              <span>
                Email Verification Pending — {verificationNotice.email} ({verificationNotice.role})
              </span>
            </div>
            <p className="text-xs text-amber-900 mt-1">
              {verificationNotice.delivered
                ? 'A 6-digit verification code was emailed via Gmail/SMTP. Expires in 15 minutes.'
                : verificationNotice.warning ||
                  'Configure GMAIL_USER and GMAIL_APP_PASSWORD on the server for email codes, or have the user verify with Google Sign-In.'}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              aria-label="Dismiss verification notice"
              onClick={() => setVerificationNotice(null)}
              className="p-1.5 rounded-md border border-amber-200 text-amber-900 hover:bg-amber-100"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Branches List + Owner Create Branch */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center gap-2">
            <Building2 className="w-4 h-4 text-slate-500" />
            <h2 className="font-display text-base font-semibold text-slate-900">
              {t('br.configured')} ({branches.length})
            </h2>
          </div>
          <div className="divide-y divide-slate-100">
            {branches.map((b) => (
              <div key={b.id} className="p-4 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <div className="font-medium text-slate-900">
                    {b.name} <span className="text-xs font-mono text-slate-500">({b.code})</span>
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5">
                    {b.address} · Opened {b.openingDate}
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5">
                    Model: {b.inventoryModel === 'CENTRAL_AND_BRANCH' ? 'Central Warehouse + Branch' : 'Branch Only'} · Manager: {b.managerName ?? 'Unassigned'}
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <span
                    className={`text-xs font-semibold ${
                      b.status === 'ACTIVE' ? 'text-emerald-700' : 'text-amber-700'
                    }`}
                  >
                    {b.status}
                  </span>
                  {user.role === 'OWNER' && (
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleToggleBranchStatus(b)}
                        className="px-2.5 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-medium text-slate-700"
                      >
                        {b.status === 'ACTIVE' ? 'Pause' : 'Activate'}
                      </button>
                      <button
                        type="button"
                        aria-label={`Edit ${b.name}`}
                        title="Edit branch"
                        onClick={() =>
                          setEditingBranch({
                            id: b.id,
                            code: b.code,
                            name: b.name,
                            address: b.address,
                            contactPhone: b.contactPhone || '',
                            status: b.status,
                            managerUserId: b.managerUserId ?? null,
                            inventoryModel: b.inventoryModel,
                          })
                        }
                        className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-600"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete ${b.name}`}
                        title="Pause or permanently delete branch"
                        onClick={() =>
                          openDeleteModal({
                            kind: 'branch',
                            id: b.id,
                            name: b.name,
                            code: b.code,
                          })
                        }
                        className="p-1.5 rounded-lg border border-slate-200 hover:bg-red-50 hover:border-red-200 text-red-600"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>

        {user.role === 'OWNER' && (
          <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center gap-2 mb-4">
              <Plus className="w-4 h-4 text-teal-700" />
              <h2 className="font-display text-base font-semibold text-slate-900">{t('br.addNew')}</h2>
            </div>
            <form onSubmit={handleCreateBranch} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="br-code" className="block text-xs font-medium text-slate-700 mb-1">
                    Branch Code
                  </label>
                  <input
                    id="br-code"
                    required
                    value={branchCode}
                    onChange={(e) => setBranchCode(e.target.value)}
                    placeholder="BR-PASIG"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="br-open" className="block text-xs font-medium text-slate-700 mb-1">
                    Opening Date
                  </label>
                  <input
                    id="br-open"
                    type="date"
                    required
                    value={openingDate}
                    onChange={(e) => setOpeningDate(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="br-name" className="block text-xs font-medium text-slate-700 mb-1">
                  Branch Name
                </label>
                <input
                  id="br-name"
                  required
                  value={branchName}
                  onChange={(e) => setBranchName(e.target.value)}
                  placeholder="Pasig Kapasigan Store"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label htmlFor="br-addr" className="block text-xs font-medium text-slate-700 mb-1">
                  Address
                </label>
                <input
                  id="br-addr"
                  required
                  value={branchAddress}
                  onChange={(e) => setBranchAddress(e.target.value)}
                  placeholder="Street, Barangay, City"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="br-phone" className="block text-xs font-medium text-slate-700 mb-1">
                    Contact Phone
                  </label>
                  <input
                    id="br-phone"
                    value={branchPhone}
                    onChange={(e) => setBranchPhone(e.target.value)}
                    placeholder="+63 917..."
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="br-model" className="block text-xs font-medium text-slate-700 mb-1">
                    Inventory Model
                  </label>
                  <select
                    id="br-model"
                    value={inventoryModel}
                    onChange={(e) =>
                      setInventoryModel(e.target.value as 'CENTRAL_AND_BRANCH' | 'BRANCH_ONLY')
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                  >
                    <option value="CENTRAL_AND_BRANCH">Central + Branch</option>
                    <option value="BRANCH_ONLY">Branch Only</option>
                  </select>
                </div>
              </div>
              <button
                type="submit"
                className="w-full py-2 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium"
              >
                {t('br.createBranch')}
              </button>
            </form>
          </section>
        )}
      </div>

      {/* Staff Accounts + Registered Tablets */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 space-y-5">
          <div className="flex items-center gap-2">
            <UserPlus className="w-4 h-4 text-teal-700" />
            <h2 className="font-display text-base font-semibold text-slate-900">
              {t('br.staffTitle')}
            </h2>
          </div>
          <form onSubmit={handleCreateStaff} className="space-y-3 pb-4 border-b border-slate-200">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="st-name" className="block text-xs font-medium text-slate-700 mb-1">
                  Full Name
                </label>
                <input
                  id="st-name"
                  required
                  value={staffName}
                  onChange={(e) => setStaffName(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label htmlFor="st-email" className="block text-xs font-medium text-slate-700 mb-1">
                  Email (Unique Account)
                </label>
                <input
                  id="st-email"
                  type="email"
                  required
                  value={staffEmail}
                  onChange={(e) => setStaffEmail(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor="st-pass" className="block text-xs font-medium text-slate-700 mb-1">
                  Password (min 8 chars)
                </label>
                <input
                  id="st-pass"
                  type="password"
                  required
                  minLength={8}
                  value={staffPassword}
                  onChange={(e) => setStaffPassword(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label htmlFor="st-role" className="block text-xs font-medium text-slate-700 mb-1">
                  Role
                </label>
                <select
                  id="st-role"
                  value={user.role === 'MANAGER' && staffRole === 'OWNER' ? 'CASHIER' : staffRole}
                  onChange={(e) => setStaffRole(e.target.value as UserRole)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                >
                  <option value="CASHIER">Cashier</option>
                  <option value="MANAGER">Manager</option>
                  {user.role === 'OWNER' && <option value="OWNER">Super Admin</option>}
                </select>
              </div>
              <div>
                <label htmlFor="st-branch" className="block text-xs font-medium text-slate-700 mb-1">
                  Assigned Branch
                </label>
                <select
                  id="st-branch"
                  value={staffBranchId}
                  disabled={staffRole === 'OWNER' && user.role === 'OWNER'}
                  onChange={(e) => setStaffBranchId(Number(e.target.value))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white disabled:bg-slate-100 disabled:text-slate-500"
                >
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <label className="inline-flex items-center gap-2 text-xs text-slate-600 select-none cursor-pointer">
              <input
                id="st-force-pw"
                type="checkbox"
                checked={requirePasswordChange}
                onChange={(e) => setRequirePasswordChange(e.target.checked)}
                className="rounded border-slate-300 text-teal-700 focus:ring-teal-600"
              />
              <span>Require password change on first login (leave unchecked to use provided credentials)</span>
            </label>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium"
              >
                Create Account &amp; Send Code
              </button>
              <span className="text-[11px] text-slate-500">
                {user.role === 'MANAGER'
                  ? 'Managers can add Manager & Cashier accounts (requires Super Admin approval).'
                  : 'Requires 6-digit email verification before first sign-in.'}
              </span>
            </div>
          </form>

          {/* Pending Approvals Queue for Super Admin */}
          {user.role === 'OWNER' && staff.some((u) => u.approvalStatus === 'PENDING') && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-950">
                  <UserCheck className="w-4 h-4 text-amber-700" />
                  <span>
                    Pending Account Approvals (
                    {staff.filter((u) => u.approvalStatus === 'PENDING').length})
                  </span>
                </div>
                <span className="text-[11px] text-amber-800">Super Admin Review</span>
              </div>
              <div className="divide-y divide-amber-200/70">
                {staff
                  .filter((u) => u.approvalStatus === 'PENDING')
                  .map((pendingUser) => {
                    const branchLabel =
                      branches.find((b) => pendingUser.branchIds.includes(b.id))?.name ??
                      'Unassigned';
                    return (
                      <div
                        key={pendingUser.id}
                        className="py-2.5 first:pt-0 last:pb-0 flex flex-wrap items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-slate-900 truncate">
                            {pendingUser.fullName}{' '}
                            <span className="text-xs font-medium text-amber-900">
                              ({formatRoleDisplay(pendingUser.role)})
                            </span>
                          </div>
                          <div className="text-xs text-slate-600 truncate">
                            {pendingUser.email} · {branchLabel} ·{' '}
                            {pendingUser.emailVerified ? 'Email verified' : 'Email unverified'}
                          </div>
                        </div>
                        <div className="inline-flex items-center gap-1.5 shrink-0">
                          {!pendingUser.emailVerified && (
                            <button
                              type="button"
                              onClick={() => handleApproveUser(pendingUser, true)}
                              className="px-2.5 py-1 rounded-md bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium"
                            >
                              Approve &amp; Verify
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleApproveUser(pendingUser, false)}
                            className="px-2.5 py-1 rounded-md bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium"
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRejectUser(pendingUser)}
                            className="px-2.5 py-1 rounded-md border border-red-200 bg-white hover:bg-red-50 text-red-700 text-xs font-medium"
                          >
                            Reject
                          </button>
                        </div>
                      </div>
                    );
                  })}
              </div>
            </div>
          )}

          <div className="divide-y divide-slate-100">
            {staff.map((u) => {
              const canResend =
                !u.emailVerified &&
                u.isActive &&
                u.approvalStatus !== 'REJECTED' &&
                (user.role === 'OWNER' || (user.role === 'MANAGER' && u.role !== 'OWNER'));
              return (
                <div key={u.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-sm">
                  <div className="min-w-0">
                    <div className="font-medium text-slate-900 truncate">{u.fullName}</div>
                    <div className="text-xs text-slate-500 truncate flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span>
                        {formatRoleDisplay(u.role)} · {u.email}
                      </span>
                      {u.emailVerified ? (
                        <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                          <MailCheck className="w-3 h-3" />
                          Verified
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-amber-700 font-medium">
                          <MailWarning className="w-3 h-3" />
                          Pending email
                        </span>
                      )}
                      {u.approvalStatus === 'PENDING' && (
                        <span className="inline-flex items-center gap-1 text-amber-800 font-semibold">
                          <Clock className="w-3 h-3" />
                          Pending approval
                        </span>
                      )}
                      {u.approvalStatus === 'REJECTED' && (
                        <span className="text-red-700 font-semibold">Declined</span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className={`text-xs font-medium mr-0.5 ${u.isActive ? 'text-emerald-700' : 'text-red-700'}`}>
                      {u.isActive ? 'Active' : 'Disabled'}
                    </span>
                    {canResend && (
                      <button
                        type="button"
                        disabled={sendingVerifUserId === u.id}
                        onClick={() => handleResendStaffVerification(u)}
                        title="Send a fresh 6-digit email verification code"
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-amber-200 bg-amber-50 hover:bg-amber-100 text-amber-900 text-xs font-medium disabled:opacity-50"
                      >
                        <Send className="w-3 h-3" />
                        <span>{sendingVerifUserId === u.id ? 'Sending...' : 'Resend'}</span>
                      </button>
                    )}
                    {user.role === 'OWNER' && !u.emailVerified && u.isActive && u.approvalStatus !== 'REJECTED' && (
                      <button
                        type="button"
                        onClick={() => handleManualVerifyEmail(u)}
                        title="Manually verify this email address"
                        className="px-2 py-1 rounded border border-teal-200 bg-teal-50 hover:bg-teal-100 text-teal-800 text-xs font-medium"
                      >
                        Verify
                      </button>
                    )}
                    {user.role === 'OWNER' && u.role !== 'OWNER' && (
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleToggleUserActive(u)}
                          className="px-2 py-1 rounded border border-slate-200 text-xs text-slate-700 hover:bg-slate-50"
                        >
                          {u.isActive ? 'Disable' : 'Enable'}
                        </button>
                        <button
                          type="button"
                          aria-label={`Sign out ${u.fullName} everywhere`}
                          title="Force sign-out all active sessions"
                          onClick={() => handleRevokeUserSessions(u)}
                          className="p-1 rounded border border-slate-200 hover:bg-amber-50 hover:border-amber-200 text-amber-700"
                        >
                          <LogOut className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Edit ${u.fullName}`}
                          title="Edit staff account"
                          onClick={() =>
                            setEditingStaff({
                              id: u.id,
                              fullName: u.fullName,
                              email: u.email,
                              role: u.role === 'MANAGER' ? 'MANAGER' : 'CASHIER',
                              branchId: u.branchIds[0] ?? branches[0]?.id ?? 0,
                              newPassword: '',
                            })
                          }
                          className="p-1 rounded border border-slate-200 hover:bg-slate-50 text-slate-600"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Delete ${u.fullName}`}
                          title="Disable or permanently delete staff account"
                          onClick={() =>
                            openDeleteModal({
                              kind: 'staff',
                              id: u.id,
                              name: u.fullName,
                              email: u.email,
                            })
                          }
                          className="p-1 rounded border border-slate-200 hover:bg-red-50 hover:border-red-200 text-red-600"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <section className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 space-y-5">
          <div className="flex items-center gap-2">
            <Tablet className="w-4 h-4 text-teal-700" />
            <h2 className="font-display text-base font-semibold text-slate-900">
              Tablet Device Registration &amp; Control
            </h2>
          </div>

          <form onSubmit={handleRegisterDevice} className="space-y-3 pb-4 border-b border-slate-200">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor="dev-branch" className="block text-xs font-medium text-slate-700 mb-1">
                  Branch
                </label>
                <select
                  id="dev-branch"
                  value={devBranchId}
                  onChange={(e) => setDevBranchId(Number(e.target.value))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                >
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="dev-code" className="block text-xs font-medium text-slate-700 mb-1">
                  Device ID
                </label>
                <input
                  id="dev-code"
                  required
                  value={devCode}
                  onChange={(e) => setDevCode(e.target.value)}
                  placeholder="TAB-CUBAO-02"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label htmlFor="dev-name" className="block text-xs font-medium text-slate-700 mb-1">
                  Device Label
                </label>
                <input
                  id="dev-name"
                  required
                  value={devName}
                  onChange={(e) => setDevName(e.target.value)}
                  placeholder="Counter Tablet 2"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
            </div>
            <button
              type="submit"
              className="px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium"
            >
              Register Tablet
            </button>
          </form>

          <div className="divide-y divide-slate-100">
            {devices.map((d) => (
              <div key={d.id} className="py-2.5 flex items-center justify-between gap-3 text-sm">
                <div className="min-w-0">
                  <div className="font-medium text-slate-900 truncate">{d.deviceName}</div>
                  <div className="text-xs text-slate-500 truncate">
                    {d.branchName} · <span className="font-mono">{d.deviceCode}</span>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span
                    className={`inline-flex items-center gap-1 text-xs font-medium ${
                      d.status === 'ACTIVE' ? 'text-emerald-700' : 'text-red-700'
                    }`}
                  >
                    {d.status === 'ACTIVE' ? (
                      <CheckCircle2 className="w-3.5 h-3.5" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5" />
                    )}
                    {d.status}
                  </span>
                  {user.role === 'OWNER' && (
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() =>
                          handleDeviceStatus(d.id, d.status === 'ACTIVE' ? 'REVOKED' : 'ACTIVE')
                        }
                        className="px-2 py-1 rounded border border-slate-200 text-xs text-slate-700 hover:bg-slate-50"
                      >
                        {d.status === 'ACTIVE' ? 'Revoke' : 'Activate'}
                      </button>
                      <button
                        type="button"
                        aria-label={`Edit ${d.deviceName}`}
                        title="Edit tablet"
                        onClick={() =>
                          setEditingDevice({
                            id: d.id,
                            branchId: d.branchId,
                            deviceCode: d.deviceCode,
                            deviceName: d.deviceName,
                          })
                        }
                        className="p-1 rounded border border-slate-200 hover:bg-slate-50 text-slate-600"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      {confirmDeleteDeviceId === d.id ? (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleDeleteDevice(d.id)}
                            className="px-2 py-1 rounded bg-red-600 hover:bg-red-700 text-white text-xs font-medium"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            aria-label="Cancel device delete"
                            onClick={() => setConfirmDeleteDeviceId(null)}
                            className="p-1 rounded border border-slate-200 text-slate-600"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          aria-label={`Delete ${d.deviceName}`}
                          title="Delete or revoke tablet"
                          onClick={() => setConfirmDeleteDeviceId(d.id)}
                          className="p-1 rounded border border-slate-200 hover:bg-red-50 hover:border-red-200 text-red-600"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* Active Web Sessions (Remote Sign-Out) */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Monitor className="w-4 h-4 text-teal-700" />
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                {user.role === 'OWNER'
                  ? `Active Web Sessions (${sessions.length})`
                  : `Your Active Web Sessions (${sessions.length})`}
              </h2>
              <p className="text-xs text-slate-500">
                {user.role === 'OWNER'
                  ? 'Monitor signed-in browsers across branches and revoke lost or unattended sessions.'
                  : 'Review browsers signed in to your account and sign out other devices.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleLogoutOtherSessions}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-medium text-slate-700"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign out my other devices</span>
          </button>
        </div>
        <div className="divide-y divide-slate-100">
          {sessions.length === 0 ? (
            <div className="p-5 text-sm text-slate-500">No active web sessions found.</div>
          ) : (
            sessions.map((s) => (
              <div
                key={s.id}
                className="px-5 py-3 flex flex-wrap items-center justify-between gap-3 text-sm"
              >
                <div className="min-w-0">
                  <div className="font-medium text-slate-900 flex items-center gap-2">
                    <span className="truncate">{s.userFullName}</span>
                    <span className="text-[11px] font-mono text-slate-500">
                      {formatRoleDisplay(s.userRole)}
                    </span>
                    {s.isCurrent && (
                      <span className="text-[11px] font-semibold text-emerald-700">
                        · Current session
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5 truncate">
                    {formatBrowserLabel(s.userAgent)} · IP{' '}
                    <span className="font-mono">{s.ipAddress || 'local'}</span> · Last active{' '}
                    <span className="tabular-nums">{s.lastActiveAt}</span>
                  </div>
                </div>
                {!s.isCurrent && (
                  <button
                    type="button"
                    onClick={() => handleRevokeSession(s.id)}
                    className="px-2.5 py-1 rounded border border-red-200 hover:bg-red-50 text-red-700 text-xs font-medium shrink-0"
                  >
                    Revoke
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      </section>

      {editingBranch && (
        <div role="dialog" aria-modal="true" aria-label="Edit Branch" className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl shadow-xl w-full max-w-md p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-display text-base font-semibold text-slate-900">Edit Branch</h3>
              <button type="button" onClick={() => setEditingBranch(null)} className="p-1 rounded text-slate-500 hover:bg-slate-100">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveBranchEdit} className="space-y-3">
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label htmlFor="eb-code" className="block text-xs font-medium text-slate-700 mb-1">Code</label>
                  <input id="eb-code" required minLength={2} maxLength={24} value={editingBranch.code} onChange={(e) => setEditingBranch({ ...editingBranch, code: e.target.value.toUpperCase() })} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-mono" />
                </div>
                <div className="col-span-2">
                  <label htmlFor="eb-name" className="block text-xs font-medium text-slate-700 mb-1">Branch Name</label>
                  <input id="eb-name" required value={editingBranch.name} onChange={(e) => setEditingBranch({ ...editingBranch, name: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm" />
                </div>
              </div>
              <div>
                <label htmlFor="eb-addr" className="block text-xs font-medium text-slate-700 mb-1">Address</label>
                <input id="eb-addr" required value={editingBranch.address} onChange={(e) => setEditingBranch({ ...editingBranch, address: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="eb-phone" className="block text-xs font-medium text-slate-700 mb-1">Contact Phone</label>
                  <input id="eb-phone" value={editingBranch.contactPhone} onChange={(e) => setEditingBranch({ ...editingBranch, contactPhone: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm" />
                </div>
                <div>
                  <label htmlFor="eb-status" className="block text-xs font-medium text-slate-700 mb-1">Status</label>
                  <select id="eb-status" value={editingBranch.status} onChange={(e) => setEditingBranch({ ...editingBranch, status: e.target.value as 'ACTIVE' | 'PAUSED' | 'CLOSED' })} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white">
                    <option value="ACTIVE">Active</option>
                    <option value="PAUSED">Paused</option>
                    <option value="CLOSED">Closed</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="eb-model" className="block text-xs font-medium text-slate-700 mb-1">Inventory Model</label>
                  <select id="eb-model" value={editingBranch.inventoryModel} onChange={(e) => setEditingBranch({ ...editingBranch, inventoryModel: e.target.value as 'CENTRAL_AND_BRANCH' | 'BRANCH_ONLY' })} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white">
                    <option value="CENTRAL_AND_BRANCH">Central + Branch</option>
                    <option value="BRANCH_ONLY">Branch Only</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="eb-mgr" className="block text-xs font-medium text-slate-700 mb-1">Branch Manager</label>
                  <select id="eb-mgr" value={editingBranch.managerUserId ?? ''} onChange={(e) => setEditingBranch({ ...editingBranch, managerUserId: e.target.value ? Number(e.target.value) : null })} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white">
                    <option value="">Unassigned</option>
                    {staff
                      .filter((u) => u.isActive && (u.role === 'MANAGER' || u.role === 'OWNER'))
                      .map((u) => (
                        <option key={u.id} value={u.id}>{u.fullName}</option>
                      ))}
                  </select>
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button type="button" onClick={() => setEditingBranch(null)} className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700">Cancel</button>
                <button type="submit" className="px-4 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium">Save Branch</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {editingStaff && (
        <div role="dialog" aria-modal="true" aria-label="Edit Staff Account" className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl shadow-xl w-full max-w-md p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-display text-base font-semibold text-slate-900">Edit Staff Account</h3>
              <button type="button" onClick={() => setEditingStaff(null)} className="p-1 rounded text-slate-500 hover:bg-slate-100">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveStaffEdit} className="space-y-3">
              <div>
                <label htmlFor="es-name" className="block text-xs font-medium text-slate-700 mb-1">Full Name</label>
                <input id="es-name" required value={editingStaff.fullName} onChange={(e) => setEditingStaff({ ...editingStaff, fullName: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm" />
              </div>
              <div>
                <label htmlFor="es-email" className="block text-xs font-medium text-slate-700 mb-1">Email Address</label>
                <input id="es-email" type="email" required value={editingStaff.email} onChange={(e) => setEditingStaff({ ...editingStaff, email: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm" />
                <p className="text-[11px] text-slate-500 mt-0.5">Changing email resets verification and sends a new 6-digit code.</p>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="es-role" className="block text-xs font-medium text-slate-700 mb-1">Role</label>
                  <select id="es-role" value={editingStaff.role} onChange={(e) => setEditingStaff({ ...editingStaff, role: e.target.value as 'MANAGER' | 'CASHIER' })} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white">
                    <option value="CASHIER">Cashier</option>
                    <option value="MANAGER">Manager</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="es-br" className="block text-xs font-medium text-slate-700 mb-1">Assigned Branch</label>
                  <select id="es-br" value={editingStaff.branchId} onChange={(e) => setEditingStaff({ ...editingStaff, branchId: Number(e.target.value) })} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white">
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>{b.name}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label htmlFor="es-pw" className="block text-xs font-medium text-slate-700 mb-1">New Password (leave blank to keep current)</label>
                <input id="es-pw" type="password" minLength={8} value={editingStaff.newPassword} onChange={(e) => setEditingStaff({ ...editingStaff, newPassword: e.target.value })} placeholder="••••••••" className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm" />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button type="button" onClick={() => setEditingStaff(null)} className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700">Cancel</button>
                <button type="submit" className="px-4 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium">Save Staff</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {editingDevice && (
        <div role="dialog" aria-modal="true" aria-label="Edit Tablet Device" className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl shadow-xl w-full max-w-md p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-display text-base font-semibold text-slate-900">Edit Registered Tablet</h3>
              <button type="button" onClick={() => setEditingDevice(null)} className="p-1 rounded text-slate-500 hover:bg-slate-100">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveDeviceEdit} className="space-y-3">
              <div>
                <label htmlFor="ed-br" className="block text-xs font-medium text-slate-700 mb-1">Branch</label>
                <select id="ed-br" value={editingDevice.branchId} onChange={(e) => setEditingDevice({ ...editingDevice, branchId: Number(e.target.value) })} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white">
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="ed-code" className="block text-xs font-medium text-slate-700 mb-1">Device ID</label>
                  <input id="ed-code" required value={editingDevice.deviceCode} onChange={(e) => setEditingDevice({ ...editingDevice, deviceCode: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-mono" />
                </div>
                <div>
                  <label htmlFor="ed-name" className="block text-xs font-medium text-slate-700 mb-1">Device Label</label>
                  <input id="ed-name" required value={editingDevice.deviceName} onChange={(e) => setEditingDevice({ ...editingDevice, deviceName: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm" />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button type="button" onClick={() => setEditingDevice(null)} className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700">Cancel</button>
                <button type="submit" className="px-4 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium">Save Tablet</button>
              </div>
            </form>
          </div>
        </div>
      )}
      {deleteTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={
            deleteTarget.kind === 'branch'
              ? `Remove Branch ${deleteTarget.name}`
              : `Remove Staff Account ${deleteTarget.name}`
          }
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
        >
          <div className="bg-white border border-slate-200 rounded-xl shadow-xl w-full max-w-lg p-5 space-y-4">
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
              <div className="flex items-start gap-2.5">
                <div className="p-2 rounded-lg bg-red-50 text-red-600 shrink-0 mt-0.5">
                  <AlertTriangle className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="font-display text-base font-semibold text-slate-900">
                    {deleteTarget.kind === 'branch'
                      ? `${t('br.removeStore')}: ${deleteTarget.name}`
                      : `${t('br.removeStaff')}: ${deleteTarget.name}`}
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {deleteTarget.kind === 'branch'
                      ? `${deleteTarget.code}`
                      : `${deleteTarget.email}`}
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label={t('common.close')}
                disabled={deletingTarget}
                onClick={() => {
                  setDeleteTarget(null);
                  setForceConfirmText('');
                }}
                className="p-1 rounded text-slate-500 hover:bg-slate-100 disabled:opacity-50"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Automatic Backup Assurance */}
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-3 flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex items-start gap-2 text-xs text-emerald-900 min-w-0 flex-1">
                <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                <span>
                  <strong>{t('br.autoBackupTitle')}</strong> {t('br.autoBackupBody')}
                </span>
              </div>
              <button
                type="button"
                disabled={downloadingBackup || deletingTarget}
                onClick={handleDownloadFullBackup}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-emerald-300 bg-white hover:bg-emerald-50 text-emerald-800 text-xs font-medium shrink-0 disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{downloadingBackup ? '...' : t('br.downloadBackupFirst')}</span>
              </button>
            </div>

            {/* Option 1: Safe Pause / Disable */}
            <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3.5 flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-slate-900">
                  {deleteTarget.kind === 'branch'
                    ? t('br.opt1Branch')
                    : t('br.opt1Staff')}
                </div>
                <p className="text-xs text-slate-600 mt-0.5">
                  {deleteTarget.kind === 'branch'
                    ? t('br.opt1BranchBody')
                    : t('br.opt1StaffBody')}
                </p>
              </div>
              <button
                type="button"
                disabled={deletingTarget}
                onClick={() => handleConfirmDelete(false)}
                className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-xs font-medium shrink-0 disabled:opacity-50"
              >
                {deletingTarget
                  ? '...'
                  : deleteTarget.kind === 'branch'
                    ? t('br.opt1Branch').replace(/^[^:]+:\s*/, '')
                    : t('br.opt1Staff').replace(/^[^:]+:\s*/, '')}
              </button>
            </div>

            {/* Option 2: Permanent Force Delete */}
            <div className="rounded-lg border border-red-200 bg-red-50/60 p-3.5 space-y-3">
              <div>
                <div className="text-xs font-semibold text-red-900">
                  {t('br.opt2Title')}
                </div>
                <p className="text-xs text-red-800 mt-0.5">
                  {deleteTarget.kind === 'branch'
                    ? t('br.opt2BranchBody')
                    : t('br.opt2StaffBody')}
                </p>
              </div>
              <div>
                <label
                  htmlFor="force-delete-confirm"
                  className="block text-xs font-medium text-red-900 mb-1"
                >
                  {t('br.typeDelete')}
                </label>
                <input
                  id="force-delete-confirm"
                  type="text"
                  autoComplete="off"
                  value={forceConfirmText}
                  onChange={(e) => setForceConfirmText(e.target.value)}
                  placeholder="DELETE"
                  className="w-full px-3 py-2 border border-red-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-red-500"
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={deletingTarget}
                  onClick={() => {
                    setDeleteTarget(null);
                    setForceConfirmText('');
                  }}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 disabled:opacity-50"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  disabled={deletingTarget || forceConfirmText.trim() !== 'DELETE'}
                  onClick={() => handleConfirmDelete(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{deletingTarget ? '...' : t('br.forceDeleteBtn')}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
        </>
      )}
    </div>
  );
}
