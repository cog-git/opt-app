import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { Logo, Tile } from '@opt/ui';
import { ClockIcon, ListIcon } from '../icons';
import { getUsers, isClockOnly } from '../kiosk/store';
import { SyncBadge } from '../kiosk/SyncBadge';
import { getSession, getKioskSession, getKioskOnFloor, listWorkshops, type KioskOnFloorStaff } from '../api';
import './kiosk.css';

/** Display shape the "on the floor now" strip renders, whichever source fed it. */
interface FloorEntry {
  id: string;
  name: string;
  initials: string;
  clockedInAt: string | null;
}

function deriveInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return parts.slice(0, 2).map((p) => p[0]?.toUpperCase() ?? '').join('') || '?';
}

function toFloorEntry(s: KioskOnFloorStaff): FloorEntry {
  return { id: s.userId, name: s.displayName, initials: deriveInitials(s.displayName), clockedInAt: s.clockInAt };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function liveTime(): { date: string; time: string } {
  const now = new Date();
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const date = `${days[now.getDay()]} ${now.getDate()} ${months[now.getMonth()]}`;
  const time = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
  return { date, time };
}

/**
 * Kiosk home screen.
 * Two big flat action tiles + live "On the floor now" strip.
 * Tiles navigate to the kiosk sub-flow.
 */
export function KioskPage() {
  const navigate = useNavigate();
  const [{ date, time }, setClock] = useState(liveTime);
  const [users, setUsers] = useState(() => getUsers());
  const session = getSession();
  const kioskSession = getKioskSession();
  const orgName = session?.tenant.org ?? kioskSession?.tenant.org ?? 'Acme Farm Group';
  const [workshopName, setWorkshopName] = useState('Workshop');
  // null until the first successful fetch — while null we fall back to the
  // local offline-first store so an unpaired/offline kiosk still shows something.
  const [remoteOnFloor, setRemoteOnFloor] = useState<FloorEntry[] | null>(null);

  // Update clock every 30 s
  useEffect(() => {
    const id = setInterval(() => setClock(liveTime()), 30_000);
    return () => clearInterval(id);
  }, []);

  // Refresh floor strip when we arrive (users may have changed state in sub-flow)
  useEffect(() => {
    setUsers([...getUsers()]);
  }, []);

  // Pull this organisation's first workshop name so the header reflects the
  // org that's actually signed in, not a hardcoded placeholder. Offline
  // kiosks (no session) keep the generic label.
  useEffect(() => {
    if (!session) return;
    listWorkshops()
      .then((workshops) => {
        if (workshops[0]) setWorkshopName(workshops[0].name);
      })
      .catch(() => {
        // keep the placeholder
      });
  }, [session]);

  // "On the floor now" used to be read purely from the local mock store, which
  // is identical (and shared) across every tenant — that's the actual bug
  // behind orgs seeing each other's staff. When there's a session, pull the
  // real, tenant-scoped list from the API instead and poll it so clock-ins/outs
  // happening on other screens in this org show up here too. Any failure
  // (offline, expired token) just keeps whatever we last had / the local list.
  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    function refresh() {
      getKioskOnFloor()
        .then((staff) => {
          if (!cancelled) setRemoteOnFloor(staff.map(toFloorEntry));
        })
        .catch(() => {
          // keep whatever we last had
        });
    }
    refresh();
    const id = setInterval(refresh, 30_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [session]);

  const localOnFloor: FloorEntry[] = users
    .filter((u) => u.clockedIn)
    .map((u) => ({ id: u.id, name: u.name, initials: u.initials, clockedInAt: u.clockedInAt }));
  const onFloor = remoteOnFloor ?? localOnFloor;
  const clockOnly = isClockOnly();

  return (
    <div className="kiosk">
      <header className="kiosk__top">
        <Logo color="var(--flora-deep)" height={32} />
        <div className="kiosk__ws">
          <b>{workshopName}</b>
          <span>{orgName}</span>
        </div>
        <div className="kiosk__topright">
          <div className="kiosk__clock">
            <small>{date}</small>
            <span className="opt-mono">{time}</span>
          </div>
          {!session && !kioskSession && (
            <button className="kiosk__exit" onClick={() => navigate('/kiosk/pair')}>
              Pair this device
            </button>
          )}
          <button className="kiosk__exit" onClick={() => navigate('/admin')}>
            Admin console
          </button>
        </div>
      </header>

      <div className={`kiosk__tiles${clockOnly ? ' kiosk__tiles--single' : ''}`}>
        <Tile
          tone="flora"
          title="Clock In / Out"
          subtitle="Tap to start or end your day"
          icon={<ClockIcon stroke="var(--ink)" />}
          onClick={() => navigate('/kiosk/verify')}
        />
        {!clockOnly && (
          <Tile
            tone="sky"
            title="Job List"
            subtitle="Pick a job to work on"
            icon={<ListIcon stroke="var(--ink)" />}
            onClick={() => navigate('/kiosk/jobs')}
          />
        )}
      </div>

      <section className="kiosk__floor">
        <div className="h">
          <b>On the floor now</b>
          <span>{onFloor.length} clocked in</span>
        </div>
        <div className="kiosk__chips">
          {onFloor.length === 0 && (
            <div style={{ color: 'var(--muted)', fontSize: 15, fontWeight: 500 }}>
              Nobody clocked in yet
            </div>
          )}
          {onFloor.map((u) => (
            <div key={u.id} className="kiosk__chip">
              <div className="kiosk__av">{u.initials}</div>
              <div className="kiosk__nm">
                <b>{u.name}</b>
                <span>
                  {u.clockedInAt
                    ? `in since ${new Date(u.clockedInAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`
                    : 'clocked in'}
                </span>
              </div>
              <div className="kiosk__pdot" />
            </div>
          ))}
        </div>
      </section>

      <div className="kiosk__spacer" />
      <footer className="kiosk__foot">
        <SyncBadge />
      </footer>
    </div>
  );
}
