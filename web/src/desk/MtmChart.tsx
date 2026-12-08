import { useMemo, useRef, useState } from 'react';
import { fetchMtm } from '../api';
import { fmtSigned } from '../components/bookParts';
import { usePolled } from '../hooks';
import type { Lookups } from '../components/tables';
import type { Account } from '../types';

// Categorical hues in fixed order (dataviz reference palette, validated for both modes). An account
// keeps its colour by its place in the account list, never by rank, so toggling never repaints others.
const HUES_DARK = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];
const HUES_LIGHT = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];

export const accountHue = (index: number, dark: boolean) => (dark ? HUES_DARK : HUES_LIGHT)[index % 8];

const W = 1000;
const H = 220;
const PAD = { l: 64, r: 16, t: 12, b: 26 };

// The trading day in IST, as minutes after midnight.
const OPEN = 9 * 60 + 15;
const CLOSE = 15 * 60 + 30;
const istMinutes = (ms: number) => {
  const d = new Date(ms + 330 * 60_000);
  return d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60;
};
const clock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(Math.floor(m % 60)).padStart(2, '0')}`;

/** Rounded rupee ticks: 0 always sits on a gridline. */
function ticks(min: number, max: number): number[] {
  const span = Math.max(max - min, 1);
  const raw = Math.max(1, span / 4);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => s >= raw) ?? raw;
  const first = Math.floor(min / step);
  const last = Math.ceil(max / step);
  return Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step);
}

const short = (v: number) => {
  const a = Math.abs(v);
  const s = v < 0 ? '−' : '';
  if (a >= 1e7) return `${s}₹${(a / 1e7).toFixed(2)}Cr`;
  if (a >= 1e5) return `${s}₹${(a / 1e5).toFixed(2)}L`;
  if (a >= 1e3) return `${s}₹${(a / 1e3).toFixed(1)}K`;
  return `${s}₹${a.toFixed(0)}`;
};

interface Series {
  id: string;
  name: string;
  color: string;
  pts: [number, number][]; // [IST minutes, rupees]
  total?: boolean;
}

/** Steps every account to the same clock: at each time, each account's last known value. */
function totalOf(list: Series[]): [number, number][] {
  const times = [...new Set(list.flatMap((s) => s.pts.map((p) => p[0])))].sort((a, b) => a - b);
  const idx = list.map(() => 0);
  const last: (number | null)[] = list.map(() => null);
  return times.map((t) => {
    list.forEach((s, i) => {
      while (idx[i] < s.pts.length && s.pts[idx[i]][0] <= t) last[i] = s.pts[idx[i]++][1];
    });
    return [t, last.reduce<number>((sum, v) => sum + (v ?? 0), 0)];
  });
}

/** Where the curve comes from, in one plain line. */
function sourceNote(sources: (string | undefined)[]): string {
  const known = sources.filter(Boolean) as string[];
  if (!known.length) return 'Waiting for the first MTM reading.';
  if (known.every((s) => s === 'candles')) return "Rebuilt from the trade book and the broker's one-minute prices, so the whole day shows even after a restart.";
  const why = known.find((s) => s.startsWith('Historical prices unavailable'));
  if (why) return `${why}. Showing what the desk recorded while it was running.`;
  return "Showing what the desk recorded while it was running; minute prices are still loading.";
}

export function MtmChart({ accounts, look, token, onAuthLost, dark }: { accounts: Account[]; look: Lookups; token: string; onAuthLost: () => void; dark: boolean }) {
  const { data } = usePolled((signal) => fetchMtm(token, signal), [token], 15_000, onAuthLost);
  const [off, setOff] = useState<Set<string>>(new Set());
  const [hover, setHover] = useState<number | null>(null);
  const svg = useRef<SVGSVGElement>(null);

  const all: Series[] = useMemo(
    () =>
      accounts.map((a, i) => {
        // Only the trading session is drawn: reads after 15:30 would pile up on the right edge.
        const pts = (data?.accounts[a.account_id] ?? [])
          .map(([ms, v]) => [istMinutes(ms), v] as [number, number])
          .filter(([m]) => m >= OPEN - 15 && m <= CLOSE);
        // During the session, end every line at the live figure from the push, newer than the last stored point.
        const live = istMinutes(Date.now());
        if (a.mtm != null && live >= OPEN && live <= CLOSE) pts.push([live, a.mtm]);
        return { id: a.account_id, name: `${look.clientName(a.client_id)}`, color: accountHue(i, dark), pts };
      }),
    [accounts, data, look, dark],
  );
  const shown = all.filter((s) => !off.has(s.id));
  const total: Series = { id: 'total', name: shown.length === all.length ? 'All accounts' : 'Selected total', color: 'var(--text-hi)', pts: totalOf(shown), total: true };
  const lines = shown.length > 1 ? [...shown, total] : shown;

  const nowMin = Math.min(CLOSE, Math.max(OPEN + 30, istMinutes(Date.now())));
  const values = lines.flatMap((s) => s.pts.map((p) => p[1]));
  const lo = Math.min(0, ...values);
  const hi = Math.max(0, ...values);
  const yt = ticks(lo, hi);
  const y0 = yt[0];
  const y1 = yt[yt.length - 1] === y0 ? y0 + 1 : yt[yt.length - 1];
  const x = (m: number) => PAD.l + ((Math.min(CLOSE, Math.max(OPEN, m)) - OPEN) / (CLOSE - OPEN)) * (W - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + (1 - (v - y0) / (y1 - y0)) * (H - PAD.t - PAD.b);
  const path = (pts: [number, number][]) => pts.filter((p) => p[0] >= OPEN - 15).map((p, i) => `${i ? 'L' : 'M'}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join('');
  // Hourly marks; the close is the plot's right edge, so it needs no label of its own beside 15:00.
  const xt = [OPEN, 10 * 60, 11 * 60, 12 * 60, 13 * 60, 14 * 60, 15 * 60];

  const at = (s: Series, m: number) => {
    let v: number | null = null;
    for (const p of s.pts) if (p[0] <= m) v = p[1];
    return v;
  };
  const live = shown.reduce((sum, s) => sum + (accounts.find((a) => a.account_id === s.id)?.mtm ?? 0), 0);
  const booked = shown.reduce((sum, s) => sum + (accounts.find((a) => a.account_id === s.id)?.realised ?? 0), 0);

  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = svg.current!.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const m = OPEN + ((px - PAD.l) / (W - PAD.l - PAD.r)) * (CLOSE - OPEN);
    setHover(m < OPEN || m > nowMin ? null : m);
  };

  return (
    <section className="mtm" aria-label="Day MTM">
      <header className="mtm__head">
        <div className="mtm__figure">
          <small>Day MTM · {shown.length === all.length ? 'all accounts' : `${shown.length} of ${all.length} accounts`}</small>
          <b className={`num ${live >= 0 ? 'is-up' : 'is-down'}`}>{fmtSigned(live)}</b>
        </div>
        <div className="mtm__split">
          <span>Booked <b className={`num ${booked >= 0 ? 'is-up' : 'is-down'}`}>{fmtSigned(booked)}</b></span>
          <span>Open <b className={`num ${live - booked >= 0 ? 'is-up' : 'is-down'}`}>{fmtSigned(live - booked)}</b></span>
        </div>
        <div className="mtm__legend" role="group" aria-label="Accounts in the chart">
          {all.map((s) => (
            <button
              key={s.id}
              type="button"
              className="mtm__chip"
              aria-pressed={!off.has(s.id)}
              onClick={() =>
                setOff((prev) => {
                  const next = new Set(prev);
                  if (next.has(s.id)) next.delete(s.id);
                  else if (next.size < all.length - 1) next.add(s.id);
                  return next;
                })
              }
              title={off.has(s.id) ? 'Show this account' : 'Hide this account'}
            >
              <i style={{ background: s.color }} aria-hidden="true" />
              {s.name}
            </button>
          ))}
          {all.length > 1 && (
            <span className="mtm__chip mtm__chip--total" aria-hidden="true">
              <i />
              {total.name}
            </span>
          )}
        </div>
      </header>
      <div className="mtm__plot">
        <svg ref={svg} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" onMouseMove={onMove} onMouseLeave={() => setHover(null)} role="img" aria-label="MTM through the day">
          {yt.map((v) => (
            <line key={v} x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} className={v === 0 ? 'mtm__zero' : 'mtm__grid'} />
          ))}
          {lines.map((s) => (
            <path key={s.id} d={path(s.pts)} fill="none" stroke={s.color} strokeWidth={s.total ? 2.5 : 2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" opacity={s.total || lines.length === 1 ? 1 : 0.9} />
          ))}
          {hover != null && <line x1={x(hover)} x2={x(hover)} y1={PAD.t} y2={H - PAD.b} className="mtm__cross" vectorEffect="non-scaling-stroke" />}
        </svg>
        {/* Axis text sits in HTML so it does not stretch with the plot. */}
        <div className="mtm__yaxis">
          {yt.map((v) => (
            <span key={v} className="num" style={{ top: `${(y(v) / H) * 100}%` }}>{short(v)}</span>
          ))}
        </div>
        <div className="mtm__xaxis">
          {xt.map((m) => (
            <span key={m} className="num" style={{ left: `${(x(m) / W) * 100}%` }}>{clock(m)}</span>
          ))}
        </div>
        {hover != null && (
          <div className={`mtm__tip${x(hover) / W > 0.6 ? ' is-left' : ''}`} style={{ left: `${(x(hover) / W) * 100}%` }} role="tooltip">
            <b className="num">{clock(hover)} IST</b>
            {lines.map((s) => {
              const v = at(s, hover);
              return (
                <span key={s.id} className={s.total ? 'is-total' : ''}>
                  <i style={{ background: s.color }} />
                  {s.name}
                  <em className={`num ${v == null ? '' : v >= 0 ? 'is-up' : 'is-down'}`}>{v == null ? '–' : fmtSigned(v)}</em>
                </span>
              );
            })}
          </div>
        )}
        {values.length === 0 && <div className="mtm__empty">The chart fills in as the accounts report through the day.</div>}
      </div>
      <p className="mtm__note">{sourceNote(shown.map((x) => data?.source?.[x.id]))}</p>
    </section>
  );
}
