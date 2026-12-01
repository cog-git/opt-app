/**
 * Reports — hours worked, summarised by person, job and workshop for the current
 * organisation, over a selectable period and optional workshop/person filters.
 * Charts give an at-a-glance read; the tables and CSV export back it for payroll
 * or client billing. Read-only: reports never mutate data.
 */

import { useEffect, useMemo, useState } from 'react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Legend,
} from 'recharts';
import { Button } from '@opt/ui';
import {
  getTimeEntriesInPeriod,
  getTimeEntries,
  getUserById,
  getUsers,
  getJobById,
  getWorkshops,
  getWorkshopById,
  getCurrentOrg,
  loadUsers,
  loadJobs,
  loadWorkshops,
  loadTimeEntries,
  roleLabel,
  getReportSchedules,
  loadReportSchedules,
  addReportSchedule,
  updateReportSchedule,
  archiveReportSchedule,
} from './adminStore';
import type { ReportPeriod, TimeEntry, ReportSchedule, ReportRecurrence } from './adminStore';
import { Badge, SelectField, LabelledInput, Modal, ConfirmDialog } from './components';
import { DownloadIcon, PlusIcon } from './adminIcons';
import { useOrgScope } from './AdminLayout';
import { useToast } from './toast';

/** Report period, plus a "custom" mode driven by explicit from/to dates. */
type Period = ReportPeriod | 'custom';

const PERIODS: { value: Period; label: string }[] = [
  { value: 'week', label: 'Last 7 days' },
  { value: 'month', label: 'Last 30 days' },
  { value: 'all', label: 'All time' },
  { value: 'custom', label: 'Custom range' },
];

/** Local yyyy-mm-dd for a date input, N days before today (0 = today). */
function daysAgoDateInput(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() - n);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// Chart palette — the 8 official brand hexes only, ordered darkest/boldest
// first so the most common (fewer-workshop) cases read clearly; the two
// near-white/light-grey brand neutrals land last since they read faintest
// against the card background.
const CHART_COLORS = [
  '#70F181', '#1C4A3B', '#CE8888', '#442928',
  '#404040', '#0A0A0A', '#D7D7D7', '#F2F2F2',
];

/** Shorten long job/workshop labels so axis ticks and legends don't wrap. */
function truncate(label: string, max = 18): string {
  return label.length > max ? `${label.slice(0, max - 1)}…` : label;
}

function hoursBetween(clockIn: string, clockOut: string): number {
  return (new Date(clockOut).getTime() - new Date(clockIn).getTime()) / 3_600_000;
}

