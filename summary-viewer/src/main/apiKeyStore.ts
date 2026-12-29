// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { safeStorage } from 'electron';
import fs from 'fs';
import path from 'path';
import { app } from 'electron';
import { ActionableError } from '../../../lib/debate/errors';
import { resolveGenericFallbackKey } from '../../../lib/ai-client/apiKeyFallback';

type Backend = 'gemini' | 'claude' | 'groq' | 'openai' | 'moonshot' | 'xai' | 'zai';

function keyFilePath(backend?: Backend): string {
  const suffix = backend && backend !== 'gemini' ? `-${backend}` : '';
  return path.join(app.getPath('userData'), `api-key${suffix}.enc`);
}

export function storeApiKey(key: string, backend?: Backend): void {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new ActionableError({
      goal: 'Store API key securely via Electron safeStorage',
      problem: 'Encryption is not available on this system',
      location: 'apiKeyStore.ts:storeApiKey',
      nextSteps: [
        'Ensure the OS keychain/credential manager is available (e.g., libsecret on Linux, Keychain on macOS)',
        'Set the API key via environment variable instead (GEMINI_API_KEY, ANTHROPIC_API_KEY, GROQ_API_KEY)',
        'On Linux, install gnome-keyring or kwallet and restart the app',
      ],
    });
  }
  const encrypted = safeStorage.encryptString(key);
  fs.writeFileSync(keyFilePath(backend), encrypted);
}

const ENV_VAR_MAP: Record<string, string> = {
  gemini: 'GEMINI_API_KEY',
  claude: 'ANTHROPIC_API_KEY',
  groq: 'GROQ_API_KEY',
  // t/3718: names as the lib's BACKEND_ENV_KEYS (lib/debate/aiAdapter.ts) uses them.
  moonshot: 'MOONSHOT_API_KEY',
  xai: 'XAI_API_KEY',
  zai: 'ZAI_API_KEY',
};

export function loadApiKey(backend?: Backend): string | null {
  // 1. Encrypted storage (set via Settings dialog)
  const fp = keyFilePath(backend);
  if (fs.existsSync(fp) && safeStorage.isEncryptionAvailable()) {
    try {
      const encrypted = fs.readFileSync(fp);
      const key = safeStorage.decryptString(encrypted);
      if (key) return key;
    } catch { /* telemetry — silent by design */ /* fall through */ }
  }

  // 2. Backend-specific env var
  const envVar = ENV_VAR_MAP[backend ?? 'gemini'];
  if (envVar && process.env[envVar]) return process.env[envVar]!;

  // 3. AI_API_KEY fallback: gemini ONLY (t/4105). For any other backend a set AI_API_KEY throws, naming its own variable.
  const ownBackend = backend ?? 'gemini';
  const fallback = resolveGenericFallbackKey(ownBackend);
  if (fallback) return fallback;

  return null;
}

export function hasApiKey(backend?: Backend): boolean {
  return fs.existsSync(keyFilePath(backend));
}
