import React, { useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import {
  ShieldCheck,
  Lock,
  ArrowRight,
  AlertCircle,
  Building2,
  MailCheck,
  RefreshCw,
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  ChevronDown,
  ChevronUp,
  Clock,
  Check,
  UserPlus,
  LogIn,
} from 'lucide-react';
import { signInWithPopup } from 'firebase/auth';
import {
  ApiError,
  apiRequest,
  setAuthToken,
  type AuthStatusResponse,
  type BootstrapOwnerResponse,
  type LoginResponse,
  type VerifyEmailResponse,
} from '../lib/api.ts';
import { auth, googleAuthProvider } from '../lib/firebase.ts';
import { useLanguage } from '../lib/i18n.tsx';
import { formatRoleDisplay, type AuthUser, type UserRole } from '../shared/types.ts';

function isPrivateLanHost(hostname: string): boolean {
  if (!hostname || hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1') {
    return false;
  }
  if (hostname.endsWith('.local')) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  const m172 = /^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(hostname);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

interface AuthScreenProps {
  status: AuthStatusResponse;
  onAuthenticated: (user: AuthUser) => void;
  onRefreshStatus: () => void;
}

interface PendingVerificationState {
  email: string;
  role?: UserRole;
  deliveryMode?: string;
  warning?: string;
  expiresAt?: string;
  pendingApproval?: boolean;
}

interface PendingApprovalState {
  email: string;
  role?: UserRole;
  message: string;
}

interface PasswordResetState {
  step: 'request' | 'confirm';
  email: string;
  token?: string;
  warning?: string;
  deliveryMode?: string;
}

const LAST_EMAIL_STORAGE_KEY = 'roletang_swerte_last_email';

const DEMO_ACCOUNTS = [
  {
    label: 'Super Admin (All Branches)',
    email: 'owner@roletangswerte.local',
    roleNote: 'Approvals, full remote control, financials & permits',
  },
  {
    label: 'Cubao Manager',
    email: 'manager.cubao@roletangswerte.local',
    roleNote: 'Create branch accounts, manage Cubao Main Store',
  },
  {
    label: 'Cubao Cashier',
    email: 'cashier.cubao@roletangswerte.local',
    roleNote: 'Counter POS, Roleta wheel & prize redemptions',
  },
  {
    label: 'Marikina Manager',
    email: 'manager.marikina@roletangswerte.local',
    roleNote: 'Scoped to Marikina Hub (Permit pending)',
  },
];

function formatCountdown(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function evaluatePasswordStrength(pw: string) {
  const checks = {
    length: pw.length >= 8,
    mixedCase: /[a-z]/.test(pw) && /[A-Z]/.test(pw),
    number: /\d/.test(pw),
    symbol: /[^A-Za-z0-9]/.test(pw),
  };
  const score = Object.values(checks).filter(Boolean).length;
  const label =
    pw.length === 0
      ? ''
      : score <= 1
        ? 'Weak'
        : score === 2
          ? 'Fair'
          : score === 3
            ? 'Good'
            : 'Strong';
  const barColor =
    score <= 1
      ? 'bg-red-500'
      : score === 2
        ? 'bg-amber-500'
        : score === 3
          ? 'bg-teal-500'
          : 'bg-emerald-600';
  const textColor =
    score <= 1
      ? 'text-red-700'
      : score === 2
        ? 'text-amber-700'
        : score === 3
          ? 'text-teal-700'
          : 'text-emerald-700';
  return { checks, score, label, barColor, textColor };
}

function PasswordStrengthMeter({ password }: { password: string }) {
  if (!password) return null;
  const { checks, score, label, barColor, textColor } = evaluatePasswordStrength(password);
  return (
    <div className="mt-2 space-y-1.5" aria-live="polite">
      <div className="flex items-center justify-between gap-2">
        <div className="grid grid-cols-4 gap-1 flex-1">
          {[1, 2, 3, 4].map((idx) => (
            <div
              key={idx}
              className={`h-1.5 rounded-full transition-colors ${
                score >= idx ? barColor : 'bg-slate-200'
              }`}
            />
          ))}
        </div>
        <span className={`text-[11px] font-semibold ${textColor}`}>{label}</span>
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-slate-500">
        <span className={checks.length ? 'text-emerald-700 inline-flex items-center gap-0.5' : ''}>
          {checks.length && <Check className="w-3 h-3" />} 8+ chars
        </span>
        <span className={checks.mixedCase ? 'text-emerald-700 inline-flex items-center gap-0.5' : ''}>
          {checks.mixedCase && <Check className="w-3 h-3" />} Upper &amp; lower
        </span>
        <span className={checks.number ? 'text-emerald-700 inline-flex items-center gap-0.5' : ''}>
          {checks.number && <Check className="w-3 h-3" />} Number
        </span>
        <span className={checks.symbol ? 'text-emerald-700 inline-flex items-center gap-0.5' : ''}>
          {checks.symbol && <Check className="w-3 h-3" />} Symbol
        </span>
      </div>
    </div>
  );
}

interface OtpCodeInputProps {
  idPrefix: string;
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  label?: string;
}

function OtpCodeInput({
  idPrefix,
  value,
  onChange,
  disabled,
  label = '6-Digit Code',
}: OtpCodeInputProps) {
  const inputsRef = useRef<Array<HTMLInputElement | null>>([]);
  const digits = Array.from({ length: 6 }, (_, i) => value[i] ?? '');

  function handleDigitChange(index: number, raw: string) {
    const cleaned = raw.replace(/\D/g, '');
    if (!cleaned) {
      const next = digits.slice();
      next[index] = '';
      onChange(next.join(''));
      return;
    }
    if (cleaned.length > 1) {
      const pasted = cleaned.slice(0, 6);
      onChange(pasted);
      const focusIdx = Math.min(5, pasted.length - 1);
      inputsRef.current[focusIdx]?.focus();
      return;
    }
    const next = digits.slice();
    next[index] = cleaned;
    onChange(next.join(''));
    if (index < 5) {
      inputsRef.current[index + 1]?.focus();
    }
  }

  function handleKeyDown(index: number, e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Backspace' && !digits[index] && index > 0) {
      e.preventDefault();
      const next = digits.slice();
      next[index - 1] = '';
      onChange(next.join(''));
      inputsRef.current[index - 1]?.focus();
    } else if (e.key === 'ArrowLeft' && index > 0) {
      e.preventDefault();
      inputsRef.current[index - 1]?.focus();
    } else if (e.key === 'ArrowRight' && index < 5) {
      e.preventDefault();
      inputsRef.current[index + 1]?.focus();
    }
  }

  function handlePaste(e: React.ClipboardEvent<HTMLInputElement>) {
    e.preventDefault();
    const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
    if (!pasted) return;
    onChange(pasted);
    const focusIdx = Math.min(5, pasted.length - 1);
    inputsRef.current[focusIdx]?.focus();
  }

  return (
    <div>
      <label htmlFor={`${idPrefix}-0`} className="block text-sm font-medium text-slate-700 mb-2">
        {label}
      </label>
      <div className="grid grid-cols-6 gap-2 sm:gap-2.5" role="group" aria-label={label}>
        {digits.map((digit, index) => (
          <input
            key={index}
            ref={(el) => {
              inputsRef.current[index] = el;
            }}
            id={`${idPrefix}-${index}`}
            type="text"
            inputMode="numeric"
            autoComplete={index === 0 ? 'one-time-code' : 'off'}
            aria-label={`Digit ${index + 1} of 6`}
            maxLength={6}
            disabled={disabled}
            value={digit}
            onChange={(e) => handleDigitChange(index, e.target.value)}
            onKeyDown={(e) => handleKeyDown(index, e)}
            onPaste={handlePaste}
            onFocus={(e) => e.currentTarget.select()}
            className="h-12 sm:h-14 w-full rounded-xl border border-slate-300 bg-white text-center font-mono tabular-nums text-xl sm:text-2xl font-bold text-slate-900 shadow-xs focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/25 disabled:bg-slate-100 transition-colors"
          />
        ))}
      </div>
    </div>
  );
}

function loadSavedEmail(): string {
  try {
    return window.localStorage.getItem(LAST_EMAIL_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

function parseInitialAuthRoute(savedEmail: string): {
  authTab: 'login' | 'register';
  pendingVerification: PendingVerificationState | null;
  passwordReset: PasswordResetState | null;
} {
  if (typeof window === 'undefined') {
    return { authTab: 'login', pendingVerification: null, passwordReset: null };
  }
  const path = window.location.pathname.replace(/\/+$/, '') || '/';
  const params = new URLSearchParams(window.location.search);
  const queryEmail = (params.get('email') || '').trim().toLowerCase();
  const queryToken = (params.get('token') || '').trim();

  if (path === '/register') {
    return { authTab: 'register', pendingVerification: null, passwordReset: null };
  }
  if (path === '/verify-email') {
    return {
      authTab: 'login',
      pendingVerification: { email: queryEmail || savedEmail },
      passwordReset: null,
    };
  }
  if (path === '/forgot-password') {
    return {
      authTab: 'login',
      pendingVerification: null,
      passwordReset: { step: 'request', email: queryEmail || savedEmail },
    };
  }
  if (path === '/reset-password') {
    return {
      authTab: 'login',
      pendingVerification: null,
      passwordReset: {
        step: 'confirm',
        email: queryEmail || savedEmail,
        token: queryToken || undefined,
      },
    };
  }
  return { authTab: 'login', pendingVerification: null, passwordReset: null };
}

export function AuthScreen({ status, onAuthenticated, onRefreshStatus }: AuthScreenProps) {
  const { t } = useLanguage();
  const initialSavedEmail = typeof window !== 'undefined' ? loadSavedEmail() : '';
  const initialRoute = parseInitialAuthRoute(initialSavedEmail);
  const publicBranches = status.publicBranches ?? [];

  const [authTab, setAuthTab] = useState<'login' | 'register'>(initialRoute.authTab);
  const [email, setEmail] = useState(initialSavedEmail);
  const [rememberEmail, setRememberEmail] = useState(Boolean(initialSavedEmail));
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [capsLockOn, setCapsLockOn] = useState(false);

  // Registration form fields
  const [regName, setRegName] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regBranchId, setRegBranchId] = useState<number>(publicBranches[0]?.id ?? 0);
  const [regPassword, setRegPassword] = useState('');
  const [regConfirmPassword, setRegConfirmPassword] = useState('');
  const [showRegPassword, setShowRegPassword] = useState(false);

  // Bootstrap fields
  const [fullName, setFullName] = useState('');
  const [businessName, setBusinessName] = useState('Roletang Swerte');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showDemoDrawer, setShowDemoDrawer] = useState(false);

  // Account lockout countdown (seconds)
  const [lockoutSeconds, setLockoutSeconds] = useState(0);

  // Sub-flows
  const [pendingVerification, setPendingVerification] = useState<PendingVerificationState | null>(
    initialRoute.pendingVerification
  );
  const [verificationCode, setVerificationCode] = useState('');
  const [resendCooldown, setResendCooldown] = useState(0);
  const [resending, setResending] = useState(false);

  const [pendingApproval, setPendingApproval] = useState<PendingApprovalState | null>(null);

  const [passwordReset, setPasswordReset] = useState<PasswordResetState | null>(
    initialRoute.passwordReset
  );
  const [resetCode, setResetCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);

  const [forcePasswordUser, setForcePasswordUser] = useState<AuthUser | null>(null);
  // Sync deep-linkable auth paths on browser back/forward
  useEffect(() => {
    if (typeof window === 'undefined') return;
    function handlePopState() {
      const next = parseInitialAuthRoute(loadSavedEmail());
      setPendingApproval(null);
      setAuthTab(next.authTab);
      setPendingVerification(next.pendingVerification);
      setPasswordReset(next.passwordReset);
    }
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || status.needsOwnerBootstrap) {
      return;
    }
    const currentPath = window.location.pathname.replace(/\/+$/, '') || '/';
    const knownPaths = new Set([
      '/',
      '/login',
      '/register',
      '/verify-email',
      '/forgot-password',
      '/reset-password',
    ]);
    if (!knownPaths.has(currentPath)) return;

    let desiredPath = '/login';
    if (passwordReset) {
      desiredPath = passwordReset.step === 'confirm' ? '/reset-password' : '/forgot-password';
    } else if (pendingVerification) {
      desiredPath = '/verify-email';
    } else if (authTab === 'register') {
      desiredPath = '/register';
    }

    if (desiredPath === '/reset-password' && passwordReset?.token) {
      if (currentPath !== '/reset-password') {
        const qs = new URLSearchParams({ token: passwordReset.token });
        if (passwordReset.email) qs.set('email', passwordReset.email);
        window.history.replaceState(null, '', `/reset-password?${qs.toString()}`);
      }
      return;
    }

    if (currentPath !== desiredPath) {
      window.history.replaceState(null, '', desiredPath);
    }
  }, [authTab, passwordReset, pendingVerification, status.needsOwnerBootstrap]);

  useEffect(() => {
    if (regBranchId === 0 && publicBranches.length > 0) {
      setRegBranchId(publicBranches[0].id);
    }
  }, [publicBranches, regBranchId]);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResendCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldown]);

  useEffect(() => {
    if (lockoutSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setLockoutSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [lockoutSeconds]);

  function persistRememberedEmail(value: string, shouldRemember: boolean) {
    try {
      if (shouldRemember && value.trim()) {
        window.localStorage.setItem(LAST_EMAIL_STORAGE_KEY, value.trim().toLowerCase());
      } else {
        window.localStorage.removeItem(LAST_EMAIL_STORAGE_KEY);
      }
    } catch {
      // Ignore storage failures in private browsing
    }
  }

  function handleCapsCheck(e: React.KeyboardEvent<HTMLInputElement>) {
    setCapsLockOn(e.getModifierState('CapsLock'));
  }

  function completeSessionOrRequirePasswordChange(token: string, user: AuthUser) {
    setAuthToken(token);
    if (user.mustChangePassword) {
      setPendingVerification(null);
      setPasswordReset(null);
      setPendingApproval(null);
      setForcePasswordUser(user);
      setNewPassword('');
      setConfirmNewPassword('');
      setError(null);
      setNotice('Please set a personal password before accessing your workspace.');
      return;
    }
    onAuthenticated(user);
  }

  async function handleGoogleSignIn(options?: { branchId?: number }) {
    setError(null);
    setNotice(null);
    setLoading(true);
    try {
      const credential = await signInWithPopup(auth, googleAuthProvider);
      const idToken = await credential.user.getIdToken();
      const payload: { branchId?: number } = {};
      if (options?.branchId && options.branchId > 0) {
        payload.branchId = options.branchId;
      }
      const res = await fetch('/api/auth/google', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as {
        token?: string;
        user?: AuthUser;
        pendingApproval?: boolean;
        email?: string;
        role?: UserRole;
        message?: string;
        error?: string;
      };
      if (!res.ok) {
        setError(data.error || 'Unable to sign in with Google.');
        return;
      }
      if (data.pendingApproval) {
        setPendingVerification(null);
        setPendingApproval({
          email: data.email || credential.user.email || '',
          role: data.role,
          message:
            data.message ||
            'Your Gmail account is verified by Google and awaiting Super Admin approval.',
        });
        return;
      }
      if (data.token && data.user) {
        setPendingVerification(null);
        completeSessionOrRequirePasswordChange(data.token, data.user);
      } else {
        setError('Sign-in succeeded, but no active session was returned.');
      }
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        return;
      }
      if (code === 'auth/popup-blocked') {
        setError('Popup was blocked by your browser. Please allow popups and try again.');
        return;
      }
      if (code === 'auth/unauthorized-domain') {
        const host = typeof window !== 'undefined' ? window.location.hostname : 'this address';
        const projectId = auth.app.options.projectId;
        const projectHint = projectId ? ` (project: ${projectId})` : '';
        const isLan = isPrivateLanHost(host);
        setError(
          isLan
            ? `Google Sign-In is blocked by Firebase on local Wi-Fi IP "${host}" because it is not on your Authorized domains list${projectHint}. Sign in with Email & Password above (works on every branch device), add "${host}" in Firebase Console → Authentication → Settings → Authorized domains, or use your shared HTTPS URL.`
            : `Google Sign-In is not yet authorized for "${host}"${projectHint}. Sign in with Email & Password above, or add "${host}" under Firebase Console → Authentication → Settings → Authorized domains.`
        );
        return;
      }
      if (code === 'auth/operation-not-allowed') {
        setError(
          'Google Sign-In is disabled in Firebase Console. Enable the Google provider under Authentication → Sign-in method, or sign in with email and password above.'
        );
        return;
      }
      setError(err instanceof Error ? err.message : 'Unable to sign in with Google.');
    } finally {
      setLoading(false);
    }
  }

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    if (lockoutSeconds > 0) return;
    setError(null);
    setNotice(null);
    setLoading(true);
    try {
      persistRememberedEmail(email, rememberEmail);
      const res = await apiRequest<LoginResponse>('/api/auth/login', {
        method: 'POST',
        body: { email, password, rememberMe: rememberEmail },
      });
      setLockoutSeconds(0);
      completeSessionOrRequirePasswordChange(res.token, res.user);
    } catch (err) {
      if (err instanceof ApiError && err.status === 423 && err.data?.accountLocked) {
        const secs =
          typeof err.data.retryAfterSeconds === 'number' ? err.data.retryAfterSeconds : 900;
        setLockoutSeconds(secs);
        setError(err.message);
        return;
      }
      if (err instanceof ApiError && err.status === 403 && err.data?.requiresEmailVerification) {
        const targetEmail =
          typeof err.data.email === 'string' ? err.data.email : email.trim().toLowerCase();
        setPendingVerification({
          email: targetEmail,
          role: err.data.role as UserRole | undefined,
          deliveryMode:
            typeof err.data.deliveryMode === 'string' ? err.data.deliveryMode : undefined,
          warning: typeof err.data.warning === 'string' ? err.data.warning : undefined,
          expiresAt: typeof err.data.expiresAt === 'string' ? err.data.expiresAt : undefined,
        });
        setVerificationCode('');
        setResendCooldown(30);
        setNotice(
          err.data.deliveryMode === 'gmail' || err.data.deliveryMode === 'smtp'
            ? `A 6-digit verification code was sent to ${targetEmail}.`
            : `Verify ${targetEmail} using the code in your inbox or click Continue with Google.`
        );
        return;
      }
      if (err instanceof ApiError && err.status === 403 && err.data?.pendingApproval) {
        setPendingApproval({
          email:
            typeof err.data.email === 'string' ? err.data.email : email.trim().toLowerCase(),
          role: err.data.role as UserRole | undefined,
          message: err.message,
        });
        return;
      }
      setError(err instanceof Error ? err.message : 'Unable to sign in.');
    } finally {
      setLoading(false);
    }
  }

  async function handleRegister(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (regPassword.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (regPassword !== regConfirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    if (!regBranchId) {
      setError('Please select a branch for your account.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<BootstrapOwnerResponse>('/api/auth/register', {
        method: 'POST',
        body: {
          fullName: regName.trim(),
          email: regEmail.trim().toLowerCase(),
          password: regPassword,
          role: 'MANAGER',
          branchId: regBranchId,
        },
      });
      setEmail(res.email);
      setRegName('');
      setRegEmail('');
      setRegPassword('');
      setRegConfirmPassword('');
      setPendingVerification({
        email: res.email,
        role: res.role,
        deliveryMode: res.deliveryMode,
        warning: res.warning,
        expiresAt: res.expiresAt,
        pendingApproval: true,
      });
      setVerificationCode('');
      setResendCooldown(30);
      setNotice(
        res.message ||
          'Account registered! Verify your email next, then wait for Super Admin approval.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to register account.');
    } finally {
      setLoading(false);
    }
  }

  async function handleBootstrapOwner(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setLoading(true);
    try {
      const res = await apiRequest<BootstrapOwnerResponse>('/api/auth/bootstrap-owner', {
        method: 'POST',
        body: { email, fullName, password, businessName },
      });
      onRefreshStatus();
      if (res.requiresEmailVerification) {
        setPendingVerification({
          email: res.email,
          role: res.role,
          deliveryMode: res.deliveryMode,
          warning: res.warning,
          expiresAt: res.expiresAt,
        });
        setVerificationCode('');
        setResendCooldown(30);
        setNotice(
          res.message ||
            'Super Admin account created. Enter the 6-digit verification code to activate access.'
        );
        return;
      }
      if (res.token && res.user) {
        completeSessionOrRequirePasswordChange(res.token, res.user);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to initialize Super Admin account.');
    } finally {
      setLoading(false);
    }
  }

  async function handleVerifyEmail(e: React.FormEvent) {
    e.preventDefault();
    if (!pendingVerification) return;
    setError(null);
    setNotice(null);
    const cleaned = verificationCode.replace(/\D/g, '').slice(0, 6);
    if (cleaned.length !== 6) {
      setError('Please enter all 6 digits of your verification code.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<VerifyEmailResponse>('/api/auth/verify-email', {
        method: 'POST',
        body: {
          email: pendingVerification.email.trim().toLowerCase(),
          code: cleaned,
        },
      });
      setVerificationCode('');
      if (res.pendingApproval) {
        setPendingVerification(null);
        setPendingApproval({
          email: res.email || pendingVerification.email,
          role: res.role || pendingVerification.role,
          message:
            res.message ||
            'Email verified! Your account is now waiting for Super Admin approval before you can sign in.',
        });
        return;
      }
      if (res.token && res.user) {
        persistRememberedEmail(res.user.email, rememberEmail);
        completeSessionOrRequirePasswordChange(res.token, res.user);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setLoading(false);
    }
  }

  async function handleResendVerificationCode() {
    if (!pendingVerification || !pendingVerification.email.trim()) {
      setError('Enter your email address first.');
      return;
    }
    setError(null);
    setNotice(null);
    setResending(true);
    try {
      const res = await apiRequest<{
        ok: boolean;
        message: string;
        deliveryMode?: string;
        expiresAt?: string;
        warning?: string;
      }>('/api/auth/resend-verification', {
        method: 'POST',
        body: { email: pendingVerification.email.trim().toLowerCase() },
      });
      setPendingVerification((prev) =>
        prev
          ? {
              ...prev,
              deliveryMode: res.deliveryMode ?? prev.deliveryMode,
              expiresAt: res.expiresAt ?? prev.expiresAt,
              warning: res.warning,
            }
          : prev
      );
      setNotice(res.message);
      setResendCooldown(30);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to resend verification code.');
    } finally {
      setResending(false);
    }
  }

  async function handleRequestPasswordReset(e?: React.FormEvent) {
    if (e) e.preventDefault();
    if (!passwordReset || !passwordReset.email.trim()) {
      setError('Please enter your account email address.');
      return;
    }
    setError(null);
    setNotice(null);
    setLoading(true);
    try {
      const targetEmail = passwordReset.email.trim().toLowerCase();
      const res = await apiRequest<{
        ok: boolean;
        message: string;
        deliveryMode?: string;
        warning?: string;
      }>('/api/auth/forgot-password', {
        method: 'POST',
        body: { email: targetEmail },
      });
      setPasswordReset({
        step: 'confirm',
        email: targetEmail,
        deliveryMode: res.deliveryMode,
        warning: res.warning,
      });
      setResetCode('');
      setNewPassword('');
      setConfirmNewPassword('');
      setResendCooldown(30);
      setNotice(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to request password reset.');
    } finally {
      setLoading(false);
    }
  }

  async function handleConfirmPasswordReset(e: React.FormEvent) {
    e.preventDefault();
    if (!passwordReset) return;
    setError(null);
    setNotice(null);
    const hasLinkToken = Boolean(passwordReset.token && passwordReset.token.trim().length > 0);
    const cleaned = resetCode.replace(/\D/g, '').slice(0, 6);
    if (!hasLinkToken && cleaned.length !== 6) {
      setError('Please enter all 6 digits of your reset code.');
      return;
    }
    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters.');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setError('Passwords do not match.');
      return;
    }
    setLoading(true);
    try {
      const body = hasLinkToken
        ? { token: passwordReset.token!.trim(), newPassword }
        : {
            email: passwordReset.email.trim().toLowerCase(),
            code: cleaned,
            newPassword,
          };
      const res = await apiRequest<{ ok: boolean; message: string }>('/api/auth/reset-password', {
        method: 'POST',
        body,
      });
      if (passwordReset.email.trim()) {
        setEmail(passwordReset.email.trim().toLowerCase());
      }
      setPassword('');
      setLockoutSeconds(0);
      setPasswordReset(null);
      setAuthTab('login');
      setResetCode('');
      setNewPassword('');
      setConfirmNewPassword('');
      if (typeof window !== 'undefined') {
        window.history.replaceState(null, '', '/login');
      }
      setNotice(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reset password.');
    } finally {
      setLoading(false);
    }
  }

  async function handleForcePasswordChange(e: React.FormEvent) {
    e.preventDefault();
    if (!forcePasswordUser) return;
    setError(null);
    setNotice(null);
    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters.');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setError('Passwords do not match.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<{ ok: boolean; user: AuthUser }>('/api/auth/change-password', {
        method: 'POST',
        body: { newPassword },
      });
      setForcePasswordUser(null);
      setNewPassword('');
      setConfirmNewPassword('');
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update password.');
    } finally {
      setLoading(false);
    }
  }

  async function handleCancelForcePasswordChange() {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // Ignore
    }
    setAuthToken(null);
    setForcePasswordUser(null);
    setNewPassword('');
    setConfirmNewPassword('');
    setPassword('');
    setError(null);
    setNotice(null);
  }

  async function handleDemoSignIn(demoEmail: string) {
    setError(null);
    setNotice(null);
    setEmail(demoEmail);
    setPassword('SwerteDemo!2026');
    setLoading(true);
    try {
      const res = await apiRequest<LoginResponse>('/api/auth/login', {
        method: 'POST',
        body: { email: demoEmail, password: 'SwerteDemo!2026' },
      });
      setLockoutSeconds(0);
      completeSessionOrRequirePasswordChange(res.token, res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Demo sign-in failed.');
    } finally {
      setLoading(false);
    }
  }

  function returnToLogin() {
    setPendingVerification(null);
    setPendingApproval(null);
    setPasswordReset(null);
    setAuthTab('login');
    setVerificationCode('');
    setResetCode('');
    setNewPassword('');
    setConfirmNewPassword('');
    setError(null);
    setNotice(null);
  }

  return (
    <div className="rs-iphone-canvas min-h-screen flex flex-col justify-center py-3 sm:py-6 lg:py-8 px-3 sm:px-6 lg:px-8">
      <div className="rs-iphone-card max-w-5xl w-full mx-auto grid grid-cols-1 lg:grid-cols-12 rounded-[16px] overflow-hidden">
        {/* Left Brand & Role Hierarchy Overview */}
        <div className="lg:col-span-5 relative overflow-hidden bg-[#24272d] text-slate-100 p-5 sm:p-7 lg:p-10 flex flex-col justify-between lg:min-h-[620px]">
          <svg
            aria-hidden="true"
            viewBox="0 0 400 400"
            className="pointer-events-none select-none absolute -bottom-28 -right-28 w-80 h-80 text-teal-500/15"
            fill="none"
          >
            <circle cx="200" cy="200" r="185" stroke="currentColor" strokeWidth="1.5" />
            <circle
              cx="200"
              cy="200"
              r="135"
              stroke="currentColor"
              strokeWidth="1"
              strokeDasharray="6 6"
            />
            <circle cx="200" cy="200" r="78" stroke="currentColor" strokeWidth="1.5" />
            <line x1="200" y1="15" x2="200" y2="385" stroke="currentColor" strokeWidth="1" />
            <line x1="15" y1="200" x2="385" y2="200" stroke="currentColor" strokeWidth="1" />
            <line x1="69" y1="69" x2="331" y2="331" stroke="currentColor" strokeWidth="1" />
            <line x1="331" y1="69" x2="69" y2="331" stroke="currentColor" strokeWidth="1" />
          </svg>

          <div className="relative z-10">
            <div className="flex items-center gap-3 mb-4 sm:mb-5 lg:mb-8">
              <div className="w-10 h-10 rounded-xl bg-teal-600 flex items-center justify-center text-white font-display font-bold text-lg shadow-xs">
                RS
              </div>
              <div>
                <h1 className="font-display text-lg font-bold tracking-tight text-white">
                  {status.businessName || 'Roletang Swerte'}
                </h1>
                <p className="text-xs text-slate-400">{t('auth.subtitle')}</p>
              </div>
            </div>

            <h2 className="font-display text-2xl sm:text-[26px] font-bold text-white leading-tight mb-3">
              {t('auth.heroTitle')}
            </h2>
            <p className="text-sm text-slate-300/90 leading-relaxed mb-4 sm:mb-5 lg:mb-8">
              {t('auth.heroBody')}
            </p>

            <div className="hidden sm:grid sm:grid-cols-3 lg:block lg:space-y-4 gap-3 border-t border-slate-800/90 pt-5 lg:pt-6 text-sm">
              <div className="flex items-start gap-3">
                <ShieldCheck className="w-5 h-5 text-teal-400 shrink-0 mt-0.5" />
                <div>
                  <div className="font-medium text-white">{t('auth.feat1Title')}</div>
                  <p className="text-xs text-slate-400 mt-0.5">
                    {t('auth.feat1Body')}
                  </p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <Building2 className="w-5 h-5 text-teal-400 shrink-0 mt-0.5" />
                <div>
                  <div className="font-medium text-white">{t('auth.feat2Title')}</div>
                  <p className="text-xs text-slate-400 mt-0.5">
                    {t('auth.feat2Body')}
                  </p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <Lock className="w-5 h-5 text-teal-400 shrink-0 mt-0.5" />
                <div>
                  <div className="font-medium text-white">{t('auth.feat3Title')}</div>
                  <p className="text-xs text-slate-400 mt-0.5">
                    {t('auth.feat3Body')}
                  </p>
                </div>
              </div>
            </div>
          </div>

          <div className="relative z-10 mt-10 pt-4 border-t border-slate-800/90 hidden lg:flex items-center justify-between text-xs text-slate-400">
            <span>Web Platform · v2.0</span>
            <span>Audit-Protected Ledger</span>
          </div>
        </div>

        {/* Right Interactive Auth Panel */}
        <div className="lg:col-span-7 bg-[#FCFCFD] dark:bg-slate-900 p-5 sm:p-8 lg:p-10 flex flex-col justify-center">
          {forcePasswordUser ? (
            <div>
              <div className="flex items-center gap-3 mb-4">
                <div className="w-10 h-10 rounded-xl bg-teal-50 border border-teal-200 flex items-center justify-center text-teal-700 shrink-0">
                  <KeyRound className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="font-display text-2xl font-bold text-slate-900">
                    Set your personal password
                  </h2>
                  <p className="text-xs text-slate-500">
                    {forcePasswordUser.fullName} · {forcePasswordUser.email}
                  </p>
                </div>
              </div>

              {notice && (
                <div
                  role="status"
                  className="mb-4 p-3 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 text-sm flex items-center gap-2"
                >
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{notice}</span>
                </div>
              )}

              {error && (
                <div
                  role="alert"
                  className="mb-4 p-3 rounded-lg border border-red-200 bg-red-50 text-red-800 text-sm flex items-center gap-2"
                >
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <form onSubmit={handleForcePasswordChange} className="space-y-4">
                <div>
                  <label
                    htmlFor="force-new-pw"
                    className="block text-sm font-medium text-slate-700 mb-1"
                  >
                    New Password
                  </label>
                  <div className="relative">
                    <input
                      id="force-new-pw"
                      type={showNewPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      autoComplete="new-password"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      onKeyUp={handleCapsCheck}
                      onKeyDown={handleCapsCheck}
                      placeholder="Choose a strong password"
                      className="w-full px-3.5 py-2.5 pr-10 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-600"
                    />
                    <button
                      type="button"
                      aria-label={showNewPassword ? 'Hide password' : 'Show password'}
                      onClick={() => setShowNewPassword((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-500 hover:text-slate-800"
                    >
                      {showNewPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                  <PasswordStrengthMeter password={newPassword} />
                </div>

                <div>
                  <label
                    htmlFor="force-confirm-pw"
                    className="block text-sm font-medium text-slate-700 mb-1"
                  >
                    Confirm New Password
                  </label>
                  <input
                    id="force-confirm-pw"
                    type={showNewPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={confirmNewPassword}
                    onChange={(e) => setConfirmNewPassword(e.target.value)}
                    onKeyUp={handleCapsCheck}
                    onKeyDown={handleCapsCheck}
                    placeholder="Re-enter your new password"
                    className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-600"
                  />
                  {confirmNewPassword && newPassword !== confirmNewPassword && (
                    <p className="text-xs text-red-600 mt-1">Passwords do not match.</p>
                  )}
                </div>

                {capsLockOn && (
                  <p className="text-xs font-medium text-amber-700">Caps Lock is on.</p>
                )}

                <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
                  <button
                    type="submit"
                    disabled={loading}
                    className="flex-1 py-2.5 px-4 bg-teal-700 hover:bg-teal-800 text-white font-medium text-sm rounded-lg transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
                  >
                    <span>{loading ? 'Saving Password...' : 'Save Password & Continue'}</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={handleCancelForcePasswordChange}
                    className="py-2.5 px-4 border border-slate-300 hover:bg-slate-50 text-slate-700 font-medium text-sm rounded-lg"
                  >
                    Sign Out
                  </button>
                </div>
              </form>
            </div>
          ) : pendingApproval ? (
            <div className="space-y-6">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-700 shrink-0">
                  <Clock className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="font-display text-2xl font-bold text-slate-900">
                    Awaiting Super Admin approval
                  </h2>
                  <p className="text-xs text-slate-500">
                    {formatRoleDisplay(pendingApproval.role)} · {pendingApproval.email}
                  </p>
                </div>
              </div>

              <div className="p-4 rounded-xl border border-amber-200 bg-amber-50/70 text-sm text-amber-950 leading-relaxed">
                {pendingApproval.message}
              </div>

              <div className="space-y-3 border border-slate-200 rounded-xl p-4 bg-slate-50/60 text-sm">
                <div className="flex items-center gap-2.5 text-emerald-800">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span className="font-medium">1. Account registered</span>
                </div>
                <div className="flex items-center gap-2.5 text-emerald-800">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span className="font-medium">2. Email address verified</span>
                </div>
                <div className="flex items-center gap-2.5 text-amber-900">
                  <Clock className="w-4 h-4 text-amber-600 shrink-0" />
                  <span className="font-medium">3. Super Admin approval — Pending review</span>
                </div>
              </div>

              <p className="text-xs text-slate-500">
                Once the Super Admin approves your account in <strong>Branches &amp; Staff</strong>,
                you can sign in immediately using your registered email and password.
              </p>

              <button
                type="button"
                onClick={returnToLogin}
                className="w-full py-2.5 px-4 bg-slate-900 hover:bg-slate-800 text-white font-medium text-sm rounded-lg transition-colors flex items-center justify-center gap-2"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Back to Sign In</span>
              </button>
            </div>
          ) : passwordReset ? (
            <div>
              <button
                type="button"
                onClick={returnToLogin}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 mb-5"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back to Sign In</span>
              </button>

              <div className="flex items-center gap-3 mb-4">
                <div className="w-10 h-10 rounded-xl bg-teal-50 border border-teal-200 flex items-center justify-center text-teal-700 shrink-0">
                  <KeyRound className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="font-display text-2xl font-bold text-slate-900">
                    Reset your password
                  </h2>
                  <p className="text-xs text-slate-500">
                    {passwordReset.step === 'request'
                      ? 'We will email a 15-minute password reset link and backup 6-digit code.'
                      : passwordReset.token
                        ? 'Choose a strong new password for your account. Reset links are single-use.'
                        : 'Enter the 6-digit reset code from your email and choose a new password.'}
                  </p>
                </div>
              </div>

              {notice && (
                <div
                  role="status"
                  className="mb-4 p-3 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 text-sm flex items-center gap-2"
                >
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{notice}</span>
                </div>
              )}

              {passwordReset.warning && (
                <div className="mb-4 p-3 rounded-lg border border-amber-200 bg-amber-50 text-amber-900 text-xs">
                  {passwordReset.warning}
                </div>
              )}

              {passwordReset.step === 'confirm' && passwordReset.deliveryMode === 'unconfigured' && (
                <div className="mb-4 p-3 rounded-lg border border-slate-200 bg-slate-50 text-slate-700 text-xs flex flex-col gap-2">
                  <span>
                    Have a Google account? Sign in directly with your verified Gmail address instead.
                  </span>
                  <button
                    type="button"
                    onClick={() => handleGoogleSignIn()}
                    disabled={loading}
                    className="self-start inline-flex items-center gap-2 px-3 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-xs font-medium cursor-pointer"
                  >
                    <span>Continue with Google (Gmail)</span>
                  </button>
                </div>
              )}

              {error && (
                <div
                  role="alert"
                  className="mb-4 p-3 rounded-lg border border-red-200 bg-red-50 text-red-800 text-sm flex items-center gap-2"
                >
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              {passwordReset.step === 'request' ? (
                <form onSubmit={handleRequestPasswordReset} className="space-y-4">
                  <div>
                    <label
                      htmlFor="reset-email"
                      className="block text-sm font-medium text-slate-700 mb-1"
                    >
                      Account Email Address
                    </label>
                    <input
                      id="reset-email"
                      type="email"
                      required
                      value={passwordReset.email}
                      onChange={(e) =>
                        setPasswordReset({ ...passwordReset, email: e.target.value })
                      }
                      placeholder="name@yourbusiness.ph"
                      className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-600"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full py-2.5 px-4 bg-teal-700 hover:bg-teal-800 text-white font-medium text-sm rounded-lg transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
                  >
                    <span>{loading ? 'Sending Reset Link...' : 'Send Password Reset Link'}</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </form>
              ) : (
                <form onSubmit={handleConfirmPasswordReset} className="space-y-4">
                  {passwordReset.token ? (
                    <div className="p-3 rounded-lg border border-teal-200 bg-teal-50/70 text-teal-900 text-xs flex items-center justify-between gap-2">
                      <span>
                        Reset link ready
                        {passwordReset.email ? ` for ${passwordReset.email}` : ''}. All active
                        sessions will be signed out after saving.
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setPasswordReset({
                            step: 'confirm',
                            email: passwordReset.email,
                          })
                        }
                        className="shrink-0 underline font-medium text-teal-800 hover:text-teal-950"
                      >
                        Use 6-digit code
                      </button>
                    </div>
                  ) : (
                    <>
                      <div>
                        <label
                          htmlFor="reset-confirm-email"
                          className="block text-sm font-medium text-slate-700 mb-1"
                        >
                          Email Address
                        </label>
                        <input
                          id="reset-confirm-email"
                          type="email"
                          required
                          value={passwordReset.email}
                          onChange={(e) =>
                            setPasswordReset({ ...passwordReset, email: e.target.value })
                          }
                          className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-600"
                        />
                      </div>

                      <OtpCodeInput
                        idPrefix="reset-otp"
                        label="6-Digit Reset Code"
                        value={resetCode}
                        onChange={setResetCode}
                        disabled={loading}
                      />
                    </>
                  )}

                  <div>
                    <label
                      htmlFor="reset-new-pw"
                      className="block text-sm font-medium text-slate-700 mb-1"
                    >
                      New Password
                    </label>
                    <div className="relative">
                      <input
                        id="reset-new-pw"
                        type={showNewPassword ? 'text' : 'password'}
                        required
                        minLength={8}
                        autoComplete="new-password"
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        onKeyUp={handleCapsCheck}
                        onKeyDown={handleCapsCheck}
                        placeholder="Minimum 8 characters"
                        className="w-full px-3.5 py-2.5 pr-10 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-600"
                      />
                      <button
                        type="button"
                        aria-label={showNewPassword ? 'Hide password' : 'Show password'}
                        onClick={() => setShowNewPassword((v) => !v)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-500 hover:text-slate-800"
                      >
                        {showNewPassword ? (
                          <EyeOff className="w-4 h-4" />
                        ) : (
                          <Eye className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                    <PasswordStrengthMeter password={newPassword} />
                  </div>

                  <div>
                    <label
                      htmlFor="reset-confirm-pw"
                      className="block text-sm font-medium text-slate-700 mb-1"
                    >
                      Confirm New Password
                    </label>
                    <input
                      id="reset-confirm-pw"
                      type={showNewPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      autoComplete="new-password"
                      value={confirmNewPassword}
                      onChange={(e) => setConfirmNewPassword(e.target.value)}
                      placeholder="Re-enter new password"
                      className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-600"
                    />
                    {confirmNewPassword && newPassword !== confirmNewPassword && (
                      <p className="text-xs text-red-600 mt-1">Passwords do not match.</p>
                    )}
                  </div>

                  <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
                    <button
                      type="submit"
                      disabled={loading || (!passwordReset.token && resetCode.length !== 6)}
                      className="flex-1 py-2.5 px-4 bg-teal-700 hover:bg-teal-800 text-white font-medium text-sm rounded-lg transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
                    >
                      <span>{loading ? 'Updating Password...' : 'Update Password'}</span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                    {passwordReset.token ? (
                      <button
                        type="button"
                        disabled={loading}
                        onClick={() =>
                          setPasswordReset({
                            step: 'request',
                            email: passwordReset.email,
                          })
                        }
                        className="py-2.5 px-4 border border-slate-300 hover:bg-slate-50 text-slate-700 font-medium text-sm rounded-lg transition-colors inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>Request New Link</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={loading || resendCooldown > 0}
                        onClick={() => handleRequestPasswordReset()}
                        className="py-2.5 px-4 border border-slate-300 hover:bg-slate-50 text-slate-700 font-medium text-sm rounded-lg transition-colors inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span className="tabular-nums">
                          {resendCooldown > 0 ? `Resend (${resendCooldown}s)` : 'Resend Link'}
                        </span>
                      </button>
                    )}
                  </div>
                </form>
              )}
            </div>
          ) : pendingVerification ? (
            <div>
              <button
                type="button"
                onClick={returnToLogin}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 mb-5"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back to Sign In</span>
              </button>

              <div className="flex items-center gap-3 mb-4">
                <div className="w-10 h-10 rounded-xl bg-teal-50 border border-teal-200 flex items-center justify-center text-teal-700 shrink-0">
                  <MailCheck className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="font-display text-2xl font-bold text-slate-900">
                    Verify your {formatRoleDisplay(pendingVerification.role).toLowerCase()} email
                  </h2>
                  <p className="text-xs text-slate-500">
                    Codes expire in 10 minutes and can only be used once. Paste or type 6 digits.
                  </p>
                </div>
              </div>

              {notice && (
                <div
                  role="status"
                  className="mb-4 p-3 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 text-sm flex items-center gap-2"
                >
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{notice}</span>
                </div>
              )}

              {pendingVerification.warning && (
                <div className="mb-4 p-3 rounded-lg border border-amber-200 bg-amber-50 text-amber-900 text-xs">
                  {pendingVerification.warning}
                </div>
              )}

              <div className="mb-4 p-3.5 rounded-lg border border-teal-600/35 bg-teal-50/50 flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs">
                  <div className="font-semibold text-slate-900">
                    Real Gmail Authentication
                  </div>
                  <div className="text-slate-600 mt-0.5">
                    Verify ownership of{' '}
                    <span className="font-medium">
                      {pendingVerification.email.trim() || 'your Gmail address'}
                    </span>{' '}
                    instantly using your Google account.
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleGoogleSignIn()}
                  disabled={loading}
                  data-testid="verify-with-google-btn"
                  className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold transition-colors cursor-pointer shrink-0"
                >
                  <svg viewBox="0 0 24 24" className="w-3.5 h-3.5 shrink-0" aria-hidden="true">
                    <path
                      fill="#4285F4"
                      d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.45a5.52 5.52 0 0 1-2.39 3.62v3h3.87c2.26-2.08 3.56-5.15 3.56-8.65Z"
                    />
                    <path
                      fill="#34A853"
                      d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.44 1.15-4.06 1.15-3.12 0-5.77-2.11-6.71-4.95H1.29v3.09A12 12 0 0 0 12 24Z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M5.29 14.29A7.2 7.2 0 0 1 4.91 12c0-.8.14-1.57.38-2.29V6.62H1.29A12 12 0 0 0 0 12c0 1.94.46 3.77 1.29 5.38l4-3.09Z"
                    />
                    <path
                      fill="#EA4335"
                      d="M12 4.75c1.76 0 3.34.61 4.59 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.29 6.62l4 3.09c.94-2.84 3.59-4.96 6.71-4.96Z"
                    />
                  </svg>
                  <span>Verify with Google</span>
                </button>
              </div>

              {error && (
                <div
                  role="alert"
                  className="mb-4 p-3 rounded-lg border border-red-200 bg-red-50 text-red-800 text-sm flex items-center gap-2"
                >
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <form onSubmit={handleVerifyEmail} className="space-y-4">
                <div>
                  <label
                    htmlFor="verify-email"
                    className="block text-sm font-medium text-slate-700 mb-1"
                  >
                    Email Address
                  </label>
                  <input
                    id="verify-email"
                    type="email"
                    required
                    value={pendingVerification.email}
                    onChange={(e) =>
                      setPendingVerification({
                        ...pendingVerification,
                        email: e.target.value,
                      })
                    }
                    placeholder="name@yourbusiness.ph"
                    className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-600"
                  />
                </div>

                <OtpCodeInput
                  idPrefix="verify-otp"
                  label="6-Digit Verification Code"
                  value={verificationCode}
                  onChange={setVerificationCode}
                  disabled={loading}
                />

                <div className="flex flex-col sm:flex-row gap-2.5 pt-2">
                  <button
                    type="submit"
                    disabled={loading || verificationCode.length !== 6}
                    className="flex-1 py-2.5 px-4 bg-teal-700 hover:bg-teal-800 text-white font-medium text-sm rounded-lg transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
                  >
                    <span>
                      {loading
                        ? 'Verifying...'
                        : pendingVerification.pendingApproval
                          ? 'Verify Email'
                          : 'Verify & Sign In'}
                    </span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    disabled={resending || resendCooldown > 0}
                    onClick={handleResendVerificationCode}
                    className="py-2.5 px-4 border border-slate-300 hover:bg-slate-50 text-slate-700 font-medium text-sm rounded-lg transition-colors inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${resending ? 'animate-spin' : ''}`} />
                    <span className="tabular-nums">
                      {resending
                        ? 'Sending...'
                        : resendCooldown > 0
                          ? `Resend (${resendCooldown}s)`
                          : 'Resend Code'}
                    </span>
                  </button>
                </div>
              </form>
            </div>
          ) : status.needsOwnerBootstrap ? (
            <div>
              <h2 className="font-display text-2xl font-bold text-slate-900">
                First-Run Super Admin Setup
              </h2>
              <p className="text-sm text-slate-600 mt-1 mb-6">
                Create the primary Super Admin account to initialize your database and approve staff.
              </p>

              {error && (
                <div
                  role="alert"
                  className="mb-4 p-3 rounded-lg border border-red-200 bg-red-50 text-red-800 text-sm flex items-center gap-2"
                >
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <form onSubmit={handleBootstrapOwner} className="space-y-4">
                <div>
                  <label
                    htmlFor="bootstrap-business"
                    className="block text-sm font-medium text-slate-700 mb-1"
                  >
                    Business Name
                  </label>
                  <input
                    id="bootstrap-business"
                    type="text"
                    required
                    value={businessName}
                    onChange={(e) => setBusinessName(e.target.value)}
                    className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-600"
                  />
                </div>
                <div>
                  <label
                    htmlFor="bootstrap-name"
                    className="block text-sm font-medium text-slate-700 mb-1"
                  >
                    Super Admin Full Name
                  </label>
                  <input
                    id="bootstrap-name"
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="e.g., Elena Mendoza"
                    className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-600"
                  />
                </div>
                <div>
                  <label
                    htmlFor="bootstrap-email"
                    className="block text-sm font-medium text-slate-700 mb-1"
                  >
                    Super Admin Email
                  </label>
                  <input
                    id="bootstrap-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="admin@yourbusiness.ph"
                    className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-600"
                  />
                </div>
                <div>
                  <label
                    htmlFor="bootstrap-password"
                    className="block text-sm font-medium text-slate-700 mb-1"
                  >
                    Password (minimum 8 characters)
                  </label>
                  <div className="relative">
                    <input
                      id="bootstrap-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      autoComplete="new-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      onKeyUp={handleCapsCheck}
                      onKeyDown={handleCapsCheck}
                      className="w-full px-3.5 py-2.5 pr-10 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-600"
                    />
                    <button
                      type="button"
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      onClick={() => setShowPassword((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-500 hover:text-slate-800"
                    >
                      {showPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                  <PasswordStrengthMeter password={password} />
                  {capsLockOn && (
                    <p className="text-xs font-medium text-amber-700 mt-1">Caps Lock is on.</p>
                  )}
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-2.5 px-4 bg-teal-700 hover:bg-teal-800 text-white font-medium text-sm rounded-lg transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  <span>
                    {loading ? 'Creating Super Admin...' : 'Create & Verify Super Admin'}
                  </span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </form>

              <div className="my-4 flex items-center gap-3">
                <div className="h-px flex-1 bg-slate-200" />
                <span className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                  or
                </span>
                <div className="h-px flex-1 bg-slate-200" />
              </div>

              <button
                type="button"
                onClick={() => handleGoogleSignIn()}
                disabled={loading}
                data-testid="bootstrap-google-signin-btn"
                className="w-full py-2.5 px-4 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 font-medium text-sm transition-colors flex items-center justify-center gap-2.5 disabled:opacity-50 cursor-pointer"
              >
                <svg viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
                  <path
                    fill="#4285F4"
                    d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.45a5.52 5.52 0 0 1-2.39 3.62v3h3.87c2.26-2.08 3.56-5.15 3.56-8.65Z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.44 1.15-4.06 1.15-3.12 0-5.77-2.11-6.71-4.95H1.29v3.09A12 12 0 0 0 12 24Z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.29 14.29A7.2 7.2 0 0 1 4.91 12c0-.8.14-1.57.38-2.29V6.62H1.29A12 12 0 0 0 0 12c0 1.94.46 3.77 1.29 5.38l4-3.09Z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 4.75c1.76 0 3.34.61 4.59 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.29 6.62l4 3.09c.94-2.84 3.59-4.96 6.71-4.96Z"
                  />
                </svg>
                <span>Sign in with Google</span>
              </button>
              <p className="text-xs text-slate-500 mt-2.5 text-center">
                {typeof window !== 'undefined' && isPrivateLanHost(window.location.hostname)
                  ? `Opened on local Wi-Fi IP (${window.location.hostname}). For instant setup on any device, use Email & Password above—Google Sign-In requires localhost or an authorized HTTPS domain.`
                  : 'Instantly initialize and verify your Super Admin account with Google.'}
              </p>
            </div>
          ) : (
            <div>
              {/* Segmented Sign In / Register Switch */}
              <div
                role="tablist"
                aria-label="Authentication mode"
                className="grid grid-cols-2 p-1 rounded-[12px] bg-[#F2F3F5] dark:bg-slate-800 border border-[#E1E3E7] dark:border-slate-700 mb-5 sm:mb-6"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={authTab === 'login'}
                  onClick={() => {
                    setAuthTab('login');
                    setError(null);
                    setNotice(null);
                  }}
                  className={`min-h-10 py-2 px-3 rounded-[9px] text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-1.5 transition-all ${
                    authTab === 'login'
                      ? 'bg-[#FCFCFD] text-[#202124] shadow-[0_1px_3px_rgba(28,28,30,0.08)] border border-[#E1E3E7]'
                      : 'text-[#6E6E73] hover:text-[#202124]'
                  }`}
                >
                  <LogIn className="w-4 h-4" />
                  <span>{t('auth.tabSignIn')}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={authTab === 'register'}
                  onClick={() => {
                    setAuthTab('register');
                    setError(null);
                    setNotice(null);
                  }}
                  className={`min-h-10 py-2 px-3 rounded-[9px] text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-1.5 transition-all ${
                    authTab === 'register'
                      ? 'bg-[#FCFCFD] text-[#202124] shadow-[0_1px_3px_rgba(28,28,30,0.08)] border border-[#E1E3E7]'
                      : 'text-[#6E6E73] hover:text-[#202124]'
                  }`}
                >
                  <UserPlus className="w-4 h-4" />
                  <span>{t('auth.tabRegister')}</span>
                </button>
              </div>

              {authTab === 'login' ? (
                <div>
                  <div className="mb-5">
                <h2 className="font-display text-2xl sm:text-[26px] font-bold tracking-tight text-[#202124] dark:text-slate-50">
                      {t('auth.signInTitle')}
                    </h2>
                <p className="text-sm leading-relaxed text-[#6E6E73] dark:text-slate-400 mt-1">
                      {t('auth.signInHint')}
                    </p>
                  </div>

                  {notice && (
                    <div
                      role="status"
                      className="mb-4 p-3 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 text-sm flex items-center gap-2"
                    >
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span>{notice}</span>
                    </div>
                  )}

                  {lockoutSeconds > 0 && (
                    <div
                      role="alert"
                      data-testid="lockout-banner"
                      className="mb-4 p-3.5 rounded-lg border border-red-200 bg-red-50 text-red-900 text-sm flex items-start justify-between gap-3"
                    >
                      <div className="flex items-start gap-2">
                        <Clock className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
                        <div>
                          <div className="font-semibold">{t('auth.lockedTitle')}</div>
                          <p className="text-xs text-red-800 mt-0.5">
                            {t('auth.lockedBody')}
                          </p>
                        </div>
                      </div>
                      <span className="font-mono tabular-nums text-sm font-bold text-red-900 bg-white border border-red-200 px-2.5 py-1 rounded-md shrink-0">
                        {formatCountdown(lockoutSeconds)}
                      </span>
                    </div>
                  )}

                  {error && lockoutSeconds === 0 && (
                    <div
                      role="alert"
                      className="mb-4 p-3 rounded-lg border border-red-200 bg-red-50 text-red-800 text-sm flex items-center gap-2"
                    >
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <span>{error}</span>
                    </div>
                  )}

                  <form onSubmit={handleLogin} className="space-y-4">
                    <div>
                      <label
                        htmlFor="login-email"
                        className="block text-sm font-medium text-slate-700 mb-1"
                      >
                        {t('auth.email')}
                      </label>
                      <input
                        id="login-email"
                        type="email"
                        required
                        autoComplete="username"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="name@roletangswerte.local"
                        className="rs-premium-control rs-iphone-control w-full px-3.5 border rounded-[12px] text-sm shadow-[0_1px_1px_rgba(28,28,30,0.025)] transition-colors focus:outline-none"
                      />
                    </div>
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label
                          htmlFor="login-password"
                          className="block text-sm font-medium text-slate-700"
                        >
                          {t('auth.password')}
                        </label>
                        <button
                          type="button"
                          onClick={() => {
                            setError(null);
                            setNotice(null);
                            setPasswordReset({
                              step: 'request',
                              email: email.trim().toLowerCase(),
                            });
                          }}
                          className="text-xs font-medium text-teal-700 hover:text-teal-800"
                        >
                          {t('auth.forgotPassword')}
                        </button>
                      </div>
                      <div className="relative">
                        <input
                          id="login-password"
                          type={showPassword ? 'text' : 'password'}
                          required
                          autoComplete="current-password"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          onKeyUp={handleCapsCheck}
                          onKeyDown={handleCapsCheck}
                          placeholder={t('auth.enterPassword')}
                          className="rs-premium-control rs-iphone-control w-full px-3.5 pr-10 border rounded-[12px] text-sm shadow-[0_1px_1px_rgba(28,28,30,0.025)] transition-colors focus:outline-none"
                        />
                        <button
                          type="button"
                          aria-label={showPassword ? 'Hide password' : 'Show password'}
                          onClick={() => setShowPassword((v) => !v)}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-500 hover:text-slate-800"
                        >
                          {showPassword ? (
                            <EyeOff className="w-4 h-4" />
                          ) : (
                            <Eye className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                      {capsLockOn && (
                        <p className="text-xs font-medium text-amber-700 mt-1" role="status">
                          {t('auth.capsLock')}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <label className="inline-flex items-center gap-2 text-xs text-slate-600 select-none cursor-pointer">
                        <input
                          type="checkbox"
                          checked={rememberEmail}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setRememberEmail(checked);
                            persistRememberedEmail(email, checked);
                          }}
                          className="rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                        />
                        <span>{t('auth.rememberMe')}</span>
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setError(null);
                          setNotice(null);
                          setVerificationCode('');
                          setPendingVerification({
                            email: email.trim().toLowerCase(),
                          });
                        }}
                        className="text-xs font-medium text-slate-600 hover:text-teal-700 inline-flex items-center gap-1"
                      >
                        <MailCheck className="w-3.5 h-3.5" />
                        <span>{t('auth.haveCode')}</span>
                      </button>
                    </div>

                    <motion.button
                      type="submit"
                      disabled={loading || lockoutSeconds > 0}
                      whileHover={loading || lockoutSeconds > 0 ? undefined : { y: -2 }}
                      whileTap={loading || lockoutSeconds > 0 ? undefined : { scale: 0.98 }}
                      transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                      className="rs-premium-control w-full px-4 bg-[#0F766E] hover:bg-[#117C73] active:bg-[#0D5F58] text-white font-semibold text-sm rounded-[12px] transition-colors shadow-[0_6px_14px_-12px_rgba(15,118,110,0.48)] flex items-center justify-center gap-2 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <span>
                        {lockoutSeconds > 0
                          ? `Locked (${formatCountdown(lockoutSeconds)})`
                          : loading
                            ? t('auth.signingIn')
                            : t('auth.tabSignIn')}
                      </span>
                      {lockoutSeconds === 0 && <ArrowRight className="w-4 h-4" />}
                    </motion.button>
                  </form>

                  <div className="my-4 flex items-center gap-3">
                    <div className="h-px flex-1 bg-slate-200" />
                    <span className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                      {t('common.or')}
                    </span>
                    <div className="h-px flex-1 bg-slate-200" />
                  </div>

                  <button
                    type="button"
                    onClick={() => handleGoogleSignIn()}
                    disabled={loading}
                    data-testid="google-signin-btn"
                    className="w-full py-2.5 px-4 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 font-medium text-sm transition-colors flex items-center justify-center gap-2.5 disabled:opacity-50 cursor-pointer"
                  >
                    <svg viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
                      <path
                        fill="#4285F4"
                        d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.45a5.52 5.52 0 0 1-2.39 3.62v3h3.87c2.26-2.08 3.56-5.15 3.56-8.65Z"
                      />
                      <path
                        fill="#34A853"
                        d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.44 1.15-4.06 1.15-3.12 0-5.77-2.11-6.71-4.95H1.29v3.09A12 12 0 0 0 12 24Z"
                      />
                      <path
                        fill="#FBBC05"
                        d="M5.29 14.29A7.2 7.2 0 0 1 4.91 12c0-.8.14-1.57.38-2.29V6.62H1.29A12 12 0 0 0 0 12c0 1.94.46 3.77 1.29 5.38l4-3.09Z"
                      />
                      <path
                        fill="#EA4335"
                        d="M12 4.75c1.76 0 3.34.61 4.59 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.29 6.62l4 3.09c.94-2.84 3.59-4.96 6.71-4.96Z"
                      />
                    </svg>
                    <span>{t('auth.continueGoogle')}</span>
                  </button>
                  {typeof window !== 'undefined' && isPrivateLanHost(window.location.hostname) && (
                    <p className="text-[11px] text-amber-700 dark:text-amber-300/90 mt-2 text-center leading-relaxed">
                      On local Wi-Fi IP ({window.location.hostname}), use <strong>Email &amp; Password</strong> above for instant branch access. Google Sign-In requires an authorized domain or HTTPS URL.
                    </p>
                  )}

                  <p className="text-xs text-slate-500 mt-4 text-center">
                    {t('auth.cashierNote')}
                  </p>

                  {status.demoModeEnabled && status.isDemoData && (
                    <div className="mt-5 pt-4 border-t border-slate-200">
                      <button
                        type="button"
                        aria-expanded={showDemoDrawer}
                        onClick={() => setShowDemoDrawer((v) => !v)}
                        className="w-full flex items-center justify-between text-xs font-medium text-slate-600 hover:text-slate-900 py-1"
                      >
                        <span>{t('auth.demoAccess')}</span>
                        <span className="inline-flex items-center gap-1 text-slate-500">
                          <span>{showDemoDrawer ? t('auth.hide') : t('auth.show')}</span>
                          {showDemoDrawer ? (
                            <ChevronUp className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5" />
                          )}
                        </span>
                      </button>
                      {showDemoDrawer && (
                        <div className="mt-3 space-y-2.5">
                          <div className="flex items-center justify-between text-[11px] text-slate-500">
                            <span>Click any role to sign in instantly</span>
                            <span className="font-mono">Pass: SwerteDemo!2026</span>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            {DEMO_ACCOUNTS.map((acc) => (
                              <button
                                key={acc.email}
                                type="button"
                                disabled={loading}
                                onClick={() => handleDemoSignIn(acc.email)}
                                className="text-left p-2.5 rounded-lg border border-slate-200 hover:border-teal-600 hover:bg-teal-50/40 transition-colors"
                              >
                                <div className="text-xs font-semibold text-slate-900">
                                  {acc.label}
                                </div>
                                <div className="text-[11px] text-slate-500 mt-0.5">
                                  {acc.roleNote}
                                </div>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div>
                  <div className="mb-5">
                    <h2 className="font-display text-2xl font-bold text-slate-900">
                      Register Manager Account
                    </h2>
                    <p className="text-sm text-slate-600 mt-1">
                      Only Branch Managers can self-register here. Email verification and Super
                      Admin approval are required before first sign-in.
                    </p>
                  </div>

                  {error && (
                    <div
                      role="alert"
                      className="mb-4 p-3 rounded-lg border border-red-200 bg-red-50 text-red-800 text-sm flex items-center gap-2"
                    >
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <span>{error}</span>
                    </div>
                  )}

                  {publicBranches.length === 0 ? (
                    <div className="p-4 rounded-xl border border-amber-200 bg-amber-50 text-sm text-amber-900">
                      No active branches are available for self-registration yet. Please ask your
                      Super Admin to create a branch first.
                    </div>
                  ) : (
                    <form onSubmit={handleRegister} className="space-y-3.5">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label
                            htmlFor="reg-name"
                            className="block text-xs font-medium text-slate-700 mb-1"
                          >
                            Full Name
                          </label>
                          <input
                            id="reg-name"
                            type="text"
                            required
                            minLength={2}
                            value={regName}
                            onChange={(e) => setRegName(e.target.value)}
                            placeholder="e.g., Carlo Mendoza"
                            className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-600"
                          />
                        </div>
                        <div>
                          <label
                            htmlFor="reg-email"
                            className="block text-xs font-medium text-slate-700 mb-1"
                          >
                            Email Address
                          </label>
                          <input
                            id="reg-email"
                            type="email"
                            required
                            autoComplete="email"
                            value={regEmail}
                            onChange={(e) => setRegEmail(e.target.value)}
                            placeholder="name@yourbusiness.ph"
                            className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-600"
                          />
                        </div>
                      </div>

                      <div className="p-3 rounded-lg border border-teal-600/40 bg-teal-50/50 flex items-start gap-2.5">
                        <ShieldCheck className="w-4 h-4 text-teal-600 shrink-0 mt-0.5" />
                        <div className="text-xs">
                          <div className="font-semibold text-slate-900">
                            {t('auth.regRoleTitle')}
                          </div>
                          <p className="text-[11px] text-slate-600 mt-0.5">
                            {t('auth.regRoleNote')}
                          </p>
                        </div>
                      </div>

                      <div>
                        <label
                          htmlFor="reg-branch"
                          className="block text-xs font-medium text-slate-700 mb-1"
                        >
                          {t('auth.assignedBranch')}
                        </label>
                        <select
                          id="reg-branch"
                          required
                          value={regBranchId}
                          onChange={(e) => setRegBranchId(Number(e.target.value))}
                          className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-teal-600"
                        >
                          {publicBranches.map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.name} ({b.code})
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label
                            htmlFor="reg-password"
                            className="block text-xs font-medium text-slate-700 mb-1"
                          >
                            Password
                          </label>
                          <div className="relative">
                            <input
                              id="reg-password"
                              type={showRegPassword ? 'text' : 'password'}
                              required
                              minLength={8}
                              autoComplete="new-password"
                              value={regPassword}
                              onChange={(e) => setRegPassword(e.target.value)}
                              onKeyUp={handleCapsCheck}
                              onKeyDown={handleCapsCheck}
                              placeholder="Min 8 characters"
                              className="w-full px-3 py-2 pr-9 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-600"
                            />
                            <button
                              type="button"
                              aria-label={showRegPassword ? 'Hide password' : 'Show password'}
                              onClick={() => setShowRegPassword((v) => !v)}
                              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-500 hover:text-slate-800"
                            >
                              {showRegPassword ? (
                                <EyeOff className="w-3.5 h-3.5" />
                              ) : (
                                <Eye className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        </div>
                        <div>
                          <label
                            htmlFor="reg-confirm"
                            className="block text-xs font-medium text-slate-700 mb-1"
                          >
                            Confirm Password
                          </label>
                          <input
                            id="reg-confirm"
                            type={showRegPassword ? 'text' : 'password'}
                            required
                            minLength={8}
                            autoComplete="new-password"
                            value={regConfirmPassword}
                            onChange={(e) => setRegConfirmPassword(e.target.value)}
                            placeholder="Re-enter password"
                            className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-600"
                          />
                        </div>
                      </div>
                      <PasswordStrengthMeter password={regPassword} />
                      {regConfirmPassword && regPassword !== regConfirmPassword && (
                        <p className="text-xs text-red-600">Passwords do not match.</p>
                      )}
                      {capsLockOn && (
                        <p className="text-xs font-medium text-amber-700">Caps Lock is on.</p>
                      )}

                      <button
                        type="submit"
                        disabled={loading}
                        className="w-full py-2.5 px-4 bg-teal-700 hover:bg-teal-800 text-white font-medium text-sm rounded-lg transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
                      >
                        <span>
                          {loading ? 'Submitting Registration...' : 'Register Manager Account'}
                        </span>
                        <ArrowRight className="w-4 h-4" />
                      </button>

                      <div className="flex items-center gap-3 pt-1">
                        <div className="h-px flex-1 bg-slate-200" />
                        <span className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                          or verify Gmail directly
                        </span>
                        <div className="h-px flex-1 bg-slate-200" />
                      </div>

                      <button
                        type="button"
                        onClick={() => handleGoogleSignIn({ branchId: regBranchId })}
                        disabled={loading || !regBranchId}
                        data-testid="google-register-btn"
                        className="rs-premium-control rs-iphone-control w-full px-4 rounded-[12px] border hover:bg-[#F6F7F8] dark:hover:bg-slate-800 text-[#34363B] dark:text-slate-100 font-semibold text-sm transition-colors flex items-center justify-center gap-2.5 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
                      >
                        <svg viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
                          <path
                            fill="#4285F4"
                            d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.45a5.52 5.52 0 0 1-2.39 3.62v3h3.87c2.26-2.08 3.56-5.15 3.56-8.65Z"
                          />
                          <path
                            fill="#34A853"
                            d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.44 1.15-4.06 1.15-3.12 0-5.77-2.11-6.71-4.95H1.29v3.09A12 12 0 0 0 12 24Z"
                          />
                          <path
                            fill="#FBBC05"
                            d="M5.29 14.29A7.2 7.2 0 0 1 4.91 12c0-.8.14-1.57.38-2.29V6.62H1.29A12 12 0 0 0 0 12c0 1.94.46 3.77 1.29 5.38l4-3.09Z"
                          />
                          <path
                            fill="#EA4335"
                            d="M12 4.75c1.76 0 3.34.61 4.59 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.29 6.62l4 3.09c.94-2.84 3.59-4.96 6.71-4.96Z"
                          />
                        </svg>
                        <span>Register with Google (Gmail)</span>
                      </button>

                      <p className="text-[11px] text-slate-500 text-center">
                        Requires real Gmail verification and Super Admin approval before access.
                      </p>
                    </form>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
