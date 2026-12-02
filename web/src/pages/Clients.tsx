import { useEffect, useMemo, useState } from 'react';
import { ArrowRightLeft, Building2, Check, Link2, Pencil, Plug, ShieldAlert, Users, X } from 'lucide-react';
import { fetchManaged, moveAccount, updateAccountLabel, updateClient, type ManagedAccount } from '../api';
import { CredentialsEditor } from '../components/Credentials';
import { ConnectionPill } from '../components/StatusPill';
import { initials } from '../components/bookParts';
import { BROKER_NAME, fmtAgo } from '../format';
import { usePolled } from '../hooks';
import { Tile } from './Analysis';
import type { Page } from '../components/Shell';
import type { Account, ClientOverview, StateView } from '../types';

interface Props {
  view: StateView;
  now: number;
  token: string;
  onAuthLost: () => void;
  onNav: (p: Page) => void;
}

type Filter = 'all' | 'attention' | 'down';

const toneOf = (c: ClientOverview): 'red' | 'amber' | 'down' | 'ok' | 'idle' =>
  c.red > 0 ? 'red' : c.accounts_failed > 0 ? 'down' : c.amber > 0 ? 'amber' : c.green + c.grey === 0 ? 'idle' : 'ok';
const TONE_LABEL = { red: 'No SL', amber: 'Review', down: 'Feed down', ok: 'Protected', idle: 'No open legs' } as const;

function Coverage({ c }: { c: ClientOverview }) {
  const total = c.red + c.amber + c.green + c.grey;
  const w = (n: number) => `${total ? (n / total) * 100 : 0}%`;
  return (
    <div className="cd-cov" title={`${c.red} no SL, ${c.amber} to review, ${c.green} protected, ${c.grey} waiting`}>
      <span className="num">{total ? `${Math.round((c.green / total) * 100)}%` : '—'}</span>
      <div className="bar bar--fat" aria-hidden="true">
        <i className="r" style={{ width: w(c.red) }} />
        <i className="a" style={{ width: w(c.amber) }} />
        <i className="g" style={{ width: w(c.green) }} />
        <i className="n" style={{ width: w(c.grey) }} />
      </div>
    </div>
  );
}

function BrokerChips({ accounts, managed }: { accounts: Account[]; managed: Map<string, ManagedAccount> }) {
  if (accounts.length === 0) return <span className="sub">No broker account</span>;
  return (
    <span className="cd-chips">
      {accounts.map((a) => {
        const login = managed.get(a.account_id)?.login;
        return (
          <span key={a.account_id} className={`cd-chip cd-chip--${a.status.toLowerCase()}`} title={`${a.label}${login ? ` · ${login}` : ''} · ${a.status.toLowerCase()}`}>
            <i aria-hidden="true" />
            {BROKER_NAME[a.broker]}
            {login && <b className="cd-chip__login">{login}</b>}
          </span>
        );
      })}
    </span>
  );
}

/**
 * Moves one broker account out of this client: to another client, or to a new client made for it.
 * For two people's logins that were added under one client by mistake.
 */
function MoveAccount({ account, login, client, clients, token }: { account: Account; login: string | null; client: ClientOverview; clients: ClientOverview[]; token: string }) {
  const others = clients.filter((c) => c.client_id !== client.client_id).sort((a, b) => a.name.localeCompare(b.name));
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState<string>('NEW');
  const [name, setName] = useState(login ?? '');
  const [group, setGroup] = useState(client.group);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) {
    return (
      <button type="button" className="btn btn--quiet cd-move__open" onClick={() => setOpen(true)}>
        <ArrowRightLeft size={15} aria-hidden="true" /> Move to another client
      </button>
    );
  }
  const valid = to !== 'NEW' || (name.trim() !== '' && group.trim() !== '');
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      await moveAccount(token, account.account_id, to === 'NEW' ? { new_client: { name: name.trim(), group: group.trim() } } : { client_id: to });
      // The live push moves the account out of this panel by itself.
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not move the account');
      setBusy(false);
    }
  };
  return (
    <div className="cd-move" role="group" aria-label={`Move ${account.account_id}`}>
      <div className="cd-move__row">
        <label className="fld">
          <span>Move to</span>
          <select className="sel" value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="NEW">A new client</option>
            {others.map((c) => <option key={c.client_id} value={c.client_id}>{c.name} · {c.group}</option>)}
          </select>
        </label>
        {to === 'NEW' && (
          <>
            <label className="fld"><span>Client name</span><input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="Name or client code" /></label>
            <label className="fld"><span>Desk</span><input value={group} maxLength={40} onChange={(e) => setGroup(e.target.value)} /></label>
          </>
        )}
      </div>
      {error && <p className="cd-err" role="alert">{error}</p>}
      <div className="cd-move__actions">
        <small>Keys, history and incidents move with it.</small>
        <button type="button" className="btn" onClick={() => setOpen(false)} disabled={busy}>Cancel</button>
        <button type="button" className="btn btn--primary" onClick={go} disabled={!valid || busy}>{busy ? 'Moving…' : 'Move account'}</button>
      </div>
    </div>
  );
}

