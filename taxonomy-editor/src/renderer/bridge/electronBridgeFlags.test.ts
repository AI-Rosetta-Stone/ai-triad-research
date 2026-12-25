// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3317: the desktop has no server, so getFlags must list every env-electron-* flag the server's seed switches on. A missing one reads as off.

import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => undefined }));

import { api } from './electron-bridge';

const seed = readFileSync(path.resolve(__dirname, '../../server/featureFlags.ts'), 'utf-8');
const seededOn = [...seed.matchAll(/name: '(env-electron-[a-z-]+)', enabled: true/g)].map(m => m[1]!);

describe('desktop feature flags (t/3317)', () => {
  it('finds the seeded desktop flags', () => {
    expect(seededOn).toContain('env-electron-summaries');
  });

  it('returns every desktop flag the seed switches on', async () => {
    const flags = await api.getFlags();
    for (const name of seededOn) expect(flags[name], name).toBe(true);
  });
});
