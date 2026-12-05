// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/**
 * t/1278: sourcesIndexVersion() is part of the node source index's invalidation signature, checked on every
 * index-cache use. It must not fetch per call: the version is memoized for a short window, the ABSENT result
 * included (an absent file is never negative-cached by the backend, so each call would be a raw fetch);
 * a read failure keeps the last token and WARNs once per outage. Real filesystem backend in an mkdtemp dir.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

const warn = vi.fn();
vi.mock('../logger.js', async () => {
  const actual = await vi.importActual<typeof import('../logger.js')>('../logger.js');
  return { ...actual, log: { ...actual.log, server: { ...actual.log.server, warn } } };
});

describe('sourcesIndexVersion (t/1278)', () => {
  let dataRoot: string;
  let indexPath: string;

  beforeEach(() => {
    warn.mockClear();
    vi.useFakeTimers({ toFake: ['Date'] });
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 't1278-version-'));
    fs.mkdirSync(path.join(dataRoot, 'summaries'), { recursive: true });
    fs.mkdirSync(path.join(dataRoot, 'taxonomy', 'Origin'), { recursive: true });
    indexPath = path.join(dataRoot, 'taxonomy', 'Origin', 'sources-index.json');
    process.env.AI_TRIAD_DATA_ROOT = dataRoot;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    fs.rmSync(dataRoot, { recursive: true, force: true });
    delete process.env.AI_TRIAD_DATA_ROOT;
  });

  async function load() {
    const reader = await import('../storage/sourcesIndexReader.js');
    const { getBackend } = await import('../storage/fileIO.js');
    reader.clearSourcesIndexVersionMemoForTests();
    const backend = getBackend();
    return { reader, backend, spy: vi.spyOn(backend, 'readFileWithVersion') };
  }

  it('present: many calls inside the window make exactly one fetch and return the same version', async () => {
    fs.writeFileSync(indexPath, '{"schema_version":1,"docs":[]}');
    const { reader, spy } = await load();
    const first = await reader.sourcesIndexVersion();
    expect(first).not.toBe('');
    for (let i = 0; i < 20; i++) expect(await reader.sourcesIndexVersion()).toBe(first);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('absent: many calls inside the window make exactly one fetch (negative result cached) and return \'\'', async () => {
    const { reader, spy } = await load();
    for (let i = 0; i < 20; i++) expect(await reader.sourcesIndexVersion()).toBe('');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('after the window the file is read again: a file that appeared or changed gives a new version', async () => {
    const { reader, spy } = await load();
    expect(await reader.sourcesIndexVersion()).toBe('');
    fs.writeFileSync(indexPath, '{"schema_version":1,"docs":[]}');
    expect(await reader.sourcesIndexVersion()).toBe(''); // still inside the window
    vi.setSystemTime(Date.now() + 61_000);
    const v1 = await reader.sourcesIndexVersion();
    expect(v1).not.toBe('');
    fs.writeFileSync(indexPath, '{"schema_version":1,"docs":[],"x":1}');
    vi.setSystemTime(Date.now() + 61_000);
    expect(await reader.sourcesIndexVersion()).not.toBe(v1);
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('a read failure keeps the last token, makes one attempt per window, and WARNs once per outage', async () => {
    fs.writeFileSync(indexPath, '{"schema_version":1,"docs":[]}');
    const { reader, spy } = await load();
    const good = await reader.sourcesIndexVersion();
    spy.mockRejectedValue(new Error('github 502'));
    vi.setSystemTime(Date.now() + 61_000);
    expect(await reader.sourcesIndexVersion()).toBe(good);
    expect(await reader.sourcesIndexVersion()).toBe(good); // same window: no second attempt
    vi.setSystemTime(Date.now() + 61_000);
    expect(await reader.sourcesIndexVersion()).toBe(good);
    const outageWarns = () => warn.mock.calls.filter(c => String(c[1]).includes('version unreadable'));
    expect(outageWarns()).toHaveLength(1); // two failed attempts, one WARN
    spy.mockRestore();
    vi.setSystemTime(Date.now() + 61_000);
    expect(await reader.sourcesIndexVersion()).toBe(good); // recovered: same file, same version, no change
    const again = vi.spyOn((await import('../storage/fileIO.js')).getBackend(), 'readFileWithVersion').mockRejectedValue(new Error('again'));
    vi.setSystemTime(Date.now() + 61_000);
    await reader.sourcesIndexVersion();
    expect(outageWarns()).toHaveLength(2); // a new outage warns again
    again.mockRestore();
  });
});
