// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2700 (PA t/2170#60 item 3): the backend a topic's manifest is read through. The default topic uses the process-wide backend; any other topic uses its OWN, never the process-wide one.
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { createTopicManifestReadFile } from '../topicManifestRead.js';

function rig() {
  const calls: string[] = [];
  const mk = (name: string) => ({ readFile: async (p: string, o?: { ref?: string }) => { calls.push(`${name}:${p}:${o?.ref ?? ''}`); return `${name}-text`; } });
  const own = new Map([['energy-policy', mk('energy')], ['water-policy', mk('water')]]);
  const readFile = createTopicManifestReadFile({
    defaultTopicId: 'ai-triad', processBackend: () => mk('process'),
    topicBackend: async (id) => { const b = own.get(id); if (!b) throw new Error(`no backend ${id}`); return { backend: b }; },
  });
  return { calls, readFile };
}

describe('createTopicManifestReadFile (t/2700)', () => {
  it('the default topic reads through the process-wide backend', async () => {
    const r = rig();
    expect(await r.readFile('/d/topic.json', { ref: 'main' }, 'ai-triad')).toBe('process-text');
    expect(r.calls).toEqual(['process:/d/topic.json:main']);
  });
  it('another topic reads through ITS OWN backend, never the process-wide one and never another topic\'s', async () => {
    const r = rig();
    expect(await r.readFile('/t/energy/topic.json', {}, 'energy-policy')).toBe('energy-text');
    expect(await r.readFile('/t/water/topic.json', {}, 'water-policy')).toBe('water-text');
    expect(r.calls).toEqual(['energy:/t/energy/topic.json:', 'water:/t/water/topic.json:']);
  });
  it('a topic whose backend cannot be built rejects, and the process-wide backend is not tried instead', async () => {
    const r = rig();
    await expect(r.readFile('/t/x/topic.json', {}, 'unknown-topic')).rejects.toThrow(/no backend/);
    expect(r.calls).toEqual([]);
  });
  it('server.ts hands the resolver this helper with the per-topic backend registry (forcing the default backend for every topic must fail)', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '..', 'server.ts'), 'utf8');
    expect(src).toContain('readFile: createTopicManifestReadFile({ defaultTopicId: topicRegistry.defaultId, processBackend: () => fileIO.getBackend(), topicBackend: (id) => topicBackends.get(id) })');
  });
});
