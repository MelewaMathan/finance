-- Migration 015: borrower OTP for login
-- After password check passes for a borrower, we store a 6-digit OTP
-- (bcrypt-hashed), send it to their email, and issue a session only
-- after the code is verified.

CREATE TABLE IF NOT EXISTS borrower_otp (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash   TEXT NOT NULL,            -- bcrypt of the 6-digit code
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Only the most-recent active OTP matters per user; keep the table small.
CREATE INDEX IF NOT EXISTS idx_borrower_otp_user ON borrower_otp(user_id, created_at DESC);

