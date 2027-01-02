// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/** t/2429#50: the staging-only proofs (absent read, refused stale write, three dual writes) and the compare-equal line. */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const h = vi.hoisted(() => ({ info: vi.fn(), root: '' }));
vi.mock('../logger.js', async (orig) => ({ ...(await orig<typeof import('../logger.js')>()), log: { server: { info: h.info, warn: vi.fn(), error: vi.fn(), debug: vi.fn() } } }));
vi.mock('../config.js', async (orig) => ({ ...(await orig<typeof import('../config.js')>()), getStateRoot: () => h.root }));

import { runSiteStateProbe, PROBE_USER_ID } from '../storage/siteStateProbeCli.js';
import { configureAllowlistState } from '../storage/allowlistStore.js';
import { SiteState } from '../storage/siteStateStore.js';
import { StateConflictError, type StateBlobPort } from '../storage/siteStatePort.js';

function fakePort(opts: { ignoreTags?: boolean } = {}): StateBlobPort & { blobs: Map<string, { text: string; etag: string }> } {
  const blobs = new Map<string, { text: string; etag: string }>();
  let n = 0;
  return {
    blobs,
    async read(name) { return blobs.get(name) ?? null; },
    async readIfChanged() { return null; },
    async write(name, text, expected) {
      const current = blobs.get(name)?.etag ?? null;
      if (!opts.ignoreTags && current !== expected) throw new StateConflictError(name);
      const etag = `e${++n}`;
      blobs.set(name, { text, etag });
      return { etag };
    },
  };
}

/** The other wired stores, which a start with blob storage must also name (t/2431). */
const LISTS = 'authorized-users=0,role-records=0,proxy-tiers=0';
const PHASES = `admin-allowlist=2,${LISTS}`;
const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({ AZURE_USER_CONTENT_CONTAINER: 'staging-user-content', SITE_STATE_PHASES: PHASES, ...extra });
const file = () => path.join(h.root, 'admin', 'admin-allowlist.json');

