import type { Queryable } from '../db.js';
import { listDueReportSchedules, recordReportScheduleRun } from '../repos/reportSchedules.js';
import { listTimeEntriesClockedInBetween } from '../repos/timeEntries.js';
import { getTenant } from '../repos/tenants.js';
import { buildTimesheetWorkbooks } from './timesheetExcel.js';
import { sendTimesheetReportEmail } from './mailer.js';
import { buildReportFilename } from './reportFilename.js';

function formatDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/**
 * Runs every report schedule whose next_run_at is due as of `now`. Each
 * schedule is isolated in its own try/catch so one tenant's failure never
 * blocks the rest — errors are logged and that schedule is left due, to be
 * retried on the next poll.
 */
export async function runDueReportSchedules(db: Queryable, now = new Date()): Promise<void> {
  const due = await listDueReportSchedules(db, now);
  for (const schedule of due) {
    try {
      const tenant = await getTenant(db, schedule.tenantId);
      if (!tenant) {
        console.error(`[reportScheduler] schedule ${schedule.id} references missing tenant ${schedule.tenantId}`);
        continue;
      }

      const to = now;
      const from = new Date(now.getTime() - schedule.lookbackDays * 24 * 60 * 60 * 1000);
      const entries = await listTimeEntriesClockedInBetween(db, schedule.tenantId, from, to);
      const workbooks = await buildTimesheetWorkbooks(entries);
      const periodLabel = `${formatDate(from)} to ${formatDate(to)}`;

      // One Excel file per person (per Ryan's request), each named after
      // that person per the <name>_<dd-mm-yy>_<organisation> convention —
      // see buildReportFilename. All files for this run go out as
      // attachments on a single email; see sendTimesheetReportEmail.
      const attachments = workbooks.map((w) => ({
        filename: buildReportFilename(w.displayName, from, tenant.org, 'xlsx'),
        content: w.buffer,
      }));

      await sendTimesheetReportEmail({
        to: schedule.recipientEmails,
        org: tenant.org,
        periodLabel,
        attachments,
      });

      await recordReportScheduleRun(db, schedule.id, now);
    } catch (err) {
      console.error(`[reportScheduler] schedule ${schedule.id} failed:`, err);
    }
  }
}
