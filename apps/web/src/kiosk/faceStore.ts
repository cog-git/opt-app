/**
 * Local cache of enrolled face templates for this kiosk.
 *
 * The backend's face_templates table (encrypted at rest) is the source of
 * truth — enrolling and erasing a face requires connectivity. This cache
 * exists so matching at clock-in keeps working with no network: templates are
 * fetched decrypted over an authenticated kiosk session and kept here in
 * localStorage, refreshed opportunistically whenever we're online
 * (syncFaceTemplates), so face recognition still works through a dropped
 * connection using whatever was last synced.
 */

import {
  getKioskSession,
  getSession,
  listKioskFaceTemplates,
  enrolFaceTemplate,
  eraseFaceTemplate,
} from '../api';

const STORAGE_KEY = 'opt-face-enrolments';

export interface FaceEnrolment {
  /** The backend user id this face belongs to. */
  id: string;
  name: string;
  /** One descriptor per captured pose. Stored as plain arrays for JSON. */
  descriptors: number[][];
  enrolledAt: string;
}

function readAll(): FaceEnrolment[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeAll(list: FaceEnrolment[]): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
}

export function getEnrolments(): FaceEnrolment[] {
  return readAll();
}

/** Enrolments shaped for the matcher: descriptors as Float32Array. */
export function getEnrolmentsForMatch(): { id: string; name: string; descriptors: Float32Array[] }[] {
  return readAll().map((e) => ({
    id: e.id,
    name: e.name,
    descriptors: e.descriptors.map((d) => Float32Array.from(d)),
  }));
}

export function getEnrolmentById(id: string): FaceEnrolment | undefined {
  return readAll().find((e) => e.id === id);
}

/**
 * Refresh the local cache from the server. Only runs with a kiosk device
 * pairing or (preview mode) a signed-in admin session; any failure — offline,
 * expired pairing — leaves the existing cache untouched so matching keeps
 * working with whatever was last synced.
 */
export async function syncFaceTemplates(): Promise<void> {
  if (!getKioskSession() && !getSession()) return;
  try {
    const templates = await listKioskFaceTemplates();
    writeAll(
      templates.map((t) => ({
        id: t.userId,
        name: t.displayName,
        descriptors: t.descriptors,
        enrolledAt: new Date().toISOString(),
      })),
    );
  } catch {
    // keep the current cache
  }
}

/**
 * Enrols a real staff member's face. Requires connectivity — the embedding is
 * encrypted and stored server-side before it's cached here. Throws on failure
 * (offline, expired pairing) so the caller can surface that to the operator.
 */
export async function addEnrolment(
  userId: string,
  displayName: string,
  descriptors: Float32Array[],
  consentText: string,
): Promise<FaceEnrolment> {
  const plain = descriptors.map((d) => Array.from(d));
  await enrolFaceTemplate(userId, plain, consentText);

  const entry: FaceEnrolment = {
    id: userId,
    name: displayName.trim(),
    descriptors: plain,
    enrolledAt: new Date().toISOString(),
  };
  writeAll([...readAll().filter((e) => e.id !== userId), entry]);
  return entry;
}

/** Right-to-erasure. Requires connectivity; the row is blanked server-side first, then dropped from the cache. */
export async function removeEnrolment(id: string): Promise<void> {
  await eraseFaceTemplate(id);
  writeAll(readAll().filter((e) => e.id !== id));
}
