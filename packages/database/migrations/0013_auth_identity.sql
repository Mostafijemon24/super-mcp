-- Map an external issuer subject onto an internal user.
-- auth_subject stores the issuer value exactly, including an Auth0 "auth0|..." subject.
-- The internal users.id remains the UUID used by memberships and RLS.

ALTER TABLE users
  ADD COLUMN auth_provider text NOT NULL DEFAULT 'auth0',
  ADD COLUMN auth_subject text;

CREATE UNIQUE INDEX users_auth_identity_key
  ON users (auth_provider, auth_subject)
  WHERE auth_subject IS NOT NULL;
