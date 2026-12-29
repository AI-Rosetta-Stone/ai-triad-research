// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3718: the settings dialog offers Moonshot, xAI and Zai, so their named env vars must resolve
// like the older backends'. Names match the lib's BACKEND_ENV_KEYS (lib/debate/aiAdapter.ts).
import { afterEach, describe, expect, it, vi } from 'vitest';
import os from 'node:os';
import path from 'node:path';

vi.mock('electron', () => ({
  safeStorage: { isEncryptionAvailable: () => false, encryptString: (s: string) => s, decryptString: (s: string) => s },
  app: { getPath: () => path.join(os.tmpdir(), 'sv-t3718-no-such-dir') },
}));

const NEW_BACKENDS = ['moonshot', 'xai', 'zai'] as const;
const ENV_NAMES: Record<string, string> = { moonshot: 'MOONSHOT_API_KEY', xai: 'XAI_API_KEY', zai: 'ZAI_API_KEY' };

afterEach(() => {
  for (const name of Object.values(ENV_NAMES)) delete process.env[name];
  delete process.env.AI_API_KEY;
});

describe('loadApiKey env resolution (t/3718)', () => {
  it('reads each new backend named env var', async () => {
    const { loadApiKey } = await import('./apiKeyStore.js');
    for (const backend of NEW_BACKENDS) {
      process.env[ENV_NAMES[backend]] = `${backend}-test-key`;
      expect(loadApiKey(backend)).toBe(`${backend}-test-key`);
    }
  });

  it('returns null when the env var is absent and nothing else is configured', async () => {
    const { loadApiKey } = await import('./apiKeyStore.js');
    for (const backend of NEW_BACKENDS) {
      expect(loadApiKey(backend)).toBeNull();
    }
  });
});