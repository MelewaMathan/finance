import type { Request } from 'express';
import { query, queryOne } from '../../db/pool';
import { hashLoanRef } from '../../lib/canonical';
import { conflict, forbidden, notFound } from '../../lib/errors';
import { auditRequest } from '../audit/audit.service';
import { isChainEnabled, recordOnChain, TX_TYPE } from '../ledger/chain.client';
import { getLoan, loadVisibleLoan, type Actor } from '../loans/loan.service';
import { applyRepayment } from '../repayments/repayment.service';
import type {
  CreateEscalationInput,
  CreateFraudReportInput,
  FlagQuery,
  HoldDecisionInput,
  ResolveFlagInput,
  RespondFraudReportInput,
  UpdateEscalationInput,
} from './fraud.schemas';
import type { Severity } from './rules.engine';

/**
 * Fraud review (M6, layer 3).
 *
 * Rules and the Isolation Forest only *raise* flags. Nothing here can call
 * itself: a human decides. Two facts are kept strictly apart because confusing
 * them is how fraud reviews go wrong:
 *
 *   the flag   -- "this pattern is suspicious" (a judgement)
 *   the hold   -- "this movement has not happened yet" (a fact about money)
 *
 * Clearing a flag therefore does not move money, and releasing a hold does not
 * pretend the pattern was innocent. Both are recorded, with a note, under the
 * reviewer's name.
 */
export type FlagStatus = 'open' | 'cleared' | 'confirmed';

export interface FraudFlag {
  id: string;
  loanId: string | null;
  loanRef: string | null;
  transactionId: string | null;
  borrowerId: string | null;
  borrowerName: string | null;
  flagType: string;
  severity: Severity;
  status: FlagStatus;
  source: 'rule' | 'ml';
  ruleId: string | null;
  detail: Record<string, unknown>;
  /** A held transaction means money has not moved yet; that is actionable. */
  transactionStatus: string | null;
  transactionHoldReason: string | null;
  createdAt: string;
  reviewedAt: string | null;
  reviewedBy: string | null;
  resolutionNote: string | null;
}

interface FlagRow {
  id: string;
  loan_id: string | null;
  loan_ref: string | null;
  transaction_id: string | null;
  borrower_id: string | null;
  borrower_name: string | null;
  flag_type: string;
  severity: Severity;
  status: FlagStatus;
  source: 'rule' | 'ml';
  rule_id: string | null;
  detail: Record<string, unknown>;
  transaction_status: string | null;
  transaction_hold_reason: string | null;
  created_at: Date;
  reviewed_at: Date | null;
  reviewed_by: string | null;
  resolution_note: string | null;
}

interface HeldTxn {
  id: string;
  type: 'disbursement' | 'repayment';
  amount_cents: number;
  occurred_at: Date;
  canonical_payload_hash: string | null;
  hold_reason: string | null;
}

function toFlag(row: FlagRow): FraudFlag {
  return {
    id: row.id,
    loanId: row.loan_id,
    loanRef: row.loan_ref,
    transactionId: row.transaction_id,
    borrowerId: row.borrower_id,
    borrowerName: row.borrower_name,
    flagType: row.flag_type,
    severity: row.severity,
    status: row.status,
    source: row.source,
    ruleId: row.rule_id,
    detail: row.detail ?? {},
    transactionStatus: row.transaction_status,
    transactionHoldReason: row.transaction_hold_reason,
    createdAt: new Date(row.created_at).toISOString(),
    reviewedAt: row.reviewed_at ? new Date(row.reviewed_at).toISOString() : null,
    reviewedBy: row.reviewed_by,
    resolutionNote: row.resolution_note,
  };
}

const FLAG_SELECT = `
  SELECT f.id, f.loan_id, l.ref AS loan_ref, f.transaction_id, f.borrower_id,
         u.full_name AS borrower_name, f.flag_type, f.severity, f.status, f.source,
         f.detected_at AS created_at, f.reviewed_at,
         rv.full_name AS reviewed_by, f.resolution_note,
         t.status AS transaction_status, t.hold_reason AS transaction_hold_reason
    FROM fraud_flags f
    LEFT JOIN loans l  ON l.id = f.loan_id
    LEFT JOIN users u  ON u.id = f.borrower_id
    LEFT JOIN users rv ON rv.id = f.reviewed_by
    LEFT JOIN transactions t ON t.id = f.transaction_id
`;

function assertQueueReader(actor: Actor): void {
  if (actor.role !== 'staff' && actor.role !== 'admin') {
    throw forbidden('Only institution staff and admins may review fraud flags');
  }
}

/**
 * The institution-wide review queue; admins remain read-only.
 */
