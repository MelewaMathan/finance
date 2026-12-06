/**
 * Borrower OTP service.
 *
 * Login flow for borrowers:
 *   1. POST /auth/login   — password check passes → generates OTP, emails it,
 *                           returns { status: 'otp_required', otpToken, email }
 *   2. POST /auth/verify-otp — borrower submits 6-digit code + otpToken
 *                           → verified → full session issued
 *
 * Security properties:
 *  - OTP is a cryptographically random 6-digit code (100,000 possibilities —
 *    brute-force is blocked by rate limiting + 10-min expiry).
 *  - The code is bcrypt-hashed before storage; plaintext never persists.
 *  - otpToken is a signed JWT (short TTL 12 min) binding the OTP row to the
 *    borrower; it is NOT an access token and carries no session privileges.
 *  - Each OTP row can only be verified once (used_at marked on first use).
 *  - Any previous unused OTPs for the same user are invalidated on new send.
 */
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { config } from '../../config/env';
import { query, queryOne } from '../../db/pool';
import { sendMail } from '../../lib/mailer';
import { unauthorized, unprocessable } from '../../lib/errors';
import { recordAudit } from '../audit/audit.service';
import type { RefreshContext } from '../auth/token.service';

const OTP_TTL_MINUTES  = 10;
const OTP_TOKEN_TTL_S  = 60 * 12; // slightly longer than the OTP itself

export type OtpPurpose = 'borrower_login_otp' | 'borrower_register_otp';

interface OtpTokenPayload {
  sub: string;   // user id
  otpId: string; // borrower_otp.id
  purpose: OtpPurpose;
}

function signOtpToken(payload: OtpTokenPayload): string {
  return jwt.sign(payload, config.JWT_ACCESS_SECRET, { expiresIn: OTP_TOKEN_TTL_S });
}

function verifyOtpToken(token: string): OtpTokenPayload {
  try {
    return jwt.verify(token, config.JWT_ACCESS_SECRET) as OtpTokenPayload;
  } catch {
    throw unauthorized('OTP session expired or invalid — please try again');
  }
}

/** Generates & emails an OTP; returns the otpToken to pass back to the client. */
export async function issueOtp(
  userId: string,
  email: string,
  fullName: string,
  context: RefreshContext & { requestId?: string },
  purpose: OtpPurpose = 'borrower_login_otp',
): Promise<{ otpToken: string; email: string }> {
  // Invalidate any previous pending OTPs for this user.
  await query(
    `UPDATE borrower_otp SET used_at = now()
      WHERE user_id = $1 AND used_at IS NULL AND expires_at > now()`,
    [userId],
  );

  // Generate a 6-digit code (zero-padded).
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const codeHash = await bcrypt.hash(code, 10); // cost 10 is fine for short-lived OTPs

  const row = await queryOne<{ id: string }>(
    `INSERT INTO borrower_otp (user_id, code_hash, expires_at)
     VALUES ($1, $2, now() + interval '${OTP_TTL_MINUTES} minutes')
     RETURNING id`,
    [userId, codeHash],
  );
  if (!row) throw new Error('Failed to store OTP');

  const otpToken = signOtpToken({ sub: userId, otpId: row.id, purpose });

  const isRegister = purpose === 'borrower_register_otp';
  const subject = isRegister
    ? 'Verify your SecureMicrofinance account'
    : 'Your SecureMicrofinance login code';
  const heading = isRegister ? 'Verify your email address' : 'Your login code';
  const actionLine = isRegister
    ? 'Use the code below to verify your email and activate your borrower account:'
    : 'Use the code below to complete your sign-in:';

  // Send the email; if delivery fails, clean up the pending OTP row.
  try {
    await sendMail({
      to: email,
      subject,
      text: [
        `Hello ${fullName},`,
        '',
        `${actionLine} ${code}`,
        '',
        `This code expires in ${OTP_TTL_MINUTES} minutes. Do not share it with anyone.`,
        '',
        'If you did not request this, please ignore this email.',
        '',
        '— SecureMicrofinance',
      ].join('\n'),
      html: `
        <div style="font-family:sans-serif;max-width:480px;margin:0 auto">
          <h2 style="color:#1e293b">${heading}</h2>
          <p>Hello <strong>${fullName}</strong>,</p>
          <p>${actionLine}</p>
          <div style="margin:24px 0;padding:16px 24px;background:#f1f5f9;border-radius:12px;text-align:center">
            <span style="font-size:36px;font-weight:700;letter-spacing:8px;color:#0f172a">${code}</span>
          </div>
          <p style="color:#64748b;font-size:14px">
            This code expires in <strong>${OTP_TTL_MINUTES} minutes</strong>.<br>
            Do not share it with anyone — SecureMicrofinance staff will never ask for it.
          </p>
          <hr style="border:none;border-top:1px solid #e2e8f0;margin:24px 0">
          <p style="color:#94a3b8;font-size:12px">SecureMicrofinance · Blockchain-verified microfinance</p>
        </div>
      `,
    });
  } catch (err) {
    await query('DELETE FROM borrower_otp WHERE id = $1', [row.id]).catch(() => undefined);
    throw err;
  }

  await recordAudit({
    actorUserId: userId,
    actorRole: 'borrower',
    action: 'auth.otp_issued',
    entityType: 'user',
    entityId: userId,
    detail: { email, otpId: row.id, purpose },
    ip: context.ip ?? null,
    userAgent: context.userAgent ?? null,
    requestId: context.requestId ?? null,
  });

  console.log(`[otp] issued (${purpose}) for user ${userId} (otpId ${row.id})`);
  return { otpToken, email };
}

