import { useEffect, useRef, useState } from 'react';
import {
  Asleep,
  CheckmarkOutline,
  Grid,
  Light,
  ListChecked,
  Logout,
  Notification,
  NotificationNew,
  SettingsAdjust,
  SidePanelClose,
  SidePanelOpen,
  UserMultiple,
  VolumeMute,
  VolumeUp,
  WarningAlt,
  ErrorOutline,
} from './ico';
import { useNow, type Link } from '../hooks';

export type Screen = 'accounts' | 'positions' | 'grid' | 'rules';

type Icon = typeof Grid;

export const SCREENS: { id: Screen; label: string; hint: string; icon: Icon; adminOnly?: boolean }[] = [
  { id: 'accounts', label: 'Accounts', hint: 'Logins, live feeds and funds', icon: UserMultiple },
  { id: 'positions', label: 'Positions & SL', hint: 'Open positions beside the order book', icon: ListChecked },
  { id: 'grid', label: 'All accounts', hint: 'Day MTM and four accounts on one screen', icon: Grid },
  { id: 'rules', label: 'SL rules', hint: 'Where each stop-loss should sit', icon: SettingsAdjust, adminOnly: true },
];

const RAIL_PREF = 'slg.rail';

export function useRail() {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(RAIL_PREF) !== 'closed';
    } catch {
      return true;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(RAIL_PREF, open ? 'open' : 'closed');
    } catch {
      /* storage blocked */
    }
  }, [open]);
  return [open, () => setOpen((v) => !v)] as const;
}

interface SidebarProps {
  screen: Screen;
  onScreen: (s: Screen) => void;
  open: boolean;
  onToggle: () => void;
  admin: boolean;
  username: string;
  badges: Partial<Record<Screen, { n: number; tone: 'bad' | 'warn' }>>;
  onLogout: () => void;
}

export interface DeskSummary {
  live: number;
  total: number;
  problems: number;
  mtm: number | null;
}

