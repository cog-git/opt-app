/**
 * HTTP client for the OPT API.
 *
 * Wraps fetch with the bearer token from the stored session, camelCase JSON in
 * and out. The API is single-tenant per JWT: every jobs/users/time/activity
 * call is implicitly scoped to the logged-in tenant. /orgs is the one
 * platform-wide view (lists and creates tenants).
 *
 * The session (token + user + tenant) is persisted in localStorage so a page
 * refresh keeps the operator signed in. A 401 from any call made WITH a
 * session attached clears it and bounces to /login; a 401 from an
 * unauthenticated call (login, invite/reset tokens, kiosk pairing) is a
 * normal credential failure and surfaces the server's own message instead.
 */

const BASE_URL: string =
  (import.meta.env.VITE_API_URL as string | undefined) ?? 'http://localhost:4000';

const SESSION_KEY = 'opt.session';

// ── API wire types (camelCase, straight off the mappers) ─────────────────────

export type TenantTier = 'clockin' | 'production';
export type TenantStatus = 'active' | 'paused' | 'locked';
export type ApiUserRole = 'owner' | 'admin' | 'officer' | 'staff';
export type ApiJobStatus = 'active' | 'complete';
export type ApiScheduleStatus = 'active' | 'inactive';
export type ApiWeekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