/** Verifies the submitted code and marks the OTP used. */
export async function verifyOtp(
  otpToken: string,
  code: string,
  context: RefreshContext & { requestId?: string },
): Promise<{ userId: string; purpose: OtpPurpose }> {
  const payload = verifyOtpToken(otpToken);
  if (payload.purpose !== 'borrower_login_otp' && payload.purpose !== 'borrower_register_otp') {
    throw unauthorized('Invalid OTP session');
  }

  const row = await queryOne<{ id: string; user_id: string; code_hash: string; expires_at: Date; used_at: Date | null }>(
    `SELECT id, user_id, code_hash, expires_at, used_at
       FROM borrower_otp
      WHERE id = $1 AND user_id = $2`,
    [payload.otpId, payload.sub],
  );

  if (!row) throw unauthorized('Invalid or expired code');
  if (row.used_at) throw unauthorized('This code has already been used');
  if (new Date(row.expires_at) < new Date()) throw unauthorized('Code has expired — please request a new code');

  const codeOk = await bcrypt.compare(code.trim(), row.code_hash);

  if (!codeOk) {
    await recordAudit({
      actorUserId: payload.sub,
      actorRole: 'borrower',
      action: 'auth.otp_failed',
      entityType: 'user',
      entityId: payload.sub,
      detail: { otpId: row.id, purpose: payload.purpose },
      ip: context.ip ?? null,
      userAgent: context.userAgent ?? null,
      requestId: context.requestId ?? null,
    });
    throw unauthorized('Incorrect code — please try again');
  }

  // Mark used so it cannot be replayed.
  await query('UPDATE borrower_otp SET used_at = now() WHERE id = $1', [row.id]);

  await recordAudit({
    actorUserId: payload.sub,
    actorRole: 'borrower',
    action: 'auth.otp_verified',
    entityType: 'user',
    entityId: payload.sub,
    detail: { otpId: row.id, purpose: payload.purpose },
    ip: context.ip ?? null,
    userAgent: context.userAgent ?? null,
    requestId: context.requestId ?? null,
  });

  return { userId: payload.sub, purpose: payload.purpose };
}

/** Re-issues a fresh 6-digit OTP for an existing pending OTP session. */
export async function resendOtp(
  otpToken: string,
  context: RefreshContext & { requestId?: string },
): Promise<{ otpToken: string; email: string }> {
  const payload = verifyOtpToken(otpToken);
  if (payload.purpose !== 'borrower_login_otp' && payload.purpose !== 'borrower_register_otp') {
    throw unauthorized('Invalid OTP session');
  }

  const user = await queryOne<{
    id: string;
    email: string;
    full_name: string;
    role: string;
    status: string;
  }>(
    'SELECT id, email, full_name, role, status FROM users WHERE id = $1',
    [payload.sub],
  );

  if (!user || user.role !== 'borrower') throw unauthorized('Account not found');
  if (payload.purpose === 'borrower_register_otp' && user.status !== 'pending' && user.status !== 'active') {
    throw unauthorized('This account is not eligible for verification');
  }
  if (payload.purpose === 'borrower_login_otp' && user.status !== 'active') {
    throw unauthorized('This account is not active');
  }

  return issueOtp(user.id, user.email, user.full_name, context, payload.purpose);
}

