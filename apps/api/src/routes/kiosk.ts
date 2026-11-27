import type { FastifyInstance } from 'fastify';
import {
  closeOpenTimeEntryForUser,
  createKioskClockIn,
  getOpenTimeEntryForUser,
  listOpenTimeEntries,
} from '../repos/timeEntries.js';
import { getUser } from '../repos/users.js';
import { logActivity } from '../repos/activity.js';

interface ClockBody {
  userId?: string;
}

/**
 * Kiosk clock-in/out + "on the floor now" endpoints.
 *
 * There is no separate kiosk-device auth yet (the kiosk currently runs as a
 * signed-in admin/owner browser session — see KioskPage's use of getSession()),
 * so these routes are gated the same way every other tenant-scoped route is:
 * app.authenticate + req.user.tenantId. That is also exactly why this was
 * previously safe to get wrong client-side-only: every kiosk already carries a
 * real, tenant-scoped session, it just never used it for clock state.
 */
export async function kioskRoutes(app: FastifyInstance) {
  // Who's currently clocked in, scoped to the signed-in session's tenant only.
  app.get('/kiosk/on-floor', { preHandler: app.authenticate }, async (req, reply) => {
    const open = await listOpenTimeEntries(app.db, req.user.tenantId);
    return reply.send({
      staff: open.map((e) => ({
        userId: e.userId,
        displayName: e.displayName,
        clockInAt: e.clockInAt,
        jobId: e.jobId,
      })),
    });
  });

  app.post<{ Body: ClockBody }>('/kiosk/clock-in', { preHandler: app.authenticate }, async (req, reply) => {
    const { userId } = req.body ?? {};
    if (!userId) {
      return reply.code(400).send({ error: 'userId is required' });
    }

    // Never trust a client-supplied id across the tenant boundary.
    const user = await getUser(app.db, req.user.tenantId, userId);
    if (!user || user.archivedAt) {
      return reply.code(400).send({ error: 'userId is not a valid user in this organisation' });
    }

    const existing = await getOpenTimeEntryForUser(app.db, req.user.tenantId, userId);
    if (existing) {
      return reply.code(409).send({ error: 'user already has an open time entry' });
    }

    const entry = await createKioskClockIn(app.db, req.user.tenantId, { userId });
    await logActivity(app.db, {
      tenantId: req.user.tenantId,
      actorId: userId,
      actorRole: user.role,
      action: 'time.clockIn',
      entityType: 'time_entry',
      entityId: entry.id,
      detail: { userId, clockIn: entry.clockIn },
    });
    return reply.code(201).send({ entry });
  });

  app.post<{ Body: ClockBody }>('/kiosk/clock-out', { preHandler: app.authenticate }, async (req, reply) => {
    const { userId } = req.body ?? {};
    if (!userId) {
      return reply.code(400).send({ error: 'userId is required' });
    }

    const entry = await closeOpenTimeEntryForUser(app.db, req.user.tenantId, userId);
    if (!entry) {
      return reply.code(404).send({ error: 'no open time entry found for this user' });
    }

    const user = await getUser(app.db, req.user.tenantId, userId);
    await logActivity(app.db, {
      tenantId: req.user.tenantId,
      actorId: userId,
      actorRole: user?.role ?? null,
      action: 'time.clockOut',
      entityType: 'time_entry',
      entityId: entry.id,
      detail: { userId, clockOut: entry.clockOut },
    });
    return reply.send({ entry });
  });
}
