import nodemailer from 'nodemailer';
import type { UserRole } from '../src/shared/types.ts';

export type VerificationDeliveryMode = 'gmail' | 'smtp' | 'unconfigured' | 'smtp_error';

export interface SendVerificationEmailParams {
  to: string;
  fullName: string;
  role: UserRole;
  code: string;
  resetUrl?: string;
  resetToken?: string;
  businessName: string;
  expiresMinutes: number;
}

export interface SendVerificationEmailResult {
  delivered: boolean;
  deliveryMode: VerificationDeliveryMode;
  warning?: string;
}

type TestCodeObserver = (event: {
  kind: 'verify' | 'reset';
  to: string;
  code: string;
  resetToken?: string;
  resetUrl?: string;
}) => void;
let testCodeObserver: TestCodeObserver | null = null;

/**
 * In-process test observer used exclusively by automated Node test suites.
 * Never exposes verification codes or reset tokens over HTTP responses or browser UI.
 */
export function setTestCodeObserver(observer: TestCodeObserver | null): void {
  if (process.env.NODE_ENV === 'production') return;
  testCodeObserver = observer;
}

export interface MailTransportConfig {
  mode: 'gmail' | 'smtp';
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
  from: string;
}

function readMailEnv(key: string): string {
  const raw = process.env[key];
  if (!raw) return '';
  let cleaned = raw.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  const prefixMatch = cleaned.match(new RegExp(`^${key}\\s*=\\s*(.*)$`, 'i'));
  if (prefixMatch) {
    cleaned = prefixMatch[1].trim();
  }
  return cleaned;
}

function stripOuterQuotes(value: string | undefined): string {
  if (!value) return '';
  const cleaned = value.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  if (
    cleaned.length >= 2 &&
    ((cleaned.startsWith('"') && cleaned.endsWith('"')) ||
      (cleaned.startsWith("'") && cleaned.endsWith("'")))
  ) {
    return cleaned.slice(1, -1).trim();
  }
  return cleaned;
}

function extractEmailAddress(value: string): string {
  const angleMatch = value.match(/<([^<>\s]+@[^<>\s]+)>/);
  return (angleMatch ? angleMatch[1] : value).trim().toLowerCase();
}

function sanitizeGmailAppPassword(value: string | undefined): string {
  // Strip outer quotes, invisible Unicode characters, spaces, and non-breaking spaces
  // commonly introduced when copying a 16-character Google App Password (e.g. "abcd efgh ijkl mnop")
  return stripOuterQuotes(value).replace(/[\s\u00A0-]+/g, '');
}

function isPlaceholderCredential(value: string): boolean {
  if (!value) return true;
  return /^(your[-_]?|example|changeme|replace[-_]?|placeholder|xxxx)/i.test(value) ||
    /yourbusiness@gmail\.com|your_google_app_password|example\.com/i.test(value);
}

