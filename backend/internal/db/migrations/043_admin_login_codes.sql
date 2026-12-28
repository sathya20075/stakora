-- Admins and the Super Admin confirm each sign-in with an emailed code.
ALTER TABLE email_otps DROP CONSTRAINT IF EXISTS email_otps_purpose_check;
ALTER TABLE email_otps ADD CONSTRAINT email_otps_purpose_check CHECK (purpose IN ('transfer', 'txn_password', 'withdrawal', 'admin_login'));
