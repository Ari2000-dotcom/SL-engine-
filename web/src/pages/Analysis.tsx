import { useMemo, useState, type ReactNode } from 'react';
import { Activity, AlertTriangle, ShieldCheck, Timer, Zap } from 'lucide-react';
import { BROKER_NAME, fmtDuration, fmtInt } from '../format';
import { useFlowRows, type FlowRow } from './Flow';
import type { Page } from '../components/Shell';
import type { Incident, StateView } from '../types';
import { ContractLabel } from '../components/Contract';

interface Props {
  view: StateView;
  now: number;
  token: string;
  onAuthLost: () => void;
  onNav: (p: Page) => void;
}

/** Seconds a row has spent without a stop: the real gap, or the running wait if none is placed yet. */
const delayOf = (r: FlowRow, now: number): number | null => {
  if (r.closed) return null;
  if (r.stop) return r.gapSecs !== null && r.gapSecs >= 0 ? r.gapSecs : 0;
  return (now - r.fillTs) / 1000;
};

const IST_SHIFT = 5.5 * 3600 * 1000;
const SLOTS = Array.from({ length: 14 }, (_, i) => 9 * 60 + i * 30); // 09:00 .. 15:30
const slotOf = (ts: number): number => {
  const d = new Date(ts + IST_SHIFT);
  const mins = d.getUTCHours() * 60 + d.getUTCMinutes();
  return Math.min(SLOTS.length - 1, Math.max(0, Math.floor((mins - SLOTS[0]) / 30)));
};
const slotLabel = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

export function Tile({ icon, tone, label, value, hint }: { icon: ReactNode; tone: string; label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="an-tile">
      <span className={`an-tile__icon an-tile__icon--${tone}`} aria-hidden="true">{icon}</span>
      <div>
        <small>{label}</small>
        <b className="num">{value}</b>
        {hint && <em>{hint}</em>}
      </div>
    </div>
  );
}

function Panel({ title, sub, actions, children, className = '' }: { title: string; sub?: string; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`core an-panel ${className}`}>
      <header className="an-panel__head">
        <div>
          <h2>{title}</h2>
          {sub && <p>{sub}</p>}
        </div>
        {actions}
      </header>
      {children}
    </section>
  );
}

function Heatmap({ rows, accounts, now }: { rows: FlowRow[]; accounts: StateView['accounts']; now: number }) {
  const grid = useMemo(() => {
    const out = new Map<string, { worst: number; n: number }[]>();
    for (const a of accounts) out.set(a.account_id, SLOTS.map(() => ({ worst: -1, n: 0 })));
    for (const r of rows) {
      const cells = out.get(r.accountId);
      if (!cells || r.closed) continue; // exits owe no stop, so they say nothing about delay
      const c = cells[slotOf(r.fillTs)];
      c.n += 1;
      c.worst = Math.max(c.worst, delayOf(r, now) ?? 0);
    }
    return out;
  }, [rows, accounts, now]);
  const level = (c: { worst: number; n: number }) => (c.n === 0 ? 0 : c.worst <= 3 ? 1 : c.worst <= 10 ? 2 : c.worst <= 60 ? 3 : 4);
  return (
    <div className="an-heat" role="img" aria-label="Worst time to stop-loss by account and half hour">
      {accounts.map((a) => (
        <div className="an-heat__row" key={a.account_id}>
          <span className="an-heat__name" title={a.account_id}>{BROKER_NAME[a.broker]}</span>
          {grid.get(a.account_id)!.map((c, i) => (
            <i key={i} className={`an-heat__cell l${level(c)}`} title={c.n === 0 ? `${slotLabel(SLOTS[i])}: no executions` : `${slotLabel(SLOTS[i])}: ${c.n} executed, worst ${fmtDuration(c.worst)} to SL`} />
          ))}
        </div>
      ))}
      <div className="an-heat__row an-heat__axis">
        <span className="an-heat__name" />
        {SLOTS.map((m, i) => (
          <small key={m}>{i % 2 === 0 ? slotLabel(m) : ''}</small>
        ))}
      </div>
      <div className="an-legend">
        <span>Faster</span>
        {[1, 2, 3, 4].map((l) => <i key={l} className={`an-heat__cell l${l}`} />)}
        <span>Slower (over 1 min)</span>
      </div>
    </div>
  );
}

