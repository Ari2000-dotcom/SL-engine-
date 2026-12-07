import { X } from 'lucide-react';
import { ITEMS, type Page } from './Shell';

interface Props {
  current: Page;
  windows: Page[];
  admin: boolean;
  openIncidents: number;
  onGo: (p: Page) => void;
  onClose: (p: Page) => void;
}

/**
 * The frame of a trading terminal: a menu bar to open any screen, and a strip of the windows that
 * are open. Opening a screen adds a window, and closing one returns to its neighbour.
 */
export function TerminalBar({ current, windows, admin, openIncidents, onGo, onClose }: Props) {
  const items = ITEMS.filter((i) => (admin || !i.adminOnly) && !i.more);
  const label = (p: Page) => ITEMS.find((i) => i.id === p)?.label ?? p;
  return (
    <div className="tbar">
      <nav className="tbar__menu" aria-label="Screens">
        {items.map((i, n) => (
          <button key={i.id} type="button" className="tbar__item" aria-current={current === i.id ? 'page' : undefined} onClick={() => onGo(i.id)} title={n < 9 ? `${i.label} (F${n + 1})` : i.label}>
            {i.label}
            {i.id === 'incidents' && openIncidents > 0 && <b className="tbar__count">{openIncidents}</b>}
          </button>
        ))}
      </nav>
      <div className="tbar__windows" role="tablist" aria-label="Open windows">
        {windows.map((p) => (
          <div key={p} className="tbar__win" role="presentation" data-active={current === p ? 'true' : undefined}>
            <button type="button" role="tab" aria-selected={current === p} onClick={() => onGo(p)}>{label(p)}</button>
            {windows.length > 1 && (
              <button type="button" className="tbar__x" aria-label={`Close ${label(p)}`} onClick={() => onClose(p)}>
                <X size={12} aria-hidden="true" />
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
