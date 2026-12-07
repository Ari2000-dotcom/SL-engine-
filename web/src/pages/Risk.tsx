import { Add, TrashCan } from '../icons';
import { useState } from 'react';
import { saveRisk } from '../api';
import { NumberField } from '../components/arc/number-field/number-field';
import Toast from '../components/arc/toast/toast';
import Alert from '../components/arc/alert/alert';
import { Combobox } from '../components/arc/combobox/combobox';
import { Select } from '../components/arc/select/select';
import type { RiskRule, RiskSetting, Segment, StateView } from '../types';

const SEGMENTS: Segment[] = ['EQ', 'FUT', 'OPT', 'CUR', 'COM'];
const ALL = '__all__';
const DEFAULT: RiskSetting = { mode: 'PCT', max_pct: 60, max_rupee: 25000, max_points: 50, drift: 2, grace_sec: 15, product: null };
const ANY = '__any__';
const PRODUCTS: { value: string; label: string }[] = [
  { value: ANY, label: 'Any product' },
  { value: 'CARRYFORWARD', label: 'Carry forward only (NRML)' },
  { value: 'INTRADAY', label: 'MIS / intraday only' },
  { value: 'DELIVERY', label: 'Delivery only (CNC)' },
];

function validate(rules: RiskRule[]): string | null {
  if (!rules.some((r) => r.client_id === null && r.segment === null)) {
    return 'Keep one default rule for all clients and all segments.';
  }
  const seen = new Set<string>();
  for (const r of rules) {
    const key = `${r.client_id ?? '*'}|${r.segment ?? '*'}`;
    if (seen.has(key)) return 'Two rules have the same client and segment. Remove one.';
    seen.add(key);
    const s = r.setting;
    // Only the field for the chosen mode matters; the other one is ignored.
    if (s.mode === 'PCT' && !(s.max_pct > 0 && s.max_pct <= 1000)) return 'Maximum loss % must be above 0 and at most 1000.';
    if (s.mode === 'RUPEE' && !(s.max_rupee >= 0)) return 'Maximum loss in rupees must be zero or more.';
    if (s.mode === 'POINTS' && !((s.max_points ?? 0) > 0)) return 'Maximum loss in points must be above 0.';
    if (!((s.drift ?? 0) >= 0)) return 'Allowed drift must be zero or more.';
    if (!(Number.isInteger(s.grace_sec) && s.grace_sec >= 0 && s.grace_sec <= 3600)) {
      return 'Grace period must be a whole number of seconds from 0 to 3600.';
    }
  }
  return null;
}

/** The rule as a sentence with numbers: what the desk will accept for a sell at ₹100. */
function example(s: RiskSetting): string {
  const drift = Number.isFinite(s.drift) ? s.drift! : 0;
  if (s.mode === 'PCT') {
    const at = 100 * (1 + s.max_pct / 100);
    const up = 100 * (1 + (s.max_pct + drift) / 100);
    return `Example: sold at ₹100. The stop-loss should be at ₹${at.toFixed(2)}; anything up to ₹${up.toFixed(2)} is accepted, higher is flagged.`;
  }
  if (s.mode === 'POINTS') {
    const p = s.max_points ?? 0;
    return `Example: sold at ₹100. The stop-loss should be at ₹${(100 + p).toFixed(2)}; anything up to ₹${(100 + p + drift).toFixed(2)} is accepted, higher is flagged.`;
  }
  return `Example: a position may lose at most ₹${Math.round(s.max_rupee + drift).toLocaleString('en-IN')} if its stop-loss is hit; more is flagged.`;
}