const fmtMtm = (v: number) => `${v < 0 ? '−' : '+'}₹${Math.abs(v).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;

export function Sidebar({ screen, onScreen, open, onToggle, admin, username, badges, onLogout, summary }: SidebarProps & { summary: DeskSummary }) {
  const allLive = summary.total > 0 && summary.live === summary.total;
  return (
    <aside className={`rail${open ? '' : ' rail--closed'}`} aria-label="Desk">
      <div className="rail__brand">
        <span className="rail__logo" aria-hidden="true">
          <svg viewBox="0 0 20 20" width="16" height="16"><path d="M3 14.5 8 9.5l3 3L17 6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </span>
        <span className="rail__name">
          <b>RMS Desk</b>
          <small>Stop-loss monitor</small>
        </span>
        <button type="button" className="rail__toggle" onClick={onToggle} title={open ? 'Collapse the sidebar' : 'Expand the sidebar'} aria-label={open ? 'Collapse the sidebar' : 'Expand the sidebar'} aria-expanded={open}>
          {open ? <SidePanelClose size={16} aria-hidden="true" /> : <SidePanelOpen size={16} aria-hidden="true" />}
        </button>
      </div>
      <nav className="rail__nav" aria-label="Screens">
        <span className="rail__section">Monitor</span>
        {SCREENS.filter((s) => admin || !s.adminOnly).map((s) => {
          const Icon = s.icon;
          const b = badges[s.id];
          return (
            <button
              key={s.id}
              type="button"
              className="rail__item"
              aria-label={s.label}
              aria-current={screen === s.id ? 'page' : undefined}
              onClick={() => onScreen(s.id)}
              title={open ? s.hint : `${s.label}: ${s.hint}`}
            >
              <Icon size={18} aria-hidden="true" />
              <span className="rail__label">{s.label}</span>
              {b && b.n > 0 && <span className={`rail__badge rail__badge--${b.tone}`}>{b.n}</span>}
            </button>
          );
        })}
      </nav>
      <div className="rail__summary" aria-label="Desk now">
        <span className="rail__section">Desk now</span>
        <dl>
          <div>
            <dt>Accounts live</dt>
            <dd className={`num ${allLive ? 'is-up' : 'is-down'}`}>{summary.live}/{summary.total}</dd>
          </div>
          <div>
            <dt>Open problems</dt>
            <dd className={`num ${summary.problems ? 'is-down' : 'is-up'}`}>{summary.problems}</dd>
          </div>
          <div>
            <dt>Day MTM</dt>
            <dd className={`num ${summary.mtm == null ? '' : summary.mtm >= 0 ? 'is-up' : 'is-down'}`}>{summary.mtm == null ? '–' : fmtMtm(summary.mtm)}</dd>
          </div>
        </dl>
      </div>
      <div className="rail__foot">
        <span className="rail__avatar" aria-hidden="true">{username.slice(0, 1).toUpperCase()}</span>
        <span className="rail__who">
          <b>{username}</b>
          <small>{admin ? 'Administrator' : 'Client'}</small>
        </span>
        <button type="button" className="rail__out" onClick={onLogout} title="Sign out" aria-label="Sign out">
          <Logout size={16} aria-hidden="true" />
        </button>
      </div>
    </aside>
  );
}

const IST = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour12: false, weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });

function istClock(now: number) {
  const f = IST.formatToParts(new Date(now));
  const g = (t: string) => f.find((x) => x.type === t)?.value ?? '';
  const h = Number(g('hour')) % 24;
  const m = Number(g('minute'));
  const weekend = g('weekday') === 'Sat' || g('weekday') === 'Sun';
  const mins = h * 60 + m;
  const open = !weekend && mins >= 555 && mins < 930;
  return { text: `${g('hour')}:${g('minute')}:${g('second')}`, open };
}

export interface Alert {
  key: string;
  level: 'bad' | 'warn';
  who: string;
  text: string;
  go: () => void;
}

interface TopBarProps {
  screen: Screen;
  onScreen: (s: Screen) => void;
  admin: boolean;
  alerts: Alert[];
  sound: boolean;
  onSound: () => void;
  dark: boolean;
  onDark: () => void;
}

export function TopBar({ screen, onScreen, admin, alerts, sound, onSound, dark, onDark }: TopBarProps) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);
  const bad = alerts.filter((a) => a.level === 'bad').length;
  const BellIcon = alerts.length ? NotificationNew : Notification;

  return (
    <header className="top">
      <h1 id="desk-screen" className="sr-only">{SCREENS.find((item) => item.id === screen)?.label}</h1>
      <nav className="workspace-tabs" aria-label="Workspace">
        {SCREENS.filter((item) => admin || !item.adminOnly).map(({ id, label, hint, icon: Icon }) => (
          <button key={id} type="button" className="workspace-tab" aria-current={screen === id ? 'page' : undefined} title={hint} onClick={() => onScreen(id)}>
            <Icon size={16} aria-hidden="true" />
            {label}
          </button>
        ))}
      </nav>
      <div className="top__right">
        <div className="top__alerts" ref={box}>
          <button type="button" className={`iconbtn${alerts.length ? ' has-alerts' : ''}`} onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-label={`${alerts.length} alerts`} title="Alerts">
            <BellIcon size={20} aria-hidden="true" />
            {alerts.length > 0 && <span className={`iconbtn__count${bad ? ' is-bad' : ''}`}>{alerts.length}</span>}
          </button>
          {open && (
            <div className="alerts" role="dialog" aria-label="Alerts">
              <div className="alerts__head">
                <b>Alerts</b>
                <span>{alerts.length ? `${alerts.length} need${alerts.length === 1 ? 's' : ''} attention` : 'Nothing needs attention'}</span>
              </div>
              {alerts.length === 0 ? (
                <div className="alerts__empty">
                  <CheckmarkOutline size={20} aria-hidden="true" />
                  Every account is connected and every position has a correct stop-loss.
                </div>
              ) : (
                <ul className="alerts__list">
                  {alerts.map((a) => (
                    <li key={a.key}>
                      <button
                        type="button"
                        className={`alerts__item alerts__item--${a.level}`}
                        onClick={() => {
                          setOpen(false);
                          a.go();
                        }}
                      >
                        {a.level === 'bad' ? <ErrorOutline size={16} aria-hidden="true" /> : <WarningAlt size={16} aria-hidden="true" />}
                        <span>
                          <small>{a.who}</small>
                          {a.text}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
        <button type="button" className="iconbtn" onClick={onSound} aria-pressed={sound} title={sound ? 'Alert sound on' : 'Alert sound off'} aria-label="Alert sound">
          {sound ? <VolumeUp size={20} aria-hidden="true" /> : <VolumeMute size={20} aria-hidden="true" />}
        </button>
        <button type="button" className="iconbtn" onClick={onDark} title={dark ? 'Light theme' : 'Dark theme'} aria-label="Switch theme">
          {dark ? <Light size={20} aria-hidden="true" /> : <Asleep size={20} aria-hidden="true" />}
        </button>
      </div>
    </header>
  );
}

/**
 * The status bar, as in VS Code: a thin strip along the bottom. Left, the state of the desk (server link,
 * problems, accounts); right, the figures that move (day MTM, market and clock). Each item is a button
 * that takes you to where it is explained.
 */
export function StatusBar({ link, bad, warn, live, total, mtm, onProblems, onAccounts, onMtm }: {
  link: Link;
  bad: number;
  warn: number;
  live: number;
  total: number;
  mtm: number | null;
  onProblems: () => void;
  onAccounts: () => void;
  onMtm: () => void;
}) {
  const now = useNow(1000);
  const clock = istClock(now);
  const down = link !== 'live';
  return (
    <footer className={`sbar${down ? ' sbar--down' : ''}`} role="status" aria-label="Desk status">
      <span className="sbar__item sbar__link" title={down ? 'Connection to the desk server is down' : 'Connected to the desk server'}>
        <i aria-hidden="true" />
        {link === 'live' ? 'Live' : link === 'connecting' ? 'Connecting…' : 'Reconnecting…'}
      </span>
      <button type="button" className="sbar__item" onClick={onProblems} title="Positions with a stop-loss problem, and warnings">
        <ErrorOutline size={14} aria-hidden="true" />
        <span className="num">{bad}</span>
        <WarningAlt size={14} aria-hidden="true" />
        <span className="num">{warn}</span>
      </button>
      <button type="button" className="sbar__item sbar__accounts" onClick={onAccounts} title="Accounts signed in and reporting">
        <UserMultiple size={14} aria-hidden="true" />
        <span className="num">{live}/{total}</span> live
      </button>
      <span className="sbar__spacer" />
      <button type="button" className="sbar__item sbar__mtm" onClick={onMtm} title="Day MTM across all accounts">
        MTM <span className="num">{mtm == null ? '–' : `${mtm < 0 ? '−' : '+'}₹${Math.abs(mtm).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`}</span>
      </button>
      <span className="sbar__item sbar__market" title="NSE trades 09:15 to 15:30 IST">
        <i className={`sbar__mkt${clock.open ? ' is-open' : ''}`} aria-hidden="true" />
        {clock.open ? 'Market open' : 'Market closed'}
      </span>
      <span className="sbar__item num">{clock.text} IST</span>
    </footer>
  );
}
