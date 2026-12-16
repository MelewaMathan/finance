import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge, EmptyState, PageHeader, Spinner, TextInput } from '../../components/ui';
import { STAFF_TIER_LABEL, useAuth } from '../../lib/auth';
import { formatDate, formatMoney, percentFromBps } from '../../lib/format';
import { listLoans, RISK_LABEL, RISK_TONE, STATUS_LABEL, STATUS_TONE, type LoanStatus, type LoanSummary } from '../../lib/loans';

const TABS: Array<{ key: LoanStatus | 'all'; label: string }> = [
  { key: 'pending', label: 'New' },
  { key: 'under_review', label: 'Identity Verified' },
  { key: 'supervisor_review', label: 'Supervisor Review' },
  { key: 'manager_review', label: 'Manager Review' },
  { key: 'approved', label: 'Approved' },
  { key: 'held', label: 'Held' },
  { key: 'disbursed', label: 'Disbursed' },
  { key: 'all', label: 'All' },
];

const PRESET_META: Record<'pending' | 'approved' | 'rejected', {
  title: string;
  subtitle: string;
  emptyTitle: string;
  emptyDescription: string;
}> = {
  pending: {
    title: 'Pending loans',
    subtitle: 'New borrower loan applications awaiting staff review.',
    emptyTitle: 'No pending loans',
    emptyDescription: 'New applications from borrowers will appear here.',
  },
  approved: {
    title: 'Approved loans',
    subtitle: 'Loans you approved at your review stage.',
    emptyTitle: 'No approved loans',
    emptyDescription: 'Loans you approve will remain here.',
  },
  rejected: {
    title: 'Rejected loans',
    subtitle: 'Loans you declined at your review stage.',
    emptyTitle: 'No rejected loans',
    emptyDescription: 'Loans you decline will remain here.',
  },
};