/** Edit panel for one client: its name, its desk, and the display name of each broker account. */
function Editor({ client, clients, accounts, managed, token, onClose, onNav, now }: { client: ClientOverview; clients: ClientOverview[]; accounts: Account[]; managed: Map<string, ManagedAccount>; token: string; onClose: () => void; onNav: (p: Page) => void; now: number }) {
  // The saved values this form starts from. After a save they move to what was just saved.
  const [base, setBase] = useState({ name: client.name, group: client.group, labels: Object.fromEntries(accounts.map((a) => [a.account_id, a.label])) as Record<string, string> });
  const [name, setName] = useState(client.name);
  const [group, setGroup] = useState(client.group);
  const [labels, setLabels] = useState<Record<string, string>>(base.labels);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const changedLabels = accounts.filter((a) => (labels[a.account_id] ?? '').trim() !== base.labels[a.account_id]);
  const detailsChanged = name.trim() !== base.name || group.trim() !== base.group;
  const dirty = detailsChanged || changedLabels.length > 0;
  const valid = name.trim() !== '' && group.trim() !== '' && accounts.every((a) => (labels[a.account_id] ?? '').trim() !== '');

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (detailsChanged) await updateClient(token, client.client_id, { name: name.trim(), group: group.trim() });
      for (const a of changedLabels) await updateAccountLabel(token, a.account_id, labels[a.account_id].trim());
      setBase({ name: name.trim(), group: group.trim(), labels: Object.fromEntries(accounts.map((a) => [a.account_id, labels[a.account_id].trim()])) });
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  };

  const touch = () => setDone(false);

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-label={`Edit ${client.name}`}>
        <div className="drawer__head">
          <div className="cl-id">
            <span className="avatar cl-avatar" aria-hidden="true">{initials(name || client.name)}</span>
            <div>
              <h2>{base.name}</h2>
              <p>Client ID {client.client_id}</p>
            </div>
          </div>
          <button type="button" className="iconbtn" onClick={onClose} aria-label="Close panel"><X size={20} /></button>
        </div>
        <form className="drawer__body cd-form" onSubmit={save}>
          <div>
            <div className="h3">Client details</div>
            <div className="cd-fields">
              <label className="fld"><span>Name</span><input value={name} maxLength={60} onChange={(e) => { setName(e.target.value); touch(); }} /></label>
              <label className="fld"><span>Desk</span><input value={group} maxLength={40} onChange={(e) => { setGroup(e.target.value); touch(); }} /><small>The group this client is listed under.</small></label>
            </div>
          </div>

          <div>
            <div className="h3">Broker accounts <span className="count">{accounts.length}</span></div>
            {accounts.length === 0 ? (
              <p className="acct__none">No broker account yet.</p>
            ) : (
              <ul className="cd-accts">
                {accounts.map((a) => {
                  const m = managed.get(a.account_id);
                  return (
                    <li key={a.account_id}>
                      <div className="cd-accts__top">
                        <b>{BROKER_NAME[a.broker]}</b>
                        {m?.login && <span className="cd-login" title="Broker login">{m.login}</span>}
                        <small title="Desk account id">{a.account_id}</small>
                        <ConnectionPill status={a.status} />
                      </div>
                      <label className="fld"><span>Shown as</span><input value={labels[a.account_id] ?? ''} maxLength={40} onChange={(e) => { setLabels((p) => ({ ...p, [a.account_id]: e.target.value })); touch(); }} /></label>
                      <dl className="cd-meta">
                        <div><dt>Last good read</dt><dd>{a.last_ok ? fmtAgo(a.last_ok, now) : 'never'}</dd></div>
                        <div><dt>Sign-in</dt><dd>{m ? (m.auto_login ? 'Saved details (press Sign in)' : m.has_token ? 'Token pasted' : 'Needs a token') : '—'}</dd></div>
                        <div><dt>Latency</dt><dd>{a.latency_ms == null ? '—' : `${a.latency_ms} ms`}</dd></div>
                      </dl>
                      {a.last_error && a.status !== 'OK' && <p className="cd-err">{a.last_error}</p>}
                      <CredentialsEditor token={token} accountId={a.account_id} broker={a.broker} />
                      <MoveAccount account={a} login={m?.login ?? null} client={client} clients={clients} token={token} />
                    </li>
                  );
                })}
              </ul>
            )}
            <button type="button" className="btn btn--quiet" onClick={() => onNav('accounts')}><Plug size={16} aria-hidden="true" /> Add a new broker account on Connections</button>
          </div>

          {error && <p className="cd-err" role="alert">{error}</p>}
          <div className="cd-actions">
            <button type="button" className="btn" onClick={onClose}>Close</button>
            <button type="submit" className="btn btn--primary" disabled={!dirty || !valid || busy}>
              {done && !dirty ? <><Check size={16} aria-hidden="true" /> Saved</> : busy ? 'Saving…' : 'Save changes'}
            </button>
          </div>
        </form>
      </aside>
    </>
  );
}

