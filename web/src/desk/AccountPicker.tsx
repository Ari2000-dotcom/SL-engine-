import { useMemo, useState } from 'react';
import * as DM from '@radix-ui/react-dropdown-menu';
import { Checkmark, ChevronDown, Search, WarningAlt } from './ico';
import { BROKER_NAME, fmtPnl } from '../format';
import type { Lookups } from '../components/tables';
import type { Account } from '../types';
import { accountIssue } from './plain';

const tone = (a: Account, issues: number, now: number) =>
  a.status === 'FAILED' || accountIssue(a, now)?.includes('stopped') ? 'bad' : issues > 0 ? 'warn' : a.status === 'OK' ? 'ok' : 'wait';

const initials = (name: string) => {
  const w = name.trim().split(/\s+/).filter(Boolean);
  return (w.length > 1 ? w[0][0] + w[1][0] : name.slice(0, 2)).toUpperCase();
};

// Broker, then the account's own label when it says something the broker name does not.
const subLine = (a: Account) => {
  const broker = BROKER_NAME[a.broker];
  const label = a.label && a.label !== broker ? a.label : a.account_id;
  return `${broker} · ${label}`;
};

/**
 * Which account the books show: one button with the account's state, opening a searchable list of
 * every account with its broker, day MTM and open problems. Keyboard: arrows, Enter, type to search.
 */
export function AccountPicker({ accounts, current, onPick, look, issues, now }: { accounts: Account[]; current: string; onPick: (id: string) => void; look: Lookups; issues: Map<string, number>; now: number }) {
  const [q, setQ] = useState('');
  const acc = accounts.find((a) => a.account_id === current) ?? accounts[0];
  const list = useMemo(() => {
    const n = q.trim().toLowerCase();
    return accounts.filter((a) => !n || `${look.clientName(a.client_id)} ${a.account_id} ${a.label} ${BROKER_NAME[a.broker]}`.toLowerCase().includes(n));
  }, [accounts, q, look]);
  const totalIssues = [...issues.values()].reduce((s, v) => s + v, 0);
  if (!acc) return null;
  const n = issues.get(acc.account_id) ?? 0;

  return (
    <div className="picker-bar">
      <DM.Root onOpenChange={(open) => !open && setQ('')}>
        <DM.Trigger asChild>
          <button type="button" className="picker" title="Choose account">
            <span className="sr-only">Account: </span>
            <i className={`dot dot--${tone(acc, n, now)}`} aria-hidden="true" />
            <span className="picker__name">{look.clientName(acc.client_id)}</span>
            <span className="picker__broker">{BROKER_NAME[acc.broker]}</span>
            {n > 0 && <b className="picker__n">{n}</b>}
            <ChevronDown size={14} aria-hidden="true" className="picker__caret" />
          </button>
        </DM.Trigger>
        <DM.Portal>
          <DM.Content className="pmenu" align="start" sideOffset={6} collisionPadding={8}>
            {accounts.length > 4 && (
              <div
                className="pmenu__search"
                onKeyDown={(e) => {
                  const first = e.currentTarget.parentElement?.querySelector<HTMLElement>('[role="menuitem"]');
                  // Arrow down moves into the list; Enter picks the top match; Escape closes. Other keys type.
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    first?.focus();
                  } else if (e.key === 'Enter') {
                    e.preventDefault();
                    first?.click();
                  }
                  if (e.key !== 'Escape') e.stopPropagation();
                }}
              >
                <Search size={14} aria-hidden="true" />
                <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find an account…" aria-label="Find an account" name="account" type="search" autoComplete="off" spellCheck={false} />
              </div>
            )}
            <DM.Label className="pmenu__label">{accounts.length} account{accounts.length === 1 ? '' : 's'}{totalIssues ? ` · ${totalIssues} problem${totalIssues === 1 ? '' : 's'}` : ''}</DM.Label>
            {list.map((a) => {
              const k = issues.get(a.account_id) ?? 0;
              return (
                <DM.Item key={a.account_id} className={`pmenu__item${a.account_id === acc.account_id ? ' is-current' : ''}`} onSelect={() => onPick(a.account_id)}>
                  <span className={`pmenu__av pmenu__av--${tone(a, k, now)}`} aria-hidden="true">{initials(look.clientName(a.client_id))}</span>
                  <span className="pmenu__who">
                    <b>{look.clientName(a.client_id)}</b>
                    <small>{subLine(a)}</small>
                  </span>
                  <span className={`pmenu__mtm num ${a.mtm == null ? '' : a.mtm >= 0 ? 'is-up' : 'is-down'}`}>{a.mtm == null ? '–' : fmtPnl(a.mtm)}</span>
                  <span className="pmenu__n">{k > 0 ? <b title={`${k} stop-loss problem${k === 1 ? '' : 's'}`}><WarningAlt size={11} aria-hidden="true" />{k}</b> : null}</span>
                  <span className="pmenu__tick">{a.account_id === acc.account_id && <Checkmark size={14} aria-hidden="true" />}</span>
                </DM.Item>
              );
            })}
            {list.length === 0 && <div className="pmenu__empty">No account matches “{q}”.</div>}
          </DM.Content>
        </DM.Portal>
      </DM.Root>
      <span className="picker-bar__meta muted">{accounts.length > 1 ? `${accounts.indexOf(acc) + 1} of ${accounts.length} accounts` : '1 account'}</span>
    </div>
  );
}
