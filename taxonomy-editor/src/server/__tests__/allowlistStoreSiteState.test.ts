// @vitest-environment node
//
// t/2429 (D-195 c, group 1): the admin allowlist as the 'admin-allowlist' site-state store. The phases, the no-fallback rule for an authorization store (Security, t/2425#6),
// the conditional write with its retry, and the unconfigured pass-through.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const { serverWarn } = vi.hoisted(() => ({ serverWarn: vi.fn() }));
vi.mock('../logger.js', () => ({
  log: {
    api: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    server: { info: vi.fn(), warn: serverWarn, error: vi.fn(), debug: vi.fn() },
  },
  getRequestId: () => 'req-test',
  LOG_MAX_LINE_BYTES: 65536,
  writeFramedNdjson: vi.fn(),
}));

import { getEntries, isAllowlisted, addEntry, removeEntry, configureAllowlistState, _resetAllowlistCache } from '../storage/allowlistStore.js';
import { SiteState } from '../storage/siteStateStore.js';
import { StateConflictError, type StateBlobPort } from '../storage/siteStatePort.js';
import type { AllowlistEntry } from '../../../../lib/allowlist/types.js';

const BLOB = 'site-state/admin-allowlist/current.json';

class FakePort implements StateBlobPort {
  blobs = new Map<string, { text: string; etag: string }>();
  failRead = false;
  failWrite = false;
  /** Called before each write: lets a test make another writer win the race. */
  beforeWrite: (() => void) | null = null;
  writes = 0;
  reads = 0;
  private n = 0;
  async read(name: string) { this.reads++; if (this.failRead) throw new Error('blob down'); const b = this.blobs.get(name); return b ? { ...b } : null; }
  async readIfChanged(name: string, etag: string) {
    if (this.failRead) throw new Error('blob down');
    const b = this.blobs.get(name); if (!b) return null;
    return b.etag === etag ? { notModified: true as const } : { notModified: false as const, text: b.text, etag: b.etag };
  }
  async write(name: string, text: string, expected: string | null) {
    this.beforeWrite?.();
    if (this.failWrite) throw new Error('blob write down');
    const cur = this.blobs.get(name);
    if ((expected === null && cur) || (expected !== null && cur?.etag !== expected)) throw new StateConflictError(name);
    this.writes++;
    const etag = `e${++this.n}`; this.blobs.set(name, { text, etag }); return { etag };
  }
  put(entries: AllowlistEntry[]): void { this.blobs.set(BLOB, { text: JSON.stringify({ version: 1, entries }), etag: `seed${++this.n}` }); }
}

let dataRoot: string;
const SAVED: Record<string, string | undefined> = {};
const file = () => path.join(dataRoot, 'admin', 'admin-allowlist.json');
const entry = (userId: string): AllowlistEntry => ({ userId, email: `${userId}@example.com`, addedAt: '2026-09-16T00:00:00.000Z' });
const writeFile = (entries: AllowlistEntry[]) => { fs.mkdirSync(path.dirname(file()), { recursive: true }); fs.writeFileSync(file(), JSON.stringify({ version: 1, entries })); };
const fileUsers = (): string[] => (JSON.parse(fs.readFileSync(file(), 'utf8')) as { entries: AllowlistEntry[] }).entries.map(e => e.userId);
const blobUsers = (port: FakePort): string[] => (JSON.parse(port.blobs.get(BLOB)!.text) as { entries: AllowlistEntry[] }).entries.map(e => e.userId);
const wire = (port: FakePort | null, phase: number) => configureAllowlistState(new SiteState({ port, phases: `admin-allowlist=${phase}` }).store('admin-allowlist'));

