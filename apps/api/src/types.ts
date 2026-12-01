/** Domain types mirroring the multi-tenant Postgres schema (migrations/001_init.sql). */

export type TenantTier = 'clockin' | 'production';
export type TenantStatus = 'active' | 'paused' | 'locked';
export type UserRole = 'owner' | 'admin' | 'officer' | 'staff';
export type JobStatus = 'active' | 'complete';
export type ScheduleStatus = 'active' | 'inactive';
export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
export type TaskStatus = 'active' | 'inactive';
export type ReportRecurrence = 'once' | 'weekly' | 'fortnightly' | 'monthly';

export interface Tenant {
  id: string;
  org: string;
  subdomain: string;
  tier: TenantTier;
  status: TenantStatus;
  contactName: string | null;
  contactEmail: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface User {
  id: string;
  tenantId: string;
  email: string;
  displayName: string;
  role: UserRole;
  // Null while an invited owner hasn't accepted their invite yet (see
  // migrations/010_org_invite.sql) — such users cannot log in.
  passwordHash: string | null;
  isPlatformAdmin: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Client {
  id: string;
  tenantId: string;
  name: string;
  reference: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Job {
  id: string;
  tenantId: string;
  clientId: string | null;
  workshopId: string | null;
  jobNumber: string;
  title: string;
  status: JobStatus;
  allocatedMinutes: number;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** One working day within a schedule. Times are "HH:MM" (24h). */
export interface ScheduleDay {
  start: string;
  end: string;
  breakMinutes: number;
}

/** Weekly shift template: a time band + break allowance per weekday. */
export interface Schedule {
  id: string;
  tenantId: string;
  name: string;
  status: ScheduleStatus;
  days: Partial<Record<Weekday, ScheduleDay>>;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A recurring or one-off scheduled Excel timesheet report, emailed to recipients. */
export interface ReportSchedule {
  id: string;
  tenantId: string;
  createdBy: string | null;
  recurrence: ReportRecurrence;
  lookbackDays: number;
  recipientEmails: string[];
  nextRunAt: string;
  lastRunAt: string | null;
  active: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A physical/logical shop floor within a tenant; jobs and screens belong to one. */
export interface Workshop {
  id: string;
  tenantId: string;
  name: string;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A kiosk device registered to a tenant, optionally tied to a workshop. */
export interface Screen {
  id: string;
  tenantId: string;
  workshopId: string | null;
  name: string;
  deviceToken: string;
  lastSeenAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A non-job task staff can clock onto (e.g. housekeeping, admin). */
export interface Task {
  id: string;
  tenantId: string;
  name: string;
  status: TaskStatus;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TimeEntry {
  id: string;
  tenantId: string;
  userId: string;
  jobId: string | null;
  workshopId: string | null;
  clockIn: string;
  clockOut: string | null;
  manual: boolean;
  createdBy: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ActivityEntry {
  id: string;
  tenantId: string;
  actorId: string | null;
  actorRole: UserRole | null;
  action: string;
  entityType: string | null;
  entityId: string | null;
  detail: unknown;
  createdAt: string;
}

/** User without the password hash — the only shape that leaves the API. */
export type PublicUser = Omit<User, 'passwordHash'>;

/** Claims carried in a human user's signed JWT. */
export interface JwtClaims {
  sub: string; // user id
  tenantId: string;
  role: UserRole;
  isPlatformAdmin: boolean;
}

/**
 * Claims carried in a kiosk device's signed JWT, issued via /kiosk/login in
 * exchange for a screen's device_token. No human subject — the kiosk
 * authenticates as its own tenant, not as a signed-in user.
 */
export interface DeviceClaims {
  kind: 'device';
  screenId: string;
  tenantId: string;
}

/**
 * A face enrolment record (migrations/002_safety_and_audit.sql). The raw
 * embedding never appears here — it is encrypted at rest and only ever
 * decrypted server-side to serve to an authenticated kiosk.
 */
export interface FaceTemplate {
  id: string;
  tenantId: string;
  userId: string;
  algo: string;
  consentAt: string;
  consentText: string;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}
