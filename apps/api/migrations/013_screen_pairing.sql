-- OPT Systems — QR/code-based kiosk pairing.
-- A screen's long-lived device_token (001_init.sql) stays an internal secret;
-- it's no longer shown to an operator to retype. Instead an admin mints a
-- short-lived, single-use pairing_code (shown as text + a QR code) that the
-- kiosk exchanges, once, for a device session at POST /kiosk/pair. Expiry and
-- single-use (cleared on success) both apply, same spirit as reset_token.

ALTER TABLE screens
  ADD COLUMN IF NOT EXISTS pairing_code text,
  ADD COLUMN IF NOT EXISTS pairing_code_expires_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS uq_screens_pairing_code
  ON screens(pairing_code) WHERE pairing_code IS NOT NULL;
