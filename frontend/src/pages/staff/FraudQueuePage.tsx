import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Alert, Badge, Card, EmptyState, Field, PageHeader, Select, Spinner, StatCard, TextInput } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { messageOf } from '../../lib/errors';
import { formatDateTime } from '../../lib/format';
import {
  createEscalation,
  flagTypeLabel,
  getFraudSummary,
  listAlerts,
  listEscalations,
  listFlags,
  markAlertRead,
  resolveFlag,
  resolveHold,
  SEVERITY_TONE,
  STATUS_TONE,
  type AlertItem,
  type FlagSeverity,
  type FlagStatus,
  type FraudEscalation,
  type FraudFlag,
  type FraudSummary,
} from '../../lib/fraud';

/**
 * Fraud review queue (M6).
 *
 * The page is built around one rule: a flag is a judgement, a hold is money
 * that has not moved. So the card shows both, and the two buttons that matter
 * -- "release" and "reject" -- only appear when a payment is actually parked.
 */
type StatusFilter = FlagStatus | 'all';

const STATUS_TABS: Array<{ value: StatusFilter; label: string }> = [
  { value: 'open', label: 'Open' },
  { value: 'cleared', label: 'Cleared' },
  { value: 'confirmed', label: 'Confirmed' },
  { value: 'all', label: 'All' },
];

/** One readable line per flag type, using only the fields that rule stores. */
function detailLines(flag: FraudFlag): string[] {
  const detail = flag.detail ?? {};
  const lines: string[] = [];

  if (flag.flagType === 'duplicate_txn_code' && detail.code) {
    lines.push(`Receipt ${String(detail.code)} already used elsewhere.`);
    if (detail.crossLoan) lines.push('It was used on a different loan: possible double claim.');
  }
  if (flag.flagType === 'malformed_reference') {
    lines.push(`Reference ${String(detail.code ?? '')} — ${String(detail.reason ?? 'failed format checks')}.`);
  }
  if (flag.flagType === 'identity_conflict') {
    const accounts = detail.duplicateAccounts?.length ?? 0;
    lines.push(`Same ${String(detail.field ?? 'identifier')} appears on ${accounts} other account(s).`);
    const masked = detail.duplicateEmailsMasked ?? [];
    if (masked.length > 0) lines.push(`Matches: ${masked.join(', ')}.`);
  }
  if (flag.flagType === 'rapid_applications') {
    lines.push(
      `${String(detail.applicationsInWindow ?? '?')} applications within ${String(detail.windowHours ?? '?')} hours.`,
    );
  }
  if (flag.flagType === 'duplicate_disbursement') {
    lines.push('A disbursement already exists for this loan.');
  }
  if (flag.flagType === 'ml_anomaly') {
    const risk = typeof detail.risk === 'number' ? Math.round(detail.risk * 100) : null;
    if (risk !== null) lines.push(`Model risk ${risk}% (version ${String(detail.modelVersion ?? 'unknown')}).`);
    for (const item of (detail.unusual ?? []).slice(0, 3)) {
      lines.push(`${item.feature.replace(/_/g, ' ')}: ${item.value} vs typical ${item.typical} (${item.deviation}σ).`);
    }
  }

  if (lines.length === 0) lines.push(flag.ruleId ?? 'No extra detail recorded.');
  return lines;
}

