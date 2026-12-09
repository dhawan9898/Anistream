// serverSwitch.ts - Servers switched off remotely (site-config.json "disabledServers": host names),
// so a server that breaks can be skipped by every installed app without a release. Kept apart from
// siteConfig.ts so the resolver does not import the plugin layer.
let disabled = new Set<string>();

/** Valid host names only (lower case, no scheme or path), at most 50. */
export function parseDisabledServers(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((h): h is string => typeof h === 'string' && /^[a-z0-9.-]{3,100}$/i.test(h))
    .map(h => h.toLowerCase())
    .slice(0, 50);
}

export function setDisabledServers(hosts: string[]): void {
  disabled = new Set(hosts);
}

/** True when `host` (or a parent domain of it) is switched off. */
export function isServerDisabled(host: string): boolean {
  const h = host.toLowerCase();
  for (const d of disabled) if (h === d || h.endsWith(`.${d}`)) return true;
  return false;
}
