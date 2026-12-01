import type { Queryable } from '../db.js';
import type { ReportRecurrence, ReportSchedule } from '../types.js';
import { mapReportSchedule } from './mappers.js';

/** Report schedules in a tenant, newest first. Live only unless includeArchived is set. */
export async function listReportSchedules(
  db: Queryable,
  tenantId: string,
  includeArchived = false,
): Promise<ReportSchedule[]> {
  const { rows } = await db.query(
    `SELECT * FROM report_schedules
      WHERE tenant_id = $1 ${includeArchived ? '' : 'AND archived_at IS NULL'}
      ORDER BY created_at DESC`,
    [tenantId],
  );
  return rows.map(mapReportSchedule);
}

export async function getReportSchedule(
  db: Queryable,
  tenantId: string,
  id: string,
): Promise<ReportSchedule | null> {
  const { rows } = await db.query(
    `SELECT * FROM report_schedules WHERE tenant_id = $1 AND id = $2`,
    [tenantId, id],
  );
  return rows[0] ? mapReportSchedule(rows[0]) : null;
}

export interface CreateReportScheduleInput {
  createdBy: string | null;
  recurrence: ReportRecurrence;
  lookbackDays: number;
  recipientEmails: string[];
  nextRunAt: string;
}

export async function createReportSchedule(
  db: Queryable,
  tenantId: string,
  input: CreateReportScheduleInput,
): Promise<ReportSchedule> {
  const { rows } = await db.query(
    `INSERT INTO report_schedules
       (tenant_id, created_by, recurrence, lookback_days, recipient_emails, next_run_at)
     VALUES ($1, $2, $3::report_recurrence, $4, $5::jsonb, $6)
     RETURNING *`,
    [
      tenantId,
      input.createdBy,
      input.recurrence,
      input.lookbackDays,
      JSON.stringify(input.recipientEmails),
      input.nextRunAt,
    ],
  );
  return mapReportSchedule(rows[0]);
}

export interface UpdateReportScheduleInput {
  recurrence?: ReportRecurrence;
  lookbackDays?: number;
  recipientEmails?: string[];
  nextRunAt?: string;
  active?: boolean;
}

export async function updateReportSchedule(
  db: Queryable,
  tenantId: string,
  id: string,
  input: UpdateReportScheduleInput,
): Promise<ReportSchedule | null> {
  const { rows } = await db.query(
    `UPDATE report_schedules
        SET recurrence       = COALESCE($3::report_recurrence, recurrence),
            lookback_days    = COALESCE($4, lookback_days),
            recipient_emails = COALESCE($5::jsonb, recipient_emails),
            next_run_at      = COALESCE($6, next_run_at),
            active           = COALESCE($7, active),
            updated_at       = now()
      WHERE tenant_id = $1 AND id = $2 AND archived_at IS NULL
      RETURNING *`,
    [
      tenantId,
      id,
      input.recurrence ?? null,
      input.lookbackDays ?? null,
      input.recipientEmails === undefined ? null : JSON.stringify(input.recipientEmails),
      input.nextRunAt ?? null,
      input.active === undefined ? null : input.active,
    ],
  );
  return rows[0] ? mapReportSchedule(rows[0]) : null;
}

export async function archiveReportSchedule(
  db: Queryable,
  tenantId: string,
  id: string,
): Promise<ReportSchedule | null> {
  const { rows } = await db.query(
    `UPDATE report_schedules
        SET archived_at = now()
      WHERE tenant_id = $1 AND id = $2 AND archived_at IS NULL
      RETURNING *`,
    [tenantId, id],
  );
  return rows[0] ? mapReportSchedule(rows[0]) : null;
}

/** Cross-tenant: schedules due to run now. Scheduler-only — not tenant-scoped. */
export async function listDueReportSchedules(
  db: Queryable,
  asOf: Date,
): Promise<ReportSchedule[]> {
  const { rows } = await db.query(
    `SELECT * FROM report_schedules
      WHERE active = true AND archived_at IS NULL AND next_run_at <= $1
      ORDER BY next_run_at ASC`,
    [asOf.toISOString()],
  );
  return rows.map(mapReportSchedule);
}

function addRecurrence(date: Date, recurrence: ReportRecurrence): Date {
  const next = new Date(date);
  if (recurrence === 'weekly') {
    next.setUTCDate(next.getUTCDate() + 7);
  } else if (recurrence === 'fortnightly') {
    next.setUTCDate(next.getUTCDate() + 14);
  } else if (recurrence === 'monthly') {
    next.setUTCMonth(next.getUTCMonth() + 1);
  }
  return next;
}

/** Stamps last_run_at, advances next_run_at, or deactivates a one-off schedule. */
export async function recordReportScheduleRun(
  db: Queryable,
  id: string,
  ranAt: Date,
): Promise<void> {
  const { rows } = await db.query(
    `SELECT recurrence, next_run_at FROM report_schedules WHERE id = $1`,
    [id],
  );
  const row = rows[0];
  if (!row) return;
  const recurrence = row.recurrence as ReportRecurrence;
  if (recurrence === 'once') {
    await db.query(
      `UPDATE report_schedules SET last_run_at = $2, active = false, updated_at = now() WHERE id = $1`,
      [id, ranAt.toISOString()],
    );
    return;
  }
  const nextRunAt = addRecurrence(new Date(row.next_run_at as string), recurrence);
  await db.query(
    `UPDATE report_schedules SET last_run_at = $2, next_run_at = $3, updated_at = now() WHERE id = $1`,
    [id, ranAt.toISOString(), nextRunAt.toISOString()],
  );
}
