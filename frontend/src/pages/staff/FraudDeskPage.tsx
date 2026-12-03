import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Alert, Badge, Card, EmptyState, Field, PageHeader, Select, Spinner, StatCard, TextInput } from '../../components/ui';
import { STAFF_TIER_LABEL, useAuth } from '../../lib/auth';
import type { StaffTier } from '../../lib/api';
import { messageOf } from '../../lib/errors';
import { formatDateTime } from '../../lib/format';
import {
  createFraudReport,
  flagTypeLabel,
  getFraudSummary,
  listAlerts,
  listEscalations,
  listFlags,
  listFraudReports,
  markAlertRead,
  resolveFlag,
  resolveHold,
  SEVERITY_TONE,
  STATUS_TONE,
  updateEscalationStatus,
  type AlertItem,
  type FlagSeverity,
  type FlagStatus,
  type FraudEscalation,
  type FraudFlag,
  type FraudReport,
  type FraudSummary,
  type ReportRecipientScope,
} from '../../lib/fraud';

type DeskTab = 'escalations' | 'flags' | 'reports';

const ESC_TONE: Record<string, 'warning' | 'info' | 'success'> = {
  open: 'warning',
  investigating: 'info',
  resolved: 'success',
};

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
 * Dedicated Fraud Officer workspace.
 *
 * The Fraud Officer deals strictly with fraud:
 *  1. Receives & manages fraud alarms escalated by other staff or automated rules
 *  2. Investigates & resolves fraud flags and held transactions
 *  3. Files formal fraud reports to Finance Manager and/or Admin
 */
