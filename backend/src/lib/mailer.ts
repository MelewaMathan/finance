/**
 * Email delivery service.
 *
 * Priority order:
 *  1. Brevo HTTP API (https://api.brevo.com/v3/smtp/email) — when BREVO_API_KEY is set.
 *     Uses HTTPS (port 443), so it works on Render Free Tier where SMTP ports
 *     (25/465/587) are blocked, and sends from your verified Gmail with no domain needed.
 *  2. SMTP (Gmail / any SMTP server) — when SMTP_USER + SMTP_PASS are set.
 *  3. Resend (https://resend.com) — when RESEND_API_KEY is set.
 *  4. Dev console fallback — prints the OTP preview to logs when none are set.
 */
import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';
import { Resend } from 'resend';
import { AppError } from './errors';

let _smtpTransport: Transporter | null = null;
let _resendClient: Resend | null = null;

function getSmtpTransport(): Transporter | null {
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS?.trim();
  if (!user || !pass) return null;

  if (!_smtpTransport) {
    const host = process.env.SMTP_HOST?.trim() || 'smtp.gmail.com';
    const port = parseInt(process.env.SMTP_PORT ?? (host === 'smtp.gmail.com' ? '465' : '587'), 10);
    const secure = process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465;

    _smtpTransport = nodemailer.createTransport({
      host,
      port,
      secure,
      auth: { user, pass },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
    });
  }
  return _smtpTransport;
}

function getResendClient(): Resend | null {
  const key = process.env.RESEND_API_KEY?.trim();
  if (!key) return null;
  if (!_resendClient) _resendClient = new Resend(key);
  return _resendClient;
}

function smtpFromAddress(): string {
  const user = process.env.SMTP_USER?.trim() ?? 'noreply@securemicrofinance.app';
  return process.env.SMTP_FROM?.trim() || `SecureMicrofinance <${user}>`;
}

function resendFromAddress(): string {
  return process.env.RESEND_FROM?.trim() || 'SecureMicrofinance <onboarding@resend.dev>';
}

export async function sendMail(options: {
  to: string;
  subject: string;
  html: string;
  text: string;
}): Promise<void> {
  const brevoKey = process.env.BREVO_API_KEY?.trim();
  if (brevoKey) {
    const senderEmail =
      process.env.BREVO_SENDER_EMAIL?.trim() ||
      process.env.SMTP_USER?.trim() ||
      'rotichmathan@gmail.com';
    const senderName = process.env.BREVO_SENDER_NAME?.trim() || 'SecureMicrofinance';

    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': brevoKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        sender: { name: senderName, email: senderEmail },
        to: [{ email: options.to }],
        subject: options.subject,
        htmlContent: options.html,
        textContent: options.text,
      }),
    });

    if (!response.ok) {
      const errBody = (await response.json().catch(() => null)) as { message?: string } | null;
      const msg = errBody?.message ?? `HTTP ${response.status}`;
      console.error('[mailer] Brevo API error:', msg);
      throw new AppError(503, 'EMAIL_DELIVERY_FAILED', `Could not send verification email via Brevo: ${msg}`);
    }
    return;
  }

  const smtp = getSmtpTransport();
  if (smtp) {
    try {
      await smtp.sendMail({
        from: smtpFromAddress(),
        to: options.to,
        subject: options.subject,
        html: options.html,
        text: options.text,
      });
      return;
    } catch (err) {
      const msg = (err as Error)?.message ?? 'SMTP error';
      console.error('[mailer] SMTP error:', msg);
      throw new AppError(503, 'EMAIL_DELIVERY_FAILED', `Could not send verification email via SMTP: ${msg}`);
    }
  }

  const resend = getResendClient();
  if (resend) {
    const { error } = await resend.emails.send({
      from: resendFromAddress(),
      to: options.to,
      subject: options.subject,
      html: options.html,
      text: options.text,
    });

    if (error) {
      console.error('[mailer] Resend error:', error);
      const msg = error.message ?? 'Email delivery failed';
      if (msg.toLowerCase().includes('only send testing emails to your own email')) {
        throw new AppError(
          503,
          'EMAIL_DELIVERY_RESTRICTED',
          'OTP email could not be sent: Resend is in test mode (onboarding@resend.dev) and only delivers to your own Resend email.',
        );
      }
      throw new AppError(503, 'EMAIL_DELIVERY_FAILED', `Could not send verification email: ${msg}`);
    }
    return;
  }

  // Dev fallback — log to console so you can still see the OTP during local development.
  console.log('[mailer] No BREVO_API_KEY, SMTP, or RESEND_API_KEY set — email not sent. Preview:');
  console.log(`  To:      ${options.to}`);
  console.log(`  Subject: ${options.subject}`);
  console.log(`  Body:    ${options.text}`);
}
