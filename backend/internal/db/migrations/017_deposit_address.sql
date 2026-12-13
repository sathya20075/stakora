-- Stakora's central BDX wallet: every user's deposit is sent to this address.
-- Deposits open with it; admins can change or close them in Admin -> Operations.
UPDATE app_settings
SET value = value
        || jsonb_build_object('address', 'bxbqSSu4zspNfLUM2vRNx4avSs3gC4Zfba3mvSvkpTPQdAYwDdQJfvic9cfRFXcBzYAfrfG3r34DEY6BxDX8FBaR2kkJTMNZV')
        || jsonb_build_object('enabled', true),
    updated_at = now()
WHERE key = 'deposits';
