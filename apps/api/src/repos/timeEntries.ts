import type { Queryable } from '../db.js';
import type { TimeEntry, UserRole } from '../types.js';
import { mapTimeEntry } from './mappers.js';

/** One currently-clocked-in staff member, for the kiosk "on the floor now" strip. */
export interface OpenTimeEntry {
  userId: string;
  displayName: string;
  role: UserRole;
  clockInAt: string;
  jobId: string | null;
}

/**
 * Everyone with an open (clock_out IS NULL) time entry in a tenant right now,
 * most recently clocked-in first. Joins to users for display name/role so the
 * kiosk never has to make a second round trip. Scoped by tenant_id — this is
 * the exact query idx_time_entries_open (migrations/001_init.sql) exists for.
 */
export async function listOpenTimeEntries(db: Queryable, tenantId: string): Promise<OpenTimeEntry[]> {
  const { rows } = await db.query(
    `SELECT t.user_id, u.display_name, u.role, t.clock_in, t.job_id
       FROM time_entries t
       JOIN users u ON u.id = t.user_id
      WHERE t.tenant_id = $1
        AND t.clock_out IS NULL
        AND t.archived_at IS NULL
      ORDER BY t.clock_in DESC`,
    [tenantId],
  );
  return rows.map((r) => ({
    userId: String(r.user_id),
    displayName: String(r.display_name),
    role: r.role as UserRole,
    clockInAt: r.clock_in instanceof Date ? r.clock_in.toISOString() : String(r.clock_in),
    jobId: r.job_id == null ? null : String(r.job_id),
  }));
}

/** The open (clock_out IS NULL) entry for a user in a tenant, or null. */
export async function getOpenTimeEntryForUser(
  db: Queryable,
  tenantId: string,
  userId: string,
): Promise<TimeEntry | null> {
  const { rows } = await db.query(
    `SELECT * FROM time_entries
      WHERE tenant_id = $1 AND user_id = $2 AND clock_out IS NULL AND archived_at IS NULL
      ORDER BY clock_in DESC
      LIMIT 1`,
    [tenantId, userId],
  );
  return rows[0] ? mapTimeEntry(rows[0]) : null;
}

export interface CreateKioskClockInInput {
  userId: string;
}

/**
 * Kiosk-originated clock-in: unlike createManualEntry, this is NOT a
 * retrospective entry logged by an officer — it's the real-time event, so
 * manual stays false and created_by stays null (the DB only requires
 * created_by when manual = true, see chk_time_entries_manual_actor).
 */
export async function createKioskClockIn(
  db: Queryable,
  tenantId: string,
  input: CreateKioskClockInInput,
): Promise<TimeEntry> {
  const { rows } = await db.query(
    `INSERT INTO time_entries (tenant_id, user_id, clock_in, manual, created_by)
     VALUES ($1, $2, now(), false, NULL)
     RETURNING *`,
    [tenantId, input.userId],
  );
  return mapTimeEntry(rows[0]);
}

/** Close out a user's open entry for this tenant by setting clock_out to now(). Null if none open. */
export async function closeOpenTimeEntryForUser(
  db: Queryable,
  tenantId: string,
  userId: string,
): Promise<TimeEntry | null> {
  const { rows } = await db.query(
    `UPDATE time_entries
        SET clock_out = now(), updated_at = now()
      WHERE tenant_id = $1 AND user_id = $2 AND clock_out IS NULL AND archived_at IS NULL
      RETURNING *`,
    [tenantId, userId],
  );
  return rows[0] ? mapTimeEntry(rows[0]) : null;
}

/** Time entries in a tenant, most recent clock-in first. Archived rows hidden. */
export async function listTimeEntries(
  db: Queryable,
  tenantId: string,
  limit = 200,
): Promise<TimeEntry[]> {
  const { rows } = await db.query(
    `SELECT * FROM time_entries
      WHERE tenant_id = $1
        AND archived_at IS NULL
      ORDER BY clock_in DESC
      LIMIT $2`,
    [tenantId, limit],
  );
  return rows.map(mapTimeEntry);
}

/** One completed clock-in/out session, with the staff member's display name attached. */
export interface ClockedTimeEntry {
  userId: string;
  displayName: string;
  clockIn: string;
  clockOut: string;
}

