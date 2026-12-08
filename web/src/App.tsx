import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AuthExpired, acknowledge, loadSession, saveSession } from './api';
import { LegDrawer } from './components/LegDrawer';
import { makeLookups } from './components/tables';
import { useAlerts, useLive, useNow, useStayAwake } from './hooks';
import { Accounts } from './pages/Accounts';
import { Login } from './pages/Login';
import { Risk } from './pages/Risk';
import { Sidebar, StatusBar, TopBar, useRail, type Alert, type Screen } from './desk/Frame';
import { Positions } from './desk/Positions';
import { Quad } from './desk/Quad';
import { MtmChart } from './desk/MtmChart';
import { accountIssue, legChecks, legIssue } from './desk/plain';
import { BROKER_NAME } from './format';
import type { Leg, Session } from './types';

const IDS: Screen[] = ['accounts', 'positions', 'grid', 'rules'];

function routeFromHash(): { screen: Screen; account: string } {
  const [head, rest] = location.hash.replace('#', '').split('/');
  const screen = IDS.includes(head as Screen) ? (head as Screen) : 'accounts';
  return { screen, account: rest ? decodeURIComponent(rest) : '' };
}

// Keep the user's chosen theme across sessions.
function useTheme() {
  const [dark, setDark] = useState(() => {
    try {
      const saved = localStorage.getItem('slg.theme');
      if (saved === 'dark' || saved === 'light') return saved === 'dark';
    } catch {
      /* storage blocked */
    }
    return true;
  });
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    try {
      localStorage.setItem('slg.theme', dark ? 'dark' : 'light');
    } catch {
      /* storage blocked */
    }
  }, [dark]);
  return [dark, () => setDark((d) => !d)] as const;
}

