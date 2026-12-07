// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1517: summary-viewer's saved Ollama server URL (the same `ollamaBaseUrl` name and default as the other apps).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OLLAMA_DEFAULT_BASE_URL } from '../../../lib/ai-client/ollamaUrl';
import { SETTINGS_FILE_NAME, readOllamaBaseUrl, writeOllamaBaseUrl } from './ollamaSettings';

let dir: string;
let file: string;
let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-ollama-settings-'));
  file = path.join(dir, SETTINGS_FILE_NAME);
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); vi.restoreAllMocks(); });

describe('ollamaSettings', () => {
  it('defaults to localhost:11434 when nothing is saved', () => {
    expect(readOllamaBaseUrl(file)).toBe(OLLAMA_DEFAULT_BASE_URL);
  });

  it('saves a normalized URL and reads it back', () => {
    expect(writeOllamaBaseUrl(file, '  http://192.168.1.20:11434/  ')).toBe('http://192.168.1.20:11434');
    expect(readOllamaBaseUrl(file)).toBe('http://192.168.1.20:11434');
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ ollamaBaseUrl: 'http://192.168.1.20:11434' });
  });

  it('an empty value resets to the default and removes the key', () => {
    writeOllamaBaseUrl(file, 'http://10.0.0.5:11434');
    expect(writeOllamaBaseUrl(file, '   ')).toBe(OLLAMA_DEFAULT_BASE_URL);
    expect(readOllamaBaseUrl(file)).toBe(OLLAMA_DEFAULT_BASE_URL);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({});
  });

  it('refuses a non-http(s) or credentialed URL and writes nothing', () => {
    for (const bad of ['ftp://host', 'not a url', 'http://user:pw@host:11434']) {
      expect(() => writeOllamaBaseUrl(file, bad), bad).toThrow();
    }
    expect(fs.existsSync(file)).toBe(false);
  });

  it('keeps other settings in the file when the URL changes', () => {
    fs.writeFileSync(file, JSON.stringify({ other: 1 }));
    writeOllamaBaseUrl(file, 'http://10.0.0.5:11434');
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ other: 1, ollamaBaseUrl: 'http://10.0.0.5:11434' });
  });

  it('a saved value that no longer normalizes falls back to the default with a WARN', () => {
    fs.writeFileSync(file, JSON.stringify({ ollamaBaseUrl: 'gopher://x' }));
    expect(readOllamaBaseUrl(file)).toBe(OLLAMA_DEFAULT_BASE_URL);
    expect(warnSpy.mock.calls.some((a: unknown[]) => String(a[0]).includes('WARN') && String(a[0]).includes('unusable'))).toBe(true);
  });

  it('a corrupt settings file falls back to the default with a WARN', () => {
    fs.writeFileSync(file, '{not json');
    expect(readOllamaBaseUrl(file)).toBe(OLLAMA_DEFAULT_BASE_URL);
    expect(warnSpy).toHaveBeenCalled();
  });
});
