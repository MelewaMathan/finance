import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { AuthLayout } from '../../components/AppShell';
import { Alert, Field, Spinner, TextInput } from '../../components/ui';
import { ApiError } from '../../lib/api';
import { homeFor, useAuth, type OtpRequiredResponse } from '../../lib/auth';
import { fieldErrors, messageOf } from '../../lib/errors';

/**
 * Registration page.
 *
 * The role selector only exposes public roles. The backend independently
 * validates staff invites and never permits public admin registration.
 */
export function RegisterPage() {
  const { register, verifyOtp, resendOtp, status, user, mustChangePassword } = useAuth();
  const navigate = useNavigate();
  const [role, setRole] = useState<'borrower' | 'staff'>('borrower');
  const [fullName, setFullName] = useState('');
  const [staffId, setStaffId] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [pendingApproval, setPendingApproval] = useState(false);
  const [otpPending, setOtpPending] = useState<OtpRequiredResponse | null>(null);
  const [otpCode, setOtpCode] = useState('');
  const [otpError, setOtpError] = useState<string | null>(null);
  const [otpNotice, setOtpNotice] = useState<string | null>(null);
  const [otpBusy, setOtpBusy] = useState(false);
  const isStaffMode = role === 'staff';

  if (status === 'authenticated' && user) {
    return <Navigate to={mustChangePassword ? '/set-password' : homeFor(user.role, user.staffTier)} replace />;
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setErrors({});

    if (!isStaffMode && !/^[^@\s]+@gmail\.com$/i.test(email.trim())) {
      setErrors({ email: 'Please enter a valid @gmail.com email address' });
      return;
    }

    if (password !== confirm) {
      setErrors({ confirm: 'Passwords do not match' });
      return;
    }

    setBusy(true);
    try {
      const result = await register({
        email,
        password,
        fullName,
        role: isStaffMode ? 'staff' : 'borrower',
        inviteCode: isStaffMode ? inviteCode || undefined : undefined,
        staffId: isStaffMode ? staffId || undefined : undefined,
      });
      if (result && 'pendingApproval' in result && result.pendingApproval) {
        setPendingApproval(true);
        return;
      }
      if (result && 'status' in result && result.status === 'otp_required') {
        setOtpPending(result);
        setOtpCode('');
        setOtpError(null);
        setOtpNotice(null);
        return;
      }
      navigate(isStaffMode ? '/staff' : '/borrower', { replace: true });
    } catch (caught) {
      setError(messageOf(caught));
      setErrors(fieldErrors(caught));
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
    } catch (caught) {
      setOtpError(caught instanceof ApiError ? caught.message : 'Invalid or expired verification code');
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
    } catch (caught) {
      setOtpError(caught instanceof ApiError ? caught.message : 'Could not resend verification code');
    } finally {
      setOtpBusy(false);
    }
  }

  return (
    <AuthLayout>
      <div className="w-full max-w-lg">
        {otpPending ? (
          <div className="card p-6 sm:p-8">
            <h1 className="text-xl font-semibold text-slate-900">Verify your email</h1>
            <p className="mt-1 text-sm text-slate-500">
              We sent a 6-digit verification code to <span className="font-medium text-slate-800">{otpPending.email}</span>.
              Enter it below to activate your borrower account.
            </p>

            <form className="mt-6 space-y-4" onSubmit={onVerifyOtp} noValidate>
              {otpError ? <Alert>{otpError}</Alert> : null}
              {otpNotice ? <Alert tone="info">{otpNotice}</Alert> : null}
              <Field label="6-digit code" htmlFor="register-otp-code">
                <TextInput
                  id="register-otp-code"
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
              <button type="submit" className="btn-brand w-full" disabled={otpBusy || otpCode.length !== 6}>
                {otpBusy ? <Spinner label="Verifying code" /> : 'Verify & activate account'}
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
                ← Back to registration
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
          <h1 className="text-xl font-semibold text-slate-900">
            {isStaffMode ? 'Create a staff account' : 'Create an account'}
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            {isStaffMode
              ? 'You need an invite code from an administrator to register as staff.'
              : 'Apply for loans and track your repayments.'}
          </p>

          {pendingApproval ? (
            <div className="mt-6 space-y-4" role="status">
              <Alert>Your staff account is pending administrator approval. You can sign in after it is approved.</Alert>
              <Link to="/login" className="btn-brand block w-full text-center">
                Back to sign in
              </Link>
            </div>
          ) : (
            <form className="mt-6 space-y-4" onSubmit={onSubmit} noValidate>
              {error ? <Alert>{error}</Alert> : null}

              <fieldset>
                <legend className="label">What kind of account do you want to create?</legend>
                <div className="grid gap-3 sm:grid-cols-2">
                  {([
                    { value: 'borrower', title: 'Borrower', description: 'Apply for loans and track repayments.' },
                    { value: 'staff', title: 'Staff', description: 'Review applications and manage repayments.' },
                  ] as const).map((option) => (
                    <label
                      key={option.value}
                      className={`flex cursor-pointer gap-3 rounded-xl border p-4 ${
                        role === option.value ? 'border-brand-500 bg-brand-50' : 'border-slate-200'
                      }`}
                    >
                      <input
                        type="radio"
                        name="accountType"
                        value={option.value}
                        checked={role === option.value}
                        onChange={() => setRole(option.value)}
                        className="mt-1 accent-brand-600"
                      />
                      <span>
                        <span className="block text-sm font-semibold text-slate-900">{option.title}</span>
                        <span className="mt-1 block text-xs text-slate-500">{option.description}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>

              <Field label="Full name" htmlFor="fullName" error={errors.fullName}>
                <TextInput
                  id="fullName"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Jane Wanjiku"
                />
              </Field>

              {isStaffMode ? (
                <>
                  <Field
                    label="Staff ID"
                    htmlFor="staffId"
                    error={errors.staffId}
                    hint="Optional — leave blank if not assigned yet."
                  >
                    <TextInput
                      id="staffId"
                      value={staffId}
                      onChange={(e) => setStaffId(e.target.value)}
                      placeholder="SMF-STAFF-001"
                    />
                  </Field>

                  <Field
                    label="Staff invite code"
                    htmlFor="inviteCode"
                    error={errors.inviteCode}
                    hint="Enter any authorized staff invite code (e.g. SMF-STAFF-ALPHA-01)."
                  >
                    <TextInput
                      id="inviteCode"
                      required
                      value={inviteCode}
                      onChange={(e) => setInviteCode(e.target.value)}
                      placeholder="e.g. SMF-STAFF-ALPHA-01"
                    />
                  </Field>
                </>
              ) : null}

              <Field
                label="Email address"
                htmlFor="email"
                error={errors.email}
                hint={!isStaffMode ? 'Borrowers must use a valid @gmail.com address.' : undefined}
              >
                <TextInput
                  id="email"
                  type="email"
                  autoComplete="username"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={isStaffMode ? 'you@example.com' : 'you@gmail.com'}
                />
              </Field>

              <Field
                label="Password"
                htmlFor="password"
                error={errors.password}
                hint="At least 10 characters, with a letter and a number."
              >
                <TextInput
                  id="password"
                  type="password"
                  autoComplete="new-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </Field>

              <Field label="Confirm password" htmlFor="confirm" error={errors.confirm}>
                <TextInput
                  id="confirm"
                  type="password"
                  autoComplete="new-password"
                  required
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                />
              </Field>

              <button type="submit" className="btn-brand w-full" disabled={busy}>
                {busy ? 'Creating account…' : 'Create account'}
              </button>
            </form>
          )}

          <p className="mt-4 text-center text-sm text-slate-500">
            Already registered?{' '}
            <Link to="/login" className="font-semibold text-brand-700 hover:underline">
              Sign in
            </Link>
          </p>
        </div>
        )}
      </div>
    </AuthLayout>
  );
}
