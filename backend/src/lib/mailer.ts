/**
 * Email delivery service (Nodemailer).
 *
 * Configure via environment variables:
 *   SMTP_HOST    – e.g. smtp.gmail.com
 *   SMTP_PORT    – 465 (SSL) or 587 (STARTTLS)
 *   SMTP_SECURE  – 'true' for port 465, 'false' for STARTTLS
 *   SMTP_USER    – sender address / login
 *   SMTP_PASS    – app password / API key
 *   SMTP_FROM    – "Display Name <addr@example.com>"
 *
 * When SMTP_HOST is not set the mailer falls back to Nodemailer's built-in
 * Ethereal test account and logs a preview URL — no real mail is sent.
 * This is the default in development so the backend starts with no config.
 */
import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';

let _transport: Transporter | null = null;

async function getTransport(): Promise<Transporter> {
  if (_transport) return _transport;

  const host = process.env.SMTP_HOST;

  if (host) {
    _transport = nodemailer.createTransport({
      host,
      port: parseInt(process.env.SMTP_PORT ?? '587', 10),
      secure: process.env.SMTP_SECURE === 'true',
      auth: {
        user: process.env.SMTP_USER ?? '',
        pass: process.env.SMTP_PASS ?? '',
      },
    });
    console.log(`[mailer] using SMTP: ${host}`);
  } else {
    // Dev fallback: Ethereal test account — preview URLs are logged.
    const testAccount = await nodemailer.createTestAccount();
    _transport = nodemailer.createTransport({
      host: 'smtp.ethereal.email',
      port: 587,
      secure: false,
      auth: { user: testAccount.user, pass: testAccount.pass },
    });
    console.log('[mailer] no SMTP_HOST set — using Ethereal test account (no real email sent)');
  }

  return _transport;
}

function defaultFrom(): string {
  return process.env.SMTP_FROM ?? 'SecureMicrofinance <noreply@securemicrofinance.app>';
}

export async function sendMail(options: {
  to: string;
  subject: string;
  html: string;
  text: string;
}): Promise<void> {
  const transport = await getTransport();
  const info = await transport.sendMail({
    from: defaultFrom(),
    to: options.to,
    subject: options.subject,
    text: options.text,
    html: options.html,
  });

  // In development, log the Ethereal preview URL so you can open it in a browser.
  const previewUrl = nodemailer.getTestMessageUrl(info);
  if (previewUrl) {
    console.log(`[mailer] preview: ${previewUrl}`);
  }
}