function Console({ session, onLogout, onRenewed, dark, toggleDark }: { session: Session; onLogout: () => void; onRenewed: (s: Session) => void; dark: boolean; toggleDark: () => void }) {
  const [route, setRoute] = useState(routeFromHash);
  const [sound, setSound] = useState(true);
  const [ackBusy, setAckBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Leg | null>(null);
  const [railOpen, toggleRail] = useRail();
  const scrollArea = useRef<HTMLDivElement>(null);
  // The desk's own logic needs time to the nearest few seconds; the top bar keeps its own 1 s clock.
  const now = useNow(5000);
  useStayAwake(session, onRenewed, onLogout);
  const { state, link } = useLive(session.token, onLogout);
  const { unlock } = useAlerts(state?.incidents, state?.accounts, sound);
  const admin = session.user.role === 'ADMIN';

  useEffect(() => {
    const onHash = () => setRoute(routeFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const go = useCallback((screen: Screen, account?: string) => {
    location.hash = account ? `${screen}/${encodeURIComponent(account)}` : screen;
    setSelected(null);
  }, []);

  const screen: Screen = !admin && route.screen === 'rules' ? 'accounts' : route.screen;
  useEffect(() => {
    scrollArea.current?.scrollTo({ top: 0 });
  }, [screen]);

  const accounts = useMemo(() => state?.accounts ?? [], [state?.accounts]);
  const look = useMemo(() => makeLookups(state?.overview ?? [], accounts), [state?.overview, accounts]);
  const account = accounts.some((a) => a.account_id === route.account) ? route.account : accounts[0]?.account_id ?? '';

  // Problems per account, from the live push (it carries every leg that needs attention).
  const issues = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of state?.legs ?? []) {
      const lvl = legChecks(l).level;
      if (lvl === 'bad' || lvl === 'warn') m.set(l.account_id, (m.get(l.account_id) ?? 0) + 1);
    }
    return m;
  }, [state?.legs]);

  // Every alert in plain words, the worst first; a click opens the place to fix it.
  const alerts = useMemo<Alert[]>(() => {
    const out: Alert[] = [];
    for (const a of accounts) {
      const text = accountIssue(a, now);
      if (text) out.push({ key: `a:${a.account_id}`, level: a.status === 'FAILED' || text.includes('stopped') ? 'bad' : 'warn', who: look.clientName(a.client_id), text, go: () => go('accounts') });
      for (const d of a.alerts ?? []) {
        out.push({ key: `d:${a.account_id}:${d.code}:${d.text}`, level: d.level === 'RED' ? 'bad' : 'warn', who: `${look.clientName(a.client_id)} · ${BROKER_NAME[a.broker]}`, text: d.text, go: () => go('positions', a.account_id) });
      }
    }
    for (const l of state?.legs ?? []) {
      const lvl = legChecks(l).level;
      const text = legIssue(l);
      if (!text || (lvl !== 'bad' && lvl !== 'warn')) continue;
      out.push({ key: l.leg_key, level: lvl, who: `${look.clientName(l.client_id)} · ${BROKER_NAME[l.broker]}`, text, go: () => go('positions', l.account_id) });
    }
    return out.sort((x, y) => Number(x.level === 'warn') - Number(y.level === 'warn'));
  }, [accounts, state?.legs, look, now, go]);

  const accountsDown = accounts.filter((a) => accountIssue(a, now)).length;
  const legProblems = [...issues.values()].reduce((s, n) => s + n, 0);
  const badges = {
    accounts: { n: accountsDown, tone: accounts.some((a) => a.status === 'FAILED') ? ('bad' as const) : ('warn' as const) },
    positions: { n: legProblems, tone: (state?.legs ?? []).some((l) => l.severity === 'RED') ? ('bad' as const) : ('warn' as const) },
  };

  const onAck = async (id: number) => {
    setAckBusy(id);
    setError(null);
    try {
      await acknowledge(session.token, id);
    } catch (e) {
      if (e instanceof AuthExpired) return onLogout();
      setError(e instanceof Error ? e.message : 'Could not acknowledge');
    } finally {
      setAckBusy(null);
    }
  };

  const summary = useMemo(
    () => ({
      live: accounts.filter((a) => a.status === 'OK').length,
      total: accounts.length,
      problems: legProblems + accounts.filter((a) => accountIssue(a, now)).length,
      mtm: accounts.some((a) => a.mtm != null) ? accounts.reduce((sum, a) => sum + (a.mtm ?? 0), 0) : null,
    }),
    [accounts, legProblems, now],
  );
  const openScreen = (s: Screen) => go(s, s === 'positions' ? account : undefined);
  const selLeg = selected ? state?.legs.find((l) => l.leg_key === selected.leg_key) ?? selected : undefined;
  const selInc = selected
    ? state?.incidents.filter((i) => i.leg_key === selected.leg_key).sort((a, b) => Number(!a.resolved_at) - Number(!b.resolved_at) || b.id - a.id)[0]
    : undefined;

  return (
    <div className={`desk${railOpen ? '' : ' desk--rail-closed'}`} onClick={unlock}>
      <Sidebar screen={screen} onScreen={openScreen} open={railOpen} onToggle={toggleRail} admin={admin} username={session.user.username} badges={badges} onLogout={onLogout} summary={summary} />
      <div className="desk__main">
        <TopBar screen={screen} onScreen={openScreen} admin={admin} alerts={alerts} sound={sound} onSound={() => setSound((s) => !s)} dark={dark} onDark={toggleDark} />
        <main className={`desk__page desk__page--${screen}`} ref={scrollArea} aria-labelledby="desk-screen">
          {link === 'down' && <div className="notice notice--warn" role="status">{state ? 'Connection to the desk server dropped. Showing the last known state while it reconnects.' : 'Connecting to the desk server…'}</div>}
          {error && <div className="notice notice--bad" role="alert">{error}</div>}
          {!state ? (
            <div className="skeleton" aria-busy="true" aria-label="Loading">
              <div />
              <div style={{ height: '14rem' }} />
            </div>
          ) : screen === 'accounts' ? (
            <Accounts view={state} now={now} look={look} token={session.token} admin={admin} onAuthLost={onLogout} />
          ) : screen === 'positions' ? (
            <Positions accounts={accounts} account={account} onAccount={(id) => go('positions', id)} look={look} token={session.token} now={now} onAuthLost={onLogout} onOpen={setSelected} issues={issues} />
          ) : screen === 'grid' ? (
            <>
              <MtmChart accounts={accounts} look={look} token={session.token} onAuthLost={onLogout} dark={dark} />
              <Quad accounts={accounts} look={look} token={session.token} now={now} onAuthLost={onLogout} onExpand={(id) => go('positions', id)} onOpen={setSelected} />
            </>
          ) : (
            <Risk view={state} token={session.token} />
          )}
        </main>
      </div>
      <StatusBar
          link={link}
          bad={alerts.filter((x) => x.level === 'bad').length}
          warn={alerts.filter((x) => x.level === 'warn').length}
          live={summary.live}
          total={summary.total}
          mtm={summary.mtm}
          onProblems={() => go('positions', account)}
          onAccounts={() => go('accounts')}
          onMtm={() => go('grid')}
        />
      {(selLeg || selInc) && <LegDrawer leg={selLeg} incident={selInc} look={look} now={now} onClose={() => setSelected(null)} onAck={onAck} ackBusy={ackBusy} />}
    </div>
  );
}

export default function App() {
  const [session, setSession] = useState<Session | null>(loadSession);
  const [dark, toggleDark] = useTheme();

  const set = (s: Session | null, remember?: boolean) => {
    saveSession(s, remember);
    setSession(s);
  };

  return session ? <Console session={session} onLogout={() => set(null)} onRenewed={(s) => set(s)} dark={dark} toggleDark={toggleDark} /> : <Login onSession={set} />;
}
