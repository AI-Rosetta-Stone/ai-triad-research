// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3068: the API key methods of the web bridge (validate, store, list, delete, share), moved unchanged from web-bridge.ts (at its
// max-lines ceiling). Anonymous (BYOK) keys live in sessionStorage; signed-in keys go to the server.

import { ALL_API_KEY_BACKENDS } from '@lib/ai-client/types';
import { encryptKeysForSharing, decryptKeysFromSharing } from '../utils/keyShareCrypto';
import { readByokKeys, maskByokKey } from './byokKeys';
import type { AppAPI } from './types';

export interface WebKeyDeps {
  get: <T = unknown>(path: string) => Promise<T>;
  post: <T = unknown>(path: string, body?: unknown) => Promise<T>;
  del: <T = unknown>(path: string) => Promise<T>;
  isAnonymous: () => Promise<boolean>;
  bridgeWarn: <T>(message: string, fallback: T) => (err: unknown) => T;
}

type ApiKeyMethods = Pick<AppAPI, 'validateApiKey' | 'verifyStoredKeys' | 'setApiKey' | 'addApiKey' | 'removeApiKey' | 'getApiKeys' | 'deleteApiKey' | 'deleteAllApiKeys' | 'hasApiKey' | 'getAvailableBackends' | 'getApiKeySummary' | 'exportKeysForSharing' | 'importKeysFromSharing'>;

export function webApiKeyMethods({ get, post, del, isAnonymous, bridgeWarn }: WebKeyDeps): ApiKeyMethods {
  return {
    validateApiKey: (key, backend) => post('/api/keys/validate', { key, backend }),
    verifyStoredKeys: (backend) => post('/api/keys/verify-stored', { backend }),
    setApiKey: async (key, backend) => {
      const storageKey = backend ? `byok-${backend}` : 'byok-api-key';
      sessionStorage.setItem(storageKey, JSON.stringify([key]));
      if (!(await isAnonymous())) {
        await post('/api/keys', { key, backend });
      }
    },
    addApiKey: async (key, backend) => {
      if (await isAnonymous()) {
        const keys = readByokKeys(backend);
        if (!keys.includes(key)) keys.push(key);
        sessionStorage.setItem(`byok-${backend}`, JSON.stringify(keys));
        return { count: keys.length };
      }
      const res = await post<{ keys: { index: number; masked: string }[] }>(`/api/keys/${backend}/add`, { key });
      return { count: res.keys.length };
    },
    removeApiKey: async (index, backend) => {
      if (await isAnonymous()) {
        const keys = readByokKeys(backend);
        if (index >= 0 && index < keys.length) keys.splice(index, 1);
        sessionStorage.setItem(`byok-${backend}`, JSON.stringify(keys));
        return;
      }
      await del(`/api/keys/${backend}/${index}`);
    },
    getApiKeys: async (backend) => {
      if (await isAnonymous()) {
        return readByokKeys(backend).map((k, i) => ({ index: i, masked: maskByokKey(k) }));
      }
      const res = await get<{ keys: { index: number; masked: string }[] }>(`/api/keys/${backend}`);
      return res.keys;
    },
    deleteApiKey: async (backend) => {
      const storageKey = backend ? `byok-${backend}` : 'byok-api-key';
      sessionStorage.removeItem(storageKey);
      if (!(await isAnonymous())) {
        await post('/api/keys/delete', { backend });
      }
    },
    deleteAllApiKeys: async () => {
      // Must cover every backend or "delete all" silently leaves keys behind (t/1958).
      for (const b of ALL_API_KEY_BACKENDS) {
        sessionStorage.removeItem(`byok-${b}`);
      }
      sessionStorage.removeItem('byok-api-key');
      if (!(await isAnonymous())) {
        await post('/api/keys/delete-all');
      }
    },
    hasApiKey: async (backend) => {
      if (await isAnonymous()) {
        const storageKey = backend ? `byok-${backend}` : 'byok-api-key';
        return !!sessionStorage.getItem(storageKey);
      }
      return get(`/api/keys/has${backend ? `?backend=${backend}` : ''}`);
    },
    getAvailableBackends: async () => {
      // The server computes the authoritative per-backend `reason` (tier_restricted vs
      // no_key) from the caller's resolved tier — including for an anonymous caller
      // (`/api/backends/available` has no auth gate; resolveTier('') → anonymous/free).
      const res = await get<{ backends: { id: string; available: boolean; models?: string[]; reason?: 'tier_restricted' | 'no_key' }[] }>('/api/backends/available')
        .catch(bridgeWarn('getAvailableBackends failed', { backends: [] }));
      if (!(await isAnonymous())) return res.backends;
      // Anonymous (BYOK) keys live in sessionStorage — the server can't see them, so it
      // reports every in-tier backend as `no_key`. Overlay local key presence to flip
      // those to available. Keep `tier_restricted` as-is: the server 403s those even with
      // a key, so the honest unlock is signing in, not entering a key (t/2036, #3).
      return res.backends.map((b) => {
        if (b.reason === 'tier_restricted') return b;
        const hasLocal = !!sessionStorage.getItem(`byok-${b.id}`);
        return hasLocal
          ? { id: b.id, available: true, models: b.models }
          : { id: b.id, available: false, reason: 'no_key' as const };
      });
    },
    getApiKeySummary: async () => {
      return ALL_API_KEY_BACKENDS.map((b) => {
        const keys = readByokKeys(b);
        return {
          backend: b,
          hasKey: keys.length > 0,
          maskedKey: keys.length > 0 ? maskByokKey(keys[0]) : null,
        };
      });
    },
    exportKeysForSharing: async (passphrase) => {
      const keys: Record<string, string> = {};
      for (const b of ALL_API_KEY_BACKENDS) {
        const stored = sessionStorage.getItem(`byok-${b}`);
        if (stored) keys[b] = stored;
      }
      const byok = sessionStorage.getItem('byok-api-key');
      if (byok && Object.keys(keys).length === 0) keys['default'] = byok;
      if (Object.keys(keys).length === 0) throw new Error('No API keys to export — save at least one key first');
      const encrypted = await encryptKeysForSharing(keys, passphrase);
      const payloadStr = JSON.stringify(encrypted);
      const { default: QRCode } = await import('qrcode');
      const dataUrl = await QRCode.toDataURL(payloadStr, { errorCorrectionLevel: 'M', width: 400 });
      return { dataUrl, payloadText: payloadStr };
    },
    importKeysFromSharing: async (payload, passphrase) => {
      const keys = await decryptKeysFromSharing(payload as { v: 1; salt: string; iv: string; data: string; tag: string }, passphrase);
      const imported: string[] = [];
      for (const [backend, key] of Object.entries(keys)) {
        await post('/api/keys', { key, backend });
        imported.push(backend);
      }
      return imported;
    },
  };
}
