// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778: the synthesis view takes its camps from the topic. A three-camp non-AI pack (pack-b, orchard-trade: grower, broker,
// critic) keeps its debaters and lists Strongest arguments in the pack's declared order; with no topic camps, the built-in AI
// camps stay, and a debater that is not one of them is left out with a WARN naming the site.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSynthesisView } from './synthesisView.js';
import { synthesisBrief } from './synthesisBrief.js';
import { BUILTIN_AI_CONTEXT, createTopicContext, parseTopicManifest } from '../topic/browser.js';
import { setGlobalRecorder, clearGlobalRecorder } from '../flight-recorder/index.js';

const packDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'topic', '__fixtures__', 'two-pack', 'pack-b');
const orchard = createTopicContext(parseTopicManifest(JSON.parse(readFileSync(path.join(packDir, 'topic.json'), 'utf8')), 'pack-b'), { packRoot: 'pack-b' });

const node = (id: string, speaker: string, strength: number, turn: number) =>
  ({ id, text: `claim ${id}`, speaker, source_entry_id: `e-${id}`, computed_strength: strength, turn_number: turn });
const net = {
  nodes: [node('c1', 'critic', 0.4, 1), node('g1', 'grower', 0.3, 2), node('k1', 'skeptic', 0.9, 3)],
  edges: [{ source: 'g1', target: 'c1', type: 'attacks' }, { source: 'k1', target: 'c1', type: 'supports' }],
};

afterEach(() => clearGlobalRecorder());

describe('buildSynthesisView with the topic camps (t/2778)', () => {
  it('orchard-trade: keeps the pack debaters in the input order and drops user and a camp the pack does not have', () => {
    const v = buildSynthesisView({ synthesis: {}, debaters: ['critic', 'user', 'skeptic', 'grower'], camps: orchard });
    expect(v.debaters.map(d => d.id)).toEqual(['critic', 'grower']);
  });

  it('orchard-trade: Strongest arguments lists the pack camps in the declared order, never another speaker', () => {
    expect(orchard.campKeys).toEqual(['grower', 'broker', 'critic']);
    const v = buildSynthesisView({ synthesis: {}, debaters: ['critic', 'broker', 'grower'], argumentNetwork: net, camps: orchard });
    expect(v.strongestArguments.map(c => [c.camp.id, c.items.map(i => i.id)])).toEqual([['grower', ['g1']], ['broker', []], ['critic', ['c1']]]);
  });

  it('orchard-trade: records no WARN when every debater is a pack camp or user', () => {
    const record = vi.fn();
    setGlobalRecorder({ record } as never);
    buildSynthesisView({ synthesis: {}, debaters: ['critic', 'user', 'grower'], argumentNetwork: net, camps: orchard });
    expect(record.mock.calls.filter(c => c[0].level === 'warn')).toEqual([]);
  });

  it('orchard-trade: a debater the topic does not have is left out with one WARN naming the topic (PA t/2778#33 item 3)', () => {
    const record = vi.fn();
    setGlobalRecorder({ record } as never);
    const v = buildSynthesisView({ synthesis: {}, debaters: ['critic', 'skeptic', 'grower', 'safetyist'], argumentNetwork: net, camps: orchard });
    expect(v.debaters.map(d => d.id)).toEqual(['critic', 'grower']);
    expect(record.mock.calls.map(c => c[0]).filter(e => e.level === 'warn')).toEqual([{
      type: 'system.error', component: 'debate-engine', level: 'warn',
      message: `Synthesis view (buildSynthesisView): 2 debater(s) are not camps of topic "${orchard.id}" and are left out; the debate may have been read under the wrong topic`,
      data: { dropped: ['skeptic', 'safetyist'], topic: orchard.id },
    }]);
  });

  it('the AI topic context gives the same view as passing no camps', () => {
    const input = { synthesis: {}, debaters: ['skeptic', 'user', 'accelerationist'], argumentNetwork: { nodes: [node('a1', 'accelerationist', 0.3, 1), node('k1', 'skeptic', 0.4, 2)], edges: [{ source: 'a1', target: 'k1', type: 'attacks' }] } };
    expect(buildSynthesisView({ ...input, camps: BUILTIN_AI_CONTEXT })).toEqual(buildSynthesisView({ ...input, camps: BUILTIN_AI_CONTEXT }));
  });

  it('synthesisBrief passes the topic camps through to the view', () => {
    const md = synthesisBrief({}, { debaters: ['critic', 'grower'], argumentNetwork: net, camps: orchard }).join('\n');
    expect(md).toContain('claim g1');
    expect(md).toContain('claim c1');
    expect(md).not.toContain('claim k1');
  });
});

describe('buildSynthesisView on the AI topic (t/2778 WARN)', () => {
  it('leaves out a debater that is not an AI camp, and records one WARN naming the site, the topic and the debaters', () => {
    const record = vi.fn();
    setGlobalRecorder({ record } as never);
    const v = buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, synthesis: {}, debaters: ['critic', 'user', 'skeptic', 'grower'] });
    expect(v.debaters.map(d => d.id)).toEqual(['skeptic']);
    const warns = record.mock.calls.map(c => c[0]).filter(e => e.level === 'warn');
    expect(warns).toEqual([{
      type: 'system.error', component: 'debate-engine', level: 'warn',
      message: `Synthesis view (buildSynthesisView): 2 debater(s) are not camps of topic "${BUILTIN_AI_CONTEXT.id}" and are left out; the debate may have been read under the wrong topic`,
      data: { dropped: ['critic', 'grower'], topic: BUILTIN_AI_CONTEXT.id },
    }]);
  });

  it('does not throw with no recorder installed', () => {
    clearGlobalRecorder();
    expect(buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, synthesis: {}, debaters: ['grower'] }).debaters).toEqual([]);
  });
});
