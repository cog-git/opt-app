import type { Queryable } from '../db.js';
import type { FaceTemplate } from '../types.js';
import { decryptTemplate, encryptTemplate } from '../lib/faceEncryption.js';
import { mapFaceTemplate } from './mappers.js';

/**
 * Replace a user's live face enrolment. There is at most one live (non-archived)
 * template per (tenant, user) — enforced by a unique index in migration 002 — so
 * re-enrolling first archives the old row (blanking its template, per the
 * migration's documented soft-erase) rather than updating it in place, keeping
 * every enrolment its own consent-timestamped record.
 */
export async function upsertFaceTemplate(
  db: Queryable,
  key: Buffer,
  tenantId: string,
  userId: string,
  descriptors: number[][],
  consentText: string,
): Promise<FaceTemplate> {
  await db.query(
    `UPDATE face_templates
        SET archived_at = now(), template = NULL, updated_at = now()
      WHERE tenant_id = $1 AND user_id = $2 AND archived_at IS NULL`,
    [tenantId, userId],
  );
  const encrypted = encryptTemplate(key, descriptors);
  const { rows } = await db.query(
    `INSERT INTO face_templates (tenant_id, user_id, template, algo, consent_at, consent_text)
     VALUES ($1, $2, $3, 'face-api/128d', now(), $4)
     RETURNING *`,
    [tenantId, userId, encrypted, consentText],
  );
  return mapFaceTemplate(rows[0]);
}

export interface LiveFaceTemplate {
  userId: string;
  displayName: string;
  algo: string;
  descriptors: number[][];
}

/**
 * All live enrolments for a tenant, embeddings decrypted, for a kiosk to cache
 * locally and match faces against entirely offline. Archived users' enrolments
 * are excluded even if not yet separately erased.
 */
export async function listLiveFaceTemplates(
  db: Queryable,
  key: Buffer,
  tenantId: string,
): Promise<LiveFaceTemplate[]> {
  const { rows } = await db.query(
    `SELECT ft.user_id, ft.template, ft.algo, u.display_name
       FROM face_templates ft
       JOIN users u ON u.id = ft.user_id
      WHERE ft.tenant_id = $1 AND ft.archived_at IS NULL AND u.archived_at IS NULL`,
    [tenantId],
  );
  return rows.map((r: Record<string, unknown>) => ({
    userId: String(r.user_id),
    displayName: String(r.display_name),
    algo: String(r.algo),
    descriptors: r.template ? decryptTemplate(key, r.template as Buffer) : [],
  }));
}

/** Right-to-erasure: blank the template and stamp archived_at, keeping the row for audit. */
export async function archiveFaceTemplate(db: Queryable, tenantId: string, userId: string): Promise<boolean> {
  const { rows } = await db.query(
    `UPDATE face_templates
        SET archived_at = now(), template = NULL, updated_at = now()
      WHERE tenant_id = $1 AND user_id = $2 AND archived_at IS NULL
      RETURNING id`,
    [tenantId, userId],
  );
  return rows.length > 0;
}