function formatHours(h: number): string {
  return `${h.toFixed(1)}h`;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

const RECURRENCE_LABELS: Record<ReportRecurrence, string> = {
  once: 'One-off',
  weekly: 'Weekly',
  fortnightly: 'Fortnightly',
  monthly: 'Monthly',
};

interface PersonRow {
  userId: string;
  name: string;
  role: string;
  shifts: number;
  hours: number;
}

interface JobRow {
  key: string;
  label: string;
  shifts: number;
  hours: number;
}

interface WorkshopRow {
  key: string;
  label: string;
  shifts: number;
  hours: number;
}

/**
 * Resolve a time entry to its workshop: an explicit workshop set on the entry
 * (e.g. from the manual log) wins, otherwise fall back to the job's workshop.
 * Null if neither is set.
 */
function workshopFor(t: TimeEntry): { id: string; name: string } | null {
  if (t.workshopId) {
    const explicit = getWorkshopById(t.workshopId);
    if (explicit) return { id: explicit.id, name: explicit.name };
  }
  if (!t.jobId) return null;
  const job = getJobById(t.jobId);
  if (!job?.workshopId) return null;
  const workshop = getWorkshopById(job.workshopId);
  return workshop ? { id: workshop.id, name: workshop.name } : null;
}

export function ReportsPage() {
  const { version } = useOrgScope();
  const toast = useToast();
  const [period, setPeriod] = useState<Period>('week');
  const [fromDate, setFromDate] = useState(() => daysAgoDateInput(7));
  const [toDate, setToDate] = useState(() => daysAgoDateInput(0));
  const [workshopFilter, setWorkshopFilter] = useState('all');
  const [userFilter, setUserFilter] = useState('all');
  const [tick, setTick] = useState(0);
  const [loading, setLoading] = useState(true);
  const [scheduleTick, setScheduleTick] = useState(0);
  const [addScheduleOpen, setAddScheduleOpen] = useState(false);
  const [editingSchedule, setEditingSchedule] = useState<ReportSchedule | null>(null);
  const [pendingArchiveSchedule, setPendingArchiveSchedule] = useState<ReportSchedule | null>(null);
  const [archivingSchedule, setArchivingSchedule] = useState(false);

  // Clock-in-only tenants have no jobs/workshops, so hide those cuts and just
  // report employee hours by name over the chosen range. Scheduled Excel
  // reports are a clock-in-tier feature (per Ryan's request), so the same
  // flag also gates that section below.
  const clockOnly = getCurrentOrg().tier === 'clockin';

  useEffect(() => {
    let active = true;
    setLoading(true);
    Promise.all([loadUsers(), loadJobs(), loadWorkshops(), loadTimeEntries()])
      .then(() => active && (setLoading(false), setTick((n) => n + 1)))
      .catch(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [version]);

  useEffect(() => {
    if (!clockOnly) return;
    let active = true;
    loadReportSchedules()
      .then(() => active && setScheduleTick((n) => n + 1))
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [version, clockOnly]);

  void tick;
  void scheduleTick;

  const reportSchedules = getReportSchedules().filter((s) => s.archivedAt === null);

  async function confirmArchiveSchedule() {
    if (!pendingArchiveSchedule) return;
    setArchivingSchedule(true);
    try {
      await archiveReportSchedule(pendingArchiveSchedule.id);
      toast.success('Scheduled report removed.');
      setPendingArchiveSchedule(null);
      setScheduleTick((n) => n + 1);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not remove the scheduled report.');
    } finally {
      setArchivingSchedule(false);
    }
  }

  async function handleToggleScheduleActive(s: ReportSchedule) {
    try {
      await updateReportSchedule(s.id, { active: !s.active });
      setScheduleTick((n) => n + 1);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not update the scheduled report.');
    }
  }

  const workshopOptions = getWorkshops().filter((w) => w.archivedAt === null);
  const userOptions = getUsers();
  const filtersActive = workshopFilter !== 'all' || userFilter !== 'all';

  // Completed entries for the chosen window: named period, or an explicit
  // [fromDate, toDate] range (inclusive of the whole end day).
  const baseEntries = (() => {
    if (period !== 'custom') return getTimeEntriesInPeriod(period);
    const from = fromDate ? new Date(`${fromDate}T00:00:00`).getTime() : 0;
    const to = toDate ? new Date(`${toDate}T23:59:59`).getTime() : Infinity;
    return getTimeEntries().filter((t) => {
      if (t.clockOut === null) return false;
      const at = new Date(t.clockIn).getTime();
      return at >= from && at <= to;
    });
  })();

  const entries = baseEntries.filter((t) => {
    if (userFilter !== 'all' && t.userId !== userFilter) return false;
    if (!clockOnly && workshopFilter !== 'all') {
      const ws = workshopFor(t);
      if ((ws?.id ?? 'none') !== workshopFilter) return false;
    }
    return true;
  });

  const { byPerson, byJob, byWorkshop, totalHours } = useMemo(() => {
    const people = new Map<string, PersonRow>();
    const jobsMap = new Map<string, JobRow>();
    const workshopsMap = new Map<string, WorkshopRow>();
    let total = 0;

    for (const t of entries) {
      const h = hoursBetween(t.clockIn, t.clockOut as string);
      total += h;

      const user = getUserById(t.userId);
      const person = people.get(t.userId) ?? {
        userId: t.userId,
        name: user?.name ?? 'Unknown',
        role: user ? roleLabel(user.role) : '—',
        shifts: 0,
        hours: 0,
      };
      person.shifts += 1;
      person.hours += h;
      people.set(t.userId, person);

      const jobKey = t.jobId ?? 'other';
      const job = t.jobId ? getJobById(t.jobId) : null;
      const label = job ? `#${job.jobNumber} ${job.title}` : 'Other / no job';
      const jobRow = jobsMap.get(jobKey) ?? { key: jobKey, label, shifts: 0, hours: 0 };
      jobRow.shifts += 1;
      jobRow.hours += h;
      jobsMap.set(jobKey, jobRow);

      const workshop = workshopFor(t);
      const wsKey = workshop?.id ?? 'none';
      const wsLabel = workshop?.name ?? 'No workshop';
      const wsRow = workshopsMap.get(wsKey) ?? { key: wsKey, label: wsLabel, shifts: 0, hours: 0 };
      wsRow.shifts += 1;
      wsRow.hours += h;
      workshopsMap.set(wsKey, wsRow);
    }

    const byPerson = [...people.values()].sort((a, b) => b.hours - a.hours);
    const byJob = [...jobsMap.values()].sort((a, b) => b.hours - a.hours);
    const byWorkshop = [...workshopsMap.values()].sort((a, b) => b.hours - a.hours);
    return { byPerson, byJob, byWorkshop, totalHours: total };
  }, [entries]);

  const round1 = (h: number) => Math.round(h * 10) / 10;
  const personChart = byPerson.map((p) => ({ name: truncate(p.name), hours: round1(p.hours) }));
  const workshopChart = byWorkshop.map((w) => ({ name: truncate(w.label), hours: round1(w.hours) }));
  const jobChart = byJob.map((j) => ({ name: truncate(j.label), hours: round1(j.hours) }));

  function handleExport() {
    const header = clockOnly
      ? ['Shift date', 'Person', 'Role', 'Clock in', 'Clock out', 'Hours', 'Manual']
      : ['Shift date', 'Person', 'Role', 'Job', 'Workshop', 'Clock in', 'Clock out', 'Hours', 'Manual'];
    const rows = entries.map((t: TimeEntry) => {
      const user = getUserById(t.userId);
      const job = t.jobId ? getJobById(t.jobId) : null;
      const workshop = workshopFor(t);
      const jobCols = clockOnly
        ? []
        : [job ? `#${job.jobNumber} ${job.title}` : 'Other', workshop?.name ?? 'No workshop'];
      return [
        formatDate(t.clockIn),
        user?.name ?? 'Unknown',
        user ? roleLabel(user.role) : '',
        ...jobCols,
        formatTime(t.clockIn),
        t.clockOut ? formatTime(t.clockOut) : '',
        hoursBetween(t.clockIn, t.clockOut as string).toFixed(2),
        t.manual ? 'yes' : 'no',
      ];
    });
    const csv = [header, ...rows]
      .map((r) => r.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','))
      .join('\r\n');

    const org = getCurrentOrg();
    const periodTag = period === 'custom' ? `${fromDate}_to_${toDate}` : period;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `opt-hours-${org.subdomain}-${periodTag}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  return (
    <div>
      <div className="admin__page-head">
        <div>
          <h1>Reports</h1>
        </div>
        <Button
          variant="primary"
          onClick={handleExport}
          disabled={entries.length === 0}
          style={{ gap: 8 }}
        >
          <DownloadIcon stroke="var(--ink)" />
          Export CSV
        </Button>
      </div>

      {/* Filter bar: period + workshop + person */}
      <div className="admin__filter-bar">
        <div className="admin__seg" style={{ marginBottom: 0 }}>
          {PERIODS.map((p) => (
            <button
              key={p.value}
              className={`admin__seg-btn${period === p.value ? ' is-active' : ''}`}
              onClick={() => setPeriod(p.value)}
            >
              {p.label}
            </button>
          ))}
        </div>

        {period === 'custom' && (
          <>
            <LabelledInput
              id="report-from"
              label="From"
              type="date"
              value={fromDate}
              max={toDate || undefined}
              onChange={(e) => setFromDate(e.target.value)}
            />
            <LabelledInput
              id="report-to"
              label="To"
              type="date"
              value={toDate}
              min={fromDate || undefined}
              onChange={(e) => setToDate(e.target.value)}
            />
          </>
        )}

        {!clockOnly && (
          <SelectField
            label="Workshop"
            id="report-workshop"
            value={workshopFilter}
            onChange={(e) => setWorkshopFilter(e.target.value)}
          >
            <option value="all">All workshops</option>
            {workshopOptions.map((w) => (
              <option key={w.id} value={w.id}>{w.name}</option>
            ))}
          </SelectField>
        )}

        <SelectField
          label="Person"
          id="report-person"
          value={userFilter}
          onChange={(e) => setUserFilter(e.target.value)}
        >
          <option value="all">All people</option>
          {userOptions.map((u) => (
            <option key={u.id} value={u.id}>{u.name}</option>
          ))}
        </SelectField>

        {filtersActive && (
          <Button
            variant="ghost"
            onClick={() => {
              setWorkshopFilter('all');
              setUserFilter('all');
            }}
          >
            Clear filters
          </Button>
        )}
      </div>

      {/* Summary tiles */}
      <div className="admin__stat-row">
        <div className="admin__stat">
          <div className="admin__stat-num">{formatHours(totalHours)}</div>
          <div className="admin__stat-label">Total hours</div>
        </div>
        <div className="admin__stat">
          <div className="admin__stat-num">{byPerson.length}</div>
          <div className="admin__stat-label">People worked</div>
        </div>
        {!clockOnly && (
          <div className="admin__stat">
            <div className="admin__stat-num">{byJob.length}</div>
            <div className="admin__stat-label">Jobs touched</div>
          </div>
        )}
        <div className="admin__stat">
          <div className="admin__stat-num">{entries.length}</div>
          <div className="admin__stat-label">Shifts</div>
        </div>
      </div>

      {entries.length === 0 ? (
        <div className="admin__card">
          <div className="admin__empty">
            {loading
              ? 'Loading…'
              : filtersActive
                ? 'No completed shifts match these filters.'
                : 'No completed shifts in this period.'}
          </div>
        </div>
      ) : (
        <>
        {/* Charts */}
        <div className="admin__report-charts">
          {/* Hours by person — bar. Spans full width on clock-in tenants, who
              have no workshop/job charts alongside it. */}
          <div className={`admin__card${clockOnly ? ' admin__chart-span2' : ''}`}>
            <div className="admin__card-title">Hours by person</div>
            <div className="admin__chart-wrap">
              <ResponsiveContainer width="100%" height={260}>
                <BarChart
                  data={personChart}
                  layout="vertical"
                  margin={{ top: 8, right: 16, bottom: 8, left: 8 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" horizontal={false} />
                  <XAxis type="number" tick={{ fontSize: 12 }} stroke="var(--muted)" unit="h" />
                  <YAxis
                    type="category"
                    dataKey="name"
                    width={110}
                    tick={{ fontSize: 12 }}
                    stroke="var(--muted)"
                  />
                  <Tooltip formatter={(v: number) => [`${v}h`, 'Hours']} cursor={{ fill: 'rgba(112,241,129,0.06)' }} />
                  <Bar dataKey="hours" fill="var(--sky)" radius={[0, 6, 6, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          {!clockOnly && (
            <>
              {/* Hours by workshop — donut */}
              <div className="admin__card">
                <div className="admin__card-title">Hours by workshop</div>
                <div className="admin__chart-wrap">
                  <ResponsiveContainer width="100%" height={260}>
                    <PieChart>
                      <Pie
                        data={workshopChart}
                        dataKey="hours"
                        nameKey="name"
                        cx="50%"
                        cy="50%"
                        innerRadius={58}
                        outerRadius={96}
                        paddingAngle={2}
                      >
                        {workshopChart.map((_, i) => (
                          <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                        ))}
                      </Pie>
                      <Tooltip formatter={(v: number, n) => [`${v}h`, n as string]} />
                      <Legend wrapperStyle={{ fontSize: 12 }} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
              </div>

              {/* Hours by job — bar, full width */}
              <div className="admin__card admin__chart-span2">
                <div className="admin__card-title">Hours by job</div>
                <div className="admin__chart-wrap">
                  <ResponsiveContainer width="100%" height={280}>
                    <BarChart data={jobChart} margin={{ top: 8, right: 16, bottom: 40, left: 8 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" vertical={false} />
                      <XAxis
                        dataKey="name"
                        tick={{ fontSize: 12 }}
                        stroke="var(--muted)"
                        angle={-20}
                        textAnchor="end"
                        interval={0}
                        height={50}
                      />
                      <YAxis tick={{ fontSize: 12 }} stroke="var(--muted)" unit="h" />
                      <Tooltip formatter={(v: number) => [`${v}h`, 'Hours']} cursor={{ fill: 'rgba(28,74,59,0.08)' }} />
                      <Bar dataKey="hours" fill="var(--flora-deep)" radius={[6, 6, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </>
          )}
        </div>

        <div className="admin__report-grid">
          {/* Hours by person */}
          <div className="admin__card">
            <div className="admin__card-title">Hours by person</div>
            <table className="admin__table">
              <thead>
                <tr>
                  <th>Person</th>
                  <th>Role</th>
                  <th>Shifts</th>
                  <th>Hours</th>
                </tr>
              </thead>
              <tbody>
                {byPerson.map((p) => (
                  <tr key={p.userId}>
                    <td><span className="admin__strong">{p.name}</span></td>
                    <td><span className="admin__sub">{p.role}</span></td>
                    <td><span className="opt-mono">{p.shifts}</span></td>
                    <td><span className="opt-mono admin__strong">{formatHours(p.hours)}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {!clockOnly && (
            <>
              {/* Hours by job */}
              <div className="admin__card">
                <div className="admin__card-title">Hours by job</div>
                <table className="admin__table">
                  <thead>
                    <tr>
                      <th>Job</th>
                      <th>Shifts</th>
                      <th>Hours</th>
                    </tr>
                  </thead>
                  <tbody>
                    {byJob.map((j) => (
                      <tr key={j.key}>
                        <td>
                          {j.key === 'other' ? (
                            <Badge tone="grey">{j.label}</Badge>
                          ) : (
                            <span className="admin__strong">{j.label}</span>
                          )}
                        </td>
                        <td><span className="opt-mono">{j.shifts}</span></td>
                        <td><span className="opt-mono admin__strong">{formatHours(j.hours)}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Hours by workshop */}
              <div className="admin__card">
                <div className="admin__card-title">Hours by workshop</div>
                <table className="admin__table">
                  <thead>
                    <tr>
                      <th>Workshop</th>
                      <th>Shifts</th>
                      <th>Hours</th>
                    </tr>
                  </thead>
                  <tbody>
                    {byWorkshop.map((w) => (
                      <tr key={w.key}>
                        <td>
                          {w.key === 'none' ? (
                            <Badge tone="grey">{w.label}</Badge>
                          ) : (
                            <span className="admin__strong">{w.label}</span>
                          )}
                        </td>
                        <td><span className="opt-mono">{w.shifts}</span></td>
                        <td><span className="opt-mono admin__strong">{formatHours(w.hours)}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
        </>
      )}

      {clockOnly && (
        <div className="admin__card" style={{ marginTop: 24 }}>
          <div className="admin__page-head" style={{ marginBottom: 12 }}>
            <div className="admin__card-title">Scheduled reports</div>
            <Button variant="primary" onClick={() => setAddScheduleOpen(true)} style={{ gap: 8 }}>
              <PlusIcon stroke="var(--ink)" />
              New schedule
            </Button>
          </div>
          <p className="admin__sub" style={{ marginTop: -4, marginBottom: 12 }}>
            Automatically email an Excel timesheet — one sheet per person who clocked in — on a
            one-off date or a recurring schedule.
          </p>
          <table className="admin__table">
            <thead>
              <tr>
                <th>Recurrence</th>
                <th>Covers</th>
                <th>Next run</th>
                <th>Recipients</th>
                <th>Status</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {reportSchedules.length === 0 && (
                <tr>
                  <td colSpan={6}>
                    <div className="admin__empty">No scheduled reports yet.</div>
                  </td>
                </tr>
              )}
              {reportSchedules.map((s) => (
                <tr key={s.id}>
                  <td><span className="admin__strong">{RECURRENCE_LABELS[s.recurrence]}</span></td>
                  <td><span className="admin__sub">Last {s.lookbackDays} day{s.lookbackDays === 1 ? '' : 's'}</span></td>
                  <td><span className="admin__sub">{formatDateTime(s.nextRunAt)}</span></td>
                  <td><span className="admin__sub">{s.recipientEmails.join(', ')}</span></td>
                  <td>
                    {s.active ? <Badge tone="flora">Active</Badge> : <Badge tone="grey">Paused</Badge>}
                  </td>
                  <td>
                    <div className="admin__actions">
                      <button
                        className="admin__link-btn admin__link-btn--sky"
                        onClick={() => handleToggleScheduleActive(s)}
                      >
                        {s.active ? 'Pause' : 'Resume'}
                      </button>
                      <button
                        className="admin__link-btn admin__link-btn--sky"
                        onClick={() => setEditingSchedule(s)}
                      >
                        Edit
                      </button>
                      <button
                        className="admin__link-btn admin__link-btn--rose"
                        onClick={() => setPendingArchiveSchedule(s)}
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {addScheduleOpen && (
        <ReportScheduleModal
          onClose={() => setAddScheduleOpen(false)}
          onSaved={() => {
            setAddScheduleOpen(false);
            toast.success('Scheduled report created.');
            setScheduleTick((n) => n + 1);
          }}
        />
      )}

      {editingSchedule && (
        <ReportScheduleModal
          schedule={editingSchedule}
          onClose={() => setEditingSchedule(null)}
          onSaved={() => {
            setEditingSchedule(null);
            toast.success('Scheduled report updated.');
            setScheduleTick((n) => n + 1);
          }}
        />
      )}

      {pendingArchiveSchedule && (
        <ConfirmDialog
          title="Delete scheduled report?"
          message="This scheduled report will stop running. This can't be undone."
          confirmLabel="Delete"
          busy={archivingSchedule}
          onConfirm={confirmArchiveSchedule}
          onCancel={() => setPendingArchiveSchedule(null)}
        />
      )}
    </div>
  );
}

// ── Scheduled report modal ──────────────────────────────────────────────────

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** ISO instant -> separate local date (yyyy-mm-dd) and time (HH:mm) input values. */
function isoToLocalParts(iso: string): { date: string; time: string } {
  const d = new Date(iso);
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const h = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return { date: `${y}-${mo}-${day}`, time: `${h}:${mi}` };
}

/** Default next-run parts: one hour from now, local time. */
function defaultLocalParts(): { date: string; time: string } {
  return isoToLocalParts(new Date(Date.now() + 60 * 60 * 1000).toISOString());
}

function ReportScheduleModal({
  schedule,
  onClose,
  onSaved,
}: {
  schedule?: ReportSchedule;
  onClose: () => void;
  onSaved: () => void;
}) {
  const editing = Boolean(schedule);
  const [recurrence, setRecurrence] = useState<ReportRecurrence>(schedule?.recurrence ?? 'weekly');
  const [lookbackDays, setLookbackDays] = useState(String(schedule?.lookbackDays ?? 7));
  const initialRun = schedule ? isoToLocalParts(schedule.nextRunAt) : defaultLocalParts();
  const [nextRunDate, setNextRunDate] = useState(initialRun.date);
  const [nextRunTime, setNextRunTime] = useState(initialRun.time);
  const [emails, setEmails] = useState<string[]>(schedule?.recipientEmails ?? []);
  const [emailInput, setEmailInput] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  function addEmail() {
    const candidates = emailInput.split(/[,\s]+/).map((e) => e.trim()).filter(Boolean);
    if (candidates.length === 0) return;
    for (const c of candidates) {
      if (!EMAIL_RE.test(c)) {
        setError(`"${c}" doesn't look like a valid email address.`);
        return;
      }
    }
    setEmails((prev) => Array.from(new Set([...prev, ...candidates])));
    setEmailInput('');
    setError('');
  }

  function removeEmail(e: string) {
    setEmails((prev) => prev.filter((x) => x !== e));
  }

  async function handleSave() {
    const days = Number(lookbackDays);
    if (!Number.isFinite(days) || days <= 0) {
      setError('Timeframe must be a positive number of days.');
      return;
    }
    if (emails.length === 0) {
      setError('Add at least one recipient email address.');
      return;
    }
    if (!nextRunDate || !nextRunTime) {
      setError('Pick a date and time for the next report.');
      return;
    }
    const nextRunIso = new Date(`${nextRunDate}T${nextRunTime}`).toISOString();
    setSaving(true);
    try {
      if (schedule) {
        await updateReportSchedule(schedule.id, {
          recurrence,
          lookbackDays: days,
          recipientEmails: emails,
          nextRunAt: nextRunIso,
        });
      } else {
        await addReportSchedule({
          recurrence,
          lookbackDays: days,
          recipientEmails: emails,
          nextRunAt: nextRunIso,
        });
      }
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the scheduled report.');
      setSaving(false);
    }
  }

  return (
    <Modal
      title={editing ? 'Edit scheduled report' : 'New scheduled report'}
      description="Each run emails an Excel workbook with one sheet per person who clocked in during the chosen timeframe."
      onClose={onClose}
    >
      <SelectField
        id="report-recurrence"
        label="Recurrence"
        value={recurrence}
        onChange={(e) => setRecurrence(e.target.value as ReportRecurrence)}
      >
        <option value="once">One-off</option>
        <option value="weekly">Weekly</option>
        <option value="fortnightly">Fortnightly</option>
        <option value="monthly">Monthly</option>
      </SelectField>

      <LabelledInput
        id="report-lookback"
        label="Timeframe (days prior to issuing)"
        type="number"
        min={1}
        value={lookbackDays}
        onChange={(e) => setLookbackDays(e.target.value)}
      />

      <div className="admin__field">
        <label className="admin__field-label">
          {recurrence === 'once' ? 'Send at' : 'First send at'}
        </label>
        <div style={{ display: 'flex', gap: 8 }}>
          <input
            id="report-next-run-date"
            className="admin__input"
            type="date"
            value={nextRunDate}
            onChange={(e) => setNextRunDate(e.target.value)}
            aria-label="Date"
            style={{ flex: 2, minWidth: 0 }}
          />
          <input
            id="report-next-run-time"
            className="admin__input"
            type="time"
            value={nextRunTime}
            onChange={(e) => setNextRunTime(e.target.value)}
            aria-label="Time"
            style={{ flex: 1, minWidth: 0 }}
          />
        </div>
      </div>

      <div className="admin__field">
        <label className="admin__field-label" htmlFor="report-emails">Recipient emails</label>
        <div style={{ display: 'flex', gap: 8 }}>
          <input
            id="report-emails"
            className="admin__input"
            value={emailInput}
            onChange={(e) => setEmailInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ',') {
                e.preventDefault();
                addEmail();
              }
            }}
            placeholder="name@example.com"
          />
          <Button variant="ghost" onClick={addEmail}>Add</Button>
        </div>
        {emails.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
            {emails.map((e) => (
              <span key={e} className="admin__badge admin__badge--grey">
                {e}
                <button
                  type="button"
                  onClick={() => removeEmail(e)}
                  aria-label={`Remove ${e}`}
                  style={{
                    marginLeft: 6,
                    border: 'none',
                    background: 'none',
                    cursor: 'pointer',
                    font: 'inherit',
                  }}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      {error ? <div className="admin__form-error">{error}</div> : null}

      <div className="admin__modal-actions">
        <Button variant="ghost" fullWidth onClick={onClose} disabled={saving}>Cancel</Button>
        <Button variant="primary" fullWidth onClick={handleSave} disabled={saving}>
          {saving ? 'Saving…' : editing ? 'Save changes' : 'Create schedule'}
        </Button>
      </div>
    </Modal>
  );
}
