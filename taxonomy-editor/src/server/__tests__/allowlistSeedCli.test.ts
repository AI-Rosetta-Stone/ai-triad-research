// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/** t/2429: the allowlist seed CLI. Hash-bound, never forced, read back, one line out and never a user id. */

import { describe, it, expect } from 'vitest';
import crypto from 'node:crypto';
import { runAllowlistSeed, allowlistEntryCount, ALLOWLIST_SEED_BLOB } from '../storage/allowlistSeedCli.js';
import { StateConflictError, type StateBlobPort } from '../storage/siteStatePort.js';

const TEXT = JSON.stringify({ entries: [{ userId: 'github:secret-person-1' }, { userId: 'github:secret-person-2' }] });
const HASH = crypto.createHash('sha256').update(TEXT, 'utf8').digest('hex');

function fakePort(initial?: string) {
  const blobs = new Map<string, { text: string; etag: string }>();
  if (initial !== undefined) blobs.set(ALLOWLIST_SEED_BLOB, { text: initial, etag: 'e1' });
  const writes: Array<{ expected: string | null }> = [];
  let corrupt = false;
  const port: StateBlobPort = {
    async read(n) { const b = blobs.get(n); return b ? { ...b } : null; },
    async readIfChanged() { throw new Error('unused'); },
    async write(n, text, expected) {
      const cur = blobs.get(n);
      if ((expected === null && cur) || (expected !== null && cur?.etag !== expected)) throw new StateConflictError(n);
      writes.push({ expected });
      blobs.set(n, { text: corrupt ? text + ' ' : text, etag: `e${writes.length + 1}` });
      return { etag: 'x' };
    },
  };
  return { port, blobs, writes, corrupt: () => { corrupt = true; } };
}
const run = (argv: string[], port: StateBlobPort | null, text = TEXT) => runAllowlistSeed(argv, { readFile: () => text, port });

describe('dry-run', () => {
  it('prints hash, count and blob path, never an id', async () => {
    const r = await run(['dry-run', '--file', 'f'], null);
    expect(r).toEqual({ line: `OK file-sha256=${HASH} entries=2 blob-path=${ALLOWLIST_SEED_BLOB}`, code: 0 });
    expect(r.line).not.toContain('secret-person');
  });
  it('--with-blob reports the blob absent or present by hash and etag', async () => {
    expect((await run(['dry-run', '--file', 'f', '--with-blob'], fakePort().port)).line).toMatch(/blob=absent$/);
    const p = fakePort('{"entries":[]}');
    expect((await run(['dry-run', '--file', 'f', '--with-blob'], p.port)).line).toMatch(/blob=present blob-sha256=[0-9a-f]{64} blob-etag=e1$/);
  });
  it('--with-blob with no storage is refused; a non-allowlist file is refused', async () => {
    expect((await run(['dry-run', '--file', 'f', '--with-blob'], null)).line).toBe('REFUSED no-blob-storage');
    expect((await run(['dry-run', '--file', 'f'], null, '{"x":1}')).line).toBe('REFUSED shape');
    expect((await run(['dry-run', '--file', 'f'], null, 'not json')).line).toBe('REFUSED shape');
  });
});

describe('seed', () => {
  it('writes an absent blob If-None-Match, reads it back', async () => {
    const p = fakePort();
    const r = await run(['seed', '--file', 'f', '--expect-sha256', HASH], p.port);
    expect(r).toEqual({ line: `SEEDED file-sha256=${HASH} entries=2 readback=identical`, code: 0 });
    expect(p.writes).toEqual([{ expected: null }]);
    expect(p.blobs.get(ALLOWLIST_SEED_BLOB)?.text).toBe(TEXT);
  });
  it('refuses without or with a wrong expected hash, and writes nothing', async () => {
    const p = fakePort();
    expect((await run(['seed', '--file', 'f'], p.port)).line).toBe('REFUSED no-expect-sha256');
    expect((await run(['seed', '--file', 'f', '--expect-sha256', 'ab'.repeat(32)], p.port)).line).toBe('REFUSED hash-mismatch');
    expect(p.writes).toHaveLength(0);
  });
  it('stops on an existing different blob unless its current etag is named; then If-Match', async () => {
    const p = fakePort('{"entries":[]}');
    expect((await run(['seed', '--file', 'f', '--expect-sha256', HASH], p.port)).line).toBe('REFUSED blob-exists');
    expect((await run(['seed', '--file', 'f', '--expect-sha256', HASH, '--expect-blob-etag', 'stale'], p.port)).line).toBe('REFUSED etag-mismatch');
    expect(p.writes).toHaveLength(0);
    const ok = await run(['seed', '--file', 'f', '--expect-sha256', HASH, '--expect-blob-etag', 'e1'], p.port);
    expect(ok.code).toBe(0);
    expect(p.writes).toEqual([{ expected: 'e1' }]);
  });
  it('an equal blob is "already", no write; an etag for an absent blob is refused', async () => {
    const p = fakePort(TEXT);
    expect((await run(['seed', '--file', 'f', '--expect-sha256', HASH], p.port)).line).toMatch(/already=yes$/);
    expect(p.writes).toHaveLength(0);
    expect((await run(['seed', '--file', 'f', '--expect-sha256', HASH, '--expect-blob-etag', 'e1'], fakePort().port)).line).toBe('REFUSED etag-mismatch');
  });
  it('a read-back that differs fails; a lost race is `conflict`; no storage is refused', async () => {
    const bad = fakePort(); bad.corrupt();
    expect((await run(['seed', '--file', 'f', '--expect-sha256', HASH], bad.port)).line).toBe('REFUSED readback');
    const racing = fakePort();
    const orig = racing.port.write;
    racing.port.write = async (n, t, e) => { racing.blobs.set(n, { text: 'x', etag: 'z' }); return orig(n, t, e); };
    expect((await run(['seed', '--file', 'f', '--expect-sha256', HASH], racing.port)).line).toBe('REFUSED conflict');
    expect((await run(['seed', '--file', 'f', '--expect-sha256', HASH], null)).line).toBe('REFUSED no-blob-storage');
  });
  it('bad usage and unreadable files are fixed words', async () => {
    expect((await run(['seed'], null)).line).toBe('REFUSED usage');
    expect((await run(['nope', '--file', 'f'], null)).line).toBe('REFUSED usage');
    expect((await runAllowlistSeed(['dry-run', '--file', 'f'], { readFile: () => { throw new Error('C:\\secret\\path'); }, port: null })).line).toBe('REFUSED unreadable');
  });
  it('entry count helper', () => {
    expect(allowlistEntryCount('{"entries":[]}')).toBe(0);
    expect(allowlistEntryCount('[]')).toBeNull();
  });
});
