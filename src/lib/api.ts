import type { AuthUser } from '../shared/types.ts';

let memoryToken: string | null = null;

export function setAuthToken(token: string | null) {
  memoryToken = token;
}

export function getAuthToken(): string | null {
  return memoryToken;
}

export class ApiError extends Error {
  status: number;
  data?: Record<string, unknown>;
  constructor(message: string, status: number, data?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

export async function apiRequest<T>(
  path: string,
  options?: {
    method?: string;
    body?: unknown;
    rawResponse?: boolean;
  }
): Promise<T> {
  const method = (options?.method ?? 'GET').toUpperCase();
  const headers: Record<string, string> = {};
  if (options?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    headers['X-Requested-With'] = 'XMLHttpRequest';
  }
  if (memoryToken) {
    headers['Authorization'] = `Bearer ${memoryToken}`;
  }

  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers,
      credentials: 'same-origin',
      body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  } catch {
    throw new ApiError('Network connection lost. Please verify internet connectivity.', 0);
  }

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    let errData: Record<string, unknown> | undefined;
    try {
      const errJson = (await res.json()) as Record<string, unknown>;
      errData = errJson;
      if (typeof errJson.error === 'string' && errJson.error) {
        message = errJson.error;
      }
    } catch {
      // Ignore parse failure
    }
    throw new ApiError(message, res.status, errData);
  }

  if (options?.rawResponse) {
    return (await res.blob()) as unknown as T;
  }
  return (await res.json()) as T;
}

export async function downloadAuthorizedFile(path: string, filename: string): Promise<void> {
  const blob = await apiRequest<Blob>(path, { rawResponse: true });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export interface EmailVerificationDelivery {
  email: string;
  role: AuthUser['role'];
  expiresAt: string;
  delivered: boolean;
  deliveryMode: 'gmail' | 'smtp' | 'unconfigured' | 'smtp_error';
  warning?: string;
}

export interface PublicBranchOption {
  id: number;
  code: string;
  name: string;
}

export interface AuthStatusResponse {
  needsOwnerBootstrap: boolean;
  demoModeEnabled: boolean;
  isDemoData: boolean;
  businessName: string;
  smtpConfigured?: boolean;
  hasActiveSession?: boolean;
  publicBranches?: PublicBranchOption[];
}

export interface LoginResponse {
  token: string;
  expiresAt: string;
  user: AuthUser;
}

export interface VerifyEmailResponse {
  token?: string;
  expiresAt?: string;
  user?: AuthUser;
  pendingApproval?: boolean;
  email?: string;
  role?: AuthUser['role'];
  message?: string;
}

export interface BootstrapOwnerResponse {
  requiresEmailVerification: boolean;
  pendingApproval?: boolean;
  email: string;
  role: AuthUser['role'];
  expiresAt: string;
  delivered: boolean;
  deliveryMode: 'gmail' | 'smtp' | 'unconfigured' | 'smtp_error';
  warning?: string;
  message?: string;
  token?: string;
  user?: AuthUser;
}

export function formatPeso(amount: number): string {
  return `₱${amount.toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}