export function FraudDeskPage() {
  const { user } = useAuth();
  const isFraudOfficer = user?.role === 'staff' && user.staffTier === 'fraud_officer';

  const [tab, setTab] = useState<DeskTab>('escalations');
  const [summary, setSummary] = useState<FraudSummary | null>(null);
  const [escalations, setEscalations] = useState<FraudEscalation[]>([]);
  const [alerts, setAlerts] = useState<{ items: AlertItem[]; unread: number }>({ items: [], unread: 0 });
  const [flags, setFlags] = useState<FraudFlag[]>([]);
  const [reports, setReports] = useState<FraudReport[]>([]);
  const [flagStatus, setFlagStatus] = useState<FlagStatus | 'all'>('open');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});

  // Report composer state
  const [recipientScope, setRecipientScope] = useState<ReportRecipientScope>('both');
  const [reportSeverity, setReportSeverity] = useState<FlagSeverity>('high');
  const [reportTitle, setReportTitle] = useState('');
  const [reportSummary, setReportSummary] = useState('');
  const [reportAction, setReportAction] = useState('');
  const [reportLoanId, setReportLoanId] = useState('');
  const [reportFlagId, setReportFlagId] = useState('');
  const [reportBusy, setReportBusy] = useState(false);

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const [nextSummary, nextEsc, inbox, nextFlags, nextReports] = await Promise.all([
          getFraudSummary(),
          listEscalations('all'),
          listAlerts(false),
          listFlags({ status: flagStatus }),
          listFraudReports().catch(() => [] as FraudReport[]),
        ]);
        setSummary(nextSummary);
        setEscalations(nextEsc);
        setAlerts({ items: inbox.alerts, unread: inbox.unread });
        setFlags(nextFlags);
        setReports(nextReports);
        if (!silent) setError(null);
      } catch (caught) {
        if (!silent) setError(messageOf(caught));
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [flagStatus],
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

  async function runAction(id: string, fn: () => Promise<string>) {
    setBusyId(id);
    setError(null);
    try {
      setFlash(await fn());
      await load(true);
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusyId(null);
    }
  }

  async function submitReport(event: FormEvent) {
    event.preventDefault();
    setReportBusy(true);
    setError(null);
    try {
      await createFraudReport({
        recipientScope,
        severity: reportSeverity,
        title: reportTitle.trim(),
        summary: reportSummary.trim(),
        recommendedAction: reportAction.trim() || undefined,
        loanId: reportLoanId.trim() || undefined,
        flagId: reportFlagId.trim() || undefined,
      });
      setFlash(`Report sent to ${SCOPE_LABEL[recipientScope]}.`);
      setReportTitle('');
      setReportSummary('');
      setReportAction('');
      setReportLoanId('');
      setReportFlagId('');
      await load(true);
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setReportBusy(false);
    }
  }

  function startReportFrom(opts: { title: string; severity: FlagSeverity; loanId?: string | null; flagId?: string | null }) {
    setReportTitle(opts.title);
    setReportSeverity(opts.severity);
    setReportLoanId(opts.loanId ?? '');
    setReportFlagId(opts.flagId ?? '');
    setTab('reports');
  }

  const openEscCount = escalations.filter((e) => e.status !== 'resolved').length;
  const openReportCount = reports.filter((r) => r.status !== 'resolved').length;

  return (
    <div>
      <PageHeader
        title="Fraud Officer Desk"
        subtitle="Dedicated fraud operations: triage staff fraud notifications, manage flags and held funds, and report to the Finance Manager and Admin."
        actions={
          <span className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-700">
            <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
            Live · auto-updating
          </span>
        }
      />

      {!isFraudOfficer ? (
        <Alert tone="warning" className="mb-4">
          Read-only notice: only an account assigned the <strong>Fraud Officer</strong> tier can resolve escalations or file official fraud reports here.
        </Alert>
      ) : null}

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

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Staff fraud notifications"
          value={openEscCount}
          hint="Escalated by staff for review"
          tone={openEscCount > 0 ? 'warning' : 'default'}
        />
        <StatCard
          label="Open fraud flags"
          value={summary ? summary.openFlags : '—'}
          hint={summary ? `${summary.bySeverity.critical} critical · ${summary.bySeverity.high} high` : undefined}
          tone={summary && summary.bySeverity.critical > 0 ? 'danger' : summary && summary.openFlags > 0 ? 'warning' : 'default'}
        />
        <StatCard
          label="Held payments"
          value={summary ? summary.heldMovements : '—'}
          hint="Funds parked awaiting decision"
          tone={summary && summary.heldMovements > 0 ? 'warning' : 'default'}
        />
        <StatCard
          label="Open reports"
          value={openReportCount}
          hint="Sent to Finance Manager & Admin"
          tone="brand"
        />
      </div>

      {/* Desk tabs */}
      <div className="mt-6 mb-5 flex flex-wrap gap-1 rounded-xl border border-slate-200 bg-slate-50 p-1 w-fit">
        {(
          [
            { key: 'escalations', label: 'Staff Alarms & Escalations', count: openEscCount },
            { key: 'flags', label: 'Manage Flags & Holds', count: summary?.openFlags },
            { key: 'reports', label: 'Report to Manager & Admin', count: openReportCount },
          ] as Array<{ key: DeskTab; label: string; count?: number }>
        ).map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => setTab(item.key)}
            className={`flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors ${
              tab === item.key ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {item.label}
            {item.count !== undefined && item.count > 0 ? (
              <span className="rounded-full bg-brand-600 px-2 py-0.5 text-xs font-semibold text-white">{item.count}</span>
            ) : null}
          </button>
        ))}
      </div>

      {loading ? <Spinner label="Loading Fraud Desk" /> : null}

      {/* Tab 1: Staff notifications + system alerts */}
      {tab === 'escalations' && !loading ? (
        <div className="space-y-5">
          {alerts.unread > 0 ? (
            <Card title={`Unread Fraud Alarms (${alerts.unread})`} description="Automatic detections and urgent alerts delivered to your inbox.">
              <ul className="divide-y divide-slate-100">
                {alerts.items.filter((a) => !a.readAt).slice(0, 6).map((alert) => (
                  <li key={alert.id} className="flex items-start justify-between gap-3 py-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone={SEVERITY_TONE[alert.severity]}>{alert.severity}</Badge>
                        <p className="text-sm font-medium text-slate-900">{alert.title}</p>
                      </div>
                      <p className="mt-1 text-sm text-slate-600">{alert.body}</p>
                      <p className="mt-1 text-xs text-slate-400">{formatDateTime(alert.createdAt)}</p>
                    </div>
                    <button
                      type="button"
                      className="text-xs font-semibold text-brand-700 hover:underline shrink-0"
                      disabled={busyId === alert.id}
                      onClick={() =>
                        void runAction(alert.id, async () => {
                          await markAlertRead(alert.id);
                          return 'Alarm marked as read.';
                        })
                      }
                    >
                      Mark read
                    </button>
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}

          <Card title="Staff Fraud Notifications" description="Suspected fraud escalated to you by Regular Staff, Supervisors, or Finance Managers.">
            {escalations.length === 0 ? (
              <EmptyState
                title="No staff escalations yet"
                description="When another staff member spots suspicious activity or notifies you from a fraud alarm, it appears here immediately."
              />
            ) : (
              <div className="divide-y divide-slate-100">
                {escalations.map((esc) => {
                  const note = notes[esc.id] ?? '';
                  const noteTooShort = note.trim().length < 5;
                  const isBusy = busyId === esc.id;
                  const tierLabel = STAFF_TIER_LABEL[(esc.reportedByTier as StaffTier) ?? 'regular'] ?? esc.reportedByTier;

                  return (
                    <div key={esc.id} className="py-4">
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge tone={SEVERITY_TONE[esc.severity]}>{esc.severity}</Badge>
                            <Badge tone={ESC_TONE[esc.status] ?? 'info'}>{esc.status}</Badge>
                            {esc.loanRef && esc.loanId ? (
                              <Link to={`/staff/loans/${esc.loanId}`} className="text-xs font-semibold text-brand-700 hover:underline">
                                Loan {esc.loanRef}
                              </Link>
                            ) : null}
                          </div>
                          <h3 className="mt-2 text-sm font-semibold text-slate-900">{esc.title}</h3>
                          <p className="mt-1 text-sm text-slate-700">{esc.message}</p>
                          <p className="mt-1 text-xs text-slate-500">
                            Notified by <strong>{esc.reportedByName}</strong> ({tierLabel}) · {formatDateTime(esc.createdAt)}
                          </p>
                          {esc.resolutionNote ? (
                            <p className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700">
                              <strong>Fraud Officer note:</strong> {esc.resolutionNote}
                              {esc.handledByName ? ` — ${esc.handledByName}` : ''}
                            </p>
                          ) : null}
                        </div>

                        {isFraudOfficer ? (
                          <button
                            type="button"
                            className="btn-ghost text-xs shrink-0"
                            onClick={() =>
                              startReportFrom({
                                title: `Investigation: ${esc.title}`,
                                severity: esc.severity,
                                loanId: esc.loanId,
                                flagId: esc.flagId,
                              })
                            }
                          >
                            Escalate in report →
                          </button>
                        ) : null}
                      </div>

                      {isFraudOfficer && esc.status !== 'resolved' ? (
                        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
                          <TextInput
                            aria-label="Investigation note"
                            placeholder="Action taken or findings (min 5 chars)"
                            value={note}
                            onChange={(e) => setNotes((prev) => ({ ...prev, [esc.id]: e.target.value }))}
                          />
                          <div className="flex gap-2 shrink-0">
                            {esc.status === 'open' ? (
                              <button
                                type="button"
                                className="btn-secondary text-xs"
                                disabled={noteTooShort || isBusy}
                                onClick={() =>
                                  void runAction(esc.id, async () => {
                                    await updateEscalationStatus(esc.id, 'investigating', note.trim());
                                    return 'Marked as investigating.';
                                  })
                                }
                              >
                                Mark investigating
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="btn-primary text-xs"
                              disabled={noteTooShort || isBusy}
                              onClick={() =>
                                void runAction(esc.id, async () => {
                                  await updateEscalationStatus(esc.id, 'resolved', note.trim());
                                  return 'Escalation resolved and reporting staff notified.';
                                })
                              }
                            >
                              Resolve
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </div>
      ) : null}

      {/* Tab 2: Flags & Held Funds */}
      {tab === 'flags' && !loading ? (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1 w-fit">
            {(['open', 'cleared', 'confirmed', 'all'] as const).map((statusKey) => (
              <button
                key={statusKey}
                type="button"
                onClick={() => setFlagStatus(statusKey)}
                className={`rounded-lg px-3 py-1.5 text-sm font-medium capitalize transition ${
                  flagStatus === statusKey ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {statusKey}
              </button>
            ))}
          </div>

          {flags.length === 0 ? (
            <EmptyState title="No flags in this view" description="Switch status tabs to inspect cleared or confirmed flags." />
          ) : (
            flags.map((flag) => {
              const heldHere = flag.transactionStatus === 'held';
              const canAct = flag.status === 'open' && isFraudOfficer;
              const note = notes[flag.id] ?? '';
              const noteTooShort = note.trim().length < 5;
              const isBusy = busyId === flag.id;

              return (
                <Card key={flag.id}>
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone={SEVERITY_TONE[flag.severity]}>{flag.severity}</Badge>
                        <Badge tone={STATUS_TONE[flag.status]}>{flag.status}</Badge>
                        {heldHere ? <Badge tone="warning">money on hold</Badge> : null}
                      </div>
                      <h3 className="mt-2 text-base font-semibold text-slate-900">{flagTypeLabel(flag.flagType)}</h3>
                      <p className="mt-1 text-sm text-slate-600">
                        {flag.borrowerName ?? 'Unknown borrower'}
                        {flag.loanRef && flag.loanId ? (
                          <>
                            {' · '}
                            <Link to={`/staff/loans/${flag.loanId}`} className="font-medium text-brand-700 hover:underline">
                              {flag.loanRef}
                            </Link>
                          </>
                        ) : null}
                        <span className="text-slate-400"> · {formatDateTime(flag.createdAt)}</span>
                      </p>
                      {heldHere ? (
                        <p className="mt-2 text-sm text-amber-800">{flag.transactionHoldReason ?? 'Transaction is parked on hold.'}</p>
                      ) : null}
                      {flag.resolutionNote ? (
                        <p className="mt-2 text-sm text-slate-600">
                          <strong>Note:</strong> {flag.resolutionNote} ({flag.reviewedBy ?? 'Reviewer'})
                        </p>
                      ) : null}
                    </div>

                    {isFraudOfficer ? (
                      <button
                        type="button"
                        className="btn-ghost text-xs shrink-0"
                        onClick={() =>
                          startReportFrom({
                            title: `${flagTypeLabel(flag.flagType)}${flag.loanRef ? ` (${flag.loanRef})` : ''}`,
                            severity: flag.severity,
                            loanId: flag.loanId,
                            flagId: flag.id,
                          })
                        }
                      >
                        Report to Manager & Admin →
                      </button>
                    ) : null}
                  </div>

                  {canAct ? (
                    <div className="mt-4 border-t border-slate-100 pt-4">
                      <TextInput
                        aria-label="Fraud Officer note"
                        placeholder="Document your decision (min 5 characters)"
                        value={note}
                        onChange={(e) => setNotes((prev) => ({ ...prev, [flag.id]: e.target.value }))}
                      />
                      <div className="mt-3 flex flex-wrap gap-2">
                        <button
                          type="button"
                          className="btn-secondary"
                          disabled={noteTooShort || isBusy}
                          onClick={() =>
                            void runAction(flag.id, async () => {
                              await resolveFlag(flag.id, 'cleared', note.trim());
                              return 'Flag cleared.';
                            })
                          }
                        >
                          Clear flag
                        </button>
                        <button
                          type="button"
                          className="btn-danger"
                          disabled={noteTooShort || isBusy}
                          onClick={() =>
                            void runAction(flag.id, async () => {
                              await resolveFlag(flag.id, 'confirmed', note.trim());
                              return 'Flag confirmed as fraud.';
                            })
                          }
                        >
                          Confirm fraud
                        </button>
                        {heldHere && flag.loanId ? (
                          <>
                            <button
                              type="button"
                              className="btn-primary"
                              disabled={noteTooShort || isBusy}
                              onClick={() =>
                                void runAction(flag.id, async () => {
                                  await resolveHold(flag.loanId as string, 'release', note.trim());
                                  return 'Held funds released.';
                                })
                              }
                            >
                              Release money
                            </button>
                            <button
                              type="button"
                              className="btn-secondary"
                              disabled={noteTooShort || isBusy}
                              onClick={() =>
                                void runAction(flag.id, async () => {
                                  await resolveHold(flag.loanId as string, 'reject', note.trim());
                                  return 'Held movement rejected.';
                                })
                              }
                            >
                              Reject movement
                            </button>
                          </>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </Card>
              );
            })
          )}
        </div>
      ) : null}

      {/* Tab 3: Formal Fraud Reports to Finance Manager & Admin */}
      {tab === 'reports' && !loading ? (
        <div className="grid gap-5 lg:grid-cols-[minmax(18rem,0.9fr)_minmax(0,1.1fr)]">
          <Card
            title="Submit Fraud Report"
            description="Send formal fraud findings and action requests directly to the Finance Manager, Admin, or both."
          >
            <form className="space-y-4" onSubmit={submitReport}>
              <Field label="Send report to" htmlFor="reportScope">
                <Select
                  id="reportScope"
                  value={recipientScope}
                  onChange={(e) => setRecipientScope(e.target.value as ReportRecipientScope)}
                >
                  <option value="both">Both Finance Manager &amp; Admin</option>
                  <option value="finance_manager">Finance Manager only</option>
                  <option value="admin">Admin only</option>
                </Select>
              </Field>

              <Field label="Severity" htmlFor="reportSeverity">
                <Select
                  id="reportSeverity"
                  value={reportSeverity}
                  onChange={(e) => setReportSeverity(e.target.value as FlagSeverity)}
                >
                  <option value="critical">Critical</option>
                  <option value="high">High</option>
                  <option value="medium">Medium</option>
                  <option value="low">Low</option>
                </Select>
              </Field>

              <Field label="Report title" htmlFor="reportTitle">
                <TextInput
                  id="reportTitle"
                  required
                  minLength={3}
                  maxLength={150}
                  value={reportTitle}
                  onChange={(e) => setReportTitle(e.target.value)}
                  placeholder="e.g. Suspected receipt reuse across 2 accounts"
                />
              </Field>

              <Field label="Investigation summary" htmlFor="reportSummary">
                <textarea
                  id="reportSummary"
                  required
                  minLength={10}
                  maxLength={2000}
                  rows={4}
                  value={reportSummary}
                  onChange={(e) => setReportSummary(e.target.value)}
                  placeholder="Summarize the evidence, affected loans/accounts, and risk exposure."
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-brand-500 focus:outline-none"
                />
              </Field>

              <Field label="Recommended action (optional)" htmlFor="reportAction">
                <TextInput
                  id="reportAction"
                  maxLength={1000}
                  value={reportAction}
                  onChange={(e) => setReportAction(e.target.value)}
                  placeholder="e.g. Suspend account, reject held disbursement, freeze profile"
                />
              </Field>

              <button type="submit" className="btn-primary w-full" disabled={!isFraudOfficer || reportBusy}>
                {reportBusy ? 'Submitting report…' : 'Send report'}
              </button>
            </form>
          </Card>

          <Card title="Submitted Fraud Reports" description="Track acknowledgements and actions from the Finance Manager and Admin.">
            {reports.length === 0 ? (
              <p className="text-sm text-slate-500">No fraud reports submitted yet.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {reports.map((r) => (
                  <div key={r.id} className="py-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={SEVERITY_TONE[r.severity]}>{r.severity}</Badge>
                      <Badge tone={REPORT_TONE[r.status] ?? 'info'}>{r.status}</Badge>
                      <Badge tone="neutral">{SCOPE_LABEL[r.recipientScope]}</Badge>
                      {r.loanRef && r.loanId ? (
                        <Link to={`/staff/loans/${r.loanId}`} className="text-xs font-semibold text-brand-700 hover:underline">
                          Loan {r.loanRef}
                        </Link>
                      ) : null}
                    </div>
                    <h4 className="mt-2 text-sm font-semibold text-slate-900">{r.title}</h4>
                    <p className="mt-1 text-sm text-slate-700 whitespace-pre-line">{r.summary}</p>
                    {r.recommendedAction ? (
                      <p className="mt-1 text-xs text-slate-600">
                        <strong>Recommended:</strong> {r.recommendedAction}
                      </p>
                    ) : null}
                    <p className="mt-1 text-xs text-slate-400">Submitted {formatDateTime(r.createdAt)}</p>

                    {(r.managerAcknowledgedAt || r.adminAcknowledgedAt) ? (
                      <div className="mt-2 space-y-1 rounded-xl bg-slate-50 p-3 text-xs text-slate-700">
                        {r.managerAcknowledgedAt ? (
                          <p>
                            <strong>Finance Manager ({r.managerAcknowledgedByName ?? 'Manager'}):</strong> {r.managerNote}
                          </p>
                        ) : null}
                        {r.adminAcknowledgedAt ? (
                          <p>
                            <strong>Admin ({r.adminAcknowledgedByName ?? 'Admin'}):</strong> {r.adminNote}
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      ) : null}
    </div>
  );
}

