// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1550: AI_TRIAD_SOURCES_ROOT beats .aitriad.json sources_root, so a capture's scratch sources are used.

import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { resolveSourcesRoot } from '../sourcesRootResolver.js';

describe('resolveSourcesRoot (t/1550)', () => {
  let tmp: string;
  let scratch: string;
  let real: string;
  let legacy: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sources-root-'));
    scratch = path.join(tmp, 'scratch-sources');
    real = path.join(tmp, 'ai-triad-sources');
    legacy = path.join(tmp, 'data', 'sources');
    for (const d of [scratch, real, legacy]) fs.mkdirSync(d, { recursive: true });
  });
  afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

  it('env beats .aitriad.json sources_root', () => {
    expect(resolveSourcesRoot({ env: scratch, configRoot: real, projectRoot: tmp, legacyDir: legacy })).toBe(scratch);
  });

  it('without the env var the config sources_root wins over the legacy dir, as before', () => {
    expect(resolveSourcesRoot({ env: undefined, configRoot: real, projectRoot: tmp, legacyDir: legacy })).toBe(real);
    expect(resolveSourcesRoot({ env: '', configRoot: '../ai-triad-sources', projectRoot: path.join(tmp, 'repo'), legacyDir: legacy })).toBe(real);
  });

  it('an env var naming a missing directory falls through to config, then legacy, then null', () => {
    const missing = path.join(tmp, 'nope');
    expect(resolveSourcesRoot({ env: missing, configRoot: real, projectRoot: tmp, legacyDir: legacy })).toBe(real);
    expect(resolveSourcesRoot({ env: missing, configRoot: path.join(tmp, 'gone'), projectRoot: tmp, legacyDir: legacy })).toBe(legacy);
    expect(resolveSourcesRoot({ env: missing, configRoot: undefined, projectRoot: tmp })).toBeNull();
  });

  it('a relative env value resolves against the project root', () => {
    expect(resolveSourcesRoot({ env: 'scratch-sources', configRoot: real, projectRoot: tmp })).toBe(scratch);
  });
});