/**
 * Completed (clock_out IS NOT NULL) time entries whose clock-in falls within
 * [from, to), joined to users for display name. Ordered by person then
 * clock-in time, so callers can group consecutive rows into one sheet per
 * person. Backs the scheduled Excel timesheet report.
 */
export async function listTimeEntriesClockedInBetween(
  db: Queryable,
  tenantId: string,
  from: Date,
  to: Date,
): Promise<ClockedTimeEntry[]> {
  const { rows } = await db.query(
    `SELECT t.user_id, u.display_name, t.clock_in, t.clock_out
       FROM time_entries t
       JOIN users u ON u.id = t.user_id
      WHERE t.tenant_id = $1
        AND t.clock_out IS NOT NULL
        AND t.archived_at IS NULL
        AND t.clock_in >= $2
        AND t.clock_in < $3
      ORDER BY u.display_name ASC, t.clock_in ASC`,
    [tenantId, from.toISOString(), to.toISOString()],
  );
  return rows.map((r) => ({
    userId: String(r.user_id),
    displayName: String(r.display_name),
    clockIn: r.clock_in instanceof Date ? r.clock_in.toISOString() : String(r.clock_in),
    clockOut: r.clock_out instanceof Date ? r.clock_out.toISOString() : String(r.clock_out),
  }));
}

/** A single, non-archived time entry scoped to its tenant, or null. */
export async function getTimeEntry(
  db: Queryable,
  tenantId: string,
  id: string,
): Promise<TimeEntry | null> {
  const { rows } = await db.query(
    `SELECT * FROM time_entries
      WHERE tenant_id = $1 AND id = $2 AND archived_at IS NULL
      LIMIT 1`,
    [tenantId, id],
  );
  return rows[0] ? mapTimeEntry(rows[0]) : null;
}

export interface UpdateTimeEntryInput {
  jobId?: string | null;
  workshopId?: string | null;
  clockIn: string;
  clockOut?: string | null;
}

/** Adjust an existing entry's job, workshop and clock times. */
export async function updateTimeEntry(
  db: Queryable,
  tenantId: string,
  id: string,
  input: UpdateTimeEntryInput,
): Promise<TimeEntry | null> {
  const { rows } = await db.query(
    `UPDATE time_entries
       SET job_id = $3, workshop_id = $4, clock_in = $5, clock_out = $6, updated_at = now()
     WHERE tenant_id = $1 AND id = $2 AND archived_at IS NULL
     RETURNING *`,
    [tenantId, id, input.jobId ?? null, input.workshopId ?? null, input.clockIn, input.clockOut ?? null],
  );
  return rows[0] ? mapTimeEntry(rows[0]) : null;
}

/** Soft-delete: stamp who archived the entry and when, keeping the row. */
export async function archiveTimeEntry(
  db: Queryable,
  tenantId: string,
  id: string,
  archivedBy: string,
): Promise<TimeEntry | null> {
  const { rows } = await db.query(
    `UPDATE time_entries
       SET archived_at = now(), archived_by = $3, updated_at = now()
     WHERE tenant_id = $1 AND id = $2 AND archived_at IS NULL
     RETURNING *`,
    [tenantId, id, archivedBy],
  );
  return rows[0] ? mapTimeEntry(rows[0]) : null;
}

export interface CreateManualEntryInput {
  userId: string;
  jobId?: string | null;
  workshopId?: string | null;
  clockIn: string;
  clockOut?: string | null;
  createdBy: string;
}

/**
 * Retrospective (manual) time entry logged by an officer. The DB CHECK requires
 * manual entries to carry created_by, so it is mandatory here.
 */
export async function createManualEntry(
  db: Queryable,
  tenantId: string,
  input: CreateManualEntryInput,
): Promise<TimeEntry> {
  const { rows } = await db.query(
    `INSERT INTO time_entries
       (tenant_id, user_id, job_id, workshop_id, clock_in, clock_out, manual, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, true, $7)
     RETURNING *`,
    [
      tenantId,
      input.userId,
      input.jobId ?? null,
      input.workshopId ?? null,
      input.clockIn,
      input.clockOut ?? null,
      input.createdBy,
    ],
  );
  return mapTimeEntry(rows[0]);
}