describe('allowlistStore on the site-state module (t/2429)', () => {
  beforeEach(() => {
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'allowlist-ss-'));
    for (const k of ['AI_TRIAD_DATA_ROOT', 'AI_TRIAD_STATE_ROOT']) SAVED[k] = process.env[k];
    process.env.AI_TRIAD_DATA_ROOT = dataRoot;
    delete process.env.AI_TRIAD_STATE_ROOT;
    serverWarn.mockClear();
  });
  afterEach(() => {
    configureAllowlistState(null);
    for (const k of ['AI_TRIAD_DATA_ROOT', 'AI_TRIAD_STATE_ROOT']) { if (SAVED[k] === undefined) delete process.env[k]; else process.env[k] = SAVED[k]; }
    fs.rmSync(dataRoot, { recursive: true, force: true });
    _resetAllowlistCache();
  });

  it('unconfigured (desktop, local): a phase-0 pass-through to the file, add and remove included', async () => {
    configureAllowlistState(null);
    writeFile([entry('alice')]);
    expect(await isAllowlisted('alice')).toBe(true);
    await addEntry(entry('bob'));
    expect(fileUsers()).toEqual(['alice', 'bob']);
    await removeEntry('alice');
    expect(fileUsers()).toEqual(['bob']);
  });

  it('phase 2: the FILE is read (the blob is only shadowed); a write goes to the file and then the blob', async () => {
    const port = new FakePort();
    wire(port, 2);
    writeFile([entry('alice')]);
    expect((await getEntries()).map(e => e.userId)).toEqual(['alice']);
    await addEntry(entry('bob'));
    expect(fileUsers()).toEqual(['alice', 'bob']);
    expect(blobUsers(port)).toEqual(['alice', 'bob']);
  });

  it('phase 3: reads the BLOB; a user the file still lists but the blob revoked is NOT allowlisted', async () => {
    const port = new FakePort();
    wire(port, 3);
    writeFile([entry('alice'), entry('mallory')]);
    port.put([entry('alice')]);
    expect(await isAllowlisted('alice')).toBe(true);
    expect(await isAllowlisted('mallory')).toBe(false);
  });

  it('phase 3, NO FALLBACK: an unreadable blob, or an absent one while the file has data, fails closed to [] with a WARN, never the file', async () => {
    const port = new FakePort();
    wire(port, 3);
    writeFile([entry('alice')]);
    port.put([entry('alice')]);
    port.failRead = true;
    expect(await getEntries()).toEqual([]);
    expect(serverWarn).toHaveBeenCalled();
    port.failRead = false;
    port.blobs.clear();
    _resetAllowlistCache();
    expect(await getEntries()).toEqual([]);
    expect(await isAllowlisted('alice')).toBe(false);
  });

  it('phase 3 writes: the blob first, then the file; remove is the same', async () => {
    const port = new FakePort();
    wire(port, 3);
    writeFile([entry('alice')]);
    port.put([entry('alice')]);
    port.reads = 0;
    await addEntry(entry('bob'));
    expect(port.reads).toBe(1); // the write is conditional on the version READ (its etag): the module does not look the version up again at write time
    expect(blobUsers(port)).toEqual(['alice', 'bob']);
    expect(fileUsers()).toEqual(['alice', 'bob']);
    await removeEntry('alice');
    expect(blobUsers(port)).toEqual(['bob']);
    expect(fileUsers()).toEqual(['bob']);
    expect(await isAllowlisted('alice')).toBe(false);
  });

  it('a write refused because another replica wrote first re-reads and retries, keeping the other writer\'s entry; a persistent conflict throws and writes nothing', async () => {
    const port = new FakePort();
    wire(port, 3);
    writeFile([entry('alice')]);
    port.put([entry('alice')]);
    let raced = false;
    port.beforeWrite = () => { if (!raced) { raced = true; port.put([entry('alice'), entry('carol')]); } };
    await addEntry(entry('bob'));
    expect(blobUsers(port).sort()).toEqual(['alice', 'bob', 'carol']);

    port.beforeWrite = () => { port.put([entry('alice'), entry(`x${Math.random()}`)]); }; // loses every race
    const before = port.writes;
    await expect(addEntry(entry('dave'))).rejects.toBeInstanceOf(StateConflictError);
    expect(port.writes).toBe(before);
    expect(blobUsers(port)).not.toContain('dave');
  });

  it('the write path never truncates: an unreadable blob (or an unreadable file) aborts the write instead of starting from []', async () => {
    const port = new FakePort();
    wire(port, 3);
    writeFile([entry('alice'), entry('bob')]);
    port.put([entry('alice'), entry('bob')]);
    port.failRead = true;
    await expect(addEntry(entry('carol'))).rejects.toThrow();
    port.failRead = false;
    expect(blobUsers(port)).toEqual(['alice', 'bob']);
    configureAllowlistState(null);
    fs.writeFileSync(file(), '{nope');
    await expect(addEntry(entry('carol'))).rejects.toThrow();
    expect(fs.readFileSync(file(), 'utf8')).toBe('{nope');
  });

  it('a blob write failure at phase 3 fails the write and leaves the file alone', async () => {
    const port = new FakePort();
    wire(port, 3);
    writeFile([entry('alice')]);
    port.put([entry('alice')]);
    port.failWrite = true;
    await expect(addEntry(entry('bob'))).rejects.toThrow();
    expect(fileUsers()).toEqual(['alice']);
    expect(await isAllowlisted('bob')).toBe(false);
  });

  it('two overlapping changes in one process both land (at phase 0 and at phase 3): a lost REMOVAL would keep an access meant to be revoked', async () => {
    configureAllowlistState(null);
    writeFile([entry('alice'), entry('mallory')]);
    await Promise.all([addEntry(entry('bob')), removeEntry('mallory'), addEntry(entry('carol'))]);
    expect(fileUsers().sort()).toEqual(['alice', 'bob', 'carol']);
    _resetAllowlistCache();
    expect(await isAllowlisted('mallory')).toBe(false);

    const port = new FakePort();
    wire(port, 3);
    writeFile([entry('alice'), entry('mallory')]);
    port.put([entry('alice'), entry('mallory')]);
    await Promise.all([addEntry(entry('bob')), removeEntry('mallory'), addEntry(entry('carol'))]);
    expect(blobUsers(port).sort()).toEqual(['alice', 'bob', 'carol']);
  });

  it('a change that fails does not block the next one, and its caller sees the failure', async () => {
    const port = new FakePort();
    wire(port, 3);
    writeFile([entry('alice')]);
    port.put([entry('alice')]);
    port.failWrite = true;
    const failing = addEntry(entry('bob'));
    const next = addEntry(entry('carol'));
    await expect(failing).rejects.toThrow();
    port.failWrite = false;
    await expect(next).resolves.toBeUndefined();
    expect(blobUsers(port)).toEqual(['alice', 'carol']);
  });

  it('removing a user that is not listed writes nothing', async () => {
    const port = new FakePort();
    wire(port, 3);
    port.put([entry('alice')]);
    writeFile([entry('alice')]);
    await removeEntry('ghost');
    expect(port.writes).toBe(0);
  });
});
