// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1530: lib's callByUsage reads ai-usages.json (and ai-models.json) from PROJECT_ROOT, which is the resources dir in a packaged app. A file
// the packaged main process reads at run time must be an extraResources entry whose source exists, or the feature fails with a WARN only in the
// packed build. Pins that for the two registry files, and that every extraResources source in the config exists.

import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const teDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const yml = readFileSync(join(teDir, 'electron-builder.yml'), 'utf8');
const extraResourceFroms = [...yml.slice(yml.indexOf('extraResources:')).matchAll(/^\s+- from: "([^"]+)"\s*\r?\n\s+to: "([^"]+)"/gm)].map((m) => ({ from: m[1], to: m[2] }));

describe('electron-builder extraResources (t/1530)', () => {
  it.each(['ai-models.json', 'ai-usages.json'])('ships %s to the resources root', (name) => {
    expect(extraResourceFroms).toContainEqual({ from: `../${name}`, to: name });
  });

  it('every extraResources source exists in the checkout', () => {
    expect(extraResourceFroms.length).toBeGreaterThan(0);
    for (const { from } of extraResourceFroms) expect(existsSync(resolve(teDir, from)), from).toBe(true);
  });
});
