import { randomUUID } from 'node:crypto';
import type { Queryable } from '../db.js';
import type { Screen } from '../types.js';
import { mapScreen } from './mappers.js';

/** Screens (kiosk devices) in a tenant, newest first. Live only unless includeArchived is set. */
export async function listScreens(
  db: Queryable,
  tenantId: string,
  includeArchived = false,
): Promise<Screen[]> {
  const { rows } = await db.query(
    `SELECT * FROM screens
      WHERE tenant_id = $1 ${includeArchived ? '' : 'AND archived_at IS NULL'}
      ORDER BY created_at DESC`,
    [tenantId],
  );
  return rows.map(mapScreen);
}

export async function getScreen(
  db: Queryable,
  tenantId: string,
  id: string,
): Promise<Screen | null> {
  const { rows } = await db.query(
    `SELECT * FROM screens WHERE tenant_id = $1 AND id = $2`,
    [tenantId, id],
  );
  return rows[0] ? mapScreen(rows[0]) : null;
}

/**
 * Look up a screen by its device_token alone — this is how a kiosk device
 * identifies itself at /kiosk/login, before it knows (or is scoped to) a
 * tenant id. Not filtered by archived_at: the caller checks that so it can
 * return a specific "device deactivated" error.
 */
export async function getScreenByDeviceToken(db: Queryable, deviceToken: string): Promise<Screen | null> {
  const { rows } = await db.query(`SELECT * FROM screens WHERE device_token = $1 LIMIT 1`, [deviceToken]);
  return rows[0] ? mapScreen(rows[0]) : null;
}

/** Stamp a screen as having just checked in. Best-effort; never blocks the caller. */
export async function touchScreenLastSeen(db: Queryable, tenantId: string, id: string): Promise<void> {
  await db.query(`UPDATE screens SET last_seen_at = now() WHERE tenant_id = $1 AND id = $2`, [tenantId, id]);
}

export interface ScreenPairingCode {
  code: string;
  expiresAt: string;
}

/**
 * Mint a fresh short-lived pairing code for a screen, replacing any code
 * already issued (only one can be outstanding at a time). The QR/manual-entry
 * flow at POST /kiosk/pair exchanges this for a device session; it never
 * exposes the permanent device_token to an operator.
 */
export async function setScreenPairingCode(
  db: Queryable,
  tenantId: string,
  id: string,
  code: string,
  expiresAt: string,
): Promise<ScreenPairingCode | null> {
  const { rows } = await db.query(
    `UPDATE screens
        SET pairing_code = $3, pairing_code_expires_at = $4, updated_at = now()
      WHERE tenant_id = $1 AND id = $2 AND archived_at IS NULL
      RETURNING pairing_code, pairing_code_expires_at`,
    [tenantId, id, code, expiresAt],
  );
  if (!rows[0]) return null;
  return {
    code: String(rows[0].pairing_code),
    expiresAt:
      rows[0].pairing_code_expires_at instanceof Date
        ? rows[0].pairing_code_expires_at.toISOString()
        : String(rows[0].pairing_code_expires_at),
  };
}

/**
 * Look up a screen by an unexpired pairing code — this is how a kiosk
 * identifies itself at /kiosk/pair, before it knows (or is scoped to) a
 * tenant id. An expired code simply doesn't match, same as no code at all.
 */
export async function getScreenByPairingCode(db: Queryable, code: string): Promise<Screen | null> {
  const { rows } = await db.query(
    `SELECT * FROM screens WHERE pairing_code = $1 AND pairing_code_expires_at > now() LIMIT 1`,
    [code],
  );
  return rows[0] ? mapScreen(rows[0]) : null;
}

/** Single-use: clear a pairing code once it's been exchanged, so it can't be replayed. */
export async function clearScreenPairingCode(db: Queryable, tenantId: string, id: string): Promise<void> {
  await db.query(
    `UPDATE screens SET pairing_code = NULL, pairing_code_expires_at = NULL WHERE tenant_id = $1 AND id = $2`,
    [tenantId, id],
  );
}

export interface CreateScreenInput {
  name: string;
  workshopId?: string | null;
}

/**
 * Register a kiosk device. The device token is generated here (never chosen by
 * the caller) so it is unguessable; the physical kiosk carries this token to
 * authenticate itself to the tenant.
 */
export async function createScreen(
  db: Queryable,
  tenantId: string,
  input: CreateScreenInput,
): Promise<Screen> {
  const deviceToken = `scr_${randomUUID().replace(/-/g, '')}`;
  const { rows } = await db.query(
    `INSERT INTO screens (tenant_id, name, workshop_id, device_token)
     VALUES ($1, $2, $3, $4)
     RETURNING *`,
    [tenantId, input.name.trim(), input.workshopId ?? null, deviceToken],
  );
  return mapScreen(rows[0]);
}

export interface UpdateScreenInput {
  name?: string;
  workshopId?: string | null;
}

/**
 * Rename a screen and/or reassign its workshop. The edit form always submits the
 * current workshop selection ("No workshop" being null), so workshop_id is set
 * outright rather than coalesced.
 */
export async function updateScreen(
  db: Queryable,
  tenantId: string,
  id: string,
  input: UpdateScreenInput,
): Promise<Screen | null> {
  const { rows } = await db.query(
    `UPDATE screens
        SET name = COALESCE($3, name),
            workshop_id = $4,
            updated_at = now()
      WHERE tenant_id = $1 AND id = $2 AND archived_at IS NULL
      RETURNING *`,
    [tenantId, id, input.name?.trim() ?? null, input.workshopId ?? null],
  );
  return rows[0] ? mapScreen(rows[0]) : null;
}

export async function archiveScreen(
  db: Queryable,
  tenantId: string,
  id: string,
): Promise<Screen | null> {
  const { rows } = await db.query(
    `UPDATE screens
        SET archived_at = now()
      WHERE tenant_id = $1 AND id = $2 AND archived_at IS NULL
      RETURNING *`,
    [tenantId, id],
  );
  return rows[0] ? mapScreen(rows[0]) : null;
}

export async function restoreScreen(
  db: Queryable,
  tenantId: string,
  id: string,
): Promise<Screen | null> {
  const { rows } = await db.query(
    `UPDATE screens
        SET archived_at = NULL
      WHERE tenant_id = $1 AND id = $2 AND archived_at IS NOT NULL
      RETURNING *`,
    [tenantId, id],
  );
  return rows[0] ? mapScreen(rows[0]) : null;
}