export async function listFlags(actor: Actor, filters: FlagQuery): Promise<FraudFlag[]> {
  assertQueueReader(actor);

  const rows = await query<FlagRow>(
    `${FLAG_SELECT}
      WHERE ($1::text = 'all' OR f.status::text = $1)
        AND ($2::text IS NULL OR f.severity::text = $2)
        AND ($3::uuid IS NULL OR f.loan_id = $3)
      ORDER BY CASE f.severity
                 WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3
               END,
               f.detected_at DESC
      LIMIT $4`,
    [
      filters.status,
      filters.severity ?? null,
      filters.loanId ?? null,
      filters.limit,
    ],
  );

  return rows.map(toFlag);
}

/** Flags attached to one loan, for the loan detail page. */
export async function listLoanFlags(actor: Actor, loanId: string): Promise<FraudFlag[]> {
  const loan = await loadVisibleLoan(actor, loanId);
  // A borrower may see that their own payment was held; they may not browse
  // the queue, and the flag detail carries internal reviewer context.
  if (actor.role === 'borrower') {
    const rows = await query<FlagRow>(
      `${FLAG_SELECT} WHERE f.loan_id = $1 ORDER BY f.detected_at DESC LIMIT 50`,
      [loan.id],
    );
    return rows.map(toFlag).map((flag) => ({ ...flag, detail: {}, resolutionNote: null }));
  }
  assertQueueReader(actor);
  const rows = await query<FlagRow>(
    `${FLAG_SELECT} WHERE f.loan_id = $1 ORDER BY f.detected_at DESC LIMIT 50`,
    [loan.id],
  );
  return rows.map(toFlag);
}

/** Reads one flag with enough context to decide who may act on it. */
async function loadFlagForReview(flagId: string): Promise<FlagRow | null> {
  const row = await queryOne<FlagRow>(
    `${FLAG_SELECT} WHERE f.id = $1`,
    [flagId],
  );
  return row ?? null;
}

