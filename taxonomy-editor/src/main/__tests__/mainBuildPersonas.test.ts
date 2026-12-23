// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2821 (#8434 Quality review): every persona the built-in manifest names must be in what the desktop main build ships. tsc emits only
// imported JSON, so the build's asset script has to bring them; this runs that script into a temp folder.

import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/browser.js';

const teDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

describe('the desktop main build ships the built-in personas', () => {
  it('copies a soul file for every persona the manifest names, where the compiled resolver reads it', () => {
    const out = mkdtempSync(path.join(os.tmpdir(), 'mainassets-'));
    try {
      execFileSync(process.execPath, [path.join(teDir, 'scripts/copy-main-lib-assets.mjs'), out], { stdio: 'pipe' });
      const names = BUILTIN_AI_CONTEXT.personaFiles().map(f => (f.variantId === null ? `${f.campKey}.soul.json` : `${f.campKey}.${f.variantId}.soul.json`));
      expect(names.length).toBeGreaterThanOrEqual(5);
      expect(names.filter(name => !existsSync(path.join(out, 'lib/debate/soul-docs', name)))).toEqual([]);
    } finally {
      guardedFs(out).rmSync(out, { recursive: true, force: true });
    }
  });
});
