// @vitest-environment node

/**
 * t/928: the exit after SIGTERM waits for the poll lease release. shutdownGates is what server.ts's shutdown() hands to
 * process.exit(0); the wiring test pins that shutdown() uses it (shutdown() is a closure over module state, so it
 * cannot be imported and run).
 */

import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { shutdownGates, FORCE_EXIT_TIMEOUT_MS } from '../shutdownOverlayFlush.js';

const settle = () => new Promise<void>((r) => setImmediate(r));

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}

describe('shutdownGates (t/928)', () => {
  it('calls awaitPollLeaseRelease and does not resolve until it does', async () => {
    const release = deferred();
    const backend = { awaitPollLeaseRelease: vi.fn(() => release.promise) };
    let done = false;
    void shutdownGates(backend, Promise.resolve(), Promise.resolve()).then(() => { done = true; });
    await settle();
    expect(backend.awaitPollLeaseRelease).toHaveBeenCalledTimes(1);
    expect(done).toBe(false); // connections closed and overlays flushed, lease still releasing
    release.resolve();
    await settle();
    expect(done).toBe(true);
  });

  it('still waits for connections and the overlay flush', async () => {
    const close = deferred();
    const flush = deferred();
    const backend = { awaitPollLeaseRelease: vi.fn(async () => undefined) };
    let done = false;
    void shutdownGates(backend, close.promise, flush.promise).then(() => { done = true; });
    await settle();
    expect(done).toBe(false);
    close.resolve();
    await settle();
    expect(done).toBe(false);
    flush.resolve();
    await settle();
    expect(done).toBe(true);
  });

  it('a server with no GitHub backend resolves once connections close and overlays flush', async () => {
    await expect(shutdownGates(null, Promise.resolve(), Promise.resolve())).resolves.toBeDefined();
  });

  it('the force-exit timer outlasts the 2 s lease release bound', () => {
    expect(FORCE_EXIT_TIMEOUT_MS).toBeGreaterThan(2000 + 1000);
  });
});

describe('server.ts shutdown() wiring (t/928)', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../server.ts'), 'utf8');

  it('hands process.exit(0) the lease release through shutdownGates, not a bare Promise.all', () => {
    expect(src).toMatch(/shutdownGates\(githubBackend, closeDone, flushDone\)\.then\(\(\) => \{[^\n]*\n[^\n]*\n\s*process\.exit\(0\);/);
    expect(src).not.toMatch(/Promise\.all\(\[closeDone, flushDone\]\)/);
  });

  it('starts the backend shutdown (which begins the release) before waiting on the gates', () => {
    expect(src.indexOf('githubBackend.shutdown()')).toBeGreaterThan(-1);
    expect(src.indexOf('githubBackend.shutdown()')).toBeLessThan(src.indexOf('shutdownGates(githubBackend'));
  });
});
