import type { FastifyInstance } from 'fastify';
import type { DeviceClaims, JwtClaims } from '../types.js';
import {
  closeOpenTimeEntryForUser,
  createKioskClockIn,
  getOpenTimeEntryForUser,
  listOpenTimeEntries,
} from '../repos/timeEntries.js';
import {
  clearScreenPairingCode,
  getScreenByDeviceToken,
  getScreenByPairingCode,
  touchScreenLastSeen,
} from '../repos/screens.js';
import { getTenant } from '../repos/tenants.js';
import { getUser, listUsers } from '../repos/users.js';
import { archiveFaceTemplate, listLiveFaceTemplates, upsertFaceTemplate } from '../repos/faceTemplates.js';
import { logActivity } from '../repos/activity.js';

interface ClockBody {
  userId?: string;
}

interface KioskLoginBody {
  deviceToken?: string;
}

interface KioskPairBody {
  code?: string;
}

interface EnrolBody {
  userId?: string;
  descriptors?: number[][];
  consentText?: string;
}

/** A face embedding is a 128-float vector; sanity-check shape before encrypting it. */
function isValidDescriptors(d: unknown): d is number[][] {
  return (
    Array.isArray(d) &&
    d.length > 0 &&
    d.every((v) => Array.isArray(v) && v.length === 128 && v.every((n) => typeof n === 'number'))
  );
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
  // No auth: the device_token itself IS the credential, same trust model as
  // the invite/reset-password tokens elsewhere in this API.
  app.post<{ Body: KioskLoginBody }>('/kiosk/login', async (req, reply) => {
    const { deviceToken } = req.body ?? {};
    if (!deviceToken) {
      return reply.code(400).send({ error: 'deviceToken is required' });
    }

    const screen = await getScreenByDeviceToken(app.db, deviceToken);
    if (!screen || screen.archivedAt) {
      return reply.code(401).send({ error: 'invalid or deactivated device token' });
    }
    const tenant = await getTenant(app.db, screen.tenantId);
    if (!tenant || tenant.status !== 'active') {
      return reply.code(401).send({ error: 'invalid or deactivated device token' });
    }

    await touchScreenLastSeen(app.db, tenant.id, screen.id);

    const claims: DeviceClaims = { kind: 'device', screenId: screen.id, tenantId: tenant.id };
    const token = await reply.jwtSign(claims as unknown as JwtClaims, {
      expiresIn: app.config.jwtDeviceExpiresIn,
    });

    await logActivity(app.db, {
      tenantId: tenant.id,
      actorId: null,
      action: 'screen.login',
      entityType: 'screen',
      entityId: screen.id,
    });

    return reply.send({
      token,
      tokenType: 'Bearer',
      tenant: { id: tenant.id, org: tenant.org, subdomain: tenant.subdomain, tier: tenant.tier },
      screen: { id: screen.id, name: screen.name, workshopId: screen.workshopId },
    });
  });

  // No auth: the pairing code itself IS the credential, like deviceToken
  // above — but short-lived and single-use, minted by an admin from the
  // Screens page (QR + plain text) instead of being retyped from a label.
  app.post<{ Body: KioskPairBody }>('/kiosk/pair', async (req, reply) => {
    const code = req.body?.code?.trim().toUpperCase();
    if (!code) {
      return reply.code(400).send({ error: 'code is required' });
    }

    const screen = await getScreenByPairingCode(app.db, code);
    if (!screen || screen.archivedAt) {
      return reply.code(401).send({ error: 'invalid or expired pairing code' });
    }
    const tenant = await getTenant(app.db, screen.tenantId);
    if (!tenant || tenant.status !== 'active') {
      return reply.code(401).send({ error: 'invalid or expired pairing code' });
    }

    // Single-use: clear before issuing the session so a captured code can't be replayed.
    await clearScreenPairingCode(app.db, tenant.id, screen.id);
    await touchScreenLastSeen(app.db, tenant.id, screen.id);

    const claims: DeviceClaims = { kind: 'device', screenId: screen.id, tenantId: tenant.id };
    const token = await reply.jwtSign(claims as unknown as JwtClaims, {
      expiresIn: app.config.jwtDeviceExpiresIn,
    });

    await logActivity(app.db, {
      tenantId: tenant.id,
      actorId: null,
      action: 'screen.pair',
      entityType: 'screen',
      entityId: screen.id,
    });

    return reply.send({
      token,
      tokenType: 'Bearer',
      tenant: { id: tenant.id, org: tenant.org, subdomain: tenant.subdomain, tier: tenant.tier },
      screen: { id: screen.id, name: screen.name, workshopId: screen.workshopId },
    });
  });

  // Staff list for enrolment/clock-in pickers — ties a face enrolment to a
  // real, reportable backend user instead of a free-typed name. Restricted to
  // role 'staff': office staff/admin/owner are back-office accounts that
  // never clock in via the kiosk, so they must not be enrolable here either.
  app.get('/kiosk/staff', { preHandler: app.authenticateKiosk }, async (req, reply) => {
    const users = await listUsers(app.db, req.kioskAuth.tenantId, false, 'staff');
    return reply.send({
      staff: users.map((u) => ({ id: u.id, displayName: u.displayName, role: u.role })),
    });
  });

  // Decrypted embeddings for the kiosk to cache locally and match faces
  // against entirely offline — never leaves this response unencrypted at rest.
  app.get('/kiosk/face-templates', { preHandler: app.authenticateKiosk }, async (req, reply) => {
    const templates = await listLiveFaceTemplates(app.db, app.config.faceTemplateKey, req.kioskAuth.tenantId);
    return reply.send({ templates });
  });

  app.post<{ Body: EnrolBody }>(
    '/kiosk/face-templates',
    { preHandler: app.authenticateKiosk },
    async (req, reply) => {
      const { userId, descriptors, consentText } = req.body ?? {};
      if (!userId) {
        return reply.code(400).send({ error: 'userId is required' });
      }
      if (!isValidDescriptors(descriptors)) {
        return reply.code(400).send({ error: 'descriptors must be one or more 128-length number arrays' });
      }
      if (!consentText || !consentText.trim()) {
        return reply.code(400).send({ error: 'consentText is required' });
      }

      const user = await getUser(app.db, req.kioskAuth.tenantId, userId);
      if (!user || user.archivedAt) {
        return reply.code(400).send({ error: 'userId is not a valid user in this organisation' });
      }

      const template = await upsertFaceTemplate(
        app.db,
        app.config.faceTemplateKey,
        req.kioskAuth.tenantId,
        userId,
        descriptors,
        consentText.trim(),
      );
      await logActivity(app.db, {
        tenantId: req.kioskAuth.tenantId,
        actorId: user.id,
        actorRole: user.role,
        action: 'face.enrol',
        entityType: 'face_template',
        entityId: template.id,
        detail: { userId, screenId: req.kioskAuth.screenId ?? null },
      });

      return reply.code(201).send({
        template: { id: template.id, userId: template.userId, consentAt: template.consentAt },
      });
    },
  );

  // Right-to-erasure: blanks the stored embedding, keeping the row for audit.
  app.delete<{ Params: { userId: string } }>(
    '/kiosk/face-templates/:userId',
    { preHandler: app.authenticateKiosk },
    async (req, reply) => {
      const ok = await archiveFaceTemplate(app.db, req.kioskAuth.tenantId, req.params.userId);
      if (!ok) {
        return reply.code(404).send({ error: 'no live enrolment found for this user' });
      }
      await logActivity(app.db, {
        tenantId: req.kioskAuth.tenantId,
        actorId: req.params.userId,
        action: 'face.erase',
        entityType: 'face_template',
        entityId: req.params.userId,
      });
      return reply.send({ ok: true });
    },
  );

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
