import fs from 'node:fs';
import path from 'node:path';
import type { Request } from 'express';
import { config } from '../../config/env';
import { query, queryOne, withTransaction } from '../../db/pool';
import { hashLoanRef, hashTransaction } from '../../lib/canonical';
import { decryptField, encryptField, maskValue, sha256Hex } from '../../lib/crypto';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { renderPdf, type PdfLine } from '../../lib/pdf';
import { auditRequest } from '../audit/audit.service';
import { getInstitutionLoanSettings } from '../admin/loanSettings.service';
import {
  detectDuplicateDisbursement,
  detectRapidApplications,
  detectReferenceIssues,
  normaliseMobileCode,
  validateMobileCode,
} from '../fraud/rules.engine';
import { detectAnomaly } from '../fraud/anomaly.client';
import { isChainEnabled, recordOnChain, TX_TYPE } from '../ledger/chain.client';
import { accruePenalties } from '../repayments/penalty.service';
import { generateScore, getLatestScore, type ScoreResult } from '../scoring/scoring.service';
import type { Role, StaffTier } from '../../types/express';
import type { ApplyLoanInput, DecisionInput, DisburseInput, LoanListQuery, RecommendInput } from './loan.schemas';

/**
 * Loan lifecycle (3-tier staff approval for financial security):
 *
 *   pending -> under_review (identity verified by Regular Staff)
 *     -> supervisor_review (Regular Staff reviewed AI score & submitted to Supervisor)
 *     -> manager_review    (Supervisor checked credibility & suggested to Finance Manager)
 *     -> approved          (Finance Manager approved & issued agreement)
 *     -> disbursed         (Finance Manager disbursed) -> active -> settled
 *
 * Money and dates are server-derived. Every transition is audited, and the
 * agreement PDF's SHA-256 is stored so either party can prove later that the
 * document they hold is the one the system issued.
 */
export interface Actor {
  id: string;
  role: Role;
  staffTier?: StaffTier | null;
}

type LoanStatus =
  | 'pending'
  | 'under_review'
  | 'supervisor_review'
  | 'manager_review'
  | 'approved'
  | 'rejected'
  | 'held'
  | 'disbursed'
  | 'active'
  | 'settled'
  | 'defaulted'
  | 'cancelled';

interface LoanRecord {
  id: string;
  ref: string;
  borrower_id: string;
  principal_cents: number;
  term_count: number;
  frequency: 'daily' | 'weekly' | 'monthly';
  rate_bps: number;
  purpose: string;
  collateral_desc: string | null;
  guarantor_name_enc: string | null;
  guarantor_phone_enc: string | null;
  guarantor_credit: number | null;
  total_repayable_cents: number;
  status: LoanStatus;
  identity_verified_at: Date | null;
  identity_verified_by: string | null;
  identity_verified_by_name?: string | null;
  decided_at: Date | null;
  decision_note: string | null;
  decided_by_name?: string | null;
  staff_recommendation: 'approve' | 'reject' | null;
  staff_recommended_by: string | null;
  staff_recommended_at: Date | null;
  staff_recommendation_note: string | null;
  staff_recommended_by_name?: string | null;
  supervisor_recommendation: 'approve' | 'reject' | null;
  supervisor_recommended_by: string | null;
  supervisor_recommended_at: Date | null;
  supervisor_recommendation_note: string | null;
  supervisor_recommended_by_name?: string | null;
  agreement_doc_id: string | null;
  agreement_sha256: string | null;
  score_snapshot_id: string | null;
  held_reason: string | null;
  disbursed_at: Date | null;
  settled_at: Date | null;
  created_at: Date;
  borrower_name: string;
  borrower_email: string;
  institution_name: string;
  /** Present only when the query joined the latest credit score. */
  score_value?: number | null;
  score_risk_level?: 'low' | 'medium' | 'high' | null;
  score_source?: string | null;
}

interface InstallmentRecord {
  id: string;
  seq: number;
  due_date: string;
  principal_due_cents: number;
  interest_due_cents: number;
  penalty_accrued_cents: number;
  paid_principal_cents: number;
  paid_interest_cents: number;
  paid_penalty_cents: number;
  status: 'pending' | 'partial' | 'paid' | 'overdue' | 'waived';
}

interface TransactionRecord {
  id: string;
  type: 'disbursement' | 'repayment';
  amount_cents: number;
  method: string;
  mobile_txn_code: string | null;
  status: 'pending' | 'held' | 'cleared' | 'rejected';
  hold_reason: string | null;
  canonical_payload_hash: string | null;
  onchain_hash: string | null;
  onchain_tx_hash: string | null;
  onchain_block: number | null;
  occurred_at: Date;
  created_at: Date;
}

const LOAN_SELECT = `
  SELECT l.*,
         b.full_name AS borrower_name,
         b.email     AS borrower_email,
         sr.full_name AS staff_recommended_by_name,
         sup.full_name AS supervisor_recommended_by_name,
         dec.full_name AS decided_by_name,
         iv.full_name AS identity_verified_by_name,
         (SELECT institution_name FROM institution_loan_settings WHERE id = true) AS institution_name
    FROM loans l
    JOIN users b ON b.id = l.borrower_id
    LEFT JOIN users sr ON sr.id = l.staff_recommended_by
    LEFT JOIN users sup ON sup.id = l.supervisor_recommended_by
    LEFT JOIN users dec ON dec.id = l.decided_by
    LEFT JOIN users iv ON iv.id = l.identity_verified_by
`;

