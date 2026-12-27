-- 0075 Anmeldung über einen OIDC-Anbieter (z. B. VoidAuth, ADR 0014). Entscheidung Nutzer: only
-- logins linked by hand (Sicherheit) may sign in this way; nobody is matched by e-mail address
-- and nobody is created. Like webauthn_credential a platform table: the link belongs to the
-- login, not to a company.
CREATE TABLE oidc_identity (
  user_id     uuid PRIMARY KEY REFERENCES app_user (id) ON DELETE CASCADE,
  issuer      text NOT NULL,
  -- `sub` of the provider: stable and unique per issuer (never the e-mail address, it can change).
  subject     text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (issuer, subject)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON oidc_identity TO opc_app;

-- When the person really signed in at the provider: a single sign-on creates a new session here
-- without asking anything, so created_at alone does not prove that the person is present (step-up
-- before changing second factors). NULL = signed in here, created_at counts.
ALTER TABLE user_session ADD COLUMN provider_auth_at timestamptz;

-- Pending sign-in or link while the person is at the provider (state, nonce and PKCE verifier).
ALTER TABLE auth_challenge DROP CONSTRAINT auth_challenge_purpose_check;
ALTER TABLE auth_challenge ADD CONSTRAINT auth_challenge_purpose_check CHECK (purpose IN (
  'mfa_login', 'passkey_login', 'webauthn_register', 'oidc_login', 'oidc_link'));