function resolveAllMailTransportConfigs(): MailTransportConfig[] {
  const configs: MailTransportConfig[] = [];
  const rawFrom = stripOuterQuotes(readMailEnv('SMTP_FROM'));
  const safeFrom = rawFrom && !isPlaceholderCredential(extractEmailAddress(rawFrom)) ? rawFrom : '';

  // Primary: Native Gmail SMTP authentication via Google App Password
  const rawGmailUser = stripOuterQuotes(readMailEnv('GMAIL_USER'));
  const gmailUser = rawGmailUser ? extractEmailAddress(rawGmailUser) : '';
  const gmailPass = sanitizeGmailAppPassword(readMailEnv('GMAIL_APP_PASSWORD'));
  if (
    gmailUser &&
    gmailPass &&
    !isPlaceholderCredential(gmailUser) &&
    !isPlaceholderCredential(gmailPass)
  ) {
    configs.push({
      mode: 'gmail',
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      user: gmailUser,
      pass: gmailPass,
      from: safeFrom || gmailUser,
    });
  }

  // Secondary: Standard SMTP relay (e.g., smtp.gmail.com:587 STARTTLS or 465 SSL)
  const host = stripOuterQuotes(readMailEnv('SMTP_HOST'));
  const rawUser = stripOuterQuotes(readMailEnv('SMTP_USER'));
  const user = rawUser ? extractEmailAddress(rawUser) : '';
  const hasRealUser = Boolean(user && !isPlaceholderCredential(user));
  const inferredHost =
    host || (hasRealUser && user.endsWith('@gmail.com') ? 'smtp.gmail.com' : '');
  const effectiveIsGmail = Boolean(
    inferredHost && inferredHost.toLowerCase().includes('gmail.com')
  );
  const pass = effectiveIsGmail
    ? sanitizeGmailAppPassword(readMailEnv('SMTP_PASS'))
    : stripOuterQuotes(readMailEnv('SMTP_PASS'));
  const hasRealPass = Boolean(pass && !isPlaceholderCredential(pass));
  const from = safeFrom || user;

  if (inferredHost && from && (!effectiveIsGmail || (hasRealUser && hasRealPass))) {
    const portRaw = Number(stripOuterQuotes(readMailEnv('SMTP_PORT')) || '587');
    const port = Number.isFinite(portRaw) && portRaw > 0 ? portRaw : 587;
    const secure = stripOuterQuotes(readMailEnv('SMTP_SECURE')) === 'true' || port === 465;
    const isDuplicate = configs.some(
      (c) => c.host === inferredHost && c.user === user && c.pass === pass
    );
    if (!isDuplicate) {
      configs.push({
        mode: effectiveIsGmail ? 'gmail' : 'smtp',
        host: inferredHost,
        port,
        secure,
        user: hasRealUser ? user : undefined,
        pass: hasRealPass ? pass : undefined,
        from,
      });
    }
  }

  return configs;
}

export function resolveMailTransportConfig(): MailTransportConfig | null {
  return resolveAllMailTransportConfigs()[0] ?? null;
}

export function isSmtpConfigured(): boolean {
  return resolveMailTransportConfig() !== null;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function sanitizeDisplayName(value: string): string {
  return value.replace(/[\r\n"<>\\]/g, '').trim() || 'Roletang Swerte';
}

function formatRoleLabel(role: UserRole): string {
  if (role === 'OWNER') return 'Super Admin';
  if (role === 'MANAGER') return 'Branch Manager';
  return 'Cashier';
}

function buildTransporter(
  config: MailTransportConfig,
  overridePort?: { port: number; secure: boolean }
) {
  const port = overridePort ? overridePort.port : config.port;
  const secure = overridePort ? overridePort.secure : config.secure;
  return nodemailer.createTransport({
    host: config.host,
    port,
    secure,
    requireTLS: !secure && config.mode === 'gmail',
    auth: config.user && config.pass ? { user: config.user, pass: config.pass } : undefined,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });
}

function isAuthError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : '';
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code)
      : '';
  const responseCode =
    typeof err === 'object' && err !== null && 'responseCode' in err
      ? Number((err as { responseCode?: unknown }).responseCode)
      : 0;
  return (
    code === 'EAUTH' ||
    responseCode === 535 ||
    /invalid login|username and password not accepted|badcredentials/i.test(msg)
  );
}

function shouldFallbackPort(config: MailTransportConfig, err: unknown): boolean {
  if (config.mode !== 'gmail') return false;
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code)
      : '';
  return ['ETIMEDOUT', 'ECONNREFUSED', 'ESOCKET', 'EHOSTUNREACH', 'ENETUNREACH'].includes(code);
}

function diagnoseMailError(err: unknown, mode: 'gmail' | 'smtp', pass?: string): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code)
      : '';
  const responseCode =
    typeof err === 'object' && err !== null && 'responseCode' in err
      ? Number((err as { responseCode?: unknown }).responseCode)
      : 0;

  if (isAuthError(err)) {
    if (mode === 'gmail') {
      const looksLikeAppPassword = Boolean(pass && /^[a-z]{16}$/i.test(pass));
      return looksLikeAppPassword
        ? 'Gmail rejected the App Password (535). Confirm GMAIL_USER / SMTP_USER matches the exact Google account that generated the App Password, or generate a fresh App Password at myaccount.google.com/apppasswords.'
        : 'Gmail rejected the login (535). Your password does not look like a 16-letter Google App Password—enable 2-Step Verification and generate an App Password at myaccount.google.com/apppasswords (do not use your regular Gmail password).';
    }
    return 'SMTP authentication failed (535). Check SMTP_USER and SMTP_PASS on the server.';
  }
  if (['ETIMEDOUT', 'ECONNREFUSED', 'ESOCKET', 'EHOSTUNREACH'].includes(code)) {
    return 'Could not reach the Gmail mail server (ports 587 and 465 timed out or were blocked by your network firewall).';
  }
  if (responseCode === 550 || responseCode === 553) {
    return 'The recipient email address was rejected by the mail server. Check for typos and try again.';
  }
  return mode === 'gmail'
    ? 'Unable to send email via Gmail right now. Verify your Gmail App Password or use Continue with Google.'
    : 'Unable to send email via SMTP right now. Please ask the Super Admin to check mail settings.';
}