export function Clients({ view, now, token, onAuthLost, onNav }: Props) {
  const [q, setQ] = useState('');
  const [desk, setDesk] = useState('ALL');
  const [filter, setFilter] = useState<Filter>('all');
  const [editing, setEditing] = useState<string | null>(null);
  const { data: managed } = usePolled((signal) => fetchManaged(token, signal), [token], 10000, onAuthLost);
  const managedMap = useMemo(() => new Map((managed?.accounts ?? []).map((m) => [m.account_id, m])), [managed]);

  const byClient = useMemo(() => {
    const m = new Map<string, Account[]>();
    for (const a of view.accounts) m.set(a.client_id, [...(m.get(a.client_id) ?? []), a]);
    return m;
  }, [view.accounts]);
  const desks = useMemo(() => [...new Set(view.overview.map((c) => c.group))].sort(), [view.overview]);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return [...view.overview]
      .filter((c) => (!needle || `${c.name} ${c.group} ${c.client_id}`.toLowerCase().includes(needle)) && (desk === 'ALL' || c.group === desk) && (filter === 'all' || (filter === 'attention' ? c.red + c.amber > 0 : c.accounts_failed > 0)))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [view.overview, q, desk, filter]);

  const attention = view.overview.filter((c) => c.red + c.amber > 0).length;
  const down = view.overview.filter((c) => c.accounts_failed > 0).length;
  const connected = view.accounts.filter((a) => a.status === 'OK').length;
  const editClient = view.overview.find((c) => c.client_id === editing);

  return (
    <>
      <div className="an-tiles">
        <Tile icon={<Users size={18} />} tone="blue" label="Clients" value={view.overview.length} hint={desks.length > 1 ? `${desks.length} desks` : undefined} />
        <Tile icon={<Link2 size={18} />} tone="green" label="Broker accounts" value={view.accounts.length} hint={`${connected} connected`} />
        <Tile icon={<ShieldAlert size={18} />} tone={attention ? 'red' : 'green'} label="With problems" value={attention} />
        <Tile icon={<Building2 size={18} />} tone={down ? 'amber' : 'green'} label="Feed down" value={down} hint={down ? 'stops cannot be verified' : undefined} />
      </div>

      <section className="core cd">
        <header className="cd-tools">
          <div className="search search--sm">
            <input aria-label="Find a client" placeholder="Find by name, desk or client ID" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <div className="seg" role="group" aria-label="Client filter">
            {([['all', 'All', view.overview.length], ['attention', 'With problems', attention], ['down', 'Feed down', down]] as const).map(([id, label, n]) => (
              <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>{label} <i>{n}</i></button>
            ))}
          </div>
          <select className="sel" aria-label="Desk" value={desk} onChange={(e) => setDesk(e.target.value)}>
            <option value="ALL">All desks</option>
            {desks.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
          <button type="button" className="btn btn--primary" onClick={() => onNav('accounts')}>Add client</button>
        </header>

        {rows.length === 0 ? (
          <p className="acct__none cd-empty">{view.overview.length ? 'No client matches. Change the search or filters.' : 'No clients yet. Add a broker account on Connections to create the first one.'}</p>
        ) : (
          <div className="tscroll">
            <table className="dt cd-table" aria-label="Clients">
              <thead>
                <tr><th>Client</th><th>Broker accounts</th><th>Protection</th><th className="num">Open incidents</th><th>Status</th><th /></tr>
              </thead>
              <tbody>
                {rows.map((c) => {
                  const tone = toneOf(c);
                  return (
                    <tr key={c.client_id} className="click" onClick={() => setEditing(c.client_id)}>
                      <td>
                        <span className="cl-id">
                          <span className={`avatar cl-avatar${tone === 'red' ? ' is-red' : tone === 'amber' ? ' is-amber' : ''}`} aria-hidden="true">{initials(c.name)}</span>
                          <span><span className="sym">{c.name}</span><span className="sub">{c.group}</span></span>
                        </span>
                      </td>
                      <td><BrokerChips accounts={byClient.get(c.client_id) ?? []} managed={managedMap} /></td>
                      <td><Coverage c={c} /></td>
                      <td className="num">{c.open_incidents || '—'}</td>
                      <td><span className={`cd-state cd-state--${tone}`}>{TONE_LABEL[tone]}</span></td>
                      <td className="cd-edit"><button type="button" className="btn btn--quiet" onClick={(e) => { e.stopPropagation(); setEditing(c.client_id); }} aria-label={`Edit ${c.name}`}><Pencil size={15} aria-hidden="true" /> Edit</button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {editClient && <Editor key={editClient.client_id} client={editClient} clients={view.overview} accounts={byClient.get(editClient.client_id) ?? []} managed={managedMap} token={token} now={now} onClose={() => setEditing(null)} onNav={onNav} />}
    </>
  );
}
