// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Ollama server URL helpers (t/1512). Pure and dependency-light on purpose: summary-viewer and the renderer
// import this file directly, so it must not pull in provider, server or Node-only code.

import { ActionableError } from '../debate/errors.js';

export const OLLAMA_DEFAULT_BASE_URL = 'http://localhost:11434';

/**
 * The canonical form of an Ollama server URL: http or https only, no credentials, no query or fragment, no
 * trailing slash. THROWS an ActionableError for anything else (empty, unparsable, other scheme).
 */
export function normalizeOllamaBaseUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    throw new ActionableError({
      goal: 'Use an Ollama server URL',
      problem: `'${url}' is not a valid URL`,
      location: 'lib/ai-client/ollamaUrl.ts normalizeOllamaBaseUrl',
      nextSteps: ['Enter a URL such as http://localhost:11434 or http://192.168.1.20:11434'],
    });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ActionableError({
      goal: 'Use an Ollama server URL',
      problem: `'${url}' uses ${parsed.protocol}; only http and https are allowed`,
      location: 'lib/ai-client/ollamaUrl.ts normalizeOllamaBaseUrl',
      nextSteps: ['Use an http:// or https:// URL'],
    });
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new ActionableError({
      goal: 'Use an Ollama server URL',
      problem: 'the URL carries a user name or password; credentials are not supported (a URL is stored in plain preferences)',
      location: 'lib/ai-client/ollamaUrl.ts normalizeOllamaBaseUrl',
      nextSteps: ['Remove the credentials from the URL'],
    });
  }
  return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`;
}

/** 8 hex characters naming a server: FNV-1a (32 bit) of the normalized URL. Pure arithmetic, so it is the same in
 *  every process and in the browser (no node:crypto), which is what lets an id saved by the renderer be the one
 *  main re-registers. A name, not a security boundary. */
export function ollamaHostHash(baseUrl: string): string {
  const s = normalizeOllamaBaseUrl(baseUrl);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}
