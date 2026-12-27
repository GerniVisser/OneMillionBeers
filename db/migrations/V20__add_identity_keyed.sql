-- FALSE marks an identity_hash that is still a plain SHA-256. The backend keys those rows
-- and clears users.phone_number when it starts (packages/backend/src/db/secure-identities.ts).
--
-- phone_number itself stays until a later migration: this one runs while the previous
-- backend, which still writes the column, is serving traffic.
ALTER TABLE users ADD COLUMN identity_keyed BOOLEAN NOT NULL DEFAULT FALSE;
