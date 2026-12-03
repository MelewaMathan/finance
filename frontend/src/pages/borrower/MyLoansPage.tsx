import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Badge, Card, EmptyState, PageHeader, Spinner, TextInput } from '../../components/ui';
import { formatDate, formatMoney, percentFromBps } from '../../lib/format';
import { listLoans, STATUS_LABEL, STATUS_TONE, type LoanSummary } from '../../lib/loans';

/** Borrower view of every application and active loan. */
export function MyLoansPage() {
  const [searchParams] = useSearchParams();
  const [loans, setLoans] = useState<LoanSummary[] | null>(null);
  const [search, setSearch] = useState(() => searchParams.get('q') ?? '');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const paramQ = searchParams.get('q');
    if (paramQ !== null) setSearch(paramQ);
  }, [searchParams]);

  useEffect(() => {
    let cancelled = false;
    listLoans({ pageSize: 100 })
      .then((page) => {
        if (!cancelled) setLoans(page.items);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : 'Could not load your loans');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const filteredLoans = useMemo(() => {
    if (!loans) return null;
    const q = search.trim().toLowerCase();
    if (!q) return loans;
    return loans.filter(
      (loan) =>
        loan.ref.toLowerCase().includes(q) ||
        loan.purpose.toLowerCase().includes(q) ||
        STATUS_LABEL[loan.status].toLowerCase().includes(q) ||
        loan.frequency.toLowerCase().includes(q),
    );
  }, [loans, search]);

  return (
    <div>
      <PageHeader
        title="My loans"
        subtitle="Every application, its decision, and what is still outstanding."
        actions={
          <div className="flex flex-wrap items-center gap-3">
            <TextInput
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search reference, purpose, status…"
              aria-label="Search my loans"
              className="w-56 sm:w-64"
            />
            <Link to="/borrower/apply" className="btn-brand">
              New application
            </Link>
          </div>
        }
      />

      {error ? <Card title="Error">{error}</Card> : null}

      {!loans && !error ? <Spinner label="Loading your loans" /> : null}

      {loans && loans.length === 0 ? (
        <EmptyState
          title="No applications yet"
          description="Apply for your first loan; our staff will verify your identity before approving."
          action={
            <Link to="/borrower/apply" className="btn-brand">
              Apply for a loan
            </Link>
          }
        />
      ) : null}

      {filteredLoans && loans && loans.length > 0 && filteredLoans.length === 0 ? (
        <EmptyState
          title="No matching loans"
          description={`Nothing matched “${search}”.`}
          action={
            <button type="button" onClick={() => setSearch('')} className="btn-secondary">
              Clear search
            </button>
          }
        />
      ) : null}

      {filteredLoans && filteredLoans.length > 0 ? (
        <div className="space-y-3">
          {filteredLoans.map((loan) => (
            <Link
              key={loan.id}
              to={`/borrower/loans/${loan.id}`}
              className="card block p-5 transition hover:border-brand-300 hover:shadow-md"
            >
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-mono text-sm font-semibold text-slate-900">{loan.ref}</p>
                    <Badge tone={STATUS_TONE[loan.status]}>{STATUS_LABEL[loan.status]}</Badge>
                    {loan.agreementSha256 ? <Badge tone="info">Agreement sealed</Badge> : null}
                  </div>
                  <p className="mt-1 truncate text-sm text-slate-600">{loan.purpose}</p>
                  <p className="mt-1 text-xs text-slate-500">
                    {loan.institution.institutionName ?? loan.institution.fullName} · applied {formatDate(loan.createdAt)} ·{' '}
                    {percentFromBps(loan.rateBps)} × {loan.termCount} {loan.frequency}
                  </p>
                </div>
                <div className="shrink-0 text-left sm:text-right">
                  <p className="text-lg font-semibold text-slate-900">{formatMoney(loan.principalCents)}</p>
                  <p className="text-xs text-slate-500">
                    {loan.outstandingCents === null
                      ? `Total ${formatMoney(loan.totalRepayableCents)}`
                      : `Outstanding ${formatMoney(loan.outstandingCents)}`}
                  </p>
                </div>
              </div>
            </Link>
          ))}
        </div>
      ) : null}
    </div>
  );
}
