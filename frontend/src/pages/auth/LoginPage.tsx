import { useState, type FormEvent } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { AuthLayout } from '../../components/AppShell';
import { Alert, Field, Spinner, TextInput } from '../../components/ui';
import { ApiError } from '../../lib/api';
import { homeFor, useAuth, type OtpRequiredResponse } from '../../lib/auth';
import { AwaitingApprovalScreen } from './AwaitingApprovalScreen';
import type { AwaitingApprovalResponse } from '../../lib/loginApproval';

export function LoginPage() {
  const { login, verifyOtp, resendOtp, status, user, mustChangePassword } = useAuth();
  const [searchParams] = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<AwaitingApprovalResponse | null>(null);
  const [otpPending, setOtpPending] = useState<OtpRequiredResponse | null>(null);
  const [otpCode, setOtpCode] = useState('');
  const [otpError, setOtpError] = useState<string | null>(null);
  const [otpNotice, setOtpNotice] = useState<string | null>(null);
  const [otpBusy, setOtpBusy] = useState(false);

  if (searchParams.has('role')) return <Navigate to="/login" replace />;
  if (status === 'authenticated' && user) {
    return <Navigate to={mustChangePassword ? '/set-password' : homeFor(user.role, user.staffTier)} replace />;
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await login(email, password);
      if (result && 'status' in result) {
        if (result.status === 'awaiting_approval') setPending(result);
        else if (result.status === 'otp_required') {
          setOtpPending(result);
          setOtpCode('');
          setOtpError(null);
          setOtpNotice(null);
        }
      }
    } catch {
      setError('Invalid email or password');
    } finally {
      setBusy(false);
    }
  }

  async function onVerifyOtp(event: FormEvent) {
    event.preventDefault();
    if (!otpPending) return;
    setOtpBusy(true);
    setOtpError(null);
    setOtpNotice(null);
    try {
      await verifyOtp(otpPending.otpToken, otpCode.trim());
    } catch (err) {
      setOtpError(err instanceof ApiError ? err.message : 'Invalid or expired verification code');
    } finally {
      setOtpBusy(false);
    }
  }

  async function onResendOtp() {
    if (!otpPending) return;
    setOtpBusy(true);
    setOtpError(null);
    setOtpNotice(null);
    try {
      const next = await resendOtp(otpPending.otpToken);
      setOtpPending(next);
      setOtpCode('');
      setOtpNotice(`A new 6-digit code was sent to ${next.email}.`);
    } catch (err) {
      setOtpError(err instanceof ApiError ? err.message : 'Could not resend verification code');
    } finally {
      setOtpBusy(false);
    }
  }

  return (
    <AuthLayout>
      <div className="w-full max-w-md">
        {pending ? (
          <AwaitingApprovalScreen
            pending={pending}
            onCancel={() => {
              setPending(null);
              setEmail('');
              setPassword('');
            }}
          />
        ) : otpPending ? (
          <div className="card p-6 sm:p-8">
            <h1 className="text-xl font-semibold text-slate-900">Enter verification code</h1>
            <p className="mt-1 text-sm text-slate-500">
              We sent a 6-digit one-time code to <span className="font-medium text-slate-800">{otpPending.email}</span>.
              It expires in 10 minutes.
            </p>

            <form className="mt-6 space-y-4" onSubmit={onVerifyOtp} noValidate>
              {otpError ? <Alert>{otpError}</Alert> : null}
              {otpNotice ? <Alert tone="info">{otpNotice}</Alert> : null}
              <Field label="6-digit code" htmlFor="otp-code">
                <TextInput
                  id="otp-code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  required
                  value={otpCode}
                  onChange={(event) => setOtpCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="123456"
                  className="text-center text-lg tracking-[0.35em] font-semibold"
                />
              </Field>
              <button type="submit" className="btn-primary w-full" disabled={otpBusy || otpCode.length !== 6}>
                {otpBusy ? <Spinner label="Verifying code" /> : 'Verify & sign in'}
              </button>
            </form>

            <div className="mt-4 flex items-center justify-between text-sm">
              <button
                type="button"
                className="text-slate-500 hover:text-slate-800"
                onClick={() => {
                  setOtpPending(null);
                  setOtpCode('');
                  setOtpError(null);
                  setOtpNotice(null);
                }}
              >
                ← Back to sign in
              </button>
              <button
                type="button"
                className="font-semibold text-brand-700 hover:underline disabled:opacity-50"
                disabled={otpBusy}
                onClick={() => void onResendOtp()}
              >
                Resend code
              </button>
            </div>
          </div>
        ) : (
          <div className="card p-6 sm:p-8">
            <h1 className="text-xl font-semibold text-slate-900">Sign in</h1>
            <p className="mt-1 text-sm text-slate-500">Sign in to continue to your SecureMicrofinance account.</p>

            {searchParams.get('reason') === 'refreshed' ? (
              <Alert tone="warning" className="mt-4">
                Security notice: You were automatically logged out because the page was refreshed.
              </Alert>
            ) : null}

            {searchParams.get('reason') === 'concurrent' ? (
              <Alert tone="warning" className="mt-4">
                Security alert: Your account was signed in from another device. Both devices have been logged out — admin approval is required to sign back in.
              </Alert>
            ) : null}

            <form className="mt-6 space-y-4" onSubmit={onSubmit} noValidate>
              {error ? <Alert>{error}</Alert> : null}
              <Field label="Email address" htmlFor="email">
                <TextInput
                  id="email"
                  type="email"
                  autoComplete="username"
                  required
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="you@example.com"
                />
              </Field>
              <Field label="Password" htmlFor="password">
                <TextInput
                  id="password"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="••••••••••"
                />
              </Field>
              <button type="submit" className="btn-primary w-full" disabled={busy}>
                {busy ? <Spinner label="Signing in" /> : 'Sign in'}
              </button>
            </form>

            <p className="mt-4 text-center text-sm text-slate-500">
              New here?{' '}
              <Link to="/register" className="font-semibold text-brand-700 hover:underline">
                Create an account
              </Link>
            </p>
          </div>
        )}
      </div>
    </AuthLayout>
  );
}
