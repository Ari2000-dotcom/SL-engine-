import { useState } from 'react';
import { Eye, EyeOff, KeyRound } from 'lucide-react';
import { fetchCredentials, saveCredentials, type Credentials } from '../api';
import type { Broker } from '../types';

interface FieldDef {
  key: string;
  label: string;
  secret?: boolean;
  hint?: string;
  top?: 'api_key' | 'api_secret';
}

const FIELDS: Record<Broker, FieldDef[]> = {
  ZERODHA: [
    { key: 'api_key', top: 'api_key', label: 'API key' },
    { key: 'api_secret', top: 'api_secret', label: 'API secret', secret: true },
    { key: 'user_id', label: 'Zerodha user ID', hint: 'Needed with password and TOTP for automatic sign-in' },
    { key: 'password', label: 'Kite password', secret: true },
    { key: 'totp_secret', label: 'TOTP secret', secret: true, hint: 'The text key under the QR code, not a 6-digit code' },
  ],
  ANGEL: [
    { key: 'api_key', top: 'api_key', label: 'API key', hint: 'The short key from the SmartAPI dashboard' },
    { key: 'client_code', label: 'Client code' },
    { key: 'pin', label: 'MPIN', secret: true },
    { key: 'totp_secret', label: 'TOTP secret', secret: true },
  ],
  KOTAK: [
    { key: 'api_key', top: 'api_key', label: 'App access token', secret: true, hint: 'From the Neo API dashboard' },
    { key: 'mobile', label: 'Registered mobile' },
    { key: 'ucc', label: 'Client code (UCC)' },
    { key: 'mpin', label: 'MPIN', secret: true },
    { key: 'totp_secret', label: 'TOTP secret', secret: true },
  ],
};

function valueOf(c: Credentials, f: FieldDef): string {
  if (f.top === 'api_key') return c.api_key ?? '';
  if (f.top === 'api_secret') return c.api_secret ?? '';
  return c.extra[f.key] ?? '';
}

function Row({ def, value, onChange }: { def: FieldDef; value: string; onChange: (v: string) => void }) {
  const [shown, setShown] = useState(false);
  return (
    <label className="fld cred-row">
      <span>{def.label}</span>
      <span className="cred-row__box">
        <input type={def.secret && !shown ? 'password' : 'text'} value={value} onChange={(e) => onChange(e.target.value)} spellCheck={false} autoCapitalize="off" autoComplete="off" />
        {def.secret && (
          <button type="button" className="iconbtn" onClick={() => setShown((v) => !v)} aria-label={shown ? `Hide ${def.label}` : `Show ${def.label}`}>
            {shown ? <EyeOff size={16} /> : <Eye size={16} />}
          </button>
        )}
      </span>
      {def.hint && <small>{def.hint}</small>}
    </label>
  );
}

/** Every stored key for one broker account, shown on request, each one editable. */
export function CredentialsEditor({ token, accountId, broker }: { token: string; accountId: string; broker: Broker }) {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState<Credentials | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const defs = FIELDS[broker];

  const toggle = async () => {
    if (open) return setOpen(false);
    setError(null);
    try {
      const c = await fetchCredentials(token, accountId);
      setLoaded(c);
      setForm(Object.fromEntries(defs.map((f) => [f.key, valueOf(c, f)])));
      setOpen(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the keys');
    }
  };

  const changed = loaded ? defs.filter((f) => (form[f.key] ?? '').trim() !== valueOf(loaded, f)) : [];

  const submit = async () => {
    if (!loaded || changed.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const body: { api_key?: string; api_secret?: string; extra?: Record<string, string> } = {};
      for (const f of changed) {
        const v = form[f.key].trim();
        if (f.top === 'api_key') body.api_key = v;
        else if (f.top === 'api_secret') body.api_secret = v;
        else (body.extra ??= {})[f.key] = v;
      }
      await saveCredentials(token, accountId, body);
      setLoaded(await fetchCredentials(token, accountId));
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the keys');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="cred">
      <button type="button" className="btn btn--quiet" onClick={toggle} aria-expanded={open}>
        <KeyRound size={15} aria-hidden="true" /> {open ? 'Hide keys' : 'Show keys'}
      </button>
      {error && <p className="cd-err" role="alert">{error}</p>}
      {open && loaded && (
        <div className="cred__form">
          {defs.map((f) => (
            <Row key={f.key} def={f} value={form[f.key] ?? ''} onChange={(v) => { setForm((p) => ({ ...p, [f.key]: v })); setSaved(false); }} />
          ))}
          {broker === 'ZERODHA' && (
            <p className="cred__note">Today&apos;s access token: {loaded.access_token ? 'saved' : 'not set'}. Paste a new one on Connections.</p>
          )}
          <div className="cred__actions">
            <span className="cred__note">{saved && changed.length === 0 ? 'Saved. The account is signing in with the new keys.' : changed.length ? `${changed.length} changed` : 'No changes yet'}</span>
            <button type="button" className="btn btn--primary" disabled={changed.length === 0 || busy} onClick={submit}>{busy ? 'Saving…' : 'Save keys'}</button>
          </div>
        </div>
      )}
    </div>
  );
}
