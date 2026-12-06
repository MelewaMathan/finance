/**
 * Email delivery via Resend (https://resend.com).
 *
 * Set ONE environment variable:
 *   RESEND_API_KEY=re_xxxxxxxxxxxxxxxxxxxx
 *
 * When RESEND_API_KEY is not set the mailer logs a dev-only preview of the
 * email to the console and skips sending — no real email is delivered.
 * This lets the backend start in development with zero configuration.
 *
 * From address:
 *   RESEND_FROM=SecureMicrofinance <noreply@yourdomain.com>
 *   Falls back to Resend's shared test address when not set (dev only).
 */
import { Resend } from 'resend';
import { AppError } from './errors';

let _client: Resend | null = null;

function getClient(): Resend | null {
  const key = process.env.RESEND_API_KEY;
  if (!key) return null;
  if (!_client) _client = new Resend(key);
  return _client;
}

function fromAddress(): string {
  return process.env.RESEND_FROM ?? 'SecureMicrofinance <onboarding@resend.dev>';
}

export async function sendMail(options: {
  to: string;
  subject: string;
  html: string;
  text: string;
}): Promise<void> {
  const client = getClient();

  if (!client) {
    // Dev fallback — log to console so you can still see the OTP during development.
    console.log('[mailer] RESEND_API_KEY not set — email not sent. Preview:');
    console.log(`  To:      ${options.to}`);
    console.log(`  Subject: ${options.subject}`);
    console.log(`  Body:    ${options.text}`);
    return;
  }

  const { error } = await client.emails.send({
    from: fromAddress(),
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
        'OTP email could not be sent: Resend is in test mode (onboarding@resend.dev) and only delivers to your own Resend email until you verify a domain at resend.com/domains.',
      );
    }
    throw new AppError(503, 'EMAIL_DELIVERY_FAILED', `Could not send verification email: ${msg}`);
  }
}
