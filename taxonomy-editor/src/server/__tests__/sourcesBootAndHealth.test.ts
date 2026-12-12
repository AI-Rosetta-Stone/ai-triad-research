// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2038 (D-146 C): the boot wiring of the sources repo reader and its /health block. Nothing is configured unless the minter AND the
// repo are present; a reader that cannot be built leaves the server on the legacy path with an error record; the health block is
// counts and flags only.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';

const records: Array<Record<string, any>> = [];
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: (r: Record<string, any>) => { records.push(r); } }) }));

import { bootSourcesReader } from '../sourcesBoot.js';
import { sourcesRepoHealth } from '../routes/sourcesRepoHealth.js';
import { configureSourcesReader, getSourcesReader } from '../storage/hostedEvidenceReader.js';
import type { SourcesRepoReader } from '../storage/sourcesRepoReader.js';

const MINTER = { getToken: async () => 'tok', tokenExpiresAtMs: () => 0 };
const FAKE_READER = (over: Partial<ReturnType<SourcesRepoReader['stats']>> = {}): SourcesRepoReader => ({
  readCanonical: async () => null, recordFallback: () => {},
  stats: () => ({ configured: true, reads: 3, cacheHits: 2, fallbacksToLegacy: 1, failures: 0, circuitOpen: false, rateLimitRemaining: 4000, ...over }),
});

beforeEach(() => { records.length = 0; configureSourcesReader(null); });

describe('t/2038: bootSourcesReader', () => {
  it('without a minter, or without a repo, nothing is configured', () => {
    const configure = vi.fn();
    expect(bootSourcesReader({ getMinter: () => null, getRepo: () => 'o/r', configure })).toBeNull();
    expect(bootSourcesReader({ getMinter: () => MINTER, getRepo: () => null, configure })).toBeNull(); // a malformed SOURCES_REPO
    expect(configure.mock.calls).toEqual([[null], [null]]);
  });
  it('with a minter and a repo it builds the reader for that repo and configures it', () => {
    const reader = FAKE_READER();
    const create = vi.fn(() => reader);
    const configure = vi.fn();
    expect(bootSourcesReader({ getMinter: () => MINTER, getRepo: () => 'owner/sources', create: create as never, configure })).toBe(reader);
    expect(create).toHaveBeenCalledWith({ minter: MINTER, repo: 'owner/sources' });
    expect(configure).toHaveBeenCalledWith(reader);
  });
  it('with no repo override the repo is the fixed default, and a valid SOURCES_REPO override wins', () => {
    const saved = process.env.SOURCES_REPO;
    try {
      const create = vi.fn(() => FAKE_READER());
      delete process.env.SOURCES_REPO;
      bootSourcesReader({ getMinter: () => MINTER, create: create as never, configure: vi.fn() });
      expect(create).toHaveBeenLastCalledWith({ minter: MINTER, repo: 'AI-Rosetta-Stone/ai-triad-sources' });
      process.env.SOURCES_REPO = 'other-owner/other-sources';
      bootSourcesReader({ getMinter: () => MINTER, create: create as never, configure: vi.fn() });
      expect(create).toHaveBeenLastCalledWith({ minter: MINTER, repo: 'other-owner/other-sources' });
    } finally { if (saved === undefined) delete process.env.SOURCES_REPO; else process.env.SOURCES_REPO = saved; }
  });
  it('a malformed SOURCES_REPO means not configured: nothing is built and nothing falls back to the default', () => {
    const saved = process.env.SOURCES_REPO;
    try {
      process.env.SOURCES_REPO = 'not a repo';
      const create = vi.fn(() => FAKE_READER());
      const configure = vi.fn();
      expect(bootSourcesReader({ getMinter: () => MINTER, create: create as never, configure })).toBeNull();
      expect(create).not.toHaveBeenCalled();
      expect(configure).toHaveBeenCalledWith(null);
    } finally { if (saved === undefined) delete process.env.SOURCES_REPO; else process.env.SOURCES_REPO = saved; }
  });
  it('a reader that cannot be built (a malformed repo) leaves the legacy path: null, an error record, no throw', () => {
    const configure = vi.fn();
    const r = bootSourcesReader({ getMinter: () => MINTER, getRepo: () => 'not-a-repo', configure });
    expect(r).toBeNull();
    expect(configure).toHaveBeenLastCalledWith(null);
    expect(records.find((x) => x.component === 'sources-boot')).toMatchObject({ type: 'system.error', level: 'error' });
  });
  it('end to end with the real reader: a configured reader is the one the hosted reader module returns', () => {
    const r = bootSourcesReader({ getMinter: () => MINTER, getRepo: () => 'owner/sources' });
    expect(r).not.toBeNull();
    expect(getSourcesReader()).toBe(r);
  });
});

describe('t/2038: the /health sourcesRepo block', () => {
  it('is { configured: false } until a reader is configured', () => {
    expect(sourcesRepoHealth()).toEqual({ configured: false });
  });
  it('is the reader\'s stats once configured: counts and flags, never a name, token or path', () => {
    configureSourcesReader(FAKE_READER({ circuitOpen: true, failures: 5 }));
    const h = sourcesRepoHealth();
    expect(h).toEqual({ configured: true, reads: 3, cacheHits: 2, fallbacksToLegacy: 1, failures: 5, circuitOpen: true, rateLimitRemaining: 4000 });
    expect(JSON.stringify(h)).not.toMatch(/owner|sources|tok|canonical/);
  });
});

describe('t/2038: server.ts boots the sources reader (a source-level pin: server.ts cannot be imported in a test)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.ts'), 'utf8');
  it('imports it and calls it once, in the hosted (github-api) branch right after the blob backends, never in the filesystem branch', () => {
    expect(src).toMatch(/import \{ bootSourcesReader \} from '\.\/sourcesBoot\.js';/);
    const call = src.indexOf('bootSourcesReader();');
    const blob = src.indexOf('await initAzureBlobBackends(serverRecorder);');
    const elseBranch = src.indexOf('// FilesystemBackend is the default in fileIO.ts');
    expect(call).toBeGreaterThan(blob);
    expect(call).toBeLessThan(elseBranch);
    expect(src.split('bootSourcesReader();').length - 1).toBe(1);
  });
});
