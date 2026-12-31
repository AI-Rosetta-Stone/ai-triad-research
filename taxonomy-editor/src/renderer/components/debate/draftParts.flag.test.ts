// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/3885 (D-364): Test my draft's per-part flow is on in the desktop app and off on the website. */
import { afterEach, describe, expect, it, vi } from 'vitest';

async function flagFor(target: string): Promise<boolean> {
  vi.stubEnv('VITE_TARGET', target);
  vi.resetModules();
  return (await import('./draftParts.flag')).DRAFT_PARTS_ENABLED;
}

describe('DRAFT_PARTS_ENABLED', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

  it('is on in the desktop build', async () => { expect(await flagFor('electron')).toBe(true); });
  it('is off in the website build', async () => { expect(await flagFor('web')).toBe(false); });
});
