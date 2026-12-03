import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { api, bootstrapSession, setAccessToken, type SessionPayload, type SessionUser, type StaffTier } from './api';
import type { AwaitingApprovalResponse } from './loginApproval';

/**
 * Session state for the whole app.
 *
 * On mount we try a silent refresh (httpOnly cookie). If that succeeds the
 * user is restored without any stored credential; otherwise they are
 * anonymous. The access token never reaches localStorage or sessionStorage.
 */
export const DEFAULT_STAFF_INVITE_CODES = [
  'SMF-STAFF-ALPHA-01',
  'SMF-STAFF-BRAVO-02',
  'SMF-STAFF-CHARLIE-03',
  'SMF-STAFF-DELTA-04',
  'SMF-STAFF-ECHO-05',
  'SMF-STAFF-FOXTROT-06',
  'SMF-STAFF-GOLF-07',
  'SMF-STAFF-HOTEL-08',
  'SMF-STAFF-INDIA-09',
  'SMF-STAFF-JULIET-10',
];

export type ProfileCompletenessField =
  | 'nationalId'
  | 'phone'
  | 'occupation'
  | 'monthlyIncomeCents'
  | 'kraPin';

export const PROFILE_COMPLETENESS_LABELS: Record<ProfileCompletenessField, string> = {
  nationalId: 'National ID',
  phone: 'Phone number',
  occupation: 'Occupation',
  monthlyIncomeCents: 'Monthly income',
  kraPin: 'KRA PIN',
};

export interface ProfileSummary {
  fullName?: string;
  nationalIdMasked: string | null;
  phoneMasked: string | null;
  kraPinMasked: string | null;
  kraPinStored: boolean;
  occupation: string | null;
  monthlyIncomeCents: number | null;
  completeness?: {
    complete: boolean;
    completed: number;
    total: 5;
    missing: ProfileCompletenessField[];
  };
  staffId?: string | null;
}

export interface OtpRequiredResponse {
  status: 'otp_required';
  otpToken: string;
  email: string;
}

