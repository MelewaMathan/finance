import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert, Badge, Card, EmptyState, PageHeader, Spinner, TextInput } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { messageOf } from '../../lib/errors';
import { formatDateTime } from '../../lib/format';
import {
  listFraudReports,
  respondFraudReport,
  SEVERITY_TONE,
  type FraudReport,
  type ReportRecipientScope,
} from '../../lib/fraud';

const REPORT_TONE: Record<string, 'warning' | 'info' | 'success'> = {
  open: 'warning',
  acknowledged: 'info',
  resolved: 'success',
};

const SCOPE_LABEL: Record<ReportRecipientScope, string> = {
  both: 'Finance Manager & Admin',
  finance_manager: 'Finance Manager only',
  admin: 'Admin only',
};

/**
 * Shared Fraud Reports inbox for the Finance Manager (/staff/fraud-reports)
 * and the Admin (/admin/fraud-reports).
 */
export function FraudReportsPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const [reports, setReports] = useState<FraudReport[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const items = await listFraudReports();
      setReports(items);
      if (!silent) setError(null);
    } catch (caught) {
      if (!silent) setError(messageOf(caught));
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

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

  async function handleRespond(reportId: string, action: 'acknowledge' | 'resolve') {
    const note = (notes[reportId] ?? '').trim();
    if (note.length < 3) return;
    setBusyId(reportId);
    setError(null);
    try {
      await respondFraudReport(reportId, action, note);
      setFlash(action === 'resolve' ? 'Report marked as resolved.' : 'Report acknowledged.');
      setNotes((prev) => ({ ...prev, [reportId]: '' }));
      await load(true);
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div>
      <PageHeader
        title="Fraud Officer Reports"
        subtitle={
          isAdmin
            ? 'Escalations and investigation reports filed by the Fraud Officer to Admin oversight.'
            : 'Investigation reports filed by the Fraud Officer requiring Finance Manager review or action.'
        }
        actions={
          <span className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-700">
            <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
            Live · auto-updating
          </span>
        }
      />

      {error ? (
        <div className="mb-4">
          <Alert tone="danger">{error}</Alert>
        </div>
      ) : null}
      {flash ? (
        <div className="mb-4">
          <Alert tone="info">{flash}</Alert>
        </div>
      ) : null}

      {loading ? <Spinner label="Loading fraud reports" /> : null}

      {!loading && reports.length === 0 ? (
        <EmptyState
          title="No fraud reports yet"
          description="Reports filed by the Fraud Officer to your role will appear here automatically."
        />
      ) : null}

      <div className="space-y-4">
        {reports.map((report) => {
          const note = notes[report.id] ?? '';
          const noteTooShort = note.trim().length < 3;
          const isBusy = busyId === report.id;
          const loanPath = report.loanId ? (isAdmin ? `/admin/timeline?loanId=${report.loanId}` : `/staff/loans/${report.loanId}`) : null;

          return (
            <Card key={report.id}>
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={SEVERITY_TONE[report.severity]}>{report.severity}</Badge>
                <Badge tone={REPORT_TONE[report.status] ?? 'info'}>{report.status}</Badge>
                <Badge tone="neutral">{SCOPE_LABEL[report.recipientScope]}</Badge>
                {report.loanRef && loanPath ? (
                  <Link to={loanPath} className="text-xs font-semibold text-brand-700 hover:underline">
                    Loan {report.loanRef}
                  </Link>
                ) : null}
              </div>

              <h3 className="mt-2 text-base font-semibold text-slate-900">{report.title}</h3>
              <p className="mt-1 text-sm text-slate-700 whitespace-pre-line">{report.summary}</p>
              {report.recommendedAction ? (
                <p className="mt-2 text-sm text-slate-700">
                  <strong>Recommended action:</strong> {report.recommendedAction}
                </p>
              ) : null}
              <p className="mt-2 text-xs text-slate-500">
                Filed by <strong>{report.createdByName}</strong> (Fraud Officer) · {formatDateTime(report.createdAt)}
              </p>

              {(report.managerAcknowledgedAt || report.adminAcknowledgedAt) ? (
                <div className="mt-3 space-y-1 rounded-xl bg-slate-50 p-3 text-xs text-slate-700">
                  {report.managerAcknowledgedAt ? (
                    <p>
                      <strong>Finance Manager ({report.managerAcknowledgedByName ?? 'Manager'}):</strong> {report.managerNote}{' '}
                      <span className="text-slate-400">· {formatDateTime(report.managerAcknowledgedAt)}</span>
                    </p>
                  ) : null}
                  {report.adminAcknowledgedAt ? (
                    <p>
                      <strong>Admin ({report.adminAcknowledgedByName ?? 'Admin'}):</strong> {report.adminNote}{' '}
                      <span className="text-slate-400">· {formatDateTime(report.adminAcknowledgedAt)}</span>
                    </p>
                  ) : null}
                </div>
              ) : null}

              {report.status !== 'resolved' ? (
                <div className="mt-4 border-t border-slate-100 pt-4">
                  <TextInput
                    aria-label="Response note"
                    placeholder="Add acknowledgement or action note (min 3 characters)"
                    value={note}
                    onChange={(e) => setNotes((prev) => ({ ...prev, [report.id]: e.target.value }))}
                  />
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="btn-secondary text-xs"
                      disabled={noteTooShort || isBusy}
                      onClick={() => void handleRespond(report.id, 'acknowledge')}
                    >
                      Acknowledge
                    </button>
                    <button
                      type="button"
                      className="btn-primary text-xs"
                      disabled={noteTooShort || isBusy}
                      onClick={() => void handleRespond(report.id, 'resolve')}
                    >
                      Mark resolved
                    </button>
                  </div>
                </div>
              ) : null}
            </Card>
          );
        })}
      </div>
    </div>
  );
}