async function sendWithGmailFallback(
  config: MailTransportConfig,
  mailOptions: {
    from: string;
    replyTo?: string;
    to: string;
    subject: string;
    text: string;
    html: string;
  }
): Promise<void> {
  const primary = buildTransporter(config);
  try {
    await primary.sendMail(mailOptions);
  } catch (err) {
    if (!shouldFallbackPort(config, err)) {
      throw err;
    }
    const alt = config.port === 465 ? { port: 587, secure: false } : { port: 465, secure: true };
    const fallback = buildTransporter(config, alt);
    await fallback.sendMail(mailOptions);
  }
}

async function deliverEmail(
  kind: 'verify' | 'reset',
  params: {
    to: string;
    code: string;
    resetToken?: string;
    resetUrl?: string;
    businessName: string;
    subject: string;
    text: string;
    html: string;
    unconfiguredWarning: string;
  }
): Promise<SendVerificationEmailResult> {
  if (testCodeObserver) {
    testCodeObserver({
      kind,
      to: params.to.toLowerCase(),
      code: params.code,
      resetToken: params.resetToken,
      resetUrl: params.resetUrl,
    });
  }

  const configs = resolveAllMailTransportConfigs();
  if (configs.length === 0) {
    return {
      delivered: false,
      deliveryMode: 'unconfigured',
      warning: params.unconfiguredWarning,
    };
  }

  let lastErr: unknown;
  let lastConfig = configs[0];

  for (const config of configs) {
    lastConfig = config;
    const fromHeader = config.from.includes('<')
      ? config.from
      : `"${sanitizeDisplayName(params.businessName)}" <${config.from}>`;
    try {
      await sendWithGmailFallback(config, {
        from: fromHeader,
        replyTo: config.user || config.from,
        to: params.to,
        subject: params.subject,
        text: params.text,
        html: params.html,
      });

      return {
        delivered: true,
        deliveryMode: config.mode,
      };
    } catch (err) {
      lastErr = err;
      // If both GMAIL_* and SMTP_* are configured with different credentials, try the next one
    }
  }

  const warning = diagnoseMailError(lastErr, lastConfig.mode, lastConfig.pass);
  if (isAuthError(lastErr)) {
    console.warn(`[Mail:${kind}] SMTP authentication rejected for ${lastConfig.user || lastConfig.host}. ${warning}`);
  } else {
    const reason = lastErr instanceof Error ? lastErr.message : 'Unknown mail delivery error';
    console.warn(`[Mail:${kind}] Delivery failed for ${params.to}: ${reason}`);
  }
  return {
    delivered: false,
    deliveryMode: 'smtp_error',
    warning,
  };
}