interface AuthContextValue {
  status: 'loading' | 'authenticated' | 'anonymous';
  user: SessionUser | null;
  profile: ProfileSummary | null;
  mustChangePassword: boolean;
  /**
   * Returns normally for admins.
   * Returns { status: 'otp_required', ... } for borrowers (server 202).
   * Returns { status: 'awaiting_approval', ... } for staff (server 202).
   * Throws ApiError for all other failures.
   */
  login: (email: string, password: string) => Promise<void | AwaitingApprovalResponse | OtpRequiredResponse>;
  verifyOtp: (otpToken: string, code: string) => Promise<void>;
  resendOtp: (otpToken: string) => Promise<OtpRequiredResponse>;
  register: (input: {
    email: string;
    password: string;
    fullName: string;
    role: 'borrower' | 'staff';
    inviteCode?: string;
    staffId?: string;
  }) => Promise<void | { pendingApproval: true } | OtpRequiredResponse>;
  /** Call this after the approval poll returns 'approved' to establish the session. */
  applyApprovedSession: (payload: SessionPayload) => Promise<void>;
  logout: () => Promise<void>;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function isPageReload(): boolean {
  if (typeof window === 'undefined' || !window.performance) return false;
  try {
    const navEntries = performance.getEntriesByType('navigation');
    if (navEntries.length > 0) {
      return (navEntries[0] as PerformanceNavigationTiming).type === 'reload';
    }
    // Fallback for older browsers
    return (window.performance as unknown as { navigation?: { type?: number } }).navigation?.type === 1;
  } catch {
    return false;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthContextValue['status']>('loading');
  const [user, setUser] = useState<SessionUser | null>(null);
  const [profile, setProfile] = useState<ProfileSummary | null>(null);
  const [mustChangePassword, setMustChangePassword] = useState(false);

  const loadProfile = useCallback(async () => {
    try {
      const data = await api<{ profile: ProfileSummary }>('/me/profile');
      setProfile(data.profile);
      if (data.profile.fullName) {
        setUser((prev) => (prev && data.profile.fullName ? { ...prev, fullName: data.profile.fullName } : prev));
      }
    } catch {
      setProfile(null);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    // Security feature: Automatically logout non-admin users after refreshing a page.
    // The admin page and admin role are explicitly exempt from this restriction.
    const storedRole = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('smf_role') : null;
    const isAdmin = storedRole === 'admin' || (typeof window !== 'undefined' && window.location.pathname.startsWith('/admin'));

    if (isPageReload() && !isAdmin) {
      const wasAuthenticated = sessionStorage.getItem('smf_authenticated') === 'true';
      sessionStorage.removeItem('smf_authenticated');
      sessionStorage.removeItem('smf_role');
      setAccessToken(null);
      setUser(null);
      setProfile(null);
      setMustChangePassword(false);
      setStatus('anonymous');

      // Call backend logout to revoke the refresh token cookie for non-admin
      void fetch('/api/v1/auth/logout', {
        method: 'POST',
        credentials: 'include',
        headers: { Accept: 'application/json' },
      });

      if (wasAuthenticated && window.location.pathname !== '/login') {
        window.location.replace('/login?reason=refreshed');
      }
      return;
    }

    (async () => {
      try {
        const session = await bootstrapSession();
        if (cancelled) return;
        if (session) {
          sessionStorage.setItem('smf_authenticated', 'true');
          sessionStorage.setItem('smf_role', session.user.role);
          setUser(session.user);
          setMustChangePassword(session.mustChangePassword === true);
          setStatus('authenticated');
          await loadProfile();
        } else {
          sessionStorage.removeItem('smf_authenticated');
          sessionStorage.removeItem('smf_role');
          setStatus('anonymous');
        }
      } catch {
        if (!cancelled) {
          sessionStorage.removeItem('smf_authenticated');
          sessionStorage.removeItem('smf_role');
          setStatus('anonymous');
        }
      }
    })();
    return () => { cancelled = true; };
  }, [loadProfile]);

  useEffect(() => {
    const handleBeforeUnload = () => {
      const storedRole = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('smf_role') : null;
      const isAdmin = storedRole === 'admin' || (typeof window !== 'undefined' && window.location.pathname.startsWith('/admin'));
      // Admin page and admin role are completely exempt from auto-logout on refresh
      if (isAdmin) return;

      if (sessionStorage.getItem('smf_authenticated') === 'true') {
        try {
          fetch('/api/v1/auth/logout', {
            method: 'POST',
            credentials: 'include',
            keepalive: true,
            headers: { Accept: 'application/json' },
          });
        } catch {
          // ignore
        }
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    const handleSessionRevoked = () => {
      if (sessionStorage.getItem('smf_authenticated') === 'true') {
        sessionStorage.removeItem('smf_authenticated');
        sessionStorage.removeItem('smf_role');
        setAccessToken(null);
        setUser(null);
        setProfile(null);
        setMustChangePassword(false);
        setStatus('anonymous');
        if (window.location.pathname !== '/login') {
          window.location.replace('/login?reason=concurrent');
        }
      }
    };
    window.addEventListener('smf:session-revoked', handleSessionRevoked);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('smf:session-revoked', handleSessionRevoked);
    };
  }, []);

  const applySession = useCallback(
    async (session: SessionPayload, forceChange = false) => {
      sessionStorage.setItem('smf_authenticated', 'true');
      sessionStorage.setItem('smf_role', session.user.role);
      setAccessToken(session.accessToken);
      setUser(session.user);
      setMustChangePassword(forceChange);
      setStatus('authenticated');
      await loadProfile();
    },
    [loadProfile],
  );

  const login = useCallback(
    async (email: string, password: string): Promise<void | AwaitingApprovalResponse | OtpRequiredResponse> => {
      // The server returns HTTP 202 for staff (admin approval) and borrowers (OTP).
      // The api() helper only throws on non-2xx, so we need to detect 202
      // by checking the response body shape.
      const raw = await api<
        | (SessionPayload & { mustChangePassword?: boolean })
        | { status: 'awaiting_approval'; requestId: string; pollToken: string; expiresAt: string }
        | { status: 'otp_required'; otpToken: string; email: string }
      >('/auth/login', { method: 'POST', body: { email, password } });

      if ('status' in raw && raw.status === 'awaiting_approval') {
        return raw as AwaitingApprovalResponse;
      }

      if ('status' in raw && raw.status === 'otp_required') {
        return raw as OtpRequiredResponse;
      }

      // Admin — normal session.
      const sp = raw as SessionPayload & { mustChangePassword?: boolean };
      await applySession(sp, sp.mustChangePassword === true);
    },
    [applySession],
  );

  const verifyOtp = useCallback(
    async (otpToken: string, code: string) => {
      const sp = await api<SessionPayload & { mustChangePassword?: boolean }>('/auth/verify-otp', {
        method: 'POST',
        body: { otpToken, code },
      });
      await applySession(sp, sp.mustChangePassword === true);
    },
    [applySession],
  );

  const resendOtp = useCallback(async (otpToken: string): Promise<OtpRequiredResponse> => {
    return api<OtpRequiredResponse>('/auth/resend-otp', {
      method: 'POST',
      body: { otpToken },
    });
  }, []);

  /** Called by the approval-polling screen once the admin approves. */
  const applyApprovedSession = useCallback(
    async (payload: SessionPayload) => {
      await applySession(payload);
    },
    [applySession],
  );

  const register = useCallback(
    async (input: {
      email: string;
      password: string;
      fullName: string;
      role: 'borrower' | 'staff';
      inviteCode?: string;
      staffId?: string;
    }): Promise<void | { pendingApproval: true } | OtpRequiredResponse> => {
      const session = await api<
        | SessionPayload
        | { status: 'pending_approval'; user: SessionPayload['user'] }
        | OtpRequiredResponse
      >('/auth/register', { method: 'POST', body: input });
      if ('status' in session) {
        if (session.status === 'otp_required') {
          return session;
        }
        return { pendingApproval: true as const };
      }
      if (!('accessToken' in session)) {
        return { pendingApproval: true as const };
      }
      await applySession(session);
    },
    [applySession],
  );

  const logout = useCallback(async () => {
    try {
      sessionStorage.removeItem('smf_authenticated');
      sessionStorage.removeItem('smf_role');
      await api<void>('/auth/logout', { method: 'POST', retryOn401: false });
    } finally {
      sessionStorage.removeItem('smf_authenticated');
      sessionStorage.removeItem('smf_role');
      setAccessToken(null);
      setUser(null);
      setProfile(null);
      setMustChangePassword(false);
      setStatus('anonymous');
    }
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({ status, user, profile, mustChangePassword, login, verifyOtp, resendOtp, register, applyApprovedSession, logout, refreshProfile: loadProfile }),
    [status, user, profile, mustChangePassword, login, verifyOtp, resendOtp, register, applyApprovedSession, logout, loadProfile],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside <AuthProvider>');
  return context;
}

/** Landing route per role (and staff tier). */
export function homeFor(role: SessionUser['role'], staffTier?: StaffTier | null): string {
  switch (role) {
    case 'staff':
      return staffTier === 'fraud_officer' ? '/staff/fraud-desk' : '/staff';
    case 'admin':
      return '/admin';
    default:
      return '/borrower';
  }
}

export const ROLE_LABEL: Record<SessionUser['role'], string> = {
  borrower: 'Borrower',
  staff: 'Staff',
  admin: 'Forensic admin',
};

export const STAFF_TIER_LABEL: Record<StaffTier, string> = {
  regular: 'Regular Staff',
  supervisor: 'Supervisor',
  finance_manager: 'Finance Manager',
  fraud_officer: 'Fraud Officer',
};