const LATERAL_SCORE = `
  LEFT JOIN LATERAL (
    SELECT score, risk_level, model_source
      FROM credit_scores c
     WHERE c.loan_id = l.id
     ORDER BY c.created_at DESC
     LIMIT 1
  ) cs ON true`;

const FREQUENCY_DAYS: Record<'daily' | 'weekly', number> = { daily: 1, weekly: 7 };

/** Adds `count` repayment periods, clamping month-end dates (31 Jan + 1m). */
export function addPeriods(from: Date, frequency: 'daily' | 'weekly' | 'monthly', count: number): Date {
  const date = new Date(from.getTime());
  if (frequency === 'monthly') {
    const day = date.getUTCDate();
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() + count);
    const endOfMonth = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    date.setUTCDate(Math.min(day, endOfMonth));
    return date;
  }
  date.setUTCDate(date.getUTCDate() + FREQUENCY_DAYS[frequency] * count);
  return date;
}

/**
 * Flat interest on the original principal, charged once per period
 * (institution settings define the flat rate per period,
 * not an amortised APR). Rounding stays in integer cents.
 */
export function computeTotalRepayable(principalCents: number, rateBps: number, termCount: number): number {
  const interest = Math.round((principalCents * rateBps * termCount) / 10_000);
  return principalCents + interest;
}

export interface ScheduleRow {
  seq: number;
  dueDate: string;
  principalDueCents: number;
  interestDueCents: number;
}

/** Equal installments; the last row absorbs integer-division remainders. */
export function buildSchedule(input: {
  principalCents: number;
  rateBps: number;
  termCount: number;
  frequency: 'daily' | 'weekly' | 'monthly';
  startDate: Date;
}): ScheduleRow[] {
  const totalInterest = computeTotalRepayable(input.principalCents, input.rateBps, input.termCount) - input.principalCents;
  const basePrincipal = Math.floor(input.principalCents / input.termCount);
  const baseInterest = Math.floor(totalInterest / input.termCount);
  const rows: ScheduleRow[] = [];

  for (let seq = 1; seq <= input.termCount; seq += 1) {
    const isLast = seq === input.termCount;
    rows.push({
      seq,
      dueDate: addPeriods(input.startDate, input.frequency, seq).toISOString().slice(0, 10),
      principalDueCents: isLast ? input.principalCents - basePrincipal * (input.termCount - 1) : basePrincipal,
      interestDueCents: isLast ? totalInterest - baseInterest * (input.termCount - 1) : baseInterest,
    });
  }
  return rows;
}

function isOverdue(dueDate: string, status: InstallmentRecord['status']): boolean {
  if (status === 'paid' || status === 'waived') return false;
  return new Date(`${dueDate}T23:59:59Z`).getTime() < Date.now();
}

function toInstallment(row: InstallmentRecord) {
  const dueCents = row.principal_due_cents + row.interest_due_cents + row.penalty_accrued_cents;
  const paidCents = row.paid_principal_cents + row.paid_interest_cents + row.paid_penalty_cents;
  return {
    id: row.id,
    seq: row.seq,
    dueDate: row.due_date,
    principalDueCents: row.principal_due_cents,
    interestDueCents: row.interest_due_cents,
    penaltyAccruedCents: row.penalty_accrued_cents,
    paidCents,
    dueCents,
    status: isOverdue(row.due_date, row.status) && row.status !== 'partial' ? 'overdue' : row.status,
  };
}

function toTransaction(row: TransactionRecord) {
  return {
    id: row.id,
    type: row.type,
    amountCents: row.amount_cents,
    method: row.method,
    mobileTxnCode: row.mobile_txn_code,
    status: row.status,
    holdReason: row.hold_reason,
    hash: row.canonical_payload_hash,
    onchain: {
      anchored: Boolean(row.onchain_hash),
      hash: row.onchain_hash,
      txHash: row.onchain_tx_hash,
      block: row.onchain_block,
      verified: Boolean(row.onchain_hash),
    },
    occurredAt: row.occurred_at,
    createdAt: row.created_at,
  };
}

function toSummary(
  row: LoanRecord,
  outstandingCents: number | null = null,
  overdue: { count: number; cents: number; oldestDueDate: string | null } = { count: 0, cents: 0, oldestDueDate: null },
) {
  return {
    id: row.id,
    ref: row.ref,
    status: row.status,
    principalCents: row.principal_cents,
    rateBps: row.rate_bps,
    termCount: row.term_count,
    frequency: row.frequency,
    totalRepayableCents: row.total_repayable_cents,
    purpose: row.purpose,
    outstandingCents,
    overdueInstallments: overdue.count,
    overdueCents: overdue.cents,
    oldestOverdueDate: overdue.oldestDueDate,
    borrower: { id: row.borrower_id, fullName: row.borrower_name, email: row.borrower_email },
    institution: {
      id: null,
      fullName: row.institution_name,
      institutionName: row.institution_name,
    },
    identityVerified: Boolean(row.identity_verified_at),
    agreementSha256: row.agreement_sha256,
    heldReason: row.held_reason,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
    disbursedAt: row.disbursed_at,
    score:
      row.score_value === undefined || row.score_value === null
        ? null
        : { score: Number(row.score_value), riskLevel: row.score_risk_level ?? null, source: row.score_source ?? null },
  };
}

/** Loads a loan and enforces borrower ownership; staff and admins can view institution loans. */
export async function loadVisibleLoan(actor: Actor, loanId: string): Promise<LoanRecord> {
  const loan = await queryOne<LoanRecord>(`${LOAN_SELECT} WHERE l.id = $1`, [loanId]);
  if (!loan) throw notFound('Loan not found');

  if (actor.role === 'borrower' && loan.borrower_id !== actor.id) throw notFound('Loan not found');
  return loan;
}

