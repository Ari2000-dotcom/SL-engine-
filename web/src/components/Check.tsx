import { CheckmarkFilled, CircleDash, ErrorFilled, StatePending, WarningAltFilled } from '../desk/ico';

export type Tone = 'ok' | 'bad' | 'warn' | 'wait' | 'none';

const SAY = { ok: 'OK', bad: 'Problem', warn: 'Check', wait: 'Waiting', none: 'Not applicable' } as const;

/**
 * One check mark, drawn for the size it is shown at (16 px, strokes on whole pixels) so it stays crisp
 * on every row colour: a solid green tick, a solid red cross, an amber "!", a grey ring while waiting,
 * and a short grey dash when the check does not apply.
 */
function Mark({ tone }: { tone: Tone }) {
  switch (tone) {
    case 'ok':
      return (
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <circle cx="8" cy="8" r="7" fill="currentColor" />
          <path d="M4.75 8.25 7 10.5l4.25-4.75" fill="none" stroke="var(--tick-ink)" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'bad':
      return (
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <circle cx="8" cy="8" r="7" fill="currentColor" />
          <path d="M5.5 5.5l5 5M10.5 5.5l-5 5" stroke="var(--tick-ink)" strokeWidth="1.75" strokeLinecap="round" />
        </svg>
      );
    case 'warn':
      return (
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <circle cx="8" cy="8" r="7" fill="currentColor" />
          <path d="M8 4.5v4.25" stroke="var(--tick-ink)" strokeWidth="1.75" strokeLinecap="round" />
          <circle cx="8" cy="11.25" r="1" fill="var(--tick-ink)" />
        </svg>
      );
    case 'wait':
      return (
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="M8 5v3.25l2 1.25" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );
    default:
      return (
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <path d="M5 8h6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );
  }
}

/** One check: a crisp mark that reads without colour, and the colour for those who see it. */
export function Tick({ tone, label }: { tone: Tone; label?: string }) {
  const say = label || SAY[tone];
  return (
    <span className={`tick tick--${tone}`} title={say}>
      <Mark tone={tone} />
      <span className="sr-only">{say}</span>
    </span>
  );
}

const ICON = { ok: CheckmarkFilled, bad: ErrorFilled, warn: WarningAltFilled, wait: StatePending, none: CircleDash } as const;

/** A labelled check line: icon, what was checked, and what was found. */
export function CheckLine({ tone, label, children }: { tone: Tone; label: string; children: React.ReactNode }) {
  const Icon = ICON[tone];
  return (
    <li className={`checkline checkline--${tone}`}>
      <Icon size={16} aria-hidden="true" />
      <span className="checkline__label">{label}</span>
      <span className="checkline__value">{children}</span>
    </li>
  );
}