/** Returns true when at least one active Fraud Officer account is assigned. */
async function hasActiveFraudOfficer(): Promise<boolean> {
  const row = await queryOne<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1
         FROM users u
         JOIN staff_profiles sp ON sp.user_id = u.id
        WHERE u.role = 'staff' AND u.status = 'active' AND sp.staff_tier = 'fraud_officer'
     ) AS exists`,
  );
  return Boolean(row?.exists);
}

/** Reviewer decision on a single flag. Does not move money. */
export async function resolveFlag(actor: Actor, flagId: string, input: ResolveFlagInput, req: Request): Promise<FraudFlag> {
  if (actor.role !== 'staff') throw forbidden('Only institution staff can resolve a flag');
  if (actor.staffTier !== 'fraud_officer' && (await hasActiveFraudOfficer())) {
    throw forbidden('Only the Fraud Officer can resolve fraud flags. Please notify the Fraud Officer.');
  }

  const row = await loadFlagForReview(flagId);
  // Unknown flag and someone else's flag look identical on purpose.
  if (!row) throw notFound('Flag not found');
  if (row.status !== 'open') throw conflict(`This flag was already ${row.status} by ${row.reviewed_by ?? 'a reviewer'}`);

  const updated = await queryOne<FlagRow>(
    `UPDATE fraud_flags
        SET status = $2::flag_status, reviewed_by = $3, reviewed_at = now(), resolution_note = $4
      WHERE id = $1
      RETURNING id`,
    [flagId, input.resolution, actor.id, input.note],
  );
  if (!updated) throw new Error('Flag update returned no row');

  await auditRequest(req, `fraud.flag_${input.resolution}`, 'fraud_flag', flagId, {
    loanId: row.loan_id,
    ref: row.loan_ref,
    flagType: row.flag_type,
    severity: row.severity,
    resolution: input.resolution,
    note: input.note,
  });

  const fresh = await queryOne<FlagRow>(`${FLAG_SELECT} WHERE f.id = $1`, [flagId]);
  if (!fresh) throw new Error('Flag disappeared after update');
  return toFlag(fresh);
}

/**
 * Releases or rejects the money movement parked by a hold.
 *
 * Release reuses `applyRepayment` for repayments, so a payment a human cleared
 * is allocated by the same code as one that was never held. Rejection leaves
 * the row visible as `rejected` rather than deleting it: an auditor must be
 * able to see that a claim was made and refused.
 */
export async function resolveHold(actor: Actor, loanId: string, input: HoldDecisionInput, req: Request) {
  if (actor.role !== 'staff') throw forbidden('Only institution staff can release or reject a held movement');
  if (
    actor.staffTier !== 'fraud_officer' &&
    actor.staffTier !== 'finance_manager' &&
    (await hasActiveFraudOfficer())
  ) {
    throw forbidden('Only the Fraud Officer or Finance Manager can release or reject a held movement');
  }
  const loan = await loadVisibleLoan(actor, loanId);

  const held = await queryOne<HeldTxn>(
    `SELECT id, type, amount_cents, occurred_at, canonical_payload_hash, hold_reason
       FROM transactions
      WHERE loan_id = $1 AND status = 'held'
      ORDER BY occurred_at DESC
      LIMIT 1`,
    [loanId],
  );
  if (!held) throw conflict('This loan has no held movement to resolve');

  if (input.decision === 'reject') {
    await query(
      `UPDATE transactions
          SET status = 'rejected',
              hold_reason = COALESCE(hold_reason, 'Held for review') || ' -- rejected: ' || $2
        WHERE id = $1`,
      [held.id, input.note],
    );

    // A rejected disbursement never happened, so the loan goes back to the
    // state where staff can decide what to do next.
    if (held.type === 'disbursement') {
      await query(`UPDATE loans SET status = 'approved', held_reason = NULL WHERE id = $1 AND status = 'held'`, [loanId]);
    } else {
      await query(`UPDATE loans SET held_reason = NULL WHERE id = $1`, [loanId]);
    }

    await query(
      `UPDATE fraud_flags
          SET status = 'confirmed', reviewed_by = $2, reviewed_at = now(), resolution_note = $3
        WHERE transaction_id = $1 AND status = 'open'`,
      [held.id, actor.id, input.note],
    );

    await auditRequest(req, 'fraud.hold_rejected', 'transaction', held.id, {
      loanId,
      ref: loan.ref,
      type: held.type,
      amountCents: Number(held.amount_cents),
      note: input.note,
    });

    return { loan: await getLoan(actor, loanId), decision: input.decision, anchored: false };
  }

  if (!held.canonical_payload_hash) {
    throw conflict('The held row has no payload hash, so it cannot be cleared safely');
  }

  const occurredAt = new Date(held.occurred_at);
  let anchoredHash: string | null = null;
  let anchorTxHash: string | null = null;
  let anchorBlock: number | null = null;

  if (held.type === 'disbursement') {
    if (loan.status !== 'held') throw conflict(`Only a held loan can be released (this loan is ${loan.status})`);

    if (isChainEnabled()) {
      try {
        const record = await recordOnChain({
          loanRefHash: hashLoanRef(loan.ref),
          txType: TX_TYPE.disbursement,
          occurredAt,
          recordHashHex: held.canonical_payload_hash,
        });
        // Persisted as the bare 32-byte digest (the column is char(64));
        // the 0x form is only for contract calls.
        anchoredHash = held.canonical_payload_hash;
        anchorTxHash = record.txHash;
        anchorBlock = record.blockNumber;
      } catch (error) {
        console.warn('[fraud] release anchor failed:', (error as Error).message);
      }
    }

    await query(
      `UPDATE transactions
          SET status = 'cleared', hold_reason = NULL,
              onchain_hash = $2, onchain_tx_hash = $3, onchain_block = $4,
              onchain_recorded_at = $5, verified_at = $5
        WHERE id = $1`,
      [held.id, anchoredHash, anchorTxHash, anchorBlock, anchoredHash ? occurredAt : null],
    );
    await query(`UPDATE loans SET status = 'disbursed', disbursed_at = $2, held_reason = NULL WHERE id = $1`, [
      loanId,
      occurredAt,
    ]);
  } else {
    await applyRepayment(loanId, held.id, Number(held.amount_cents), held.canonical_payload_hash);
    await query(`UPDATE loans SET held_reason = NULL WHERE id = $1`, [loanId]);

    if (isChainEnabled()) {
      try {
        const record = await recordOnChain({
          loanRefHash: hashLoanRef(loan.ref),
          txType: TX_TYPE.repayment,
          occurredAt,
          recordHashHex: held.canonical_payload_hash,
        });
        anchoredHash = held.canonical_payload_hash;
        anchorTxHash = record.txHash;
        anchorBlock = record.blockNumber;
        await query(
          `UPDATE transactions
              SET onchain_hash = $2, onchain_tx_hash = $3, onchain_block = $4,
                  onchain_recorded_at = $5, verified_at = $5
            WHERE id = $1`,
          [held.id, anchoredHash, anchorTxHash, anchorBlock, occurredAt],
        );
      } catch (error) {
        console.warn('[fraud] repayment release anchor failed:', (error as Error).message);
      }
    }
  }

  // Releasing money clears the suspicion, not the finding: the flag stays in
  // the table with the reviewer's note attached.
  await query(
    `UPDATE fraud_flags
        SET status = 'cleared', reviewed_by = $2, reviewed_at = now(), resolution_note = $3
      WHERE transaction_id = $1 AND status = 'open'`,
    [held.id, actor.id, input.note],
  );

  await auditRequest(req, 'fraud.hold_released', 'transaction', held.id, {
    loanId,
    ref: loan.ref,
    type: held.type,
    amountCents: Number(held.amount_cents),
    note: input.note,
    anchored: Boolean(anchoredHash),
  });

  return { loan: await getLoan(actor, loanId), decision: input.decision, anchored: Boolean(anchoredHash) };
}

export interface AlertView {
  id: string;
  type: string;
  severity: Severity;
  title: string;
  body: string;
  entityType: string | null;
  entityId: string | null;
  readAt: string | null;
  createdAt: string;
}

interface AlertRow {
  id: string;
  type: string;
  severity: Severity;
  title: string;
  body: string;
  entity_type: string | null;
  entity_id: string | null;
  read_at: Date | null;
  created_at: Date;
}

const ALERT_SELECT = `
  SELECT id, type, severity, title, body, entity_type, entity_id, read_at, created_at
    FROM alerts
