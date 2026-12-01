import type { FastifyInstance } from 'fastify';
import type { ReportRecurrence } from '../types.js';
import { requireRole } from '../plugins/auth.js';
import {
  archiveReportSchedule,
  createReportSchedule,
  listReportSchedules,
  updateReportSchedule,
} from '../repos/reportSchedules.js';
import { logActivity } from '../repos/activity.js';

// Owners, admins and office staff can manage their org's scheduled reports.
const manage = ['owner', 'admin', 'officer'] as const;
const RECURRENCES: ReportRecurrence[] = ['once', 'weekly', 'fortnightly', 'monthly'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface CreateReportScheduleBody {
  recurrence?: ReportRecurrence;
  lookbackDays?: number;
  recipientEmails?: unknown;
  nextRunAt?: string;
}
interface UpdateReportScheduleBody {
  recurrence?: ReportRecurrence;
  lookbackDays?: number;
  recipientEmails?: unknown;
  nextRunAt?: string;
  active?: boolean;
}

function parseEmails(input: unknown): string[] | string {
  if (!Array.isArray(input) || input.length === 0) {
    return 'recipientEmails must be a non-empty array';
  }
  const out: string[] = [];
  for (const e of input) {
    if (typeof e !== 'string' || !EMAIL_RE.test(e.trim())) {
      return `invalid recipient email: ${String(e)}`;
    }
    out.push(e.trim());
  }
  return out;
}

function parseNextRunAt(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const d = new Date(input);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

export async function reportRoutes(app: FastifyInstance) {
  app.get<{ Querystring: { archived?: string } }>(
    '/report-schedules',
    { preHandler: [app.authenticate, requireRole(...manage)] },
    async (req, reply) => {
      const includeArchived = req.query.archived === '1' || req.query.archived === 'true';
      return reply.send({
        reportSchedules: await listReportSchedules(app.db, req.user.tenantId, includeArchived),
      });
    },
  );

  app.post<{ Body: CreateReportScheduleBody }>(
    '/report-schedules',
    { preHandler: [app.authenticate, requireRole(...manage)] },
    async (req, reply) => {
      const { recurrence, lookbackDays, recipientEmails, nextRunAt } = req.body ?? {};
      if (!recurrence || !RECURRENCES.includes(recurrence)) {
        return reply.code(400).send({ error: 'invalid recurrence' });
      }
      if (typeof lookbackDays !== 'number' || !Number.isFinite(lookbackDays) || lookbackDays <= 0) {
        return reply.code(400).send({ error: 'lookbackDays must be a positive number' });
      }
      const emails = parseEmails(recipientEmails);
      if (typeof emails === 'string') return reply.code(400).send({ error: emails });
      const nextRun = parseNextRunAt(nextRunAt);
      if (!nextRun) return reply.code(400).send({ error: 'nextRunAt must be a valid date' });

      const schedule = await createReportSchedule(app.db, req.user.tenantId, {
        createdBy: req.user.sub,
        recurrence,
        lookbackDays,
        recipientEmails: emails,
        nextRunAt: nextRun,
      });
      await logActivity(app.db, {
        tenantId: req.user.tenantId,
        actorId: req.user.sub,
        actorRole: req.user.role,
        action: 'report_schedule.create',
        entityType: 'report_schedule',
        entityId: schedule.id,
        detail: { recurrence: schedule.recurrence, lookbackDays: schedule.lookbackDays },
      });
      return reply.code(201).send({ reportSchedule: schedule });
    },
  );

  app.patch<{ Params: { id: string }; Body: UpdateReportScheduleBody }>(
    '/report-schedules/:id',
    { preHandler: [app.authenticate, requireRole(...manage)] },
    async (req, reply) => {
      const body = req.body ?? {};
      if (body.recurrence !== undefined && !RECURRENCES.includes(body.recurrence)) {
        return reply.code(400).send({ error: 'invalid recurrence' });
      }
      if (
        body.lookbackDays !== undefined &&
        (typeof body.lookbackDays !== 'number' || !Number.isFinite(body.lookbackDays) || body.lookbackDays <= 0)
      ) {
        return reply.code(400).send({ error: 'lookbackDays must be a positive number' });
      }
      let emails: string[] | undefined;
      if (body.recipientEmails !== undefined) {
        const parsed = parseEmails(body.recipientEmails);
        if (typeof parsed === 'string') return reply.code(400).send({ error: parsed });
        emails = parsed;
      }
      let nextRun: string | undefined;
      if (body.nextRunAt !== undefined) {
        const parsed = parseNextRunAt(body.nextRunAt);
        if (!parsed) return reply.code(400).send({ error: 'nextRunAt must be a valid date' });
        nextRun = parsed;
      }

      const schedule = await updateReportSchedule(app.db, req.user.tenantId, req.params.id, {
        recurrence: body.recurrence,
        lookbackDays: body.lookbackDays,
        recipientEmails: emails,
        nextRunAt: nextRun,
        active: body.active,
      });
      if (!schedule) return reply.code(404).send({ error: 'report schedule not found' });
      await logActivity(app.db, {
        tenantId: req.user.tenantId,
        actorId: req.user.sub,
        actorRole: req.user.role,
        action: 'report_schedule.update',
        entityType: 'report_schedule',
        entityId: schedule.id,
      });
      return reply.send({ reportSchedule: schedule });
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/report-schedules/:id',
    { preHandler: [app.authenticate, requireRole(...manage)] },
    async (req, reply) => {
      const schedule = await archiveReportSchedule(app.db, req.user.tenantId, req.params.id);
      if (!schedule) return reply.code(404).send({ error: 'report schedule not found' });
      await logActivity(app.db, {
        tenantId: req.user.tenantId,
        actorId: req.user.sub,
        actorRole: req.user.role,
        action: 'report_schedule.archive',
        entityType: 'report_schedule',
        entityId: schedule.id,
      });
      return reply.send({ reportSchedule: schedule });
    },
  );
}