/** Institution-wide staff application queue, optionally locked to a preset status. */
export function ApplicationsPage({ presetStatus }: { presetStatus?: 'pending' | 'approved' | 'rejected' } = {}) {
  const { user } = useAuth();
  const staffTier = user?.staffTier ?? 'regular';
  const defaultTab: LoanStatus =
    staffTier === 'supervisor'
      ? 'supervisor_review'
      : staffTier === 'finance_manager'
        ? 'manager_review'
        : 'pending';
  const resolvedPresetStatus: LoanStatus | undefined =
    presetStatus === 'pending' ? defaultTab : presetStatus;
  const [tab, setTab] = useState<LoanStatus | 'all'>(resolvedPresetStatus ?? defaultTab);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [loans, setLoans] = useState<LoanSummary[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setTab(resolvedPresetStatus ?? defaultTab);
    setPage(1);
    setQuery('');
  }, [resolvedPresetStatus, defaultTab]);

  const activeStatus = resolvedPresetStatus ?? tab;

  const load = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoans(null);
        setError(null);
      }
      try {
        const isMyDecision = presetStatus === 'approved' || presetStatus === 'rejected';
        const res = await listLoans({
          status: isMyDecision ? undefined : activeStatus === 'all' ? undefined : activeStatus,
          myDecision: isMyDecision ? presetStatus : undefined,
          q: query.trim() || undefined,
          page,
          pageSize: 50,
        });
        setLoans(res.items);
        setTotal(res.total);
        if (!silent) setError(null);
      } catch (cause: unknown) {
        if (!silent) setError(cause instanceof Error ? cause.message : 'Could not load applications');
      }
    },
    [activeStatus, presetStatus, query, page],
  );

  useEffect(() => {
    void load(false);
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void load(true);
      }
    }, 5_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load(true);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load]);

  const presetMeta = presetStatus ? PRESET_META[presetStatus] : null;
  const pendingSubtitleByTier: Record<string, string> = {
    supervisor: 'Loans approved by Regular Staff awaiting your supervisor review.',
    finance_manager: 'Loans approved by Supervisor awaiting your Finance Manager decision.',
    regular: 'New borrower loan applications awaiting initial staff review.',
  };

  return (
    <div>
      <PageHeader
        title={presetMeta ? presetMeta.title : 'Applications'}
        subtitle={
          presetStatus === 'pending'
            ? (pendingSubtitleByTier[staffTier] ?? presetMeta?.subtitle)
            : presetMeta
              ? presetMeta.subtitle
              : `Signed in as ${STAFF_TIER_LABEL[staffTier]}. Review applications in your queue and track multi-stage approvals.`
        }
        actions={
          <span className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-700">
            <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
            Live · auto-updating
          </span>
        }
      />

      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        {!presetStatus ? (
          <div className="flex flex-wrap gap-2" role="tablist" aria-label="Application status">
            {TABS.map((item) => (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={tab === item.key}
                onClick={() => {
                  setTab(item.key);
                  setPage(1);
                }}
                className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                  tab === item.key ? 'bg-ink-900 text-white' : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        ) : (
          <div />
        )}
        <div className="w-full sm:w-64">
          <TextInput
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setPage(1);
            }}
            placeholder="Search reference or purpose"
            aria-label="Search applications"
          />
        </div>
      </div>

      {error ? <EmptyState title="Could not load applications" description={error} /> : null}
      {!loans && !error ? <Spinner label="Loading applications" /> : null}

      {loans && loans.length === 0 ? (
        <EmptyState
          title={presetMeta ? presetMeta.emptyTitle : tab === 'all' ? 'No institution applications' : 'Nothing in this queue'}
          description={
            presetMeta
              ? presetMeta.emptyDescription
              : tab === 'pending'
                ? 'New applications from borrowers will appear here.'
                : 'Switch tabs to see loans in other states.'
          }
        />
      ) : null}

      {loans && loans.length > 0 ? (
        <div>
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3 font-semibold">Borrower</th>
                  <th className="px-4 py-3 font-semibold">Loan</th>
                  <th className="px-4 py-3 font-semibold">Terms</th>
                  <th className="px-4 py-3 font-semibold">Applied</th>
                  <th className="px-4 py-3 font-semibold">Risk</th>
                  <th className="px-4 py-3 font-semibold">Status</th>
                  <th className="px-4 py-3" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loans.map((loan) => (
                  <tr key={loan.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <p className="font-medium text-slate-900">{loan.borrower.fullName}</p>
                      <p className="text-xs text-slate-500">{loan.borrower.email}</p>
                    </td>
                    <td className="px-4 py-3">
                      <p className="font-mono text-xs text-slate-700">{loan.ref}</p>
                      <p className="text-xs text-slate-500">{loan.purpose}</p>
                    </td>
                    <td className="px-4 py-3">
                      <p className="font-medium">{formatMoney(loan.principalCents)}</p>
                      <p className="text-xs text-slate-500">
                        {percentFromBps(loan.rateBps)} × {loan.termCount} {loan.frequency}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">{formatDate(loan.createdAt)}</td>
                    <td className="px-4 py-3">
                      {loan.score ? (
                        <span className="flex items-center gap-2">
                          <span className="font-semibold text-slate-900">{loan.score.score}</span>
                          <Badge tone={loan.score.riskLevel ? RISK_TONE[loan.score.riskLevel] : 'neutral'}>
                            {loan.score.riskLevel ? RISK_LABEL[loan.score.riskLevel] : 'not scored'}
                          </Badge>
                        </span>
                      ) : (
                        <span className="text-xs text-slate-400">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {presetStatus === 'approved' ? (
                        <Badge tone="success">Approved</Badge>
                      ) : presetStatus === 'rejected' ? (
                        <Badge tone="danger">Rejected</Badge>
                      ) : (
                        <Badge tone={STATUS_TONE[loan.status]}>{STATUS_LABEL[loan.status]}</Badge>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Link to={`/staff/loans/${loan.id}`} className="text-sm font-semibold text-brand-700 hover:underline">
                        Review →
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-3 flex items-center justify-between text-sm text-slate-600">
            <span>
              Showing {(page - 1) * 50 + 1}–{Math.min(page * 50, total)} of {total} applications
            </span>
            <div className="flex gap-2">
              <button type="button" className="btn-secondary" disabled={page === 1} onClick={() => setPage((current) => current - 1)}>
                Previous
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={page * 50 >= total}
                onClick={() => setPage((current) => current + 1)}
              >
                Next
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
