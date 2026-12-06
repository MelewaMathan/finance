import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert, Badge, Card, PageHeader, ShieldIcon, StatCard, TextInput } from '../../components/ui';
import {
  PROFILE_COMPLETENESS_LABELS,
  useAuth,
  type ProfileCompletenessField,
} from '../../lib/auth';
import { formatDate, formatMoney } from '../../lib/format';
import { listLoans, STATUS_LABEL, STATUS_TONE, type LoanSummary } from '../../lib/loans';

/**
 * Borrower dashboard: identity completeness plus the live state of their
 * loan overview.
 */
export function BorrowerDashboard() {
  const { user, profile } = useAuth();
  const [loans, setLoans] = useState<LoanSummary[] | null>(null);
  const [search, setSearch] = useState('');

  useEffect(() => {
    let cancelled = false;
    listLoans({ pageSize: 100 })
      .then((page) => {
        if (!cancelled) setLoans(page.items);
      })
      .catch(() => {
        if (!cancelled) setLoans([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const filteredLoans = useMemo(() => {
    const list = loans ?? [];
    const q = search.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (loan) =>
        loan.ref.toLowerCase().includes(q) ||
        loan.purpose.toLowerCase().includes(q) ||
        STATUS_LABEL[loan.status].toLowerCase().includes(q) ||
        loan.frequency.toLowerCase().includes(q),
    );
  }, [loans, search]);

  if (!user) return null;

  const active = (loans ?? []).filter((loan) => loan.status === 'disbursed' || loan.status === 'active');
  const outstanding = active.reduce((sum, loan) => sum + (loan.outstandingCents ?? 0), 0);
  const awaiting = (loans ?? []).filter((loan) => loan.status === 'pending' || loan.status === 'under_review');
  const overdueLoans = (loans ?? []).filter((loan) => (loan.overdueInstallments ?? 0) > 0);
  const totalOverdueInstallments = overdueLoans.reduce((sum, loan) => sum + (loan.overdueInstallments ?? 0), 0);
  const totalOverdueCents = overdueLoans.reduce((sum, loan) => sum + (loan.overdueCents ?? 0), 0);
  const earliestOverdueDate = overdueLoans
    .map((loan) => loan.oldestOverdueDate)
    .filter((d): d is string => Boolean(d))
    .sort()[0] ?? null;

  const checks: Array<{ key: ProfileCompletenessField; label: string }> = [
    { key: 'nationalId', label: 'National ID on file' },
    { key: 'phone', label: 'Phone number on file' },
    { key: 'occupation', label: 'Occupation recorded' },
    { key: 'monthlyIncomeCents', label: 'Monthly income recorded' },
    { key: 'kraPin', label: 'KRA PIN on file' },
  ];
  const completeness = profile?.completeness;
  const completed = completeness?.completed ?? 0;
  const checksWithStatus = checks.map((check) => ({
    ...check,
    done: completeness ? !completeness.missing.includes(check.key) : false,
  }));
  const missingLabels = completeness?.missing.map((field) => PROFILE_COMPLETENESS_LABELS[field]) ?? [];

  return (
    <div>
      <PageHeader
        title={`Karibu, ${user.fullName.split(' ')[0]}`}
        subtitle="Your borrowing record, repayment schedule and payment receipts."
        actions={
          <Link to="/borrower/apply" className="btn-brand">
            Apply for a loan
          </Link>
        }
      />

      {overdueLoans.length > 0 ? (
        <Alert tone="danger" className="mb-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-semibold">Delayed repayment notice</p>
              <p className="mt-1">
                You have {totalOverdueInstallments} overdue installment{totalOverdueInstallments === 1 ? '' : 's'} totaling{' '}
                <strong>{formatMoney(totalOverdueCents)}</strong>
                {earliestOverdueDate ? ` (due since ${formatDate(earliestOverdueDate)})` : ''}. Please make a payment to avoid further late penalties.
              </p>
            </div>
            <div className="flex flex-wrap gap-2 shrink-0">
              {overdueLoans.map((loan) => (
                <Link
                  key={loan.id}
                  to={`/borrower/loans/${loan.id}`}
                  className="rounded-lg bg-red-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-800 transition"
                >
                  Pay {loan.ref} →
                </Link>
              ))}
            </div>
          </div>
        </Alert>
      ) : null}

      {completeness && !completeness.complete ? (
        <Alert tone="warning" className="mb-5">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-semibold">Complete your profile</p>
              <p className="mt-1">
                Add the missing details before applying: {missingLabels.join(', ')}.
              </p>
            </div>
            <Link to="/profile" className="shrink-0 font-semibold underline">
              Update your profile
            </Link>
          </div>
        </Alert>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard label="Profile complete" value={`${completed}/${completeness?.total ?? 5}`} hint="Staff verify identity before approving" tone="brand" />
        <StatCard label="Monthly income" value={formatMoney(profile?.monthlyIncomeCents ?? null)} hint="Helps determine your loan limit" />
        <StatCard
          label="Outstanding"
          value={formatMoney(outstanding)}
          hint={active.length > 0 ? `${active.length} active loan${active.length === 1 ? '' : 's'}` : 'No active loans'}
        />
      </div>

      {loans && loans.length > 0 ? (
        <div className="mt-5">
          <Card
            title="Recent applications"
            actions={
              <div className="flex items-center gap-3">
                <TextInput
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search reference, purpose, status…"
                  aria-label="Search your loans"
                  className="w-48 sm:w-64"
                />
                <Link to="/borrower/loans" className="shrink-0 text-sm font-semibold text-brand-700 hover:underline">
                  View all →
                </Link>
              </div>
            }
          >
            {filteredLoans.length === 0 ? (
              <p className="py-3 text-sm text-slate-500">
                No loans match “{search}”.{' '}
                <button type="button" onClick={() => setSearch('')} className="font-semibold text-brand-700 hover:underline">
                  Clear search
                </button>
              </p>
            ) : (
            <ul className="divide-y divide-slate-100">
              {filteredLoans.slice(0, search.trim() ? 20 : 4).map((loan) => (
                <li key={loan.id} className="flex items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <Link to={`/borrower/loans/${loan.id}`} className="font-mono text-sm font-semibold text-slate-900 hover:underline">
                      {loan.ref}
                    </Link>
                    <p className="truncate text-xs text-slate-500">{loan.purpose}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {(loan.overdueInstallments ?? 0) > 0 ? (
                      <Badge tone="danger">Overdue ({loan.overdueInstallments})</Badge>
                    ) : null}
                    {loan.status === 'pending' || loan.status === 'under_review' ? (
                      <span className="text-xs text-slate-500">{awaiting.length} awaiting</span>
                    ) : null}
                    <Badge tone={STATUS_TONE[loan.status]}>{STATUS_LABEL[loan.status]}</Badge>
                  </div>
                </li>
              ))}
            </ul>
            )}
          </Card>
        </div>
      ) : null}

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <Card title="Verification checklist" description="Complete these before your first application.">
          <ul className="space-y-3">
            {checksWithStatus.map((check) => (
              <li key={check.label} className="flex items-center justify-between gap-3 text-sm">
                <span className="text-slate-700">{check.label}</span>
                {check.done ? <Badge tone="success">Complete</Badge> : <Badge tone="warning">Missing</Badge>}
              </li>
            ))}
          </ul>
          <Link to="/profile" className="mt-4 inline-block text-sm font-semibold text-brand-700 hover:underline">
            Update your profile →
          </Link>
        </Card>

        <Card title="How your account is protected">
          <ul className="space-y-3 text-sm text-slate-600">
            <li className="flex gap-2">
              <ShieldIcon className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" />
              Every repayment generates a verified receipt you can check anytime.
            </li>
            <li className="flex gap-2">
              <ShieldIcon className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" />
              Your personal and identity details are kept private and secure.
            </li>
            <li className="flex gap-2">
              <ShieldIcon className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" />
              Duplicate or invalid payment codes are automatically held for review.
            </li>
          </ul>
        </Card>
      </div>
    </div>
  );
}
