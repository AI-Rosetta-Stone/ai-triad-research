// @vitest-environment node
// t/2429: the startup wiring of the site-state stores.
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { wireSiteState, WIRED_STORES } from '../storage/siteStateWiring.js';
import { configureAllowlistState, isAllowlisted, _resetAllowlistCache } from '../storage/allowlistStore.js';
import type { StateBlobPort } from '../storage/siteStatePort.js';

const port: StateBlobPort = { read: async () => null, readIfChanged: async () => null, write: async () => ({ etag: 'e' }) } as unknown as StateBlobPort;
afterEach(() => configureAllowlistState(null));

describe('wireSiteState', () => {
  it('no blob storage: no list needed, every store a phase-0 pass-through, and a phase above 0 is refused', () => {
    expect(wireSiteState({}, null).store('admin-allowlist').phase).toBe(0);
    expect(() => wireSiteState({ SITE_STATE_PHASES: 'admin-allowlist=2' }, null)).toThrow(/no blob storage/);
  });
  it('blob storage configured: a start whose list does not name every wired store is refused, and says which', () => {
    expect(WIRED_STORES).toContain('admin-allowlist');
    expect(() => wireSiteState({}, port)).toThrow(/does not name the wired store\(s\): admin-allowlist/);
    expect(() => wireSiteState({ SITE_STATE_PHASES: 'feature-flags=0' }, port)).toThrow(/admin-allowlist/);
  });
  it('blob storage configured and the store named: starts at the named phase', () => {
    expect(wireSiteState({ SITE_STATE_PHASES: 'admin-allowlist=3' }, port).store('admin-allowlist').phase).toBe(3);
    expect(wireSiteState({ SITE_STATE_PHASES: 'admin-allowlist=0,feature-flags=0' }, port).store('admin-allowlist').phase).toBe(0);
  });
  it('the allowlist actually reads through the wired store: at phase 3 the BLOB decides, not the file', async () => {
    const blobText = JSON.stringify({ version: 1, entries: [{ userId: 'in-blob', email: 'a@example.com', addedAt: '2026-01-01T00:00:00.000Z' }] });
    const p = { read: async () => ({ text: blobText, etag: 'e1' }), readIfChanged: async () => ({ notModified: false, text: blobText, etag: 'e1' }), write: async () => ({ etag: 'e2' }) } as unknown as StateBlobPort;
    wireSiteState({ SITE_STATE_PHASES: 'admin-allowlist=3' }, p);
    _resetAllowlistCache();
    expect(await isAllowlisted('in-blob')).toBe(true);
    expect(await isAllowlisted('not-listed')).toBe(false);
  });
  it('an unknown store or a bad phase is still refused before anything is read', () => {
    expect(() => wireSiteState({ SITE_STATE_PHASES: 'admin-allowlist=3,nope=1' }, port)).toThrow(/unknown store/);
  });
});

describe('server.ts calls wireSiteState before it listens (Security, t/2429)', () => {
  it('wireSiteState(process.env) is called, once, at startup and BEFORE server.listen: else a phase set on the revision never reaches the store', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'server.ts'), 'utf8');
    const calls = [...src.matchAll(/^\s*wireSiteState\(process\.env\);/gm)];
    expect(calls).toHaveLength(1);
    expect(src).toMatch(/import \{ wireSiteState \} from '\.\/storage\/siteStateWiring\.js';/);
    expect(calls[0]!.index!).toBeLessThan(src.indexOf('server.listen(PORT, BIND_HOST'));
  });
});
