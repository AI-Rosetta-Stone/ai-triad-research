// @vitest-environment node
// t/2429: the startup wiring of the site-state stores.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { wireSiteState, WIRED_STORES, EVIDENCE_READ_DELAY_MS, EVIDENCE_READ_INTERVAL_MS } from '../storage/siteStateWiring.js';
import { configureAllowlistState, isAllowlisted, _resetAllowlistCache } from '../storage/allowlistStore.js';
import type { StateBlobPort } from '../storage/siteStatePort.js';

/** The port the environment would give, for the tests that wire the way server.ts does (no port passed). */
const envPort = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('../storage/siteStatePort.js', async (load) => ({ ...(await load<object>()), azureStatePortFromEnv: () => envPort.current }));

const port: StateBlobPort = { read: async () => null, readIfChanged: async () => null, write: async () => ({ etag: 'e' }) } as unknown as StateBlobPort;
/** The other wired stores, which a start with blob storage must also name (t/2431). */
const LISTS = 'authorized-users=0,role-records=0,proxy-tiers=0';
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
    expect(wireSiteState({ SITE_STATE_PHASES: `admin-allowlist=3,${LISTS}` }, port).store('admin-allowlist').phase).toBe(3);
    expect(wireSiteState({ SITE_STATE_PHASES: `admin-allowlist=0,feature-flags=0,${LISTS}` }, port).store('admin-allowlist').phase).toBe(0);
  });
  it('the allowlist actually reads through the wired store: at phase 3 the BLOB decides, not the file', async () => {
    const blobText = JSON.stringify({ version: 1, entries: [{ userId: 'in-blob', email: 'a@example.com', addedAt: '2026-01-01T00:00:00.000Z' }] });
    const p = { read: async () => ({ text: blobText, etag: 'e1' }), readIfChanged: async () => ({ notModified: false, text: blobText, etag: 'e1' }), write: async () => ({ etag: 'e2' }) } as unknown as StateBlobPort;
    wireSiteState({ SITE_STATE_PHASES: `admin-allowlist=3,${LISTS}` }, p);
    _resetAllowlistCache();
    expect(await isAllowlisted('in-blob')).toBe(true);
    expect(await isAllowlisted('not-listed')).toBe(false);
  });
  it('an unknown store or a bad phase is still refused before anything is read', () => {
    expect(() => wireSiteState({ SITE_STATE_PHASES: `admin-allowlist=3,nope=1,${LISTS}` }, port)).toThrow(/unknown store/);
  });
});

describe('t/2429#125: a server that wires at phase 2 or above reads the list on its own', () => {
  afterEach(() => { vi.useRealTimers(); envPort.current = null; });

  const reads = async (phase: number, explicit: boolean): Promise<number[]> => {
    vi.useFakeTimers();
    const read = vi.fn(async () => null);
    const p = { ...port, read } as unknown as StateBlobPort;
    envPort.current = p;
    const env = { SITE_STATE_PHASES: `admin-allowlist=${phase},${LISTS}` };
    if (explicit) wireSiteState(env, p); else wireSiteState(env);
    const seen = [read.mock.calls.length];
    await vi.advanceTimersByTimeAsync(EVIDENCE_READ_DELAY_MS);
    seen.push(read.mock.calls.length);
    await vi.advanceTimersByTimeAsync(EVIDENCE_READ_INTERVAL_MS);
    seen.push(read.mock.calls.length);
    return seen;
  };

  it.each([2, 3])('phase %i: once shortly after start and again each interval', async (phase) => {
    const [atStart, afterDelay, afterInterval] = await reads(phase, false);
    expect(atStart).toBe(0);
    expect(afterDelay).toBeGreaterThan(0);
    expect(afterInterval).toBeGreaterThan(afterDelay!);
  });

  it('phase 1 reads nothing on its own', async () => {
    expect(await reads(1, false)).toEqual([0, 0, 0]);
  });

  it('an operator script that passes its own port gets no timers', async () => {
    expect(await reads(3, true)).toEqual([0, 0, 0]);
  });
});
