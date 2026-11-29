/**
 * Installment reminder job.
 *
 * Runs daily (scheduled from server.ts).  Finds every active loan installment
 * whose due date is exactly 2 days away, then creates one in-app notification
 * for the borrower AND one for each member of staff that belongs to this
 * institution (all tiers: regular, supervisor, finance_manager).
 *
 * The `installment_reminders_sent` guard prevents duplicate notifications if
 * the job fires more than once on the same day.
 */
import { query, queryOne } from '../../db/pool';

interface DueInstallment {
  installment_id: string;
  loan_id: string;
  loan_ref: string;
  due_date: string;
  principal_due_cents: number;
  interest_due_cents: number;
  penalty_accrued_cents: number;
  borrower_id: string;
  borrower_name: string;
}

function money(cents: number): string {
  return `KES ${(cents / 100).toLocaleString('en-KE', { minimumFractionDigits: 2 })}`;
}

export async function sendInstallmentReminders(): Promise<void> {
  console.log('[reminders] running 2-day installment reminder job…');

  // Find installments due in exactly 2 calendar days that haven't been notified yet.
  const due = await query<DueInstallment>(
    `SELECT
       li.id              AS installment_id,
       li.loan_id,
       l.ref              AS loan_ref,
       to_char(li.due_date, 'YYYY-MM-DD') AS due_date,
       li.principal_due_cents,
       li.interest_due_cents,
       li.penalty_accrued_cents,
       l.borrower_id,
       b.full_name        AS borrower_name
     FROM loan_installments li
     JOIN loans l ON l.id = li.loan_id
     JOIN users b ON b.id = l.borrower_id
     LEFT JOIN installment_reminders_sent rs ON rs.installment_id = li.id
     WHERE li.due_date::date = (CURRENT_DATE + INTERVAL '2 days')::date
       AND li.status NOT IN ('paid', 'waived')
       AND l.status IN ('active', 'disbursed', 'approved')
       AND rs.installment_id IS NULL`,
    [],
  );

  if (due.length === 0) {
    console.log('[reminders] no installments due in 2 days — nothing to notify.');
    return;
  }

  // Fetch all staff user IDs (all tiers) once.
  const staffRows = await query<{ id: string }>(
    `SELECT u.id FROM users u
      JOIN staff_profiles sp ON sp.user_id = u.id
     WHERE u.role = 'staff'`,
    [],
  );
  const staffIds = staffRows.map((r) => r.id);

  for (const inst of due) {
    const totalDue = inst.principal_due_cents + inst.interest_due_cents + inst.penalty_accrued_cents;
    const title = `Payment reminder — Loan ${inst.loan_ref}`;
    const body =
      `Your installment of ${money(totalDue)} for loan ${inst.loan_ref} is due on ` +
      `${inst.due_date}. Please ensure funds are available on time to avoid penalties.`;

    const staffBody =
      `Borrower ${inst.borrower_name}'s installment of ${money(totalDue)} on loan ` +
      `${inst.loan_ref} is due on ${inst.due_date}.`;

    // Collect all user IDs to notify (borrower + all staff, deduped).
    const recipientMap = new Map<string, string>(); // userId → body
    recipientMap.set(inst.borrower_id, body);
    for (const sid of staffIds) {
      if (!recipientMap.has(sid)) {
        recipientMap.set(sid, staffBody);
      }
    }

    for (const [userId, msgBody] of recipientMap) {
      await query(
        `INSERT INTO notifications
           (user_id, loan_id, installment_id, type, title, body)
         VALUES ($1, $2, $3, 'installment_reminder', $4, $5)`,
        [userId, inst.loan_id, inst.installment_id, title, msgBody],
      );
    }

    // Mark as sent so we don't fire again today.
    await query(
      `INSERT INTO installment_reminders_sent (installment_id) VALUES ($1) ON CONFLICT DO NOTHING`,
      [inst.installment_id],
    );

    console.log(`[reminders] notified ${recipientMap.size} users about installment ${inst.installment_id} (loan ${inst.loan_ref})`);
  }

  console.log(`[reminders] done — processed ${due.length} installment(s).`);
}

/**
 * Schedules the reminder job to run once per day at 08:00 server time.
 * Call this from server.ts after the app starts listening.
 */
export function scheduleReminders(): void {
  const MS_PER_HOUR = 60 * 60 * 1000;
  const MS_PER_MIN  = 60 * 1000;

  function msUntilNext8am(): number {
    const now = new Date();
    const next = new Date(now);
    next.setHours(8, 0, 0, 0);
    if (next <= now) next.setDate(next.getDate() + 1);
    return next.getTime() - now.getTime();
  }

  // Fire at the next 08:00, then every 24 hours.
  const firstFire = msUntilNext8am();
  console.log(`[reminders] first run in ${Math.round(firstFire / MS_PER_MIN)} min`);

  setTimeout(() => {
    void sendInstallmentReminders();
    setInterval(() => void sendInstallmentReminders(), 24 * MS_PER_HOUR);
  }, firstFire);
}