export function Donut({ totals }: { totals: StateView['totals'] }) {
  const parts = [
    { key: 'Protected', n: totals.green, color: 'var(--green)' },
    { key: 'Needs review', n: totals.amber, color: 'var(--amber)' },
    { key: 'Unprotected', n: totals.red, color: 'var(--red)' },
    { key: 'Waiting', n: totals.grey, color: 'var(--surface-3)' },
  ];
  const sum = parts.reduce((s, p) => s + p.n, 0);
  const R = 52;
  const C = 2 * Math.PI * R;
  let offset = 0;
  return (
    <div className="an-donut">
      <svg viewBox="0 0 140 140" width="150" height="150" role="img" aria-label={`${sum} open legs by stop-loss status`}>
        <circle cx="70" cy="70" r={R} fill="none" stroke="var(--surface-2)" strokeWidth="16" />
        {sum > 0 &&
          parts.map((p) => {
            const len = (p.n / sum) * C;
            const el = <circle key={p.key} cx="70" cy="70" r={R} fill="none" stroke={p.color} strokeWidth="16" strokeDasharray={`${Math.max(0, len - 1.5)} ${C}`} strokeDashoffset={-offset} transform="rotate(-90 70 70)" />;
            offset += len;
            return el;
          })}
        <text x="70" y="68" textAnchor="middle" className="an-donut__n">{fmtInt(sum)}</text>
        <text x="70" y="85" textAnchor="middle" className="an-donut__l">open legs</text>
      </svg>
      <ul>
        {parts.map((p) => (
          <li key={p.key}>
            <i style={{ background: p.color }} aria-hidden="true" />
            <span>{p.key}</span>
            <b className="num">{p.n}</b>
            <small className="num">{sum ? Math.round((p.n / sum) * 100) : 0}%</small>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Bars({ rows, now, mode }: { rows: FlowRow[]; now: number; mode: 'delay' | 'count' }) {
  const items = useMemo(() => {
    const by = new Map<string, { symbol: string; worst: number; n: number; waiting: boolean }>();
    for (const r of rows) {
      if (mode === 'delay' && r.closed) continue;
      const d = delayOf(r, now);
      const cur = by.get(r.entry.symbol) ?? { symbol: r.entry.symbol, worst: 0, n: 0, waiting: false };
      cur.n += 1;
      if (d !== null) cur.worst = Math.max(cur.worst, d);
      cur.waiting ||= !r.closed && !r.stop;
      by.set(r.entry.symbol, cur);
    }
    const list = [...by.values()].sort((a, b) => (mode === 'delay' ? b.worst - a.worst : b.n - a.n)).slice(0, 6);
    return list;
  }, [rows, now, mode]);
  const max = Math.max(1, ...items.map((i) => (mode === 'delay' ? i.worst : i.n)));
  if (items.length === 0) return <p className="acct__none">Nothing executed yet.</p>;
  return (
    <ul className="an-bars">
      {items.map((i) => {
        const v = mode === 'delay' ? i.worst : i.n;
        return (
          <li key={i.symbol}>
            <span className="an-bars__name" title={i.symbol}>{i.symbol}</span>
            <span className="an-bars__track"><i className={i.waiting ? 'is-waiting' : i.worst > 10 ? 'is-slow' : ''} style={{ width: `${Math.max(3, (v / max) * 100)}%` }} /></span>
            <b className="num">{mode === 'delay' ? fmtDuration(i.worst) : i.n}</b>
          </li>
        );
      })}
    </ul>
  );
}

function Alerts({ incidents, now, onNav }: { incidents: Incident[]; now: number; onNav: (p: Page) => void }) {
  const open = incidents.filter((i) => !i.resolved_at).slice(0, 4);
  return (
    <>
      {open.length === 0 ? (
        <p className="acct__none">No open stop-loss alerts.</p>
      ) : (
        <ul className="an-alerts">
          {open.map((i) => (
            <li key={i.id}>
              <span className="an-alerts__icon" aria-hidden="true"><AlertTriangle size={16} /></span>
              <span>
                <b><ContractLabel symbol={i.symbol} /></b>
                <small>{i.current_status.replace(/_/g, ' ').toLowerCase()} · {i.client_id}</small>
              </span>
              <em className="num">{fmtDuration((now - new Date(i.opened_at).getTime()) / 1000)}</em>
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="btn an-alerts__all" onClick={() => onNav('incidents')}>Review all alerts</button>
    </>
  );
}

export function Analysis({ view, now, token, onAuthLost, onNav }: Props) {
  const { rows, data, error, loading } = useFlowRows(view, token, onAuthLost);
  const [mode, setMode] = useState<'delay' | 'count'>('delay');

  const stats = useMemo(() => {
    const placed = rows.filter((r) => r.stop && r.gapSecs !== null && r.gapSecs >= 0);
    const avg = placed.length ? placed.reduce((s, r) => s + r.gapSecs!, 0) / placed.length : null;
    const slowest = rows.reduce<{ r: FlowRow; d: number } | null>((best, r) => {
      const d = delayOf(r, now);
      return d !== null && (best === null || d > best.d) ? { r, d } : best;
    }, null);
    const waiting = rows.filter((r) => !r.closed && !r.stop).length;
    const within = placed.length ? Math.round((placed.filter((r) => r.gapSecs! <= 10).length / placed.length) * 100) : null;
    return { avg, slowest, waiting, within, placed: placed.length };
  }, [rows, now]);

  if (loading && !data) return <div className="skeleton" aria-busy="true"><div style={{ height: '14rem' }} /></div>;
  if (error && !data) return <div className="banner banner--warn" role="alert"><span className="banner__text"><strong>Could not load orders.</strong> {error}</span></div>;

  return (
    <div className="an">
      <div className="an-tiles">
        <Tile icon={<Zap size={18} />} tone="blue" label="Executed today" value={fmtInt(rows.length)} hint={`${stats.placed} with a stop placed`} />
        <Tile icon={<Timer size={18} />} tone="green" label="Average time to SL" value={stats.avg === null ? '—' : fmtDuration(stats.avg)} hint={stats.within === null ? 'No stops placed yet' : `${stats.within}% within 10 s`} />
        <Tile icon={<Activity size={18} />} tone="amber" label="Slowest" value={stats.slowest ? fmtDuration(stats.slowest.d) : '—'} hint={stats.slowest?.r.entry.symbol} />
        <Tile icon={stats.waiting ? <AlertTriangle size={18} /> : <ShieldCheck size={18} />} tone={stats.waiting ? 'red' : 'green'} label="Waiting for SL now" value={stats.waiting} hint={stats.waiting ? 'Fills with no stop yet' : 'Every open fill has a stop'} />
      </div>

      <div className="an-grid">
        <Panel title="Time to stop-loss by hour" sub="Worst gap between execution and stop-loss, per account, in half-hour slots (IST)" className="an-grid__wide">
          {view.accounts.length === 0 ? <p className="acct__none">Connect a broker to see this.</p> : <Heatmap rows={rows} accounts={view.accounts} now={now} />}
        </Panel>
        <Panel title="Stop-loss coverage" sub="All open legs by status">
          <Donut totals={view.totals} />
        </Panel>
        <Panel
          title="Slowest instruments"
          sub={mode === 'delay' ? 'Longest wait for a stop-loss today' : 'Most executions today'}
          className="an-grid__wide"
          actions={
            <div className="seg" role="group" aria-label="Bar chart measure">
              <button type="button" aria-pressed={mode === 'delay'} onClick={() => setMode('delay')}>Delay</button>
              <button type="button" aria-pressed={mode === 'count'} onClick={() => setMode('count')}>Count</button>
            </div>
          }
        >
          <Bars rows={rows} now={now} mode={mode} />
        </Panel>
        <Panel title="Unusual activity" sub="Open stop-loss alerts">
          <Alerts incidents={view.incidents} now={now} onNav={onNav} />
        </Panel>
      </div>
    </div>
  );
}