beforeEach(() => { h.info.mockClear(); h.root = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-')); });
afterEach(() => { configureAllowlistState(null); fs.rmSync(h.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

describe('staging guard and usage', () => {
  it.each(['probe', 'writes'])('%s refuses any container but staging\'s and touches nothing', async (cmd) => {
    for (const e of [{}, { AZURE_USER_CONTENT_CONTAINER: 'user-content' }]) {
      const port = fakePort();
      await expect(runSiteStateProbe([cmd], { env: { ...e, SITE_STATE_PHASES: PHASES }, port })).resolves.toEqual({ line: 'REFUSED not-staging', code: 1 });
      expect(port.blobs.size).toBe(0);
      expect(fs.existsSync(file())).toBe(false);
    }
  });

  it('refuses an unknown command, an extra argument and a missing account', async () => {
    for (const argv of [[], ['seed'], ['probe', '--x']]) await expect(runSiteStateProbe(argv, { env: env(), port: fakePort() })).resolves.toMatchObject({ line: 'REFUSED usage' });
    await expect(runSiteStateProbe(['probe'], { env: env(), port: null })).resolves.toMatchObject({ line: 'REFUSED no-blob-storage' });
  });
});

describe('probe', () => {
  it('proves absent read and refused stale write, on a _probe blob only', async () => {
    const port = fakePort();
    await expect(runSiteStateProbe(['probe'], { env: env(), port })).resolves.toEqual({ line: 'OK absent-read=ok create=ok rewrite=ok stale-write=refused', code: 0 });
    expect([...port.blobs.keys()]).toEqual([expect.stringMatching(/^site-state\/_probe\/[0-9a-f-]{36}\.json$/)]);
  });

  it('a service that accepts the stale write is reported, not passed', async () => {
    await expect(runSiteStateProbe(['probe'], { env: env(), port: fakePort({ ignoreTags: true }) })).resolves.toEqual({ line: 'REFUSED stale-write-accepted', code: 1 });
  });
});

describe('writes', () => {
  it('three dual writes, file equals blob, the list ends empty', async () => {
    const port = fakePort();
    await expect(runSiteStateProbe(['writes'], { env: env(), port })).resolves.toEqual({ line: 'OK absent-compare=yes writes=3 dual-writes=3 identical=yes entries=0', code: 0 });
    expect(fs.readFileSync(file(), 'utf8')).not.toContain(PROBE_USER_ID);
    expect(h.info.mock.calls.map((c) => (c[0] as { event?: string }).event)).toEqual(['compareEqual', 'dualWrites', 'dualWrites', 'dualWrites']);
    // Run again: the file is there now, so the both-absent path is not claimed.
    await expect(runSiteStateProbe(['writes'], { env: env(), port })).resolves.toMatchObject({ line: 'OK absent-compare=not-absent writes=3 dual-writes=3 identical=yes entries=0' });
  });

  it('a failed compare stops before anything is written', async () => {
    const port = fakePort();
    const name = 'site-state/admin-allowlist/current.json';
    port.blobs.set(name, { text: JSON.stringify({ version: 1, entries: [{ userId: 'u9', email: 'e', addedAt: 'x' }] }), etag: 'e0' });
    await expect(runSiteStateProbe(['writes'], { env: env(), port })).resolves.toEqual({ line: 'REFUSED absent-compare', code: 1 });
    expect(fs.existsSync(file())).toBe(false);
    expect(port.blobs.get(name)!.etag).toBe('e0');
  });

  it('refuses outside phases 2 and 3, and over a list that has entries', async () => {
    await expect(runSiteStateProbe(['writes'], { env: env({ SITE_STATE_PHASES: `admin-allowlist=1,${LISTS}` }), port: fakePort() })).resolves.toMatchObject({ line: 'REFUSED phase' });
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    const real = JSON.stringify({ version: 1, entries: [{ userId: 'u1', email: 'e', addedAt: 'x' }] });
    fs.writeFileSync(file(), real);
    const port = fakePort();
    await expect(runSiteStateProbe(['writes'], { env: env(), port })).resolves.toMatchObject({ line: 'REFUSED not-empty' });
    expect(fs.readFileSync(file(), 'utf8')).toBe(real);
    expect(port.blobs.size).toBe(0);
  });
});

describe('writes at phase 3 (t/2429#125 term 6)', () => {
  const NAME = 'site-state/admin-allowlist/current.json';
  const at3 = () => env({ SITE_STATE_PHASES: `admin-allowlist=3,${LISTS}` });
  const EMPTY = JSON.stringify({ version: 1, entries: [] }, null, 2);
  const ONE = JSON.stringify({ version: 1, entries: [{ userId: 'u1', email: 'e', addedAt: 'x' }] });
  const seed = (fileText: string | null, blobText: string | null) => {
    const port = fakePort();
    if (fileText !== null) { fs.mkdirSync(path.dirname(file()), { recursive: true }); fs.writeFileSync(file(), fileText); }
    if (blobText !== null) port.blobs.set(NAME, { text: blobText, etag: 'e0' });
    return port;
  };

  it('three blob-first writes reach the blob, the copies stay equal and the list ends empty', async () => {
    const port = seed(EMPTY, EMPTY);
    await expect(runSiteStateProbe(['writes'], { env: at3(), port })).resolves.toEqual({ line: 'OK writes=3 reached-blob=yes file-write-errors=0 mismatches=0 identical=yes entries=0', code: 0 });
    expect(port.blobs.get(NAME)!.text).toBe(fs.readFileSync(file(), 'utf8'));
    expect(port.blobs.get(NAME)!.text).not.toContain(PROBE_USER_ID);
  });

  it.each([['the file has entries', ONE, EMPTY, 'not-empty'], ['the blob has entries', EMPTY, ONE, 'not-empty'], ['the two differ', EMPTY, null, 'differs']])(
    'refuses when %s, writing nothing', async (_why, fileText, blobText, code) => {
      const port = seed(fileText, blobText);
      await expect(runSiteStateProbe(['writes'], { env: at3(), port })).resolves.toEqual({ line: `REFUSED ${code}`, code: 1 });
      expect(fs.readFileSync(file(), 'utf8')).toBe(fileText);
      expect(port.blobs.get(NAME)?.text ?? null).toBe(blobText);
    });

  it('a blob that cannot be written is reported, and the file is left as it was', async () => {
    const port = seed(EMPTY, EMPTY);
    port.write = async () => { throw new Error('blob down'); };
    await expect(runSiteStateProbe(['writes'], { env: at3(), port })).resolves.toEqual({ line: 'REFUSED writes-failed', code: 1 });
    expect(fs.readFileSync(file(), 'utf8')).toBe(EMPTY);
  });
});

describe('compare-equal line (t/2429#50)', () => {
  const lines = () => h.info.mock.calls.filter((c) => (c[0] as { event?: string }).event === 'compareEqual');
  const none = { read: async () => null, write: async () => {} };

  it('both absent counts; one line per process per day; store name only', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-23T10:00:00Z'));
      const store = new SiteState({ port: fakePort(), phases: PHASES }).store('admin-allowlist');
      await store.read(none);
      await store.read(none);
      expect(lines()).toHaveLength(1);
      expect(lines()[0]![0]).toEqual({ component: 'site-state', store: 'admin-allowlist', phase: 2, event: 'compareEqual' });
      vi.setSystemTime(new Date('2026-12-24T10:00:00Z'));
      await store.read(none);
      expect(lines()).toHaveLength(2);
    } finally { vi.useRealTimers(); }
  });

  it.each([3, 4])('a phase %i read that finds both absent writes the line too (t/2429#53)', async (phase) => {
    const store = new SiteState({ port: fakePort(), phases: `admin-allowlist=${phase}` }).store('admin-allowlist');
    await expect(store.read(none)).resolves.toMatchObject({ text: null });
    expect(lines()).toHaveLength(1);
  });

  it('a mismatch writes no equal line', async () => {
    const store = new SiteState({ port: fakePort(), phases: PHASES }).store('admin-allowlist');
    await store.read({ read: async () => 'file-only', write: async () => {} });
    expect(lines()).toHaveLength(0);
  });
});
