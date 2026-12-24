// ServerCard.tsx - Settings: signing in to the viewer's own Jellyfin server.
import React, { useState, useSyncExternalStore } from 'react';
import { Server } from 'lucide-react';
import { SettingsRow, SettingsNote } from 'streamkit/ui/Settings.tsx';
import { connectServer, disconnectServer, getServer, subscribeServer } from '../services/serverAccount.ts';

const field: React.CSSProperties = {
  width: '100%', minHeight: 44, padding: '10px 14px', borderRadius: 12, fontSize: '14px',
  border: '1px solid var(--border-subtle)', background: 'var(--track-bg)', color: 'var(--text-primary)'
};

export const ServerCard: React.FC = () => {
  const server = useSyncExternalStore(subscribeServer, getServer);
  const [address, setAddress] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (server) {
    return (
      <SettingsRow
        first
        icon={<Server size={18} />}
        title={server.serverName}
        hint={`Signed in as ${server.userName} · ${server.url}`}
        onClick={disconnectServer}
        trailing={<span style={{ fontSize: '13px', fontWeight: 700, color: 'var(--accent-danger)' }}>Sign out</span>}
      />
    );
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await connectServer(address, username, password);
      setPassword('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not sign in.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: '10px', padding: '14px 16px' }}>
      <SettingsNote tone="plain">
        Play your own library from a Jellyfin server. Your password is sent only to that server and is not kept.
      </SettingsNote>
      <input style={field} type="text" inputMode="url" autoCapitalize="none" autoCorrect="off" aria-label="Server address" placeholder="Address, e.g. 192.168.1.20:8096" value={address} onChange={e => setAddress(e.target.value)} />
      <input style={field} type="text" autoCapitalize="none" autoCorrect="off" autoComplete="username" aria-label="Server user name" placeholder="User name" value={username} onChange={e => setUsername(e.target.value)} />
      <input style={field} type="password" autoComplete="current-password" aria-label="Server password" placeholder="Password" value={password} onChange={e => setPassword(e.target.value)} />
      <button type="submit" className="interactive" disabled={busy || !address.trim() || !username.trim()} style={{ minHeight: 44, borderRadius: 12, border: 'none', fontWeight: 700, background: 'var(--accent-primary)', color: 'var(--on-accent, #fff)', opacity: busy || !address.trim() || !username.trim() ? 0.5 : 1 }}>
        {busy ? 'Signing in…' : 'Sign in'}
      </button>
      {error && <p role="alert" style={{ fontSize: '12px', color: 'var(--accent-danger)' }}>{error}</p>}
    </form>
  );
};