`;

function toAlert(row: AlertRow): AlertView {
  return {
    id: row.id,
    type: row.type,
    severity: row.severity,
    title: row.title,
    body: row.body,
    entityType: row.entity_type,
    entityId: row.entity_id,
    readAt: row.read_at ? new Date(row.read_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

/** In-app alerts for the signed-in user, newest first. */
export async function listAlerts(actor: Actor, unreadOnly: boolean): Promise<{ alerts: AlertView[]; unread: number }> {
  const [rows, unread] = await Promise.all([
    query<AlertRow>(
      `${ALERT_SELECT} WHERE user_id = $1 AND ($2::boolean = false OR read_at IS NULL) ORDER BY created_at DESC LIMIT 100`,
      [actor.id, unreadOnly],
    ),
    queryOne<{ count: number }>('SELECT count(*)::int AS count FROM alerts WHERE user_id = $1 AND read_at IS NULL', [
      actor.id,
    ]),
  ]);
  return { alerts: rows.map(toAlert), unread: Number(unread?.count ?? 0) };
}

export async function markAlertRead(actor: Actor, alertId: string): Promise<AlertView> {
  const row = await queryOne<AlertRow>(
    `UPDATE alerts SET read_at = COALESCE(read_at, now())
      WHERE id = $1 AND user_id = $2
      RETURNING id, type, severity, title, body, entity_type, entity_id, read_at, created_at`,
    [alertId, actor.id],
  );
  if (!row) throw notFound('Alert not found');
  return toAlert(row);
}

export interface FraudSummary {
  openFlags: number;
  bySeverity: Record<'low' | 'medium' | 'high' | 'critical', number>;
  heldMovements: number;
  newLast24h: number;
  mlFlags: number;
  openEscalations: number;
  openReports: number;
}

/** Header numbers for the review queue. */
export async function getFraudSummary(actor: Actor): Promise<FraudSummary> {
  assertQueueReader(actor);
  const rows = await query<{ severity: Severity; count: number }>(
    `SELECT f.severity, count(*)::int AS count
       FROM fraud_flags f
       LEFT JOIN loans l ON l.id = f.loan_id
      WHERE f.status = 'open'
      GROUP BY f.severity`,
  );

  const [held, recent, ml, esc, reps] = await Promise.all([
    queryOne<{ count: number }>(
      `SELECT count(*)::int AS count
         FROM transactions t
         JOIN loans l ON l.id = t.loan_id
        WHERE t.status = 'held'`,
    ),
    queryOne<{ count: number }>(
      `SELECT count(*)::int AS count
         FROM fraud_flags f
         LEFT JOIN loans l ON l.id = f.loan_id
        WHERE f.detected_at > now() - interval '24 hours'`,
    ),
    queryOne<{ count: number }>(
      `SELECT count(*)::int AS count
         FROM fraud_flags f
         LEFT JOIN loans l ON l.id = f.loan_id
        WHERE f.status = 'open' AND f.source = 'ml'`,
    ),
    queryOne<{ count: number }>(
      `SELECT count(*)::int AS count FROM fraud_escalations WHERE status IN ('open', 'investigating')`,
    ),
    queryOne<{ count: number }>(
      `SELECT count(*)::int AS count FROM fraud_reports WHERE status <> 'resolved'`,
    ),
  ]);

  const bySeverity = { low: 0, medium: 0, high: 0, critical: 0 };
  for (const row of rows) {
    bySeverity[row.severity] = Number(row.count);
  }
  const openFlags = Object.values(bySeverity).reduce((sum, value) => sum + value, 0);

  return {
    openFlags,
    bySeverity,
    heldMovements: Number(held?.count ?? 0),
    newLast24h: Number(recent?.count ?? 0),
    mlFlags: Number(ml?.count ?? 0),
    openEscalations: Number(esc?.count ?? 0),
    openReports: Number(reps?.count ?? 0),
  };
}

// ---------------------------------------------------------------------------
// Staff -> Fraud Officer escalations
// ---------------------------------------------------------------------------

export interface FraudEscalationView {
  id: string;
  loanId: string | null;
  loanRef: string | null;
  flagId: string | null;
  flagType: string | null;
  reportedById: string;
  reportedByName: string;
  reportedByTier: string;
  severity: Severity;
  title: string;
  message: string;
  status: 'open' | 'investigating' | 'resolved';
  handledByName: string | null;
  handledAt: string | null;
  resolutionNote: string | null;
  createdAt: string;
}

interface EscalationRow {
  id: string;
  loan_id: string | null;
  loan_ref: string | null;
  flag_id: string | null;
  flag_type: string | null;
  reported_by: string;
  reported_by_name: string;
  reported_by_tier: string | null;
  severity: Severity;
  title: string;
  message: string;
  status: 'open' | 'investigating' | 'resolved';
  handled_by_name: string | null;
  handled_at: Date | null;
  resolution_note: string | null;
  created_at: Date;
}

const ESCALATION_SELECT = `
  SELECT e.id, e.loan_id, l.ref AS loan_ref, e.flag_id, ff.flag_type::text AS flag_type,
         e.reported_by, rb.full_name AS reported_by_name, sp.staff_tier::text AS reported_by_tier,
         e.severity, e.title, e.message, e.status,
         hb.full_name AS handled_by_name, e.handled_at, e.resolution_note, e.created_at
    FROM fraud_escalations e
    JOIN users rb ON rb.id = e.reported_by
    LEFT JOIN staff_profiles sp ON sp.user_id = rb.id
    LEFT JOIN users hb ON hb.id = e.handled_by
    LEFT JOIN loans l ON l.id = e.loan_id
    LEFT JOIN fraud_flags ff ON ff.id = e.flag_id