export async function createApplication(actor: Actor, input: ApplyLoanInput, req: Request) {
  if (actor.role !== 'borrower') throw forbidden('Only borrowers can apply for a loan');

  const settings = await getInstitutionLoanSettings();
  if (input.principalCents < settings.minPrincipalCents) {
    throw unprocessable(`Minimum loan amount is ${(settings.minPrincipalCents / 100).toFixed(0)} KES`);
  }
  if (input.principalCents > settings.maxPrincipalCents) {
    throw unprocessable(`Maximum loan amount is ${(settings.maxPrincipalCents / 100).toFixed(0)} KES`);
  }
  if (input.termCount > settings.maxInstallments) {
    throw unprocessable(`Maximum number of installments is ${settings.maxInstallments}`);
  }
  if (!settings.allowedFrequencies.includes(input.frequency)) {
    throw unprocessable('This repayment frequency is not currently available');
  }

  const rateBps = settings.interestRateBps;
  const totalRepayable = computeTotalRepayable(input.principalCents, rateBps, input.termCount);

  const created = await queryOne<{ id: string }>(
    `INSERT INTO loans
       (ref, borrower_id, principal_cents, term_count, frequency, rate_bps, purpose,
        collateral_desc, guarantor_name_enc, guarantor_phone_enc, guarantor_credit,
        total_repayable_cents, status)
     VALUES
       ('SMF-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('loan_ref_seq')::text, 6, '0'),
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'pending')
     RETURNING id`,
    [
      actor.id,
      input.principalCents,
      input.termCount,
      input.frequency,
      rateBps,
      input.purpose,
      input.collateralDesc ?? null,
      input.guarantorName ? encryptField(input.guarantorName) : null,
      input.guarantorPhone ? encryptField(input.guarantorPhone) : null,
      input.guarantorCredit ?? null,
      totalRepayable,
    ],
  );
  if (!created) throw new Error('Loan insert returned no row');

  // Rule R4: rapid repeated applications. Advisory for staff, not a block.
  await detectRapidApplications({ loanId: created.id, borrowerId: actor.id });

  // Score at submission so staff see an advisory risk band immediately.
  // A scoring failure must not lose the application, hence the catch.
  let score: ScoreResult | null = null;
  try {
    score = await generateScore(created.id);
  } catch (error) {
    console.warn('[scoring] could not score new application:', (error as Error).message);
  }

  await auditRequest(req, 'loan.application_submitted', 'loan', created.id, {
    ref: undefined,
    principalCents: input.principalCents,
    termCount: input.termCount,
    frequency: input.frequency,
    rateBps,
    score: score?.score ?? null,
    scoreSource: score?.modelSource ?? null,
  });

  return getLoan(actor, created.id);
}

