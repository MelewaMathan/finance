/**
 * Email delivery service.
 *
 * Priority order:
 *  1. SMTP (Gmail / Brevo / any SMTP server) — when SMTP_USER + SMTP_PASS are set.
 *     If SMTP_HOST is omitted, defaults to Gmail (smtp.gmail.com:465 SSL),
 *     so only SMTP_USER and a Google App Password in SMTP_PASS are needed.
 *  2. Resend (https://resend.com) — when RESEND_API_KEY is set.
 *  3. Dev console fallback — prints the OTP preview to logs when neither is set.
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
          'OTP email could not be sent: Resend is in test mode (onboarding@resend.dev) and only delivers to your own Resend email. Set SMTP_USER and SMTP_PASS (Gmail App Password) on Render or verify a domain at resend.com/domains.',
        );
      }
      throw new AppError(503, 'EMAIL_DELIVERY_FAILED', `Could not send verification email: ${msg}`);
    }
    return;
  }

  // Dev fallback — log to console so you can still see the OTP during local development.
  console.log('[mailer] No SMTP or RESEND_API_KEY set — email not sent. Preview:');
  console.log(`  To:      ${options.to}`);
  console.log(`  Subject: ${options.subject}`);
  console.log(`  Body:    ${options.text}`);
}