export interface ApiTenant {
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

export interface ApiUser {
  id: string;
  tenantId: string;
  email: string;
  displayName: string;
  role: ApiUserRole;
  isPlatformAdmin?: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ApiClient {
  id: string;
  tenantId: string;
  name: string;
  reference: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ApiJob {
  id: string;
  tenantId: string;
  clientId: string | null;
  workshopId: string | null;
  jobNumber: string;
  title: string;
  status: ApiJobStatus;
  allocatedMinutes: number;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ApiJobTimeSummary {
  loggedMinutes: number;
  staff: { userId: string; displayName: string; minutes: number }[];
  timeline: { userId: string; day: string; minutes: number }[];
}

export interface ApiWorkshop {
  id: string;
  tenantId: string;
  name: string;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ApiScreen {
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

export interface ApiScheduleDay {
  start: string;
  end: string;
  breakMinutes: number;
}

export interface ApiSchedule {
  id: string;
  tenantId: string;
  name: string;
  status: ApiScheduleStatus;
  days: Partial<Record<ApiWeekday, ApiScheduleDay>>;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type ApiReportRecurrence = 'once' | 'weekly' | 'fortnightly' | 'monthly';

export interface ApiReportSchedule {
  id: string;
  tenantId: string;
  createdBy: string | null;
  recurrence: ApiReportRecurrence;
  lookbackDays: number;
  recipientEmails: string[];
  nextRunAt: string;
  lastRunAt: string | null;
  active: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type ApiTaskStatus = 'active' | 'inactive';

export interface ApiTask {
  id: string;
  tenantId: string;
  name: string;
  status: ApiTaskStatus;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ApiTimeEntry {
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

export interface ApiActivityEntry {
  id: string;
  tenantId: string;
  actorId: string | null;
  actorRole: ApiUserRole | null;
  action: string;
  entityType: string | null;
  entityId: string | null;
  detail: unknown;
  createdAt: string;
}

export interface Session {
  token: string;
  user: ApiUser;
  tenant: ApiTenant;
}

// ── Session persistence ──────────────────────────────────────────────────────

let session: Session | null = readStoredSession();

function readStoredSession(): Session | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY) ?? sessionStorage.getItem(SESSION_KEY);
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}

export function getSession(): Session | null {
  return session;
}

// remember=true persists across browser restarts (localStorage); false clears
// the session when the browser/tab closes (sessionStorage).
function setSession(next: Session, remember: boolean): void {
  session = next;
  const store = remember ? localStorage : sessionStorage;
  const other = remember ? sessionStorage : localStorage;
  store.setItem(SESSION_KEY, JSON.stringify(next));
  other.removeItem(SESSION_KEY);
}

export function clearSession(): void {
  session = null;
  localStorage.removeItem(SESSION_KEY);
  sessionStorage.removeItem(SESSION_KEY);
}

/** Thrown for any non-2xx response; message is the API's error string. */
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

// ── Core request helper ──────────────────────────────────────────────────────

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  // Captured before the call: only an authenticated request can have its 401
  // mean "your session died." Unauthenticated endpoints (login, accept-invite,
  // forgot/reset-password, kiosk login/pair) also reply 401 for their own
  // credential-check reasons and must surface that real message instead.
  const hadSession = Boolean(session);
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (session) headers.Authorization = `Bearer ${session.token}`;

  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  if (res.status === 401 && hadSession) {
    // Token missing/expired/invalid — drop the session so the shell redirects.
    clearSession();
    throw new ApiError(401, 'Your session has expired. Please sign in again.');
  }

  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) {
    throw new ApiError(res.status, (data as { error?: string }).error ?? res.statusText);
  }
  return data as T;
}

// Like request(), but for routes that have nothing to do with the admin
// session (kiosk/login, kiosk/pair) — never attaches the admin Authorization
// header and never treats a 401 as that session dying. An admin testing
// pairing from an already-signed-in tab must not get logged out just because
// the pairing code they typed was wrong or expired.
async function publicRequest<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) {
    throw new ApiError(res.status, (data as { error?: string }).error ?? res.statusText);
  }
  return data as T;
}

// ── Auth ─────────────────────────────────────────────────────────────────────

export async function login(
  email: string,
  password: string,
  remember = true,
): Promise<Session> {
  const data = await request<{ token: string; user: ApiUser; tenant: ApiTenant }>(
    'POST',
    '/auth/login',
    { email, password, remember },
  );
  const next: Session = { token: data.token, user: data.user, tenant: data.tenant };
  setSession(next, remember);
  return next;
}

/** Change the signed-in user's own password (requires their current one). */
export async function changeOwnPassword(
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  await request('POST', '/auth/change-password', { currentPassword, newPassword });
}

export interface InviteDetails {
  org: string;
  subdomain: string;
  email: string;
  displayName: string;
}

/** Looks up a pending organisation invite by token, to greet the invitee before they set a password. */
export async function getInvite(token: string): Promise<InviteDetails> {
  return request<InviteDetails>('GET', `/auth/invite/${encodeURIComponent(token)}`);
}

/** Sets the password for a pending invite and signs the new owner straight in. */
export async function acceptInvite(token: string, password: string): Promise<Session> {
  const data = await request<{ token: string; user: ApiUser; tenant: ApiTenant }>(
    'POST',
    '/auth/accept-invite',
    { token, password },
  );
  const next: Session = { token: data.token, user: data.user, tenant: data.tenant };
  setSession(next, true);
  return next;
}

/** Requests a password-reset email. Always resolves — the API never reveals whether the account exists. */
export async function forgotPassword(subdomain: string, email: string): Promise<{ ok: true }> {
  return request<{ ok: true }>('POST', '/auth/forgot-password', { subdomain, email });
}

export interface ResetTokenDetails {
  email: string;
  displayName: string;
}

/** Looks up a pending password-reset token by its value, to greet the user before they set a new password. */
export async function getResetToken(token: string): Promise<ResetTokenDetails> {
  return request<ResetTokenDetails>('GET', `/auth/reset-password/${encodeURIComponent(token)}`);
}

/** Sets a new password via a reset token and signs the user straight in. */
export async function resetPassword(token: string, password: string): Promise<Session> {
  const data = await request<{ token: string; user: ApiUser; tenant: ApiTenant }>(
    'POST',
    '/auth/reset-password',
    { token, password },
  );
  const next: Session = { token: data.token, user: data.user, tenant: data.tenant };
  setSession(next, true);
  return next;
}

// ── Organisations (platform-wide) ────────────────────────────────────────────

export async function listOrgs(includeArchived = false): Promise<ApiTenant[]> {
  const path = includeArchived ? '/orgs?archived=1' : '/orgs';
  return (await request<{ orgs: ApiTenant[] }>('GET', path)).orgs;
}

export async function createOrg(input: {
  org: string;
  subdomain: string;
  tier: TenantTier;
  contactName: string;
  contactEmail: string;
}): Promise<{ org: ApiTenant; emailSent: boolean }> {
  return request<{ org: ApiTenant; emailSent: boolean }>('POST', '/orgs', input);
}

export async function updateOrgTier(id: string, tier: TenantTier): Promise<ApiTenant> {
  return (await request<{ org: ApiTenant }>('PATCH', `/orgs/${id}`, { tier })).org;
}

export async function updateOrgStatus(id: string, status: TenantStatus): Promise<ApiTenant> {
  return (await request<{ org: ApiTenant }>('PATCH', `/orgs/${id}`, { status })).org;
}

export async function deleteOrg(id: string): Promise<ApiTenant> {
  return (await request<{ org: ApiTenant }>('DELETE', `/orgs/${id}`)).org;
}

export async function restoreOrg(id: string): Promise<ApiTenant> {
  return (await request<{ org: ApiTenant }>('POST', `/orgs/${id}/restore`)).org;
}

// ── Users (current tenant) ───────────────────────────────────────────────────

export async function listUsers(includeArchived = false): Promise<ApiUser[]> {
  const q = includeArchived ? '?archived=1' : '';
  return (await request<{ users: ApiUser[] }>('GET', `/users${q}`)).users;
}

export async function createUser(input: {
  // Omitted for staff: they are kiosk-only and never sign in with email/password.
  email?: string;
  displayName: string;
  role: ApiUserRole;
  password?: string;
}): Promise<ApiUser> {
  return (await request<{ user: ApiUser }>('POST', '/users', input)).user;
}

export async function updateUser(
  id: string,
  input: { displayName?: string; role?: ApiUserRole; password?: string },
): Promise<ApiUser> {
  return (await request<{ user: ApiUser }>('PATCH', `/users/${id}`, input)).user;
}

export async function archiveUser(id: string): Promise<ApiUser> {
  return (await request<{ user: ApiUser }>('DELETE', `/users/${id}`)).user;
}

export async function restoreUser(id: string): Promise<ApiUser> {
  return (await request<{ user: ApiUser }>('POST', `/users/${id}/restore`)).user;
}

// ── Clients (current tenant) ─────────────────────────────────────────────────

export async function listClients(includeArchived = false): Promise<ApiClient[]> {
  const q = includeArchived ? '?archived=1' : '';
  return (await request<{ clients: ApiClient[] }>('GET', `/clients${q}`)).clients;
}

export async function createClient(input: {
  name: string;
  reference?: string | null;
}): Promise<ApiClient> {
  return (await request<{ client: ApiClient }>('POST', '/clients', input)).client;
}

export async function updateClient(
  id: string,
  input: { name?: string; reference?: string | null },
): Promise<ApiClient> {
  return (await request<{ client: ApiClient }>('PATCH', `/clients/${id}`, input)).client;
}

export async function archiveClient(id: string): Promise<ApiClient> {
  return (await request<{ client: ApiClient }>('DELETE', `/clients/${id}`)).client;
}

export async function restoreClient(id: string): Promise<ApiClient> {
  return (await request<{ client: ApiClient }>('POST', `/clients/${id}/restore`)).client;
}

// ── Jobs (current tenant) ────────────────────────────────────────────────────

export async function listJobs(includeArchived = false): Promise<ApiJob[]> {
  const q = includeArchived ? '?archived=1' : '';
  return (await request<{ jobs: ApiJob[] }>('GET', `/jobs${q}`)).jobs;
}

export async function createJob(input: {
  jobNumber: string;
  title: string;
  clientId?: string | null;
  workshopId?: string | null;
  allocatedMinutes?: number;
}): Promise<ApiJob> {
  return (await request<{ job: ApiJob }>('POST', '/jobs', input)).job;
}

export async function updateJob(
  id: string,
  input: {
    title?: string;
    status?: ApiJobStatus;
    workshopId?: string | null;
    allocatedMinutes?: number;
  },
): Promise<ApiJob> {
  return (await request<{ job: ApiJob }>('PATCH', `/jobs/${id}`, input)).job;
}

export async function getJobTimeSummary(id: string): Promise<ApiJobTimeSummary> {
  return (await request<{ summary: ApiJobTimeSummary }>('GET', `/jobs/${id}/time-summary`)).summary;
}

export async function archiveJob(id: string): Promise<ApiJob> {
  return (await request<{ job: ApiJob }>('DELETE', `/jobs/${id}`)).job;
}

export async function restoreJob(id: string): Promise<ApiJob> {
  return (await request<{ job: ApiJob }>('POST', `/jobs/${id}/restore`)).job;
}

// ── Workshops (current tenant) ───────────────────────────────────────────────

export async function listWorkshops(includeArchived = false): Promise<ApiWorkshop[]> {
  const q = includeArchived ? '?archived=1' : '';
  return (await request<{ workshops: ApiWorkshop[] }>('GET', `/workshops${q}`)).workshops;
}

export async function createWorkshop(input: { name: string }): Promise<ApiWorkshop> {
  return (await request<{ workshop: ApiWorkshop }>('POST', '/workshops', input)).workshop;
}

export async function updateWorkshop(
  id: string,
  input: { name?: string },
): Promise<ApiWorkshop> {
  return (await request<{ workshop: ApiWorkshop }>('PATCH', `/workshops/${id}`, input)).workshop;
}

export async function archiveWorkshop(id: string): Promise<ApiWorkshop> {
  return (await request<{ workshop: ApiWorkshop }>('DELETE', `/workshops/${id}`)).workshop;
}

export async function restoreWorkshop(id: string): Promise<ApiWorkshop> {
  return (await request<{ workshop: ApiWorkshop }>('POST', `/workshops/${id}/restore`)).workshop;
}

// ── Screens / kiosk devices (current tenant) ─────────────────────────────────

export async function listScreens(includeArchived = false): Promise<ApiScreen[]> {
  const q = includeArchived ? '?archived=1' : '';
  return (await request<{ screens: ApiScreen[] }>('GET', `/screens${q}`)).screens;
}

export async function createScreen(input: {
  name: string;
  workshopId?: string | null;
}): Promise<ApiScreen> {
  return (await request<{ screen: ApiScreen }>('POST', '/screens', input)).screen;
}

export async function updateScreen(
  id: string,
  input: { name?: string; workshopId?: string | null },
): Promise<ApiScreen> {
  return (await request<{ screen: ApiScreen }>('PATCH', `/screens/${id}`, input)).screen;
}

export async function archiveScreen(id: string): Promise<ApiScreen> {
  return (await request<{ screen: ApiScreen }>('DELETE', `/screens/${id}`)).screen;
}

export async function restoreScreen(id: string): Promise<ApiScreen> {
  return (await request<{ screen: ApiScreen }>('POST', `/screens/${id}/restore`)).screen;
}

export interface ScreenPairingCode {
  code: string;
  expiresAt: string;
}

/** Mints a fresh short-lived pairing code for a screen; invalidates any code issued earlier. */
export async function requestScreenPairingCode(id: string): Promise<ScreenPairingCode> {
  return request<ScreenPairingCode>('POST', `/screens/${id}/pairing-code`);
}

// ── Kiosk device session ─────────────────────────────────────────────────────
//
// A kiosk pairs itself once with a screen's device_token and keeps that
// session indefinitely — this is a separate credential from the human admin
// `session` above, since an unattended kiosk and a signed-in admin previewing
// it from the same browser are two different identities that may coexist.
// `kioskRequest` prefers the device session but falls back to the human one,
// matching the backend's authenticateKiosk (which accepts either).

const KIOSK_SESSION_KEY = 'opt.kiosk.session';

export interface KioskSession {
  token: string;
  tenant: { id: string; org: string; subdomain: string; tier: TenantTier };
  screen: { id: string; name: string; workshopId: string | null };
}

let kioskSession: KioskSession | null = readStoredKioskSession();

function readStoredKioskSession(): KioskSession | null {
  try {
    const raw = localStorage.getItem(KIOSK_SESSION_KEY);
    return raw ? (JSON.parse(raw) as KioskSession) : null;
  } catch {
    return null;
  }
}

export function getKioskSession(): KioskSession | null {
  return kioskSession;
}

export function clearKioskSession(): void {
  kioskSession = null;
  localStorage.removeItem(KIOSK_SESSION_KEY);
}

/** Pairs this browser with an org's kiosk by exchanging a screen's device token for a long-lived device session. */
export async function kioskLogin(deviceToken: string): Promise<KioskSession> {
  const data = await publicRequest<{ token: string; tenant: KioskSession['tenant']; screen: KioskSession['screen'] }>(
    'POST',
    '/kiosk/login',
    { deviceToken },
  );
  const next: KioskSession = { token: data.token, tenant: data.tenant, screen: data.screen };
  kioskSession = next;
  localStorage.setItem(KIOSK_SESSION_KEY, JSON.stringify(next));
  return next;
}

/** Pairs this browser via a short-lived pairing code (QR scan or manual entry) instead of a device token. */
export async function kioskPair(code: string): Promise<KioskSession> {
  const data = await publicRequest<{ token: string; tenant: KioskSession['tenant']; screen: KioskSession['screen'] }>(
    'POST',
    '/kiosk/pair',
    { code },
  );
  const next: KioskSession = { token: data.token, tenant: data.tenant, screen: data.screen };
  kioskSession = next;
  localStorage.setItem(KIOSK_SESSION_KEY, JSON.stringify(next));
  return next;
}

async function kioskRequest<T>(method: string, path: string, body?: unknown): Promise<T> {
  const token = kioskSession?.token ?? session?.token;
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  if (res.status === 401) {
    // Invalid/expired device pairing (or, in preview mode, an expired human
    // token) — clear only the kiosk pairing, never the human admin session.
    clearKioskSession();
    throw new ApiError(401, 'Kiosk session expired or device not paired.');
  }

  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) {
    throw new ApiError(res.status, (data as { error?: string }).error ?? res.statusText);
  }
  return data as T;
}

export interface KioskStaff {
  id: string;
  displayName: string;
  role: ApiUserRole;
}

/** The org's real staff list, for enrolment/clock-in pickers — never a free-typed name. */
export async function listKioskStaff(): Promise<KioskStaff[]> {
  return (await kioskRequest<{ staff: KioskStaff[] }>('GET', '/kiosk/staff')).staff;
}

export interface KioskFaceTemplate {
  userId: string;
  displayName: string;
  algo: string;
  descriptors: number[][];
}

/** Decrypted face templates for this tenant, to cache locally and match against entirely offline. */
export async function listKioskFaceTemplates(): Promise<KioskFaceTemplate[]> {
  return (await kioskRequest<{ templates: KioskFaceTemplate[] }>('GET', '/kiosk/face-templates')).templates;
}

/** Enrols (or re-enrols) a real staff member's face. Requires connectivity — the template is encrypted server-side. */
export async function enrolFaceTemplate(
  userId: string,
  descriptors: number[][],
  consentText: string,
): Promise<void> {
  await kioskRequest('POST', '/kiosk/face-templates', { userId, descriptors, consentText });
}

/** Right-to-erasure: removes a staff member's enrolled face. Requires connectivity. */
export async function eraseFaceTemplate(userId: string): Promise<void> {
  await kioskRequest('DELETE', `/kiosk/face-templates/${encodeURIComponent(userId)}`);
}

// ── Schedules (current tenant) ───────────────────────────────────────────────

export async function listSchedules(includeArchived = false): Promise<ApiSchedule[]> {
  const q = includeArchived ? '?archived=1' : '';
  return (await request<{ schedules: ApiSchedule[] }>('GET', `/schedules${q}`)).schedules;
}

export async function createSchedule(input: {
  name: string;
  status?: ApiScheduleStatus;
  days: Partial<Record<ApiWeekday, ApiScheduleDay>>;
}): Promise<ApiSchedule> {
  return (await request<{ schedule: ApiSchedule }>('POST', '/schedules', input)).schedule;
}

export async function updateSchedule(
  id: string,
  input: {
    name?: string;
    status?: ApiScheduleStatus;
    days?: Partial<Record<ApiWeekday, ApiScheduleDay>>;
  },
): Promise<ApiSchedule> {
  return (await request<{ schedule: ApiSchedule }>('PATCH', `/schedules/${id}`, input)).schedule;
}

export async function archiveSchedule(id: string): Promise<ApiSchedule> {
  return (await request<{ schedule: ApiSchedule }>('DELETE', `/schedules/${id}`)).schedule;
}

export async function restoreSchedule(id: string): Promise<ApiSchedule> {
  return (await request<{ schedule: ApiSchedule }>('POST', `/schedules/${id}/restore`)).schedule;
}

// ── Report schedules (current tenant) ─────────────────────────────────────────

export async function listReportSchedules(includeArchived = false): Promise<ApiReportSchedule[]> {
  const q = includeArchived ? '?archived=1' : '';
  return (await request<{ reportSchedules: ApiReportSchedule[] }>('GET', `/report-schedules${q}`))
    .reportSchedules;
}

export async function createReportSchedule(input: {
  recurrence: ApiReportRecurrence;
  lookbackDays: number;
  recipientEmails: string[];
  nextRunAt: string;
}): Promise<ApiReportSchedule> {
  return (await request<{ reportSchedule: ApiReportSchedule }>('POST', '/report-schedules', input))
    .reportSchedule;
}

export async function updateReportSchedule(
  id: string,
  input: {
    recurrence?: ApiReportRecurrence;
    lookbackDays?: number;
    recipientEmails?: string[];
    nextRunAt?: string;
    active?: boolean;
  },
): Promise<ApiReportSchedule> {
  return (
    await request<{ reportSchedule: ApiReportSchedule }>('PATCH', `/report-schedules/${id}`, input)
  ).reportSchedule;
}

export async function archiveReportSchedule(id: string): Promise<ApiReportSchedule> {
  return (
    await request<{ reportSchedule: ApiReportSchedule }>('DELETE', `/report-schedules/${id}`)
  ).reportSchedule;
}

// ── Tasks (current tenant) ───────────────────────────────────────────────────

export async function listTasks(includeArchived = false): Promise<ApiTask[]> {
  const q = includeArchived ? '?archived=1' : '';
  return (await request<{ tasks: ApiTask[] }>('GET', `/tasks${q}`)).tasks;
}

export async function createTask(input: {
  name: string;
  status?: ApiTaskStatus;
}): Promise<ApiTask> {
  return (await request<{ task: ApiTask }>('POST', '/tasks', input)).task;
}

export async function updateTask(
  id: string,
  input: { name?: string; status?: ApiTaskStatus },
): Promise<ApiTask> {
  return (await request<{ task: ApiTask }>('PATCH', `/tasks/${id}`, input)).task;
}

export async function archiveTask(id: string): Promise<ApiTask> {
  return (await request<{ task: ApiTask }>('DELETE', `/tasks/${id}`)).task;
}

export async function restoreTask(id: string): Promise<ApiTask> {
  return (await request<{ task: ApiTask }>('POST', `/tasks/${id}/restore`)).task;
}

// ── Time entries (current tenant) ────────────────────────────────────────────

export async function listTimeEntries(): Promise<ApiTimeEntry[]> {
  return (await request<{ entries: ApiTimeEntry[] }>('GET', '/time-entries')).entries;
}

export async function createManualEntry(input: {
  userId: string;
  jobId: string | null;
  workshopId: string | null;
  clockIn: string;
  clockOut: string;
}): Promise<ApiTimeEntry> {
  return (await request<{ entry: ApiTimeEntry }>('POST', '/time-entries', input)).entry;
}

export async function updateTimeEntry(
  id: string,
  input: { jobId: string | null; workshopId: string | null; clockIn: string; clockOut: string | null },
): Promise<ApiTimeEntry> {
  return (await request<{ entry: ApiTimeEntry }>('PATCH', `/time-entries/${id}`, input)).entry;
}

export async function archiveTimeEntry(id: string): Promise<ApiTimeEntry> {
  return (await request<{ entry: ApiTimeEntry }>('DELETE', `/time-entries/${id}`)).entry;
}

// ── Kiosk on-floor / clock in/out (current tenant) ───────────────────────────

export interface KioskOnFloorStaff {
  userId: string;
  displayName: string;
  clockInAt: string;
  jobId: string | null;
}

/** Everyone currently clocked in for this tenant only. */
export async function getKioskOnFloor(): Promise<KioskOnFloorStaff[]> {
  return (await request<{ staff: KioskOnFloorStaff[] }>('GET', '/kiosk/on-floor')).staff;
}

export async function kioskClockIn(userId: string): Promise<ApiTimeEntry> {
  return (await request<{ entry: ApiTimeEntry }>('POST', '/kiosk/clock-in', { userId })).entry;
}

export async function kioskClockOut(userId: string): Promise<ApiTimeEntry> {
  return (await request<{ entry: ApiTimeEntry }>('POST', '/kiosk/clock-out', { userId })).entry;
}

// ── Activity (current tenant) ────────────────────────────────────────────────

export async function listActivity(): Promise<ApiActivityEntry[]> {
  return (await request<{ activity: ApiActivityEntry[] }>('GET', '/activity')).activity;
}
