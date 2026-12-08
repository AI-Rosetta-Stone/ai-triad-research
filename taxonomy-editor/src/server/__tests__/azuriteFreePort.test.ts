// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/**
 * t/687 (TL p/50#203): the Azurite test harness fails fast when its own emulator can't take the port, instead of a
 * readiness probe being answered by whatever else listens there.
 */
import { describe, it, expect } from 'vitest';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { freeAzuritePort, spawnOwnAzurite, AZURITE_START_BUDGET_MS, AZURITE_START_HOOK_TIMEOUT_MS } from './azuriteFreePort.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const AZURITE_MAIN = path.resolve(here, '../../../node_modules/azurite/dist/src/blob/main.js');

describe('Azurite harness (t/687)', () => {
  it('freeAzuritePort returns a port nothing is listening on', async () => {
    const port = await freeAzuritePort();
    const server = net.createServer();
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => resolve()); });
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  it('spawnOwnAzurite resolves once its own child listens, on the port asked for', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azurite-harness-ok-'));
    const port = await freeAzuritePort();
    const child = await spawnOwnAzurite(AZURITE_MAIN, dir, port);
    try {
      expect(child.exitCode).toBeNull();
    } finally {
      child.kill();
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* emulator may still hold a handle */ }
    }
  }, AZURITE_START_HOOK_TIMEOUT_MS);

  it('spawnOwnAzurite rejects when another process holds the port (never resolves on a foreign listener)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azurite-harness-taken-'));
    const port = await freeAzuritePort();
    const squatter = net.createServer(socket => socket.destroy());
    await new Promise<void>((resolve, reject) => { squatter.once('error', reject); squatter.listen(port, '127.0.0.1', () => resolve()); });
    try {
      await expect(spawnOwnAzurite(AZURITE_MAIN, dir, port, 15_000)).rejects.toThrow(/spawnOwnAzurite/);
    } finally {
      await new Promise<void>(resolve => squatter.close(() => resolve()));
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* nothing to clean if it never started */ }
    }
  }, AZURITE_START_HOOK_TIMEOUT_MS);

  // t/1557: a start that only times out (a loaded machine) is retried once; a taken port is not.
  describe('start budget under load (t/1557)', () => {
    /** A stand-in for Azurite's main.js: the first run (no marker file yet) hangs silently; later runs report listening at once. */
    function fakeMain(dir: string, port: number, hangFirst: boolean): string {
      const marker = path.join(dir, 'started-once');
      const file = path.join(dir, 'fake-main.js');
      fs.writeFileSync(file, [
        "const fs = require('node:fs');",
        `const marker = ${JSON.stringify(marker)};`,
        `if (${hangFirst} && !fs.existsSync(marker)) { fs.writeFileSync(marker, '1'); setInterval(() => {}, 1000); }`,
        `else { console.log('Azurite Blob service successfully listens on http://127.0.0.1:${port}'); setInterval(() => {}, 1000); }`,
      ].join(String.fromCharCode(10)));
      return file;
    }

    it('the default budget is 60 s and a beforeAll can hold two of them', () => {
      expect(AZURITE_START_BUDGET_MS).toBe(60_000);
      expect(AZURITE_START_HOOK_TIMEOUT_MS).toBeGreaterThanOrEqual(2 * AZURITE_START_BUDGET_MS);
    });

    it('retries once when the first start exceeds the budget, and resolves on the second', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azurite-harness-slow-'));
      const port = await freeAzuritePort();
      const child = await spawnOwnAzurite(fakeMain(dir, port, true), dir, port, 1_500);
      try {
        expect(child.exitCode).toBeNull();
        expect(fs.existsSync(path.join(dir, 'started-once'))).toBe(true); // the first attempt ran and hung
      } finally {
        child.kill();
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* a child may still hold a handle */ }
      }
    }, 20_000);

    it('an exit before listening is NOT retried: a fake Azurite that exits at once is spawned exactly once and rejects naming the port (t/1557, Quality survivor)', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azurite-harness-exit-'));
      const port = await freeAzuritePort();
      const counter = path.join(dir, 'spawns.txt');
      const exiting = path.join(dir, 'exit.js');
      fs.writeFileSync(exiting, 'require("node:fs").appendFileSync(' + JSON.stringify(counter) + ', "x"); process.exit(3);');
      try {
        const err = await spawnOwnAzurite(exiting, dir, port, 5_000).catch((e: unknown) => e as Error);
        expect(err).toBeInstanceOf(Error);
        expect((err as Error).message).toContain('exited (code 3');
        expect((err as Error).message).toContain(`port ${port}`);
        expect(fs.readFileSync(counter, 'utf8')).toBe('x'); // one spawn: no retry on an exit
      } finally {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* a child may still hold a handle */ }
      }
    }, 20_000);

    it('rejects naming the budget when both starts time out', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azurite-harness-hang-'));
      const port = await freeAzuritePort();
      const hang = path.join(dir, 'hang.js');
      fs.writeFileSync(hang, 'setInterval(() => {}, 1000);');
      try {
        await expect(spawnOwnAzurite(hang, dir, port, 700)).rejects.toThrow(/within 700 ms/);
      } finally {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* a child may still hold a handle */ }
      }
    }, 20_000);
  });
});
