// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node
// t/2803: every file the manifest names under the taxonomy directory exists in the AI data repository. Moved out of parity.test.ts, which now runs without
// the data repository (the platform run excludes *.aipack.test.ts; AI_TRIAD_REQUIRE_DATA=1 makes an absent data root a failure).

import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { describeAiPack } from '../test-support/aiPackData.js';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST } from './browser.js';

describeAiPack('the built-in AI manifest names only files the AI data repository has', (root) => {
  const manifest = BUILTIN_AI_MANIFEST;
  const ctx = BUILTIN_AI_CONTEXT;
  it('every file the manifest names under the taxonomy directory exists', () => {
    const dir = path.join(root, ...manifest.topic.taxonomyDir.split('/'));
    const names = [...ctx.camps.map((c) => c.taxonomyFile), manifest.situations.file, ...(manifest.modules.policyActions.enabled ? [manifest.modules.policyActions.file] : [])];
    for (const n of names) expect(fs.existsSync(path.join(dir, n)), `${manifest.topic.taxonomyDir}/${n} is named by the manifest but is not in the data repository`).toBe(true);
  });
});
