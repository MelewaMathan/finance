-- ============================================================================
-- 017_mpesa_stk_requests.sql
-- Tracks M-Pesa STK Push payment requests initiated by borrowers before the
-- repayment is confirmed via M-Pesa PIN and recorded on the loan schedule.
-- ============================================================================

CREATE TABLE IF NOT EXISTS mpesa_stk_requests (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_id             uuid NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
  borrower_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  phone_e164          text NOT NULL,
  amount_cents        bigint NOT NULL CHECK (amount_cents > 0),
  mode                text NOT NULL CHECK (mode IN ('daraja', 'simulated')),
  checkout_request_id text UNIQUE,
  merchant_request_id text,
  mpesa_receipt_code  text,
  status              text NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending', 'completed', 'failed', 'cancelled')),
  result_desc         text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  completed_at        timestamptz
);

CREATE INDEX IF NOT EXISTS mpesa_stk_loan_idx ON mpesa_stk_requests(loan_id, created_at DESC);
CREATE INDEX IF NOT EXISTS mpesa_stk_borrower_idx ON mpesa_stk_requests(borrower_id, created_at DESC);