export function Risk({ view, token }: { view: StateView; token: string }) {
  const initial = view.risk?.rules.length ? view.risk.rules : [{ client_id: null, segment: null, setting: DEFAULT }];
  const [rules, setRules] = useState<RiskRule[]>(initial);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [saved, setSaved] = useState(false);

  const patch = (i: number, fn: (r: RiskRule) => RiskRule) => {
    setMsg(null);
    setRules((rs) => rs.map((r, j) => (j === i ? fn(r) : r)));
  };

  const save = async () => {
    const problem = validate(rules);
    if (problem) return setMsg({ kind: 'error', text: problem });
    setBusy(true);
    try {
      // A cleared field in the unused mode would serialize as null, so send the default instead.
      const clean = rules.map((r) => ({
        ...r,
        setting: {
          ...r.setting,
          max_pct: Number.isFinite(r.setting.max_pct) ? r.setting.max_pct : DEFAULT.max_pct,
          max_rupee: Number.isFinite(r.setting.max_rupee) ? r.setting.max_rupee : DEFAULT.max_rupee,
          max_points: Number.isFinite(r.setting.max_points) ? r.setting.max_points : DEFAULT.max_points,
          drift: Number.isFinite(r.setting.drift) ? r.setting.drift : DEFAULT.drift,
        },
      }));
      await saveRisk(token, { rules: clean });
      setMsg(null);
      setSaved(true);
    } catch (e) {
      setMsg({ kind: 'error', text: e instanceof Error ? e.message : 'Could not save' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <section className="core risk-rules" aria-label="Loss limits">
        <div className="core__head">
          <h2>Loss limits</h2>
          <span>The most specific client and segment rule takes priority.</span>
        </div>
        <form className="risk-form" onSubmit={(e) => { e.preventDefault(); void save(); }} noValidate>
          {rules.map((r, i) => {
            const defaultRule = r.client_id === null && r.segment === null;
            const mode = r.setting.mode;
            const percent = mode === 'PCT';
            const limit = mode === 'PCT' ? 'max_pct' : mode === 'POINTS' ? 'max_points' : 'max_rupee';
            const unit = mode === 'PCT' ? '%' : mode === 'POINTS' ? ' pts' : undefined;
            const limitValue = r.setting[limit] ?? DEFAULT[limit]!;
            return (
              <fieldset key={i} className="risk-rule">
                <legend>{defaultRule ? 'Default rule' : `Rule ${i + 1}`}</legend>
                <div className="risk-grid">
                  <Combobox
                    label="Client"
                    placeholder="All clients"
                    emptyMessage="No client matches"
                    value={r.client_id ?? ALL}
                    onValueChange={(v) => patch(i, (x) => ({ ...x, client_id: !v || v === ALL ? null : v }))}
                    options={[{ value: ALL, label: 'All clients' }, ...view.overview.map((c) => ({ value: c.client_id, label: c.name, keywords: [c.group] }))]}
                  />
                  <Select
                    label="Segment"
                    value={r.segment ?? ALL}
                    onValueChange={(v) => patch(i, (x) => ({ ...x, segment: (v === ALL ? null : v) as Segment | null }))}
                    options={[{ value: ALL, label: 'All segments' }, ...SEGMENTS.map((segment) => ({ value: segment, label: segment }))]}
                  />
                  <Select
                    label="Check loss by"
                    value={r.setting.mode}
                    onValueChange={(v) => patch(i, (x) => ({ ...x, setting: { ...x.setting, mode: v as RiskSetting['mode'] } }))}
                    options={[{ value: 'PCT', label: '% of fill price' }, { value: 'POINTS', label: 'Premium points' }, { value: 'RUPEE', label: 'Rupees per leg' }]}
                  />
                  <NumberField
                    size="sm"
                    label={mode === 'PCT' ? 'SL at (% from fill)' : mode === 'POINTS' ? 'SL at (points from fill)' : 'Maximum loss (₹)'}
                    value={Number.isNaN(limitValue) ? DEFAULT[limit]! : limitValue}
                    min={0}
                    max={percent ? 1000 : 100000000}
                    step={mode === 'RUPEE' ? 100 : 0.5}
                    suffix={unit}
                    prefix={mode === 'RUPEE' ? '₹' : undefined}
                    onValueChange={(v) => patch(i, (x) => ({ ...x, setting: { ...x.setting, [limit]: v } }))}
                  />
                  <NumberField
                    size="sm"
                    label="Allowed drift"
                    value={Number.isFinite(r.setting.drift) ? r.setting.drift! : DEFAULT.drift!}
                    min={0}
                    max={mode === 'RUPEE' ? 100000000 : 100}
                    step={mode === 'RUPEE' ? 100 : 0.5}
                    suffix={unit}
                    prefix={mode === 'RUPEE' ? '₹' : undefined}
                    onValueChange={(v) => patch(i, (x) => ({ ...x, setting: { ...x.setting, drift: v } }))}
                  />
                  <Select
                    label="Allowed product"
                    value={r.setting.product ?? ANY}
                    onValueChange={(v) => patch(i, (x) => ({ ...x, setting: { ...x.setting, product: v === ANY ? null : (v as RiskSetting['product']) } }))}
                    options={PRODUCTS}
                  />
                  <NumberField
                    size="sm"
                    label="Grace (seconds)"
                    value={Number.isNaN(r.setting.grace_sec) ? DEFAULT.grace_sec : r.setting.grace_sec}
                    min={0}
                    max={3600}
                    step={1}
                    largeStep={15}
                    suffix=" s"
                    onValueChange={(v) => patch(i, (x) => ({ ...x, setting: { ...x.setting, grace_sec: Math.round(v) } }))}
                  />
                  {!defaultRule && (
                    <button type="button" className="btn risk-grid__remove" onClick={() => {
                      setMsg(null);
                      setRules((rs) => rs.filter((_, j) => j !== i));
                    }}>
                      <TrashCan size={16} aria-hidden="true" /> Remove
                    </button>
                  )}
                </div>
                <p className="risk-example">{example(r.setting)}</p>
              </fieldset>
            );
          })}
          <p className="risk-form__hint">SL at is where the stop should sit, measured from the fill price; allowed drift is how far past it a stop may be before it is flagged (60% with 2 of drift accepts 61.5%, flags 65%). Grace is the time allowed for a new position to receive a stop-loss. Allowed product checks every order: any order with another product type is flagged in the order book under Wrong product.</p>
          {msg && <Alert tone={msg.kind === 'success' ? 'success' : 'danger'} title={msg.text} />}
          <div className="form-actions">
            <button type="button" className="btn" onClick={() => {
              setMsg(null);
              setRules((rs) => [...rs, { client_id: null, segment: 'OPT', setting: { ...DEFAULT } }]);
            }}>
              <Add size={16} aria-hidden="true" /> Add rule
            </button>
            <button type="submit" className="btn btn--primary" disabled={busy}>
              {busy ? 'Saving…' : 'Save changes'}
            </button>
          </div>
        </form>
      </section>
      <div className="toast-dock">
        <Toast title="Risk limits saved" description="Every leg was re-checked against the new limits." open={saved} onOpenChange={setSaved} />
      </div>
    </>
  );
}
