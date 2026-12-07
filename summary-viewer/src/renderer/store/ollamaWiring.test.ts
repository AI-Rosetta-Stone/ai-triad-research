// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1517: source guards, in the style of revalidateWiring.test.ts (t/787): this vitest setup is node-only with no
// DOM, so the components cannot be rendered. The logic they call is tested in ollamaPicker.test.ts and
// ollamaModels.test.ts; these fail if the call that connects it is removed.

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, rel), 'utf8');

describe('Ollama wiring (t/1517)', () => {
  it('App.tsx lists the server at start when Ollama is in use, because main\'s overlay is empty then', () => {
    const app = read('../App.tsx');
    expect(app).toMatch(/useOllamaModels\.getState\(\)\.ensureLoaded\(\)/);
    expect(app).toMatch(/isOllamaOverlayId\(/);
  });

  it('SettingsDialog shows the Ollama picker states and the server row, and re-lists on refresh and on a saved URL', () => {
    const dialog = read('../components/SettingsDialog.tsx');
    expect(read('../components/SettingsModelRow.tsx')).toMatch(/ollamaPickerView\(/);
    expect(dialog).toMatch(/<SettingsModelRow\b/);
    expect(dialog).toMatch(/<OllamaServerSection onSaved=\{[^}]*useOllamaModels\.getState\(\)\.refresh\(\)/);
    expect(dialog).toMatch(/if \(isOllama\) \{ await useOllamaModels\.getState\(\)\.refresh\(\); return; \}/);
  });

  it('the IPC channels line up across main, preload and the renderer types', () => {
    const preload = read('../../main/preload.ts');
    const handlers = read('../../main/ipcHandlers.ts');
    const types = read('../types/electron.d.ts');
    for (const [channel, api] of [['get-ollama-base-url', 'getOllamaBaseUrl'], ['set-ollama-base-url', 'setOllamaBaseUrl'], ['list-ollama-models', 'listOllamaModels']] as const) {
      expect(preload, channel).toContain(`'${channel}'`);
      expect(handlers, channel).toContain(`'${channel}'`);
      expect(types, api).toContain(`${api}:`);
      expect(preload, api).toContain(`${api}:`);
    }
  });
});
