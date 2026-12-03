-- A sign-in challenge is issued before anyone is known, so it has no account. The passkey that answers it names
-- the account. Every other purpose stays bound to the account that asked for it.
ALTER TABLE webauthn_challenges ALTER COLUMN account_id DROP NOT NULL;
ALTER TABLE webauthn_challenges DROP CONSTRAINT webauthn_challenges_purpose_check;
ALTER TABLE webauthn_challenges ADD CONSTRAINT webauthn_challenges_purpose_check CHECK (purpose IN ('register', 'step_up', 'sign_in'));
ALTER TABLE webauthn_challenges ADD CONSTRAINT webauthn_challenges_sign_in_unbound CHECK ((purpose = 'sign_in') = (account_id IS NULL));