export function FraudQueuePage() {
  const { user } = useAuth();
  const isFraudOfficer = user?.role === 'staff' && user.staffTier === 'fraud_officer';
  const isFinanceManager = user?.role === 'staff' && user.staffTier === 'finance_manager';

  const [summary, setSummary] = useState<FraudSummary | null>(null);
  const [alerts, setAlerts] = useState<{ items: AlertItem[]; unread: number }>({ items: [], unread: 0 });
  const [escalations, setEscalations] = useState<FraudEscalation[]>([]);
  const [flags, setFlags] = useState<FraudFlag[]>([]);
  const [status, setStatus] = useState<StatusFilter>('open');
  const [severity, setSeverity] = useState<FlagSeverity | ''>('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);

  // Notify Fraud Officer form
  const [notifyOpen, setNotifyOpen] = useState(false);
  const [escSeverity, setEscSeverity] = useState<FlagSeverity>('high');
  const [escTitle, setEscTitle] = useState('');
  const [escMessage, setEscMessage] = useState('');
  const [escLoanId, setEscLoanId] = useState('');
  const [escFlagId, setEscFlagId] = useState('');
  const [escBusy, setEscBusy] = useState(false);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [nextSummary, nextFlags, inbox, nextEsc] = await Promise.all([
        getFraudSummary(),
        listFlags({ status, severity: severity || undefined }),
        listAlerts(false),
        listEscalations('all').catch(() => [] as FraudEscalation[]),
      ]);
      setSummary(nextSummary);
      setFlags(nextFlags);
      setAlerts({ items: inbox.alerts, unread: inbox.unread });
      setEscalations(nextEsc);
      if (!silent) setError(null);
    } catch (caught) {
      if (!silent) setError(messageOf(caught));
    } finally {
      if (!silent) setLoading(false);
    }
  }, [status, severity]);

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

  const heldCount = useMemo(() => flags.filter((flag) => flag.transactionStatus === 'held').length, [flags]);

  async function run(id: string, action: () => Promise<string>) {
    setBusy(id);
    setError(null);
    try {
      setFlash(await action());
      await load(true);
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(null);
    }
  }

  async function submitEscalation(event: FormEvent) {
    event.preventDefault();
    setEscBusy(true);
    setError(null);
    try {
      await createEscalation({
        severity: escSeverity,
        title: escTitle.trim(),
        message: escMessage.trim(),
        loanId: escLoanId.trim() || undefined,
        flagId: escFlagId.trim() || undefined,
      });
      setFlash('Fraud Officer has been notified.');
      setEscTitle('');
      setEscMessage('');
      setEscLoanId('');
      setEscFlagId('');
      setNotifyOpen(false);
      await load(true);
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setEscBusy(false);
    }
  }

  function prefillNotify(opts: { title: string; severity: FlagSeverity; message?: string; loanId?: string | null; flagId?: string | null }) {
    setEscTitle(opts.title);
    setEscSeverity(opts.severity);
    setEscMessage(opts.message ?? '');
    setEscLoanId(opts.loanId ?? '');
    setEscFlagId(opts.flagId ?? '');
    setNotifyOpen(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function noteFor(id: string): string {
    return notes[id] ?? '';
  }

  return (
    <div>
      <PageHeader
        title="Fraud alarms & escalation"
        subtitle="Receive automatic fraud alarms and notify the Fraud Officer in charge for investigation and resolution."
        actions={
          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-700">
              <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
              Live · auto-updating
            </span>
            {isFraudOfficer ? (
              <Link to="/staff/fraud-desk" className="btn-primary text-xs">
                Open Fraud Officer Desk →
              </Link>
            ) : (
              <button
                type="button"
                className="btn-primary text-xs"
                onClick={() => setNotifyOpen((o) => !o)}
              >
                {notifyOpen ? 'Close notice form' : 'Notify Fraud Officer'}
              </button>
            )}
          </div>
        }
      />

      {notifyOpen && !isFraudOfficer ? (
        <Card
          className="mb-5"
          title="Notify Fraud Officer"
          description="Send a direct fraud alarm to the staff member in charge of fraud."
        >
          <form className="space-y-4" onSubmit={submitEscalation}>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Alert title" htmlFor="escTitle">
                <TextInput
                  id="escTitle"
                  required
                  minLength={3}
                  maxLength={150}
                  value={escTitle}
                  onChange={(e) => setEscTitle(e.target.value)}
                  placeholder="e.g. Suspicious M-Pesa receipt or identity mismatch"
                />
              </Field>
              <Field label="Severity" htmlFor="escSeverity">
                <Select
                  id="escSeverity"
                  value={escSeverity}
                  onChange={(e) => setEscSeverity(e.target.value as FlagSeverity)}
                >
                  <option value="critical">Critical</option>
                  <option value="high">High</option>
                  <option value="medium">Medium</option>
                  <option value="low">Low</option>
                </Select>
              </Field>
            </div>
            <Field label="Details for Fraud Officer" htmlFor="escMessage">
              <textarea
                id="escMessage"
                required
                minLength={5}
                maxLength={1000}
                rows={3}
                value={escMessage}
                onChange={(e) => setEscMessage(e.target.value)}
                placeholder="Explain what looks suspicious and what action the Fraud Officer should check."
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-brand-500 focus:outline-none"
              />
            </Field>
            <div className="flex gap-2">
              <button type="submit" className="btn-primary text-xs" disabled={escBusy}>
                {escBusy ? 'Sending…' : 'Send alert to Fraud Officer'}
              </button>
              <button type="button" className="btn-ghost text-xs" onClick={() => setNotifyOpen(false)}>
                Cancel
              </button>
            </div>
          </form>
        </Card>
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
          label="Open flags"
          value={summary ? summary.openFlags : '—'}
          hint={summary ? `${summary.bySeverity.critical} critical · ${summary.bySeverity.high} high` : undefined}
          tone={summary && summary.bySeverity.critical > 0 ? 'danger' : summary && summary.openFlags > 0 ? 'warning' : 'default'}
        />
        <StatCard
          label="Held payments"
          value={summary ? summary.heldMovements : '—'}
          hint="Money not moved until you release it"
          tone={summary && summary.heldMovements > 0 ? 'warning' : 'default'}
        />
        <StatCard label="New in 24h" value={summary ? summary.newLast24h : '—'} hint="Detections from all layers" />
        <StatCard
          label="Flagged by model"
          value={summary ? summary.mlFlags : '—'}
          hint="Isolation Forest, unsupervised"
          tone="brand"
        />
      </div>

      {alerts.unread > 0 ? (
        <div className="mt-5">
          <Card
            title={`Alerts (${alerts.unread} unread)`}
            description="In-app notifications raised when a payment was held."
          >
            <ul className="divide-y divide-slate-100">
              {alerts.items.slice(0, 5).map((alert) => (
                <li key={alert.id} className="flex items-start justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={SEVERITY_TONE[alert.severity]}>{alert.severity}</Badge>
                      <p className="text-sm font-medium text-slate-900">{alert.title}</p>
                      {alert.readAt ? <span className="text-xs text-slate-400">read</span> : null}
                    </div>
                    <p className="mt-1 text-sm text-slate-600">{alert.body}</p>
                    <p className="mt-1 text-xs text-slate-400">{formatDateTime(alert.createdAt)}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    {!isFraudOfficer ? (
                      <button
                        type="button"
                        className="text-xs font-semibold text-amber-700 hover:underline"
                        onClick={() =>
                          prefillNotify({
                            title: alert.title,
                            severity: alert.severity,
                            message: alert.body,
                            loanId: alert.entityType === 'loan' ? alert.entityId : null,
                          })
                        }
                      >
                        Notify Fraud Officer
                      </button>
                    ) : null}
                    {alert.readAt ? null : (
                      <button
                        type="button"
                        className="text-xs font-semibold text-brand-700 hover:underline"
                        onClick={() =>
                          void run(alert.id, async () => {
                            await markAlertRead(alert.id);
                            return 'Alert marked as read.';
                          })
                        }
                        disabled={busy === alert.id}
                      >
                        Mark read
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      ) : null}

      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1">
          {STATUS_TABS.map((tab) => (
            <button
              key={tab.value}
              type="button"
              onClick={() => setStatus(tab.value)}
              className={`rounded-lg px-3 py-1.5 text-sm font-medium transition ${
                status === tab.value ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <div className="sm:w-52">
          <Select
            aria-label="Filter by severity"
            value={severity}
            onChange={(event) => setSeverity(event.target.value as FlagSeverity | '')}
          >
            <option value="">All severities</option>
            <option value="critical">Critical</option>
            <option value="high">High</option>
            <option value="medium">Medium</option>
            <option value="low">Low</option>
          </Select>
        </div>
      </div>

      <div className="mt-4 space-y-4">
        {loading ? <Spinner label="Loading the queue" /> : null}

        {!loading && flags.length === 0 ? (
          <EmptyState
            title={status === 'open' ? 'Nothing waiting for review' : 'No flags match this filter'}
            description={
              status === 'open'
                ? 'Every detection so far has been reviewed. New flags appear here automatically.'
                : 'Try a different status or severity.'
            }
          />
        ) : null}

        {flags.map((flag) => {
          const heldHere = flag.transactionStatus === 'held';
          const canAct = flag.status === 'open';
          const note = noteFor(flag.id);
          const noteTooShort = note.trim().length < 5;
          const isBusy = busy === flag.id;

          return (
            <Card key={flag.id}>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={SEVERITY_TONE[flag.severity]}>{flag.severity}</Badge>
                    <Badge tone={STATUS_TONE[flag.status]}>{flag.status}</Badge>
                    <Badge tone={flag.source === 'ml' ? 'info' : 'neutral'}>
                      {flag.source === 'ml' ? 'model' : 'rule'}
                    </Badge>
                    {heldHere ? <Badge tone="warning">money on hold</Badge> : null}
                  </div>
                  <h3 className="mt-2 text-base font-semibold text-slate-900">{flagTypeLabel(flag.flagType)}</h3>
                  <p className="mt-1 text-sm text-slate-600">
                    {flag.borrowerName ?? 'Unknown borrower'}
                    {flag.loanRef ? (
                      <>
                        {' · '}
                        <Link className="font-medium text-brand-700 hover:underline" to={`/staff/loans/${flag.loanId}`}>
                          {flag.loanRef}
                        </Link>
                      </>
                    ) : null}
                    <span className="text-slate-400"> · detected {formatDateTime(flag.createdAt)}</span>
                  </p>
                </div>
                <p className="shrink-0 text-xs text-slate-400">{flag.ruleId}</p>
              </div>

              <ul className="mt-3 space-y-1 rounded-xl bg-slate-50 px-3 py-2 text-sm text-slate-700">
                {detailLines(flag).map((line, index) => (
                  <li key={index}>{line}</li>
                ))}
              </ul>

              {heldHere ? (
                <p className="mt-3 text-sm text-amber-800">
                  {flag.transactionHoldReason ?? 'The movement is held.'} Nothing has been allocated to the schedule yet.
                </p>
              ) : null}

              {flag.status !== 'open' ? (
                <p className="mt-3 text-sm text-slate-600">
                  <span className="font-medium text-slate-800">
                    {flag.status === 'cleared' ? 'Cleared' : 'Confirmed'}
                  </span>{' '}
                  by {flag.reviewedBy ?? 'a reviewer'} on {formatDateTime(flag.reviewedAt)}
                  {flag.resolutionNote ? ` — “${flag.resolutionNote}”` : ''}
                </p>
              ) : null}

              {canAct && (isFraudOfficer || (isFinanceManager && heldHere)) ? (
                <div className="mt-4 border-t border-slate-100 pt-4">
                  <TextInput
                    aria-label="Reviewer note"
                    placeholder="Why? (required — this is what an admin will read)"
                    value={note}
                    onChange={(event) => setNotes((current) => ({ ...current, [flag.id]: event.target.value }))}
                  />
                  <div className="mt-3 flex flex-wrap gap-2">
                    {isFraudOfficer ? (
                      <>
                        <button
                          type="button"
                          className="btn-secondary"
                          disabled={noteTooShort || isBusy}
                          onClick={() =>
                            void run(flag.id, async () => {
                              await resolveFlag(flag.id, 'cleared', note.trim());
                              return 'Flag cleared. The payment stays held until you release it.';
                            })
                          }
                        >
                          Clear flag
                        </button>
                        <button
                          type="button"
                          className="btn-secondary"
                          disabled={noteTooShort || isBusy}
                          onClick={() =>
                            void run(flag.id, async () => {
                              await resolveFlag(flag.id, 'confirmed', note.trim());
                              return 'Flag confirmed as fraud.';
                            })
                          }
                        >
                          Confirm fraud
                        </button>
                      </>
                    ) : null}

                    {heldHere && flag.loanId ? (
                      <>
                        <button
                          type="button"
                          className="btn-primary"
                          disabled={noteTooShort || isBusy}
                          onClick={() =>
                            void run(flag.id, async () => {
                              await resolveHold(flag.loanId as string, 'release', note.trim());
                              return 'Money released. The payment is now applied to the schedule.';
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
                            void run(flag.id, async () => {
                              await resolveHold(flag.loanId as string, 'reject', note.trim());
                              return 'Movement rejected. The row stays visible as rejected.';
                            })
                          }
                        >
                          Reject movement
                        </button>
                      </>
                    ) : null}
                  </div>
                  <p className="mt-2 text-xs text-slate-500">
                    A note of at least 5 characters is required. Clearing a flag does not move money — releasing it does.
                  </p>
                </div>
              ) : canAct && !isFraudOfficer ? (
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
                  <p className="text-xs text-slate-500">
                    This flag awaits Fraud Officer investigation.
                  </p>
                  <button
                    type="button"
                    className="btn-secondary text-xs"
                    onClick={() =>
                      prefillNotify({
                        title: `${flagTypeLabel(flag.flagType)}${flag.loanRef ? ` (${flag.loanRef})` : ''}`,
                        severity: flag.severity,
                        message: detailLines(flag).join(' '),
                        loanId: flag.loanId,
                        flagId: flag.id,
                      })
                    }
                  >
                    Notify Fraud Officer
                  </button>
                </div>
              ) : null}
            </Card>
          );
        })}
      </div>

      {heldCount > 0 ? (
        <p className="mt-4 text-xs text-slate-500">
          {heldCount} of the flags shown have money parked. Held rows are excluded from the schedule until released.
        </p>
      ) : null}

      {escalations.length > 0 ? (
        <div className="mt-6">
          <Card
            title="Recent Notifications Sent to Fraud Officer"
            description="Track alarms escalated by staff and the Fraud Officer's resolution."
          >
            <div className="divide-y divide-slate-100">
              {escalations.slice(0, 10).map((esc) => (
                <div key={esc.id} className="py-3 flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={SEVERITY_TONE[esc.severity]}>{esc.severity}</Badge>
                      <Badge tone={esc.status === 'resolved' ? 'success' : esc.status === 'investigating' ? 'info' : 'warning'}>
                        {esc.status}
                      </Badge>
                      <span className="text-sm font-semibold text-slate-900">{esc.title}</span>
                    </div>
                    <p className="mt-1 text-xs text-slate-600">{esc.message}</p>
                    {esc.resolutionNote ? (
                      <p className="mt-1 text-xs text-slate-500">
                        Fraud Officer note: {esc.resolutionNote}
                      </p>
                    ) : null}
                  </div>
                  <span className="text-xs text-slate-400 shrink-0">{formatDateTime(esc.createdAt)}</span>
                </div>
              ))}
            </div>
          </Card>
        </div>
      ) : null}
    </div>
  );
}