export async function verifyAndSendTestEmail(params: {
  to: string;
  businessName: string;
}): Promise<{ ok: boolean; mode: VerificationDeliveryMode; message: string }> {
  const configs = resolveAllMailTransportConfigs();
  if (configs.length === 0) {
    return {
      ok: false,
      mode: 'unconfigured',
      message:
        'Gmail/SMTP is not configured. Set SMTP_HOST=smtp.gmail.com, SMTP_USER, and SMTP_PASS (or GMAIL_USER and GMAIL_APP_PASSWORD) in .env and restart.',
    };
  }

  const safeBusiness = escapeHtml(params.businessName);
  let lastErr: unknown;
  let lastConfig = configs[0];

  for (const config of configs) {
    lastConfig = config;
    const fromHeader = config.from.includes('<')
      ? config.from
      : `"${sanitizeDisplayName(params.businessName)}" <${config.from}>`;
    try {
      await sendWithGmailFallback(config, {
        from: fromHeader,
        replyTo: config.user || config.from,
        to: params.to,
        subject: `${params.businessName} — Email delivery test successful`,
        text: `Your ${params.businessName} Gmail SMTP verification mailer is configured and working properly.`,
        html: `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;padding:24px;max-width:480px;margin:0 auto;border:1px solid #e2e8f0;border-radius:12px;background:#f8fafc;"><h2 style="color:#0f766e;margin:0 0 8px;">${safeBusiness}</h2><p style="margin:0;color:#334155;font-size:14px;">Gmail SMTP email delivery is configured and working properly.</p></div>`,
      });
      return {
        ok: true,
        mode: config.mode,
        message: `Test email sent successfully to ${params.to} via ${config.mode === 'gmail' ? 'Gmail SMTP' : 'SMTP'}.`,
      };
    } catch (err) {
      lastErr = err;
    }
  }

  return {
    ok: false,
    mode: 'smtp_error',
    message: diagnoseMailError(lastErr, lastConfig.mode, lastConfig.pass),
  };
}

