-- Migration 014: in-app notifications for installment reminders
-- Sends a 2-day-before-due alert to both borrower and all staff.

CREATE TABLE IF NOT EXISTS notifications (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  loan_id       UUID REFERENCES loans(id) ON DELETE CASCADE,
  installment_id UUID REFERENCES loan_installments(id) ON DELETE CASCADE,
  type          TEXT NOT NULL DEFAULT 'installment_reminder',
  title         TEXT NOT NULL,
  body          TEXT NOT NULL,
  read_at       TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_notifications_user    ON notifications(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_loan    ON notifications(loan_id);
CREATE INDEX IF NOT EXISTS idx_notifications_unread  ON notifications(user_id) WHERE read_at IS NULL;

-- Tracks which installments have already had a reminder sent so we never
-- duplicate-notify even if the cron job fires more than once per day.
CREATE TABLE IF NOT EXISTS installment_reminders_sent (
  installment_id UUID PRIMARY KEY REFERENCES loan_installments(id) ON DELETE CASCADE,
  sent_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

