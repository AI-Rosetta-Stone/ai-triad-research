// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// summary-viewer's Ollama server URL (t/1517, parent t/1511). The same preference name and default as the
// other apps (`ollamaBaseUrl`, lib/userPreferencesSchema.ts), kept in this app's own settings file because
// summary-viewer has no preferences store. Pure of Electron: the caller passes the file path, so tests use a temp dir.

import fs from 'fs';
import path from 'path';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { OLLAMA_DEFAULT_BASE_URL, normalizeOllamaBaseUrl } from '../../../lib/ai-client/ollamaUrl';

export const SETTINGS_FILE_NAME = 'summary-viewer-settings.json';

function readSettings(file: string): Record<string, unknown> {
  if (!fs.existsSync(file)) return {};
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf-8'));
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch (err) {
    const message = `Could not read ${file}: ${String(err)}; using default settings`;
    console.warn(`[SummaryViewer] WARN ${message}`);
    getGlobalRecorder()?.record({ type: 'system.error', component: 'ollama-settings', level: 'warn', message });
    return {};
  }
}

/** The saved Ollama server URL, or the default. A saved value that no longer normalizes is dropped with a WARN. */
export function readOllamaBaseUrl(file: string): string {
  const stored = readSettings(file).ollamaBaseUrl;
  if (typeof stored !== 'string' || stored === '') return OLLAMA_DEFAULT_BASE_URL;
  try {
    return normalizeOllamaBaseUrl(stored);
  } catch (err) {
    const message = `Saved Ollama server URL is unusable (${(err as Error).message}); using ${OLLAMA_DEFAULT_BASE_URL}`;
    console.warn(`[SummaryViewer] WARN ${message}`);
    getGlobalRecorder()?.record({ type: 'system.error', component: 'ollama-settings', level: 'warn', message });
    return OLLAMA_DEFAULT_BASE_URL;
  }
}

/**
 * Save the Ollama server URL and return what was stored. An empty value resets to the default (the key is removed).
 * THROWS an ActionableError (from normalizeOllamaBaseUrl) for a value that is not an http(s) URL; nothing is written then.
 */
export function writeOllamaBaseUrl(file: string, url: string): string {
  const settings = readSettings(file);
  let stored: string;
  if (url.trim() === '') {
    delete settings.ollamaBaseUrl;
    stored = OLLAMA_DEFAULT_BASE_URL;
  } else {
    stored = normalizeOllamaBaseUrl(url);
    settings.ollamaBaseUrl = stored;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(settings, null, 2));
  return stored;
}