`;

function toEscalation(row: EscalationRow): FraudEscalationView {
  return {
    id: row.id,
    loanId: row.loan_id,
    loanRef: row.loan_ref,
    flagId: row.flag_id,
    flagType: row.flag_type,
    reportedById: row.reported_by,
    reportedByName: row.reported_by_name,
    reportedByTier: row.reported_by_tier ?? 'regular',
    severity: row.severity,
    title: row.title,
    message: row.message,
    status: row.status,
    handledByName: row.handled_by_name,
    handledAt: row.handled_at ? new Date(row.handled_at).toISOString() : null,
    resolutionNote: row.resolution_note,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export async function listEscalations(actor: Actor, statusFilter?: string): Promise<FraudEscalationView[]> {
  assertQueueReader(actor);
  const validStatus =
    statusFilter && ['open', 'investigating', 'resolved'].includes(statusFilter) ? statusFilter : null;

  const rows = await query<EscalationRow>(
    `${ESCALATION_SELECT}
      WHERE ($1::text IS NULL OR e.status = $1)
      ORDER BY CASE e.status WHEN 'open' THEN 0 WHEN 'investigating' THEN 1 ELSE 2 END,
               CASE e.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
               e.created_at DESC
      LIMIT 100`,
    [validStatus],
  );
  return rows.map(toEscalation);
}

export async function createEscalation(
  actor: Actor,
  input: CreateEscalationInput,
  req: Request,
): Promise<FraudEscalationView> {
  if (actor.role !== 'staff') throw forbidden('Only institution staff can notify the Fraud Officer');

  let loanRef: string | null = null;
  if (input.loanId) {
    const loan = await loadVisibleLoan(actor, input.loanId);
    loanRef = loan.ref;
  }

  if (input.flagId) {
    const flag = await queryOne<{ id: string }>('SELECT id FROM fraud_flags WHERE id = $1', [input.flagId]);
    if (!flag) throw notFound('Fraud flag not found');
  }

  const inserted = await queryOne<{ id: string }>(
    `INSERT INTO fraud_escalations (loan_id, flag_id, reported_by, severity, title, message)
     VALUES ($1, $2, $3, $4::flag_severity, $5, $6)
     RETURNING id`,
    [input.loanId ?? null, input.flagId ?? null, actor.id, input.severity, input.title, input.message],
  );
  if (!inserted) throw new Error('Escalation insert returned no row');

  const sender = await queryOne<{ full_name: string }>('SELECT full_name FROM users WHERE id = $1', [actor.id]);
  const senderLabel = sender?.full_name ?? 'Staff member';
  const bodyText = `${senderLabel}${loanRef ? ` (Loan ${loanRef})` : ''}: ${input.message}`;

  // Notify all active Fraud Officers; if none exist yet, notify Finance Managers as fallback.
  const officers = await query<{ id: string }>(
    `SELECT u.id
       FROM users u
       JOIN staff_profiles sp ON sp.user_id = u.id
      WHERE u.role = 'staff' AND u.status = 'active' AND sp.staff_tier = 'fraud_officer'`,
  );

  const targetIds =
    officers.length > 0
      ? officers.map((r) => r.id)
      : (
          await query<{ id: string }>(
            `SELECT u.id
               FROM users u
               JOIN staff_profiles sp ON sp.user_id = u.id
              WHERE u.role = 'staff' AND u.status = 'active' AND sp.staff_tier = 'finance_manager'`,
          )
        ).map((r) => r.id);

  for (const recipientId of targetIds) {
    await query(
      `INSERT INTO alerts (user_id, type, severity, title, body, entity_type, entity_id)
       VALUES ($1, 'fraud_escalation', $2::flag_severity, $3, $4, $5, $6)`,
      [recipientId, input.severity, `Staff alert: ${input.title}`, bodyText, input.loanId ? 'loan' : 'escalation', input.loanId ?? inserted.id],
    );
    await query(
      `INSERT INTO notifications (user_id, loan_id, type, title, body)
       VALUES ($1, $2, 'fraud_escalation', $3, $4)`,
      [recipientId, input.loanId ?? null, `Fraud alert from staff: ${input.title}`, bodyText],
    );
  }

  await auditRequest(req, 'fraud.escalated_to_officer', 'fraud_escalation', inserted.id, {
    loanId: input.loanId ?? null,
    loanRef,
    flagId: input.flagId ?? null,
    severity: input.severity,
    title: input.title,
    notifiedCount: targetIds.length,
  });

  const row = await queryOne<EscalationRow>(`${ESCALATION_SELECT} WHERE e.id = $1`, [inserted.id]);
  if (!row) throw new Error('Escalation missing after insert');
  return toEscalation(row);
}

export async function updateEscalation(
  actor: Actor,
  escalationId: string,
  input: UpdateEscalationInput,
  req: Request,
): Promise<FraudEscalationView> {
  if (actor.role !== 'staff' || actor.staffTier !== 'fraud_officer') {
    throw forbidden('Only the Fraud Officer can manage staff fraud notifications');
  }

  const existing = await queryOne<{ id: string; reported_by: string; loan_id: string | null; title: string }>(
    'SELECT id, reported_by, loan_id, title FROM fraud_escalations WHERE id = $1',
    [escalationId],
  );
  if (!existing) throw notFound('Fraud escalation not found');

  await query(
    `UPDATE fraud_escalations
        SET status = $2, handled_by = $3, handled_at = now(), resolution_note = $4
      WHERE id = $1`,
    [escalationId, input.status, actor.id, input.note],
  );

  // Notify the reporting staff member about the Fraud Officer's update.
  if (existing.reported_by !== actor.id) {
    await query(
      `INSERT INTO notifications (user_id, loan_id, type, title, body)
       VALUES ($1, $2, 'fraud_escalation_update', $3, $4)`,
      [
        existing.reported_by,
        existing.loan_id,
        `Fraud Officer update: ${existing.title}`,
        `Status set to "${input.status}": ${input.note}`,
      ],
    );
  }

  await auditRequest(req, 'fraud.escalation_updated', 'fraud_escalation', escalationId, {
    status: input.status,
    note: input.note,
  });

  const row = await queryOne<EscalationRow>(`${ESCALATION_SELECT} WHERE e.id = $1`, [escalationId]);
  if (!row) throw new Error('Escalation missing after update');
  return toEscalation(row);
}

// ---------------------------------------------------------------------------
// Fraud Officer -> Finance Manager & Admin Reports
// ---------------------------------------------------------------------------

export interface FraudReportView {
  id: string;
  createdById: string;
  createdByName: string;
  recipientScope: 'both' | 'finance_manager' | 'admin';
  loanId: string | null;
  loanRef: string | null;
  flagId: string | null;
  severity: Severity;
  title: string;
  summary: string;
  recommendedAction: string | null;
  status: 'open' | 'acknowledged' | 'resolved';
  managerAcknowledgedByName: string | null;
  managerAcknowledgedAt: string | null;
  managerNote: string | null;
  adminAcknowledgedByName: string | null;
  adminAcknowledgedAt: string | null;
  adminNote: string | null;
  createdAt: string;
}

interface FraudReportRow {
  id: string;
  created_by: string;
  created_by_name: string;
  recipient_scope: 'both' | 'finance_manager' | 'admin';
  loan_id: string | null;
  loan_ref: string | null;
  flag_id: string | null;
  severity: Severity;
  title: string;
  summary: string;
  recommended_action: string | null;
  status: 'open' | 'acknowledged' | 'resolved';
  manager_ack_name: string | null;
  manager_acknowledged_at: Date | null;
  manager_note: string | null;
  admin_ack_name: string | null;
  admin_acknowledged_at: Date | null;
  admin_note: string | null;
  created_at: Date;
}

const REPORT_SELECT = `
  SELECT r.id, r.created_by, cb.full_name AS created_by_name,
         r.recipient_scope, r.loan_id, l.ref AS loan_ref, r.flag_id,
         r.severity, r.title, r.summary, r.recommended_action, r.status,
         ma.full_name AS manager_ack_name, r.manager_acknowledged_at, r.manager_note,
         aa.full_name AS admin_ack_name, r.admin_acknowledged_at, r.admin_note,
         r.created_at
    FROM fraud_reports r
    JOIN users cb ON cb.id = r.created_by
    LEFT JOIN loans l ON l.id = r.loan_id
    LEFT JOIN users ma ON ma.id = r.manager_acknowledged_by
    LEFT JOIN users aa ON aa.id = r.admin_acknowledged_by
