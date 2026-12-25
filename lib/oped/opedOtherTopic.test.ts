// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// A whole op-ed run on a topic with other camp keys (t/3272): its own taxonomy, personas and wording; only the AI calls are stubbed.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../embeddings/onnxEmbedding.js', () => ({ computeEmbedding: async () => [1, 0, 0] }));

import { createTopicContext, parseTopicManifest } from '../topic/browser.js';
import { generateOpEdSet, type OpEdProgressEvent } from './generate.js';
import { parseOpEdSet } from './schemas.js';
import type { PovKey } from '../debate/types.js';
import type { OpEdSet } from './types.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '../topic/__fixtures__/two-pack/pack-a');
const pack = createTopicContext(parseTopicManifest(JSON.parse(fs.readFileSync(path.join(root, 'topic.json'), 'utf8')), 'pack-a'), { packRoot: root });

describe('an op-ed set on another topic', () => {
  it('is written by the topic\'s camps in their own voices', async () => {
    const prompts: string[] = [];
    const adapter = {
      generateText: async (prompt: string) => {
        prompts.push(prompt);
        return JSON.stringify({ headline: 'H', subtitle: 'S', body_markdown: 'Body.', word_count: 1, rhetorical_meta: 'R' });
      },
    };
    const povs = [...pack.campKeys] as unknown as PovKey[];
    const request = { set_id: 's1', topic: 'Tides', params: { model: 'gemini-flash', wordCount: 800, outlet: 'Generic', newsHook: '', thesis: '' } as never, povs };
    const deps = { adapter: adapter as never, promptsDir: path.join(here, 'prompts'), repoRoot: path.join(here, '..', '..'), topic: pack };

    let set: OpEdSet | undefined;
    for await (const ev of generateOpEdSet(request, deps) as AsyncGenerator<OpEdProgressEvent>) {
      if (ev.type === 'complete') set = ev.set;
    }

    expect(set!.opeds.map((o) => [o.pov, o.status])).toEqual(povs.map((p) => [p, 'complete']));
    expect(() => parseOpEdSet(set)).not.toThrow();
    const prefixes = pack.camps.map((c) => c.nodePrefix.replace(/-$/, ''));
    for (const oped of set!.opeds) {
      const camp = pack.campByKey(oped.pov)!;
      expect(oped.byline).toContain(camp.label);
      expect(oped.grounding.length).toBeGreaterThan(0);
      for (const ref of oped.grounding) expect([...prefixes, pack.situationsPrefix]).toContain(ref.node_id.split('-')[0]);
      const persona = JSON.parse(fs.readFileSync(path.join(root, camp.persona), 'utf8')) as { personality: string };
      expect(prompts.some((p) => p.includes(persona.personality))).toBe(true);
    }
    const all = prompts.join('\n');
    expect(all).not.toMatch(/artificial intelligence|Accelerationist|Safetyist|\b(acc|saf|skp)-/);
  });
});
