// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Live Ollama model list for the renderer (t/1517, parent t/1511). Calls lib's discoverOllamaModels, which also
// registers the models in THIS process's overlay: generation runs here in main (generateContent -> callByUsage), so an
// 'ollama:<hash>:<name>' id the renderer picks resolves only after this has run once for that server.
// Never throws: the renderer gets `{ models: [], error }` and shows the Design (docs/ux/remote-ollama.md) states.

import { ActionableError } from '../../../lib/debate/errors';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { discoverOllamaModels } from '../../../lib/electron-shared/modelDiscovery.js';
import { normalizeOllamaBaseUrl } from '../../../lib/ai-client/ollamaUrl';
import type { OllamaListResult } from '../renderer/types/ollama';

type Discover = typeof discoverOllamaModels;

/** Drop `user:pass@` from any URL in `text` (Design: a pasted credential is never echoed). */
export function redactUserinfo(text: string): string {
  return text.replace(/(\bhttps?:\/\/)[^\s/@]+@/gi, '$1');
}

/**
 * Host and port out of text that is not a URL the platform parses: everything after the last '@' (so a password containing
 * '/' or '@' is never echoed), with the scheme and any path, query or fragment dropped. Display only (t/1612).
 */
function unparsedHostPort(text: string): string {
  const noScheme = text.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  return noScheme.slice(noScheme.lastIndexOf('@') + 1).replace(/[/?#].*$/, '');
}

/** `scheme://host:port` of a server URL (no credentials, no path). */
export function originOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).origin;
  } catch { /* telemetry — silent by design: display-only fallback for a URL that does not parse */
    return unparsedHostPort(baseUrl);
  }
}

/** `host:port` of a server URL, for messages (Design: never a path or credentials). */
export function hostPort(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch { /* telemetry — silent by design: display-only fallback for a URL that does not parse */
    return unparsedHostPort(baseUrl);
  }
}

export async function listOllamaForUi(baseUrl: string, discover: Discover = discoverOllamaModels): Promise<OllamaListResult> {
  let base = baseUrl;
  try {
    base = normalizeOllamaBaseUrl(baseUrl);
    const entries = await discover(base);
    return {
      baseUrl: base,
      models: entries.map((e) => ({ id: e.id, apiModelId: e.apiModelId, label: e.label })),
    };
  } catch (err) {
    const known = err instanceof ActionableError;
    // A reply that is not the Ollama model list (HTML, other JSON) surfaces from lib as a plain SyntaxError, not an ActionableError.
    // ActionableError.message is the whole Goal/Error/Location/Resolve block; the screen needs only the problem sentence.
    const message = known
      ? redactUserinfo(err.problem)
      : `${originOf(base)} answered, but it doesn't look like Ollama (no model list).`;
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'ollama-models',
      level: 'warn',
      message: `Ollama model list failed for ${hostPort(base)}: ${message}`,
    });
    return { baseUrl: base, models: [], error: message, ...(known ? {} : { notOllama: true }) };
  }
}