export async function listLoans(actor: Actor, filters: LoanListQuery) {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (actor.role === 'borrower') {
    params.push(actor.id);
    conditions.push(`l.borrower_id = $${params.length}`);
  }
  if (actor.role === 'staff' && filters.myDecision) {
    const recValue = filters.myDecision === 'approved' ? 'approve' : 'reject';
    if (actor.staffTier === 'supervisor') {
      params.push(actor.id, recValue);
      conditions.push(`l.supervisor_recommended_by = $${params.length - 1} AND l.supervisor_recommendation = $${params.length}`);
    } else if (actor.staffTier === 'finance_manager') {
      params.push(actor.id);
      if (filters.myDecision === 'approved') {
        conditions.push(`(l.decided_by = $${params.length} OR l.decided_by IS NULL) AND l.status IN ('approved', 'disbursed', 'active', 'settled')`);
      } else {
        conditions.push(`(l.decided_by = $${params.length} OR l.decided_by IS NULL) AND l.status = 'rejected'`);
      }
    } else {
      params.push(actor.id, recValue);
      conditions.push(`l.staff_recommended_by = $${params.length - 1} AND l.staff_recommendation = $${params.length}`);
    }
  } else if (filters.status) {
    params.push(filters.status);
    conditions.push(`l.status = $${params.length}`);
  }
  if (filters.q) {
    params.push(`%${filters.q}%`);
    conditions.push(`(l.ref ILIKE $${params.length} OR l.purpose ILIKE $${params.length})`);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const offset = (filters.page - 1) * filters.pageSize;

  const rows = await query<LoanRecord & { total_count: number }>(
    `${LOAN_SELECT.replace('SELECT l.*,', 'SELECT l.*, count(*) OVER() AS total_count, cs.score AS score_value, cs.risk_level AS score_risk_level, cs.model_source AS score_source,').replace(
      'FROM loans l',
      `FROM loans l${LATERAL_SCORE}`,
    )}
     ${where}
     ORDER BY l.created_at DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, filters.pageSize, offset],
  );

  // Outstanding = what is still contractually owed, including accrued penalties.
  const ids = rows.map((row) => row.id);
  const outstanding = new Map<string, { paid: number; penalty: number; overdueCount: number; overdueCents: number; oldestDueDate: string | null }>();
  if (ids.length > 0) {
    const agg = await query<{
      loan_id: string;
      paid: number;
      penalty: number;
      overdue_count: number;
      overdue_cents: number;
      oldest_due_date: string | null;
    }>(
      `SELECT loan_id,
              COALESCE(SUM(paid_principal_cents + paid_interest_cents + paid_penalty_cents), 0)::bigint AS paid,
              COALESCE(SUM(CASE WHEN status <> 'paid' THEN penalty_accrued_cents ELSE 0 END), 0)::bigint AS penalty,
              COUNT(*) FILTER (WHERE status NOT IN ('paid', 'waived') AND due_date < CURRENT_DATE)::int AS overdue_count,
              COALESCE(
                SUM(
                  GREATEST(
                    0,
                    principal_due_cents + interest_due_cents + penalty_accrued_cents
                    - paid_principal_cents - paid_interest_cents - paid_penalty_cents
                  )
                ) FILTER (WHERE status NOT IN ('paid', 'waived') AND due_date < CURRENT_DATE),
                0
              )::bigint AS overdue_cents,
              to_char(
                MIN(due_date) FILTER (WHERE status NOT IN ('paid', 'waived') AND due_date < CURRENT_DATE),
                'YYYY-MM-DD'
              ) AS oldest_due_date
         FROM loan_installments
        WHERE loan_id = ANY($1::uuid[])
        GROUP BY loan_id`,
      [ids],
    );
    for (const row of agg) {
      outstanding.set(row.loan_id, {
        paid: Number(row.paid),
        penalty: Number(row.penalty),
        overdueCount: Number(row.overdue_count),
        overdueCents: Number(row.overdue_cents),
        oldestDueDate: row.oldest_due_date ?? null,
      });
    }
  }

  return {
    items: rows.map((row) => {
      const stats = outstanding.get(row.id);
      const paid = stats?.paid ?? 0;
      const penalty = stats?.penalty ?? 0;
      const owes =
        row.status === 'pending' ||
        row.status === 'rejected' ||
        row.status === 'under_review' ||
        row.status === 'supervisor_review' ||
        row.status === 'manager_review'
          ? null
          : Math.max(0, row.total_repayable_cents + penalty - paid);
      return toSummary(row, owes, {
        count: stats?.overdueCount ?? 0,
        cents: stats?.overdueCents ?? 0,
        oldestDueDate: stats?.oldestDueDate ?? null,
      });
    }),
    page: filters.page,
    pageSize: filters.pageSize,
    total: rows[0]?.total_count ?? 0,
  };
}

export async function getLoan(actor: Actor, loanId: string) {
  const loan = await loadVisibleLoan(actor, loanId);

  // Accrue first so every read returns the true amount owed, not a stale one.
  await accruePenalties(loanId);

  const installments = await query<InstallmentRecord>(
    `SELECT id, seq, to_char(due_date, 'YYYY-MM-DD') AS due_date, principal_due_cents, interest_due_cents,
            penalty_accrued_cents, paid_principal_cents, paid_interest_cents, paid_penalty_cents, status
       FROM loan_installments WHERE loan_id = $1 ORDER BY seq`,
    [loanId],
  );

  const transactions = await query<TransactionRecord>(
    `SELECT id, type, amount_cents, method, mobile_txn_code, status, hold_reason, canonical_payload_hash,
            onchain_hash, onchain_tx_hash, onchain_block, occurred_at, created_at
       FROM transactions WHERE loan_id = $1 ORDER BY occurred_at ASC`,
    [loanId],
  );

  const flags = await query<{ id: string; flag_type: string; severity: string; status: string; detected_at: Date }>(
    `SELECT id, flag_type, severity, status, detected_at
       FROM fraud_flags WHERE loan_id = $1 ORDER BY detected_at DESC LIMIT 20`,
    [loanId],
  );

  const mappedInstallments = installments.map(toInstallment);
  const paidCents = mappedInstallments.reduce((sum, row) => sum + row.paidCents, 0);
  const penaltyCents = mappedInstallments.reduce((sum, row) => sum + (row.status === 'paid' ? 0 : row.penaltyAccruedCents), 0);
  const scheduled = mappedInstallments.length > 0;
  const outstanding = scheduled
    ? Math.max(0, loan.total_repayable_cents + penaltyCents - paidCents)
    : null;

  return {
    ...toSummary(loan, outstanding),
    collateralDesc: loan.collateral_desc,
    guarantor: loan.guarantor_name_enc
      ? {
          name: decryptField(loan.guarantor_name_enc),
          phoneMasked: maskValue(decryptField(loan.guarantor_phone_enc)),
          credit: loan.guarantor_credit,
        }
      : null,
    decisionNote: loan.decision_note,
    staffReview: loan.staff_recommendation
      ? {
          recommendation: loan.staff_recommendation,
          byId: loan.staff_recommended_by,
          byName: loan.staff_recommended_by_name ?? null,
          at: loan.staff_recommended_at,
          note: loan.staff_recommendation_note,
        }
      : null,
    supervisorReview: loan.supervisor_recommendation
      ? {
          recommendation: loan.supervisor_recommendation,
          byId: loan.supervisor_recommended_by,
          byName: loan.supervisor_recommended_by_name ?? null,
          at: loan.supervisor_recommended_at,
          note: loan.supervisor_recommendation_note,
        }
      : null,
    identityVerifiedAt: loan.identity_verified_at,
    identityVerifiedBy: loan.identity_verified_by
      ? { id: loan.identity_verified_by, fullName: loan.identity_verified_by_name ?? null }
      : null,
    agreement: loan.agreement_doc_id ? { docId: loan.agreement_doc_id, sha256: loan.agreement_sha256 } : null,
    scoreSnapshotId: loan.score_snapshot_id,
    score: await getLatestScore(loanId),
    installments: mappedInstallments,
    transactions: transactions.map(toTransaction),
    flags,
    summary: {
      totalRepayableCents: loan.total_repayable_cents,
      paidCents,
      accruedPenaltyCents: penaltyCents,
      outstandingCents: outstanding,
      installmentsPaid: mappedInstallments.filter((row) => row.status === 'paid').length,
      installmentsTotal: mappedInstallments.length,
    },
  };
}

export async function verifyIdentity(actor: Actor, loanId: string, note: string | undefined, req: Request) {
  if (actor.role !== 'staff') throw forbidden('Only institution staff can verify identity');
  const tier = actor.staffTier ?? 'regular';
  if (tier !== 'regular') {
    throw forbidden('Only Regular Staff can perform initial identity verification');
  }
  const loan = await loadVisibleLoan(actor, loanId);

  if (loan.status !== 'pending' && loan.status !== 'under_review') {
    throw conflict(`Cannot verify identity on a ${loan.status} loan`);
  }
  if (loan.identity_verified_by && loan.identity_verified_by !== actor.id) {
    throw forbidden(
      `This loan is already being handled by ${loan.identity_verified_by_name ?? 'another regular staff member'}`,
    );
  }

  await query(
    `UPDATE loans SET identity_verified_at = now(), identity_verified_by = $2, status = 'under_review'
      WHERE id = $1 AND status IN ('pending','under_review')`,
    [loanId, actor.id],
  );

  await auditRequest(req, 'loan.identity_verified', 'loan', loanId, {
    ref: loan.ref,
    borrowerId: loan.borrower_id,
    note: note ?? null,
  });

  return getLoan(actor, loanId);
}

export async function submitStaffRecommendation(
  actor: Actor,
  loanId: string,
  input: RecommendInput,
  req: Request,
) {
  if (actor.role !== 'staff') throw forbidden('Only institution staff can submit a review');
  if ((actor.staffTier ?? 'regular') !== 'regular') {
    throw forbidden('Only Regular Staff can submit an initial review to the Supervisor');
  }
  const loan = await loadVisibleLoan(actor, loanId);

  if (loan.status !== 'pending' && loan.status !== 'under_review') {
    throw conflict(`Cannot submit staff review on a ${loan.status} loan`);
  }
  if (loan.identity_verified_by && loan.identity_verified_by !== actor.id) {
    throw forbidden(
      `This loan is already being handled by ${loan.identity_verified_by_name ?? 'another regular staff member'}`,
    );
  }
  if (loan.staff_recommended_by && loan.staff_recommended_by !== actor.id) {
    throw forbidden(
      `This loan has already been handled by ${loan.staff_recommended_by_name ?? 'another regular staff member'}`,
    );
  }
  if (!loan.identity_verified_at) {
    throw conflict('Verify the borrower identity before submitting to the Supervisor');
  }

  await query(
    `UPDATE loans
        SET staff_recommendation = $2,
            staff_recommended_by = $3,
            staff_recommended_at = now(),
            staff_recommendation_note = $4,
            status = 'supervisor_review'
      WHERE id = $1 AND status IN ('pending', 'under_review')`,
    [loanId, input.recommendation, actor.id, input.note ?? null],
  );

  await auditRequest(req, 'loan.staff_recommended', 'loan', loanId, {
    ref: loan.ref,
    recommendation: input.recommendation,
    note: input.note ?? null,
  });

  return getLoan(actor, loanId);
}

export async function submitSupervisorRecommendation(
  actor: Actor,
  loanId: string,
  input: RecommendInput,
  req: Request,
) {
  if (actor.role !== 'staff') throw forbidden('Only institution staff can submit a supervisor review');
  if (actor.staffTier !== 'supervisor') {
    throw forbidden('Only a Supervisor can submit a credibility review to the Finance Manager');
  }
  const loan = await loadVisibleLoan(actor, loanId);

  if (loan.status !== 'supervisor_review') {
    throw conflict(`Loan must be in supervisor_review before supervisor review (currently ${loan.status})`);
  }
  if (loan.staff_recommended_by === actor.id) {
    throw forbidden('Separation of duties: you cannot act as Supervisor on a loan you reviewed as Regular Staff');
  }

  await query(
    `UPDATE loans
        SET supervisor_recommendation = $2,
            supervisor_recommended_by = $3,
            supervisor_recommended_at = now(),
            supervisor_recommendation_note = $4,
            status = 'manager_review'
      WHERE id = $1 AND status = 'supervisor_review'`,
    [loanId, input.recommendation, actor.id, input.note ?? null],
  );

  await auditRequest(req, 'loan.supervisor_recommended', 'loan', loanId, {
    ref: loan.ref,
    recommendation: input.recommendation,
    note: input.note ?? null,
  });

  return getLoan(actor, loanId);
}

/** Renders the agreement PDF bytes. Content is deterministic for a given loan. */
function renderAgreement(
  loan: LoanRecord,
  schedule: ScheduleRow[],
  decidedAt: Date,
  institutionName: string,
  includeStaff = true,
): Buffer {
  const money = (cents: number) => `KES ${(cents / 100).toLocaleString('en-KE', { minimumFractionDigits: 2 })}`;
  const guarantor = loan.guarantor_name_enc ? decryptField(loan.guarantor_name_enc) : null;

  const lines: PdfLine[] = [
    { text: 'LOAN AGREEMENT', size: 18, bold: true },
    { text: `Reference ${loan.ref}`, size: 11, gapBefore: 4 },
    { text: `Issued ${decidedAt.toISOString().slice(0, 10)}`, size: 9 },
    { text: '', gapBefore: 10 },
    { text: 'PARTIES', size: 10, bold: true },
    { text: `Institution: ${institutionName}` },
    { text: `Borrower: ${loan.borrower_name}` },
    ...(includeStaff
      ? [
          { text: '', gapBefore: 8 },
          { text: 'PROCESSED & APPROVED BY', size: 10, bold: true },
          { text: `Reviewed by (Regular Staff): ${loan.staff_recommended_by_name ?? 'N/A'}` },
          { text: `Verified by (Supervisor): ${loan.supervisor_recommended_by_name ?? 'N/A'}` },
          { text: `Approved by (Finance Manager): ${loan.decided_by_name ?? 'N/A'}` },
        ]
      : []),
    { text: '', gapBefore: 8 },
    { text: 'LOAN TERMS', size: 10, bold: true },
    { text: `Principal: ${money(loan.principal_cents)}` },
    { text: `Interest: flat ${(loan.rate_bps / 100).toFixed(2)}% of principal per ${loan.frequency.replace('ly', '')} period` },
    { text: `Term: ${loan.term_count} ${loan.frequency} installments` },
    { text: `Total repayable: ${money(loan.total_repayable_cents)}` },
    { text: `Purpose: ${loan.purpose}` },
  ];

  if (loan.collateral_desc) lines.push({ text: `Collateral: ${loan.collateral_desc}` });
  if (guarantor) lines.push({ text: `Guarantor: ${guarantor}${loan.guarantor_credit ? ` (credit ${loan.guarantor_credit})` : ''}` });

  lines.push({ text: '', gapBefore: 10 }, { text: 'REPAYMENT SCHEDULE', size: 10, bold: true });
  lines.push({ text: 'No.   Due date      Principal        Interest        Total', size: 9, bold: true });
  for (const row of schedule) {
    lines.push({
      text: `${String(row.seq).padStart(2, ' ')}    ${row.dueDate}    ${money(row.principalDueCents).padEnd(16, ' ')}${money(row.interestDueCents).padEnd(16, ' ')}${money(row.principalDueCents + row.interestDueCents)}`,
      size: 9,
    });
  }

  lines.push(
    { text: '', gapBefore: 12 },
    { text: 'RECORDS AND VERIFICATION', size: 10, bold: true },
    {
      text:
        `This agreement is generated by ${institutionName}. Its SHA-256 fingerprint is stored with the loan and ` +
        'shown to both parties. Every disbursement and repayment is hashed and anchored on a public ledger, so a ' +
        'receipt cannot be altered after the fact without breaking verification.',
    },
    { text: 'Sensitive identity data is encrypted at rest and only ever displayed masked.', gapBefore: 4 },
    { text: '', gapBefore: 14 },
    { text: 'Institution representative: ______________________      Borrower signature: ______________________', size: 9 },
    { text: '', gapBefore: 10 },
    { text: 'Generated document - synthetic data, demo deployment.', size: 8 },
  );

  return renderPdf(lines);
}

export async function decide(actor: Actor, loanId: string, input: DecisionInput, req: Request) {
  if (actor.role !== 'staff') throw forbidden('Only institution staff can decide on a loan');
  if (actor.staffTier !== 'finance_manager') {
    throw forbidden('Only a Finance Manager can make the final approval or rejection decision');
  }
  const loan = await loadVisibleLoan(actor, loanId);

  if (loan.status !== 'manager_review') {
    throw conflict(`Loan must be reviewed by Regular Staff and Supervisor before Finance Manager decision (currently ${loan.status})`);
  }
  if (loan.staff_recommended_by === actor.id || loan.supervisor_recommended_by === actor.id) {
    throw forbidden('Separation of duties: you cannot make the final decision on a loan you reviewed at an earlier stage');
  }

  const decidedAt = new Date();

  if (input.decision === 'reject') {
    await query(
      `UPDATE loans SET status = 'rejected', decided_at = $2, decided_by = $3, decision_note = $4
        WHERE id = $1 AND status = 'manager_review'`,
      [loanId, decidedAt, actor.id, input.note ?? null],
    );
    await auditRequest(req, 'loan.rejected', 'loan', loanId, {
      ref: loan.ref,
      principalCents: loan.principal_cents,
      note: input.note ?? null,
    });
    return getLoan(actor, loanId);
  }

  if (!loan.identity_verified_at) {
    throw conflict('Verify the borrower identity before approving');
  }

  const rateBps = input.rateBps ?? loan.rate_bps;
  const totalRepayable = computeTotalRepayable(loan.principal_cents, rateBps, loan.term_count);
  const schedule = buildSchedule({
    principalCents: loan.principal_cents,
    rateBps,
    termCount: loan.term_count,
    frequency: loan.frequency,
    startDate: decidedAt,
  });

  // Bytes are rendered before the transaction: a file-system failure must not
  // leave an "approved" loan with no agreement.
  const settings = await getInstitutionLoanSettings();
  const decider = await queryOne<{ full_name: string }>('SELECT full_name FROM users WHERE id = $1', [actor.id]);
  const pdf = renderAgreement(
    { ...loan, rate_bps: rateBps, total_repayable_cents: totalRepayable, decided_by_name: decider?.full_name ?? null },
    schedule,
    decidedAt,
    settings.institutionName,
  );
  const digest = sha256Hex(pdf);

  const dir = path.resolve(config.storageDir, 'agreements');
  fs.mkdirSync(dir, { recursive: true });
  const relativePath = path.posix.join('agreements', `${loanId}.pdf`);
  fs.writeFileSync(path.resolve(config.storageDir, relativePath), pdf);

  const docId = await withTransaction(async (client) => {
    await client.query('DELETE FROM loan_installments WHERE loan_id = $1', [loanId]);

    for (const row of schedule) {
      await client.query(
        `INSERT INTO loan_installments (loan_id, seq, due_date, principal_due_cents, interest_due_cents)
         VALUES ($1,$2,$3,$4,$5)`,
        [loanId, row.seq, row.dueDate, row.principalDueCents, row.interestDueCents],
      );
    }

    const insertedDoc = await client.query<{ id: string }>(
      `INSERT INTO documents (loan_id, kind, mime, file_path, sha256, created_by)
       VALUES ($1, 'agreement', 'application/pdf', $2, $3, $4) RETURNING id`,
      [loanId, relativePath, digest, actor.id],
    );

    await client.query(
      `UPDATE loans
          SET status = 'approved', rate_bps = $2, total_repayable_cents = $3,
              agreement_doc_id = $4, agreement_sha256 = $5,
              decided_at = $6, decided_by = $7, decision_note = $8
        WHERE id = $1`,
      [loanId, rateBps, totalRepayable, insertedDoc.rows[0].id, digest, decidedAt, actor.id, input.note ?? null],
    );

    return insertedDoc.rows[0].id;
  });

  await auditRequest(
    req,
    'loan.approved',
    'loan',
    loanId,
    { ref: loan.ref, rateBps, totalRepayableCents: totalRepayable, installments: schedule.length },
    { afterHash: digest },
  );

  await auditRequest(req, 'document.agreement_issued', 'document', docId, {
    loanId,
    sha256: digest,
    mime: 'application/pdf',
  });

  return getLoan(actor, loanId);
}

/**
 * Releases the money and anchors the disbursement hash on-chain.
 *
 * A held flag (duplicate reference, duplicate disbursement, ...) parks the
 * loan in `held` instead of clearing it: staff see the alert and
 * decides, which is exactly the "fraud detection with holds" requirement.
 */
export async function disburse(actor: Actor, loanId: string, input: DisburseInput, req: Request) {
  if (actor.role !== 'staff') throw forbidden('Only institution staff can disburse');
  if (actor.staffTier !== 'finance_manager') {
    throw forbidden('Only a Finance Manager can disburse loans');
  }
  const loan = await loadVisibleLoan(actor, loanId);

  if (loan.status !== 'approved') {
    throw conflict(`Only an approved loan can be disbursed (this loan is ${loan.status})`);
  }

  let codeNorm: string | null = null;
  if (input.method === 'mobile_money') {
    if (!input.mobileTxnCode) throw badRequest('A mobile-money reference is required for mobile-money disbursements');
    codeNorm = normaliseMobileCode(input.mobileTxnCode);
    const validation = validateMobileCode(codeNorm);
    if (!validation.ok) throw badRequest(validation.reason ?? 'Invalid mobile-money reference');
  }

  const occurredAt = new Date();
  const created = await queryOne<{ id: string }>(
    `INSERT INTO transactions
       (loan_id, type, amount_cents, method, mobile_txn_code, mobile_txn_code_norm, occurred_at, recorded_by, status)
     VALUES ($1, 'disbursement', $2, $3, $4, $5, $6, $7, 'pending')
     RETURNING id`,
    [loanId, loan.principal_cents, input.method, input.mobileTxnCode ?? null, codeNorm, occurredAt, actor.id],
  );
  if (!created) throw new Error('Transaction insert returned no row');

  const payloadHash = hashTransaction({
    txnId: created.id,
    loanRef: loan.ref,
    type: 'disbursement',
    amountCents: loan.principal_cents,
    occurredAt,
    mobileCodeNorm: codeNorm,
  });

  const duplicateDrafts = await detectDuplicateDisbursement({ loanId, borrowerId: loan.borrower_id });
  const referenceDrafts = codeNorm
    ? await detectReferenceIssues({ loanId, transactionId: created.id, borrowerId: loan.borrower_id, codeNorm })
    : [];
  // Layer 2: the unsupervised model. It fails open (no drafts) when the ML
  // service is unreachable, so a model outage delays nobody.
  const anomaly = await detectAnomaly({
    loanId,
    transactionId: created.id,
    borrowerId: loan.borrower_id,
    amountCents: loan.principal_cents,
    occurredAt,
  });

  const blocking = [...duplicateDrafts, ...referenceDrafts, ...anomaly.drafts].filter(
    (draft) => draft.severity === 'high' || draft.severity === 'critical',
  );

  if (blocking.length > 0) {
    const reason = `Held for review: ${blocking.map((draft) => draft.flagType.replace(/_/g, ' ')).join(', ')}`;
    await query(`UPDATE transactions SET status = 'held', hold_reason = $2, canonical_payload_hash = $3 WHERE id = $1`, [
      created.id,
      reason,
      payloadHash,
    ]);
    await query(`UPDATE loans SET status = 'held', held_reason = $2 WHERE id = $1`, [loanId, reason]);
    await auditRequest(req, 'loan.disbursement_held', 'loan', loanId, {
      ref: loan.ref,
      transactionId: created.id,
      reason,
      flagTypes: blocking.map((draft) => draft.flagType),
    });
    return { loan: await getLoan(actor, loanId), anchored: false, held: true, reason };
  }

  let anchorTxHash: string | null = null;
  let anchorBlock: number | null = null;
  let anchoredHash: string | null = null;

  if (isChainEnabled()) {
    try {
      const record = await recordOnChain({
        loanRefHash: hashLoanRef(loan.ref),
        txType: TX_TYPE.disbursement,
        occurredAt,
        recordHashHex: payloadHash,
      });
      // Persist the 32-byte digest as stored off-chain; the 0x form is only
      // for calls to the contract.
      anchoredHash = payloadHash;
      anchorTxHash = record.txHash;
      anchorBlock = record.blockNumber;
    } catch (error) {
      // The money movement is real even if the chain is unreachable; the
      // record stays visibly "not anchored" rather than pretending otherwise.
      console.warn('[ledger] disbursement anchor failed:', (error as Error).message);
    }
  }

  await query(
    `UPDATE transactions
        SET status = 'cleared', canonical_payload_hash = $2,
            onchain_hash = $3, onchain_tx_hash = $4, onchain_block = $5,
            onchain_recorded_at = $6, verified_at = $6
      WHERE id = $1`,
    [created.id, payloadHash, anchoredHash, anchorTxHash, anchorBlock, anchoredHash ? occurredAt : null],
  );
  await query(`UPDATE loans SET status = 'disbursed', disbursed_at = $2, held_reason = NULL WHERE id = $1`, [
    loanId,
    occurredAt,
  ]);

  await auditRequest(
    req,
    'loan.disbursed',
    'loan',
    loanId,
    {
      ref: loan.ref,
      transactionId: created.id,
      amountCents: loan.principal_cents,
      method: input.method,
      anchored: Boolean(anchoredHash),
    },
    { afterHash: payloadHash },
  );

  return { loan: await getLoan(actor, loanId), anchored: Boolean(anchoredHash), held: false, reason: null };
}

/** Returns the stored agreement file after re-checking the caller's access. */
export async function getAgreementFile(actor: Actor, loanId: string, req: Request) {
  const loan = await loadVisibleLoan(actor, loanId);
  if (!loan.agreement_doc_id) throw notFound('No agreement has been issued for this loan yet');

  const doc = await queryOne<{ file_path: string; sha256: string; mime: string }>(
    'SELECT file_path, sha256, mime FROM documents WHERE id = $1',
    [loan.agreement_doc_id],
  );
  if (!doc) throw notFound('Agreement document is missing');

  const absolute = path.resolve(config.storageDir, doc.file_path);
  const root = path.resolve(config.storageDir);
  // Defence in depth: file_path comes from our own database, but a path that
  // escapes the storage root must never be served.
  if (!absolute.startsWith(root + path.sep)) throw notFound('Agreement document is missing');

  // On ephemeral hosts (such as Render Free Tier), local disk files are cleared
  // on restart/redeploy. Deterministically regenerate and re-verify against the
  // recorded SHA-256 digest if the file is not currently on disk.
  if (!fs.existsSync(absolute)) {
    const installments = await query<{
      seq: number;
      due_date: Date | string;
      principal_due_cents: number;
      interest_due_cents: number;
    }>(
      `SELECT seq, due_date, principal_due_cents, interest_due_cents
         FROM loan_installments
        WHERE loan_id = $1
        ORDER BY seq ASC`,
      [loanId],
    );
    if (installments.length === 0) throw notFound('Agreement document is missing');

    const schedule: ScheduleRow[] = installments.map((row) => ({
      seq: row.seq,
      dueDate:
        typeof row.due_date === 'string'
          ? row.due_date.slice(0, 10)
          : new Date(row.due_date).toISOString().slice(0, 10),
      principalDueCents: row.principal_due_cents,
      interestDueCents: row.interest_due_cents,
    }));

    const settings = await getInstitutionLoanSettings();
    const issuedAt = loan.decided_at ? new Date(loan.decided_at) : new Date(loan.created_at);
    const withStaff = renderAgreement(loan, schedule, issuedAt, settings.institutionName, true);
    const withStaffSha = sha256Hex(withStaff);
    if (withStaffSha !== doc.sha256) {
      const legacy = renderAgreement(loan, schedule, issuedAt, settings.institutionName, false);
      if (sha256Hex(legacy) !== doc.sha256) {
        throw notFound('Agreement document is missing');
      }
      // Authentic pre-update agreement: upgrade it to include the three processing staff names.
      await withTransaction(async (client) => {
        await client.query('UPDATE documents SET sha256 = $2 WHERE id = $1', [loan.agreement_doc_id, withStaffSha]);
        await client.query('UPDATE loans SET agreement_sha256 = $2 WHERE id = $1', [loanId, withStaffSha]);
      });
      doc.sha256 = withStaffSha;
    }
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, withStaff);
  }

  // Hash the bytes we are about to send, not just the hash we recorded when the
  // document was issued. Without this, anyone who can write to the storage
  // directory could swap the file and the download would still advertise the
  // original digest. Serving the file is the only moment it can be checked.
  const bytes = fs.readFileSync(absolute);
  const actualSha256 = sha256Hex(bytes);
  if (actualSha256 !== doc.sha256) {
    await auditRequest(req, 'document.integrity_violation', 'document', loan.agreement_doc_id, {
      loanId,
      ref: loan.ref,
      expectedSha256: doc.sha256,
      actualSha256,
    });
    throw conflict('The stored agreement does not match its recorded hash; refusing to serve it');
  }

  await auditRequest(req, 'document.agreement_downloaded', 'document', loan.agreement_doc_id, {
    loanId,
    sha256: doc.sha256,
  });

  return { bytes, filename: `${loan.ref}-agreement.pdf`, mime: doc.mime, sha256: doc.sha256 };
}
