-- ============================================================================
-- 016_fraud_officer_and_reports.sql
-- Adds the 'fraud_officer' staff tier plus tables for:
--   1. fraud_escalations: alarms/referrals raised by other staff to the Fraud Officer
--   2. fraud_reports: formal investigation reports sent by the Fraud Officer
--      to the Finance Manager and/or Admin
-- ============================================================================

-- 1. Extend staff_tier enum with 'fraud_officer'
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_enum e
    JOIN pg_type t ON t.oid = e.enumtypid
    WHERE t.typname = 'staff_tier' AND e.enumlabel = 'fraud_officer'
  ) THEN
    ALTER TYPE staff_tier ADD VALUE 'fraud_officer';
  END IF;
END;
$$;

-- 2. Staff -> Fraud Officer escalations / notifications
CREATE TABLE IF NOT EXISTS fraud_escalations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_id         uuid REFERENCES loans(id) ON DELETE SET NULL,
  flag_id         uuid REFERENCES fraud_flags(id) ON DELETE SET NULL,
  reported_by     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  severity        flag_severity NOT NULL DEFAULT 'medium',
  title           text NOT NULL,
  message         text NOT NULL,
  status          text NOT NULL DEFAULT 'open'
                  CHECK (status IN ('open', 'investigating', 'resolved')),
  handled_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  handled_at      timestamptz,
  resolution_note text,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS fraud_escalations_status_idx ON fraud_escalations(status, created_at DESC);
CREATE INDEX IF NOT EXISTS fraud_escalations_loan_idx ON fraud_escalations(loan_id);

-- 3. Fraud Officer -> Finance Manager & Admin reports
CREATE TABLE IF NOT EXISTS fraud_reports (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by               uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_scope          text NOT NULL DEFAULT 'both'
                           CHECK (recipient_scope IN ('both', 'finance_manager', 'admin')),
  loan_id                  uuid REFERENCES loans(id) ON DELETE SET NULL,
  flag_id                  uuid REFERENCES fraud_flags(id) ON DELETE SET NULL,
  severity                 flag_severity NOT NULL DEFAULT 'high',
  title                    text NOT NULL,
  summary                  text NOT NULL,
  recommended_action       text,
  status                   text NOT NULL DEFAULT 'open'
                           CHECK (status IN ('open', 'acknowledged', 'resolved')),
  manager_acknowledged_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  manager_acknowledged_at  timestamptz,
  manager_note             text,
  admin_acknowledged_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  admin_acknowledged_at    timestamptz,
  admin_note               text,
  created_at               timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS fraud_reports_status_idx ON fraud_reports(status, created_at DESC);
CREATE INDEX IF NOT EXISTS fraud_reports_scope_idx ON fraud_reports(recipient_scope, created_at DESC);