export async function sendVerificationEmail(
  params: SendVerificationEmailParams
): Promise<SendVerificationEmailResult> {
  const roleLabel = formatRoleLabel(params.role);
  const safeName = escapeHtml(params.fullName);
  const safeBusiness = escapeHtml(params.businessName);
  const safeRole = escapeHtml(roleLabel);
  const safeCode = escapeHtml(params.code);

  const subject = 'Verify Your Roleta System Account';
  const text = [
    `Welcome to ${params.businessName}, ${params.fullName}!`,
    '',
    `Please verify your ${roleLabel} email address by entering this 6-digit verification code:`,
    '',
    `    ${params.code}`,
    '',
    `This code expires in ${params.expiresMinutes} minutes and can only be used once.`,
    '',
    'Security reminder: Never share this code with anyone. Staff will never ask for your password or OTP.',
    'If you did not create this account, you can safely ignore this email.',
  ].join('\n');

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 520px; margin: 0 auto; padding: 28px 20px; background: #0b1120; color: #f8fafc;">
      <div style="background: #0f172a; border: 1px solid #1e293b; border-radius: 16px; overflow: hidden;">
        <div style="background: linear-gradient(135deg, #0d9488 0%, #0f766e 100%); padding: 22px 24px;">
          <div style="font-size: 11px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: #ccfbf1;">
            ${safeBusiness} · Roleta System
          </div>
          <h1 style="font-size: 22px; font-weight: 800; margin: 6px 0 0; color: #ffffff;">
            Verify Your Account
          </h1>
        </div>
        <div style="padding: 26px 24px;">
          <p style="font-size: 15px; line-height: 1.6; color: #e2e8f0; margin: 0 0 14px;">
            Welcome, <strong>${safeName}</strong>!
          </p>
          <p style="font-size: 14px; line-height: 1.6; color: #cbd5e1; margin: 0 0 22px;">
            Enter the 6-digit one-time verification code below to verify your <strong>${safeRole}</strong> email address for ${safeBusiness}.
          </p>
          <div style="background: #020617; border: 1px solid #14b8a6; border-radius: 12px; padding: 20px; text-align: center; margin: 0 0 22px;">
            <span style="font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 36px; font-weight: 800; letter-spacing: 0.28em; color: #5eead4;">
              ${safeCode}
            </span>
          </div>
          <p style="font-size: 13px; line-height: 1.5; color: #fbbf24; margin: 0 0 14px;">
            ⏱ This code expires in <strong>${params.expiresMinutes} minutes</strong> and can only be used once.
          </p>
          <div style="border-top: 1px solid #1e293b; padding-top: 14px; font-size: 12px; line-height: 1.5; color: #94a3b8;">
            <strong>Security Reminder:</strong> Never share this code with anyone. ${safeBusiness} will never ask for your password or OTP code. If you did not create this account, you can safely ignore this email.
          </div>
        </div>
      </div>
    </div>
  `.trim();

  return deliverEmail('verify', {
    to: params.to,
    code: params.code,
    businessName: params.businessName,
    subject,
    text,
    html,
    unconfiguredWarning:
      'Real Gmail delivery requires SMTP_USER/SMTP_PASS (or GMAIL_USER/GMAIL_APP_PASSWORD) in .env. You can also verify instantly using Verify with Google below.',
  });
}

export async function sendPasswordResetEmail(
  params: SendVerificationEmailParams
): Promise<SendVerificationEmailResult> {
  const roleLabel = formatRoleLabel(params.role);
  const safeName = escapeHtml(params.fullName);
  const safeBusiness = escapeHtml(params.businessName);
  const safeRole = escapeHtml(roleLabel);
  const safeCode = escapeHtml(params.code);
  const safeResetUrl = params.resetUrl ? escapeHtml(params.resetUrl) : '';

  const subject = 'Reset Your Roleta System Password';
  const text = [
    `Hello ${params.fullName},`,
    '',
    `We received a request to reset the password for your ${roleLabel} account on ${params.businessName}.`,
    ...(params.resetUrl
      ? ['', 'Click or paste this link in your browser to set a new password:', params.resetUrl]
      : []),
    '',
    `Or enter this 6-digit recovery code on the reset screen: ${params.code}`,
    '',
    `This reset link and code expire in ${params.expiresMinutes} minutes and can only be used once.`,
    'Security reminder: If you did not request a password reset, ignore this email—your password remains unchanged.',
  ].join('\n');

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 520px; margin: 0 auto; padding: 28px 20px; background: #0b1120; color: #f8fafc;">
      <div style="background: #0f172a; border: 1px solid #1e293b; border-radius: 16px; overflow: hidden;">
        <div style="background: linear-gradient(135deg, #0d9488 0%, #0f766e 100%); padding: 22px 24px;">
          <div style="font-size: 11px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: #ccfbf1;">
            ${safeBusiness} · Roleta System
          </div>
          <h1 style="font-size: 22px; font-weight: 800; margin: 6px 0 0; color: #ffffff;">
            Reset Your Password
          </h1>
        </div>
        <div style="padding: 26px 24px;">
          <p style="font-size: 14px; line-height: 1.6; color: #e2e8f0; margin: 0 0 18px;">
            Hello <strong>${safeName}</strong>, we received a request to reset the password for your <strong>${safeRole}</strong> account.
          </p>
          ${
            safeResetUrl
              ? `
          <div style="text-align: center; margin: 0 0 20px;">
            <a href="${safeResetUrl}" style="display: inline-block; background: #0d9488; color: #ffffff; font-weight: 700; font-size: 14px; text-decoration: none; padding: 13px 28px; border-radius: 10px;">
              Reset Password
            </a>
          </div>
          <p style="font-size: 11px; line-height: 1.5; color: #94a3b8; word-break: break-all; margin: 0 0 18px;">
            If the button doesn't open, copy and paste this link into your browser:<br />
            <a href="${safeResetUrl}" style="color: #5eead4;">${safeResetUrl}</a>
          </p>`
              : ''
          }
          <div style="background: #020617; border: 1px solid #334155; border-radius: 10px; padding: 14px; text-align: center; margin: 0 0 18px;">
            <div style="font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: #94a3b8; margin-bottom: 6px;">
              Backup 6-Digit Reset Code
            </div>
            <span style="font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 26px; font-weight: 800; letter-spacing: 0.24em; color: #f8fafc;">
              ${safeCode}
            </span>
          </div>
          <p style="font-size: 13px; line-height: 1.5; color: #fbbf24; margin: 0 0 14px;">
            ⏱ Expires in <strong>${params.expiresMinutes} minutes</strong>. Single-use only. All active sessions will be signed out after resetting.
          </p>
          <div style="border-top: 1px solid #1e293b; padding-top: 14px; font-size: 12px; line-height: 1.5; color: #94a3b8;">
            <strong>Security Reminder:</strong> If you did not request this reset, you can safely ignore this email. Your existing password remains unchanged.
          </div>
        </div>
      </div>
    </div>
  `.trim();

  return deliverEmail('reset', {
    to: params.to,
    code: params.code,
    resetToken: params.resetToken,
    resetUrl: params.resetUrl,
    businessName: params.businessName,
    subject,
    text,
    html,
    unconfiguredWarning:
      'Real Gmail delivery requires SMTP_USER/SMTP_PASS (or GMAIL_USER/GMAIL_APP_PASSWORD) in .env. Sign in with Google or contact your Super Admin for assistance.',
  });
}
