/**
 * Manual log — retrospective clock in/out entry.
 *
 * Pick a staff member, a date, time-on and time-off (24h HH:MM). On save,
 * addManualTimeEntry writes a manual:true entry (and logs to activity).
 * Recent manual entries are listed below, each badged "Manually logged" so
 * it's obvious in the record — this mirrors the report requirement that
 * manual entries are flagged. This page is purely for correcting someone's
 * clock in/out time — logging time against a job happens elsewhere.
 *
 * Validation: time-off must be after time-on.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@opt/ui';
import {
  getUsers,
  getUserById,
  getManualTimeEntries,
  addManualTimeEntry,
  updateTimeEntry,
  archiveTimeEntry,
  loadUsers,
  loadTimeEntries,
} from './adminStore';
import type { TimeEntry } from './adminStore';
import { Badge, SelectField, LabelledInput, Modal, ConfirmDialog } from './components';
import { useOrgScope } from './AdminLayout';
import { useToast } from './toast';

function todayISODate(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Combine a yyyy-mm-dd date and a HH:MM time into a local ISO timestamp. */
function combine(date: string, time: string): string {
  return new Date(`${date}T${time}:00`).toISOString();
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

/** Local yyyy-mm-dd for a <input type="date">, from an ISO timestamp. */
function isoToDateInput(iso: string): string {
  const d = new Date(iso);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Local HH:MM for a <input type="time">, from an ISO timestamp. */
function isoToTimeInput(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * Native date/time inputs only open the browser's picker when the small
 * calendar icon is clicked — clicking the digits themselves just places a
 * text cursor. Open the picker on any click into the field so there's no
 * dead zone. showPicker() isn't available in every browser (notably older
 * Safari), so this is best-effort.
 */
function openPicker(e: MouseEvent<HTMLInputElement>): void {
  const el = e.currentTarget;
  if (typeof el.showPicker === 'function') {
    try {
      el.showPicker();
    } catch {
      // Ignore — e.g. thrown if the element isn't eligible for a picker.
    }
  }
}

const TIME_FORMAT = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Quarter-hour options for the time-select menu, 00:00 through 23:45. */
const TIME_OPTIONS: string[] = Array.from({ length: 24 * 4 }, (_, i) => {
  const h = Math.floor(i / 4);
  const m = (i % 4) * 15;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
});

/** Index of the quarter-hour option closest to `value` (for scroll-into-view on open). */
function nearestTimeOption(value: string): number {
  const match = TIME_FORMAT.exec(value);
  if (!match) return 32; // default scroll position: 08:00
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  return Math.round(minutes / 15) % TIME_OPTIONS.length;
}

/**
 * Click-anywhere time field with a scrollable menu of quarter-hour options —
 * the time counterpart to the date field's showPicker() fix. Typing an exact
 * value (e.g. correcting to 08:07) still works; the menu is just a quick pick.
 * Rendered via a portal so it isn't clipped by the admin__card's
 * `overflow: hidden` or the edit modal's bounds.
 */
function TimeField({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (next: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [menuRect, setMenuRect] = useState<{ top: number; left: number; width: number } | null>(
    null,
  );
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  function openMenu() {
    const el = inputRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setMenuRect({ top: r.bottom + 6, left: r.left, width: r.width });
    setOpen(true);
  }

  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: globalThis.MouseEvent) {
      const target = e.target as Node;
      if (wrapRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    function onReposition() {
      const el = inputRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      setMenuRect({ top: r.bottom + 6, left: r.left, width: r.width });
    }
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onReposition, true);
    window.addEventListener('resize', onReposition);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onReposition, true);
      window.removeEventListener('resize', onReposition);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const idx = nearestTimeOption(value);
    const el = menuRef.current?.children[idx] as HTMLElement | undefined;
    el?.scrollIntoView({ block: 'center' });
  }, [open, value]);

  return (
    <div className="admin__field admin__time-field" ref={wrapRef}>
      <label className="admin__field-label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        ref={inputRef}
        className="admin__input"
        type="text"
        inputMode="numeric"
        placeholder="HH:MM"
        autoComplete="off"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onClick={openMenu}
        onFocus={openMenu}
      />
      {open && menuRect
        ? createPortal(
            <div
              ref={menuRef}
              className="admin__time-menu"
              style={{ top: menuRect.top, left: menuRect.left, width: menuRect.width }}
              role="listbox"
            >
              {TIME_OPTIONS.map((t) => (
                <button
                  key={t}
                  type="button"
                  role="option"
                  aria-selected={t === value}
                  className={
                    t === value ? 'admin__time-option admin__time-option--active' : 'admin__time-option'
                  }
                  onClick={() => {
                    onChange(t);
                    setOpen(false);
                  }}
                >
                  {t}
                </button>
              ))}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

export function ManualLogPage() {
  const { version } = useOrgScope();
  const toast = useToast();
  const [tick, setTick] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [editing, setEditing] = useState<TimeEntry | null>(null);
  const [pendingDelete, setPendingDelete] = useState<TimeEntry | null>(null);
  const [deleting, setDeleting] = useState(false);
  const refresh = () => setTick((n) => n + 1);

  useEffect(() => {
    let active = true;
    setLoading(true);
    Promise.all([loadUsers(), loadTimeEntries()])
      .then(() => active && (setLoadError(''), setLoading(false), refresh()))
      .catch((e) => active && (setLoadError(String(e.message ?? e)), setLoading(false)));
    return () => {
      active = false;
    };
  }, [version]);

  // Only kiosk users (role 'staff', shown as "Kiosk Staff" — see ROLE_LABEL in
  // adminStore.ts) actually clock in/out via the kiosk. Office staff/admin/owner
  // are back-office accounts that never generate a kiosk shift, so they're not
  // valid picks for a manual clock-in/out correction.
  const staff = useMemo(
    () => getUsers().filter((u) => u.archivedAt === null && u.role === 'staff'),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [version, tick],
  );

  const [userId, setUserId] = useState('');
  const [date, setDate] = useState(todayISODate());
  const [timeOn, setTimeOn] = useState('08:00');
  const [timeOff, setTimeOff] = useState('16:30');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const recent = getManualTimeEntries();

  async function handleSave() {
    setError('');
    if (!userId) { setError('Choose who this shift is for.'); return; }
    if (!date) { setError('Choose a date.'); return; }
    if (!timeOn || !timeOff) { setError('Enter both time on and time off.'); return; }
    if (!TIME_FORMAT.test(timeOn) || !TIME_FORMAT.test(timeOff)) {
      setError('Enter times as HH:MM (24h).');
      return;
    }
    const clockIn = combine(date, timeOn);
    const clockOut = combine(date, timeOff);
    if (new Date(clockOut).getTime() <= new Date(clockIn).getTime()) {
      setError('Time off must be after time on.');
      return;
    }
    setSaving(true);
    try {
      await addManualTimeEntry({
        userId,
        jobId: null,
        workshopId: null,
        clockIn,
        clockOut,
      });
      refresh();
      // Reset the person so consecutive entries are deliberate.
      setUserId('');
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the manual entry.');
    } finally {
      setSaving(false);
    }
  }

  async function confirmDelete() {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      await archiveTimeEntry(pendingDelete.id);
      toast.success('Manual entry removed.');
      setPendingDelete(null);
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not remove the entry.');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div>
      <div className="admin__page-head">
        <div>
          <h1>Manual log</h1>
        </div>
      </div>

      <div className="admin__card" style={{ padding: '6px 26px 30px', maxWidth: 620 }}>
        <SelectField
          id="ml-user"
          label="Staff member"
          value={userId}
          onChange={(e) => setUserId(e.target.value)}
        >
          <option value="">Choose a person…</option>
          {staff.map((u) => (
            <option key={u.id} value={u.id}>{u.name}</option>
          ))}
        </SelectField>

        <LabelledInput
          id="ml-date"
          label="Date"
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
          onClick={openPicker}
        />

        <div className="admin__form-row">
          <TimeField id="ml-on" label="Time on (HH:MM)" value={timeOn} onChange={setTimeOn} />
          <TimeField id="ml-off" label="Time off (HH:MM)" value={timeOff} onChange={setTimeOff} />
        </div>

        {error ? <div className="admin__form-error">{error}</div> : null}

        <div style={{ marginTop: 26 }}>
          <Button variant="primary" onClick={handleSave} disabled={saving}>
            {saving ? 'Saving…' : 'Save manual entry'}
          </Button>
        </div>
      </div>

      <div className="admin__card">
        <table className="admin__table">
          <thead>
            <tr>
              <th>Staff</th>
              <th>Date</th>
              <th>On</th>
              <th>Off</th>
              <th>Flag</th>
              <th style={{ textAlign: 'right' }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {recent.length === 0 && (
              <tr>
                <td colSpan={6}>
                  <div className="admin__empty">
                    {loading ? 'Loading…' : loadError ? loadError : 'No manual entries logged yet.'}
                  </div>
                </td>
              </tr>
            )}
            {recent.map((t) => {
              const person = getUserById(t.userId);
              return (
                <tr key={t.id}>
                  <td><span className="admin__strong">{person?.name ?? 'Unknown'}</span></td>
                  <td><span className="admin__sub">{formatDate(t.clockIn)}</span></td>
                  <td><span className="opt-mono">{formatTime(t.clockIn)}</span></td>
                  <td><span className="opt-mono">{t.clockOut ? formatTime(t.clockOut) : '-'}</span></td>
                  <td><Badge tone="rose">Manually logged</Badge></td>
                  <td>
                    <div className="admin__actions">
                      <button
                        className="admin__link-btn admin__link-btn--sky"
                        onClick={() => setEditing(t)}
                      >
                        Edit
                      </button>
                      <button
                        className="admin__link-btn admin__link-btn--rose"
                        onClick={() => setPendingDelete(t)}
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {editing && (
        <EditEntryModal
          entry={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            toast.success('Manual entry updated.');
            refresh();
          }}
        />
      )}

      {pendingDelete && (
        <ConfirmDialog
          title="Remove manual entry?"
          message={`Remove the ${formatDate(pendingDelete.clockIn)} entry for ${getUserById(pendingDelete.userId)?.name ?? 'this person'}? It stays in the audit trail but no longer counts towards hours.`}
          confirmLabel="Remove"
          busy={deleting}
          onConfirm={confirmDelete}
          onCancel={() => setPendingDelete(null)}
        />
      )}
    </div>
  );
}

function EditEntryModal({
  entry,
  onClose,
  onSaved,
}: {
  entry: TimeEntry;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [date, setDate] = useState(isoToDateInput(entry.clockIn));
  const [timeOn, setTimeOn] = useState(isoToTimeInput(entry.clockIn));
  const [timeOff, setTimeOff] = useState(
    entry.clockOut ? isoToTimeInput(entry.clockOut) : '',
  );
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const person = getUserById(entry.userId);

  async function handleSave() {
    setError('');
    if (!date) { setError('Choose a date.'); return; }
    if (!timeOn) { setError('Enter a time on.'); return; }
    if (!TIME_FORMAT.test(timeOn) || (timeOff && !TIME_FORMAT.test(timeOff))) {
      setError('Enter times as HH:MM (24h).');
      return;
    }
    const clockIn = combine(date, timeOn);
    const clockOut = timeOff ? combine(date, timeOff) : null;
    if (clockOut && new Date(clockOut).getTime() <= new Date(clockIn).getTime()) {
      setError('Time off must be after time on.');
      return;
    }
    setSaving(true);
    try {
      await updateTimeEntry(entry.id, {
        jobId: entry.jobId,
        workshopId: entry.workshopId,
        clockIn,
        clockOut,
      });
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update the entry.');
      setSaving(false);
    }
  }

  return (
    <Modal
      title="Edit manual entry"
      description={person ? `Shift for ${person.name}.` : undefined}
      onClose={onClose}
    >
      <LabelledInput
        id="edit-date"
        label="Date"
        type="date"
        value={date}
        onChange={(e) => setDate(e.target.value)}
        onClick={openPicker}
      />
      <div className="admin__form-row">
        <TimeField id="edit-on" label="Time on (HH:MM)" value={timeOn} onChange={setTimeOn} />
        <TimeField id="edit-off" label="Time off (HH:MM)" value={timeOff} onChange={setTimeOff} />
      </div>

      {error ? <div className="admin__form-error">{error}</div> : null}

      <div className="admin__modal-actions">
        <Button variant="ghost" fullWidth onClick={onClose} disabled={saving}>Cancel</Button>
        <Button variant="primary" fullWidth onClick={handleSave} disabled={saving}>
          {saving ? 'Saving…' : 'Save changes'}
        </Button>
      </div>
    </Modal>
  );
}
