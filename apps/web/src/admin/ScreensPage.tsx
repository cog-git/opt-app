/**
 * Kiosks page — reached from the sidebar's "Kiosks" link. Each kiosk device
 * carries a server-generated device token (never chosen by the operator) and
 * can be tied to a workshop. Archive/restore is soft; every action writes to
 * the activity log via the store.
 */

import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import QRCode from 'qrcode';
import { Button } from '@opt/ui';
import {
  getScreens,
  loadScreens,
  addScreen,
  updateScreen,
  archiveScreen,
  restoreScreen,
  getWorkshops,
  loadWorkshops,
  getWorkshopById,
  getCurrentOrg,
} from './adminStore';
import type { Screen } from './adminStore';
import { requestScreenPairingCode } from '../api';
import { Badge, Modal, ConfirmDialog, SelectField } from './components';
import { PlusIcon } from './adminIcons';
import { useOrgScope } from './AdminLayout';
import { useToast } from './toast';

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function ScreensPage() {
  const { version } = useOrgScope();
  const navigate = useNavigate();
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const [addOpen, setAddOpen] = useState(() => searchParams.get('new') === '1');
  const [editing, setEditing] = useState<Screen | null>(null);
  const [query, setQuery] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [pendingArchive, setPendingArchive] = useState<Screen | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [pairing, setPairing] = useState<Screen | null>(null);
  const [tick, setTick] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const refresh = () => setTick((n) => n + 1);

  useEffect(() => {
    let active = true;
    setLoading(true);
    Promise.all([loadScreens(), loadWorkshops()])
      .then(() => active && (setError(''), setLoading(false), refresh()))
      .catch((e) => active && (setError(String(e.message ?? e)), setLoading(false)));
    return () => {
      active = false;
    };
  }, [version]);

  // "Add a kiosk" in the sidebar links here with ?new=1 to open the register
  // modal straight away, even if this page is already mounted.
  useEffect(() => {
    if (searchParams.get('new') === '1') {
      setAddOpen(true);
      setSearchParams((params) => {
        params.delete('new');
        return params;
      }, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  void tick;
  const showWorkshops = getCurrentOrg().tier !== 'clockin';
  const all = getScreens();
  const q = query.trim().toLowerCase();
  const visible = all
    .filter((s) => (showArchived ? true : s.archivedAt === null))
    .filter((s) => !q || s.name.toLowerCase().includes(q));

  async function confirmArchive() {
    if (!pendingArchive) return;
    setArchiving(true);
    try {
      await archiveScreen(pendingArchive.id);
      toast.success(`Archived ${pendingArchive.name}.`);
      setPendingArchive(null);
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not archive the kiosk.');
    } finally {
      setArchiving(false);
    }
  }

  async function handleRestore(s: Screen) {
    try {
      await restoreScreen(s.id);
      toast.success(`Restored ${s.name}.`);
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not restore the kiosk.');
    }
  }

  return (
    <div>
      <div className="admin__page-head">
        <div>
          <h1>Kiosks</h1>
        </div>
        <div style={{ display: 'flex', gap: 10 }}>
          <Button variant="ghost" onClick={() => navigate('/kiosk')}>
            Open kiosk on this device
          </Button>
          <Button variant="primary" onClick={() => setAddOpen(true)} style={{ gap: 8 }}>
            <PlusIcon stroke="var(--ink)" />
            Add a kiosk
          </Button>
        </div>
      </div>

      <div className="admin__toolbar">
        <input
          className="admin__search"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search kiosks"
          aria-label="Search kiosks"
        />
        <label className="admin__toggle">
          <input
            type="checkbox"
            checked={showArchived}
            onChange={(e) => setShowArchived(e.target.checked)}
          />
          Show archived
        </label>
      </div>

      <div className="admin__card">
        <table className="admin__table">
          <thead>
            <tr>
              <th>Name</th>
              {showWorkshops && <th>Workshop</th>}
              <th>Last seen</th>
              <th>Status</th>
              <th style={{ textAlign: 'right' }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {visible.length === 0 && (
              <tr>
                <td colSpan={showWorkshops ? 5 : 4}>
                  <div className="admin__empty">
                    {loading
                      ? 'Loading kiosks…'
                      : error
                        ? error
                        : q
                          ? 'No kiosks match your search.'
                          : 'No kiosks set up yet.'}
                  </div>
                </td>
              </tr>
            )}
            {visible.map((s) => {
              const archived = s.archivedAt !== null;
              const workshop = s.workshopId ? getWorkshopById(s.workshopId) : undefined;
              return (
                <tr key={s.id} className={archived ? 'is-archived' : undefined}>
                  <td><span className="admin__strong">{s.name}</span></td>
                  {showWorkshops && <td><span className="admin__sub">{workshop?.name ?? '—'}</span></td>}
                  <td><span className="admin__sub">{s.lastSeenAt ? formatDateTime(s.lastSeenAt) : 'Never'}</span></td>
                  <td>
                    {archived ? (
                      <Badge tone="rose">Archived</Badge>
                    ) : (
                      <Badge tone="flora">Active</Badge>
                    )}
                  </td>
                  <td>
                    <div className="admin__actions">
                      {archived ? (
                        <button
                          className="admin__link-btn admin__link-btn--sky"
                          onClick={() => handleRestore(s)}
                        >
                          Restore
                        </button>
                      ) : (
                        <>
                          <button
                            className="admin__link-btn admin__link-btn--sky"
                            onClick={() => setPairing(s)}
                          >
                            Pair kiosk
                          </button>
                          <button
                            className="admin__link-btn admin__link-btn--sky"
                            onClick={() => setEditing(s)}
                          >
                            Edit
                          </button>
                          <button
                            className="admin__link-btn admin__link-btn--rose"
                            onClick={() => setPendingArchive(s)}
                          >
                            Archive
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {addOpen && (
        <ScreenModal
          onClose={() => setAddOpen(false)}
          onSaved={(name) => {
            setAddOpen(false);
            toast.success(`Added ${name}.`);
            refresh();
          }}
        />
      )}

      {editing && (
        <ScreenModal
          screen={editing}
          onClose={() => setEditing(null)}
          onSaved={(name) => {
            setEditing(null);
            toast.success(`Updated ${name}.`);
            refresh();
          }}
        />
      )}

      {pendingArchive && (
        <ConfirmDialog
          title="Archive kiosk?"
          message={`Archive ${pendingArchive.name}? It can be restored later.`}
          confirmLabel="Archive"
          busy={archiving}
          onConfirm={confirmArchive}
          onCancel={() => setPendingArchive(null)}
        />
      )}

      {pairing && <PairingModal screen={pairing} onClose={() => setPairing(null)} />}
    </div>
  );
}

// ── Pairing ──────────────────────────────────────────────────────────────────

function PairingModal({ screen, onClose }: { screen: Screen; onClose: () => void }) {
  const [code, setCode] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [remaining, setRemaining] = useState(0);
  const generation = useRef(0);

  async function generate() {
    const gen = ++generation.current;
    setError('');
    setCode(null);
    setQrDataUrl(null);
    try {
      const pairing = await requestScreenPairingCode(screen.id);
      if (gen !== generation.current) return;
      setCode(pairing.code);
      setExpiresAt(pairing.expiresAt);
      // Encode a full URL (not the bare code) so scanning with any phone
      // camera opens the kiosk pairing page with the code pre-filled,
      // instead of just showing plain text with nothing to tap.
      const pairingUrl = `${window.location.origin}/kiosk/pair?code=${encodeURIComponent(pairing.code)}`;
      const dataUrl = await QRCode.toDataURL(pairingUrl, { width: 220, margin: 1 });
      if (gen !== generation.current) return;
      setQrDataUrl(dataUrl);
    } catch (e) {
      if (gen === generation.current) {
        setError(e instanceof Error ? e.message : 'Could not generate a pairing code.');
      }
    }
  }

  useEffect(() => {
    generate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen.id]);

  useEffect(() => {
    if (!expiresAt) return;
    const tick = () => setRemaining(Math.max(0, Math.round((new Date(expiresAt).getTime() - Date.now()) / 1000)));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [expiresAt]);

  const expired = expiresAt !== null && remaining <= 0;
  const minutes = String(Math.floor(remaining / 60)).padStart(2, '0');
  const seconds = String(remaining % 60).padStart(2, '0');

  return (
    <Modal
      title={`Pair ${screen.name}`}
      description="Scan this with the kiosk's camera, or type the code into it manually. The code expires soon and can only be used once."
      onClose={onClose}
    >
      {error ? (
        <div className="admin__form-error">{error}</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
          {qrDataUrl && !expired ? (
            <img src={qrDataUrl} alt={`Pairing QR code for ${screen.name}`} width={220} height={220} />
          ) : (
            <div style={{ width: 220, height: 220 }} className="admin__empty" />
          )}
          <div className="opt-mono admin__strong" style={{ fontSize: '1.4rem', letterSpacing: '0.15em' }}>
            {code ?? '········'}
          </div>
          <div className="admin__sub">
            {expired ? 'This code has expired.' : code ? `Expires in ${minutes}:${seconds}` : 'Generating…'}
          </div>
        </div>
      )}

      <div className="admin__modal-actions">
        <Button variant="ghost" fullWidth onClick={onClose}>Close</Button>
        <Button variant="primary" fullWidth onClick={generate}>
          Generate new code
        </Button>
      </div>
    </Modal>
  );
}

// ── Modal ────────────────────────────────────────────────────────────────────

function ScreenModal({
  screen,
  onClose,
  onSaved,
}: {
  screen?: Screen;
  onClose: () => void;
  onSaved: (name: string) => void;
}) {
  const editing = Boolean(screen);
  const showWorkshop = getCurrentOrg().tier !== 'clockin';
  const [name, setName] = useState(screen?.name ?? '');
  const [workshopId, setWorkshopId] = useState(screen?.workshopId ?? '');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const workshopOptions = getWorkshops().filter((w) => w.archivedAt === null);

  async function handleSave() {
    const n = name.trim();
    if (!n) {
      setError('Give the kiosk a name.');
      return;
    }
    setSaving(true);
    try {
      if (screen) {
        await updateScreen(screen.id, { name: n, workshopId: workshopId || null });
      } else {
        await addScreen({ name: n, workshopId: workshopId || null });
      }
      onSaved(n);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the kiosk.');
      setSaving(false);
    }
  }

  return (
    <Modal
      title={editing ? 'Edit kiosk' : 'Add a kiosk'}
      description={
        showWorkshop
          ? 'Name the kiosk device and optionally tie it to a workshop. The device token is generated automatically.'
          : 'Name the kiosk device. The device token is generated automatically.'
      }
      onClose={onClose}
    >
      <div className="admin__field">
        <label className="admin__field-label" htmlFor="screen-name">Kiosk name</label>
        <input
          id="screen-name"
          className="admin__input"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Fabrication Kiosk"
          autoFocus
        />
      </div>

      {showWorkshop && (
        <SelectField
          label="Workshop (optional)"
          id="screen-workshop"
          value={workshopId}
          onChange={(e) => setWorkshopId(e.target.value)}
        >
          <option value="">No workshop</option>
          {workshopOptions.map((w) => (
            <option key={w.id} value={w.id}>{w.name}</option>
          ))}
        </SelectField>
      )}

      {error ? <div className="admin__form-error">{error}</div> : null}

      <div className="admin__modal-actions">
        <Button variant="ghost" fullWidth onClick={onClose} disabled={saving}>Cancel</Button>
        <Button variant="primary" fullWidth onClick={handleSave} disabled={saving}>
          {saving ? 'Saving…' : editing ? 'Save changes' : 'Add kiosk'}
        </Button>
      </div>
    </Modal>
  );
}
