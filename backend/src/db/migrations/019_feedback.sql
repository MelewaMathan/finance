-- User feedback module for borrowers, staff, and admins.

CREATE TABLE IF NOT EXISTS feedback_entries (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  author_role    text NOT NULL,
  category       text NOT NULL CHECK (category IN ('general', 'bug', 'feature', 'loan_experience', 'support')),
  rating         integer NOT NULL CHECK (rating BETWEEN 1 AND 5),
  subject        text NOT NULL,
  message        text NOT NULL,
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewed', 'resolved')),
  admin_response text,
  responded_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  responded_at   timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_feedback_created_at ON feedback_entries (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_feedback_user_id    ON feedback_entries (user_id);
CREATE INDEX IF NOT EXISTS idx_feedback_status     ON feedback_entries (status);