`;

function toFraudReport(row: FraudReportRow): FraudReportView {
  return {
    id: row.id,
    createdById: row.created_by,
    createdByName: row.created_by_name,
    recipientScope: row.recipient_scope,
    loanId: row.loan_id,
    loanRef: row.loan_ref,
    flagId: row.flag_id,
    severity: row.severity,
    title: row.title,
    summary: row.summary,
    recommendedAction: row.recommended_action,
    status: row.status,
    managerAcknowledgedByName: row.manager_ack_name,
    managerAcknowledgedAt: row.manager_acknowledged_at ? new Date(row.manager_acknowledged_at).toISOString() : null,
    managerNote: row.manager_note,
    adminAcknowledgedByName: row.admin_ack_name,
    adminAcknowledgedAt: row.admin_acknowledged_at ? new Date(row.admin_acknowledged_at).toISOString() : null,
    adminNote: row.admin_note,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export async function listFraudReports(actor: Actor): Promise<FraudReportView[]> {
  const isAdmin = actor.role === 'admin';
  const isOfficer = actor.role === 'staff' && actor.staffTier === 'fraud_officer';
  const isManager = actor.role === 'staff' && actor.staffTier === 'finance_manager';

  if (!isAdmin && !isOfficer && !isManager) {
    throw forbidden('Only the Fraud Officer, Finance Manager, and Admin can access fraud reports');
  }

  let where = '';
  if (isManager) {
    where = `WHERE r.recipient_scope IN ('both', 'finance_manager')`;
  } else if (isAdmin) {
    where = `WHERE r.recipient_scope IN ('both', 'admin')`;
  }

  const rows = await query<FraudReportRow>(
    `${REPORT_SELECT}
     ${where}
     ORDER BY CASE r.status WHEN 'open' THEN 0 WHEN 'acknowledged' THEN 1 ELSE 2 END,
              r.created_at DESC
     LIMIT 100`,
  );
  return rows.map(toFraudReport);
}

export async function createFraudReport(
  actor: Actor,
  input: CreateFraudReportInput,
  req: Request,
): Promise<FraudReportView> {
  if (actor.role !== 'staff' || actor.staffTier !== 'fraud_officer') {
    throw forbidden('Only the Fraud Officer can submit formal fraud reports');
  }

  let loanRef: string | null = null;
  if (input.loanId) {
    const loan = await loadVisibleLoan(actor, input.loanId);
    loanRef = loan.ref;
  }
  if (input.flagId) {
    const flag = await queryOne<{ id: string }>('SELECT id FROM fraud_flags WHERE id = $1', [input.flagId]);
    if (!flag) throw notFound('Fraud flag not found');
  }

  const inserted = await queryOne<{ id: string }>(
    `INSERT INTO fraud_reports (created_by, recipient_scope, loan_id, flag_id, severity, title, summary, recommended_action)
     VALUES ($1, $2, $3, $4, $5::flag_severity, $6, $7, $8)
     RETURNING id`,
    [
      actor.id,
      input.recipientScope,
      input.loanId ?? null,
      input.flagId ?? null,
      input.severity,
      input.title,
      input.summary,
      input.recommendedAction || null,
    ],
  );
  if (!inserted) throw new Error('Fraud report insert returned no row');

  const officer = await queryOne<{ full_name: string }>('SELECT full_name FROM users WHERE id = $1', [actor.id]);
  const officerName = officer?.full_name ?? 'Fraud Officer';
  const notifTitle = `Fraud report (${input.severity}): ${input.title}`;
  const notifBody = `${officerName}${loanRef ? ` · Loan ${loanRef}` : ''}: ${input.summary.slice(0, 180)}`;

  // Notify Finance Manager(s)
  if (input.recipientScope === 'both' || input.recipientScope === 'finance_manager') {
    await query(
      `INSERT INTO notifications (user_id, loan_id, type, title, body)
       SELECT u.id, $1, 'fraud_report', $2, $3
         FROM users u
         JOIN staff_profiles sp ON sp.user_id = u.id
        WHERE u.role = 'staff' AND u.status = 'active' AND sp.staff_tier = 'finance_manager'`,
      [input.loanId ?? null, notifTitle, notifBody],
    );
  }

  // Notify Admin(s)
  if (input.recipientScope === 'both' || input.recipientScope === 'admin') {
    await query(
      `INSERT INTO notifications (user_id, loan_id, type, title, body)
       SELECT id, $1, 'fraud_report', $2, $3
         FROM users
        WHERE role = 'admin' AND status = 'active'`,
      [input.loanId ?? null, notifTitle, notifBody],
    );
  }

  await auditRequest(req, 'fraud.report_submitted', 'fraud_report', inserted.id, {
    recipientScope: input.recipientScope,
    loanId: input.loanId ?? null,
    loanRef,
    flagId: input.flagId ?? null,
    severity: input.severity,
    title: input.title,
  });

  const row = await queryOne<FraudReportRow>(`${REPORT_SELECT} WHERE r.id = $1`, [inserted.id]);
  if (!row) throw new Error('Fraud report missing after insert');
  return toFraudReport(row);
}

export async function respondToFraudReport(
  actor: Actor,
  reportId: string,
  input: RespondFraudReportInput,
  req: Request,
): Promise<FraudReportView> {
  const isAdmin = actor.role === 'admin';
  const isManager = actor.role === 'staff' && actor.staffTier === 'finance_manager';

  if (!isAdmin && !isManager) {
    throw forbidden('Only a Finance Manager or Admin can respond to fraud reports');
  }

  const existing = await queryOne<{
    id: string;
    created_by: string;
    loan_id: string | null;
    title: string;
    recipient_scope: 'both' | 'finance_manager' | 'admin';
    status: string;
  }>('SELECT id, created_by, loan_id, title, recipient_scope, status FROM fraud_reports WHERE id = $1', [reportId]);

  if (!existing) throw notFound('Fraud report not found');
  if (isAdmin && existing.recipient_scope === 'finance_manager') {
    throw forbidden('This report was addressed to the Finance Manager only');
  }
  if (isManager && existing.recipient_scope === 'admin') {
    throw forbidden('This report was addressed to the Admin only');
  }

  const nextStatus = input.action === 'resolve' ? 'resolved' : existing.status === 'resolved' ? 'resolved' : 'acknowledged';

  if (isAdmin) {
    await query(
      `UPDATE fraud_reports
          SET admin_acknowledged_by = $2,
              admin_acknowledged_at = now(),
              admin_note = $3,
              status = $4
        WHERE id = $1`,
      [reportId, actor.id, input.note, nextStatus],
    );
  } else {
    await query(
      `UPDATE fraud_reports
          SET manager_acknowledged_by = $2,
              manager_acknowledged_at = now(),
              manager_note = $3,
              status = $4
        WHERE id = $1`,
      [reportId, actor.id, input.note, nextStatus],
    );
  }

  const responder = await queryOne<{ full_name: string }>('SELECT full_name FROM users WHERE id = $1', [actor.id]);
  const roleLabel = isAdmin ? 'Admin' : 'Finance Manager';
  await query(
    `INSERT INTO notifications (user_id, loan_id, type, title, body)
     VALUES ($1, $2, 'fraud_report_response', $3, $4)`,
    [
      existing.created_by,
      existing.loan_id,
      `${roleLabel} ${input.action === 'resolve' ? 'resolved' : 'acknowledged'} report: ${existing.title}`,
      `${responder?.full_name ?? roleLabel}: ${input.note}`,
    ],
  );

  await auditRequest(req, 'fraud.report_responded', 'fraud_report', reportId, {
    responderRole: isAdmin ? 'admin' : 'finance_manager',
    action: input.action,
    status: nextStatus,
    note: input.note,
  });

  const row = await queryOne<FraudReportRow>(`${REPORT_SELECT} WHERE r.id = $1`, [reportId]);
  if (!row) throw new Error('Fraud report missing after update');
  return toFraudReport(row);
}
