-- ============================================================================
-- 018_mpesa_receiver_phone.sql
-- Stores the Finance Manager's M-Pesa receiving number on institution settings.
-- ============================================================================

ALTER TABLE institution_loan_settings
  ADD COLUMN IF NOT EXISTS mpesa_receiver_phone text NOT NULL DEFAULT '0748259528';
