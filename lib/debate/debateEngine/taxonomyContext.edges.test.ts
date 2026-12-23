// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 slice 3: characterization pins for the two edge contexts (debater and moderator), written on the ORIGINAL code (the three
// AI prefixes) before the prefixes come from the engine's topic.
// After: the same pins, plus a three-camp non-AI pack (pack-b, orchard-trade: grower grw-, broker brk-, critic crt-).

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatDebaterEdgeContext, formatModeratorEdgeContext } from './taxonomyContext.js';
import type { DebateEngineInternals } from './internals.js';
import { EDGE_CONTEXT_TOP_N, NON_APPROVED_EDGE_CONFIDENCE_FILTER } from '../debateConfig.js';
import { BUILTIN_AI_CONTEXT, createTopicContext, parseTopicManifest } from '../../topic/browser.js';

const packDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'topic', '__fixtures__', 'two-pack', 'pack-b');
const orchard = createTopicContext(parseTopicManifest(JSON.parse(readFileSync(path.join(packDir, 'topic.json'), 'utf8')), 'pack-b'), { packRoot: 'pack-b' });

type Edge = { source: string; target: string; type: string; confidence: number; status: string; rationale?: string };
const edge = (source: string, target: string, over: Partial<Edge> = {}): Edge =>
  ({ source, target, type: 'CONTRADICTS', confidence: 0.9, status: 'approved', ...over });
const AI_SEATS = ['accelerationist', 'safetyist', 'skeptic'];
const engineOf = (edges: Edge[] | undefined, seats: string[] = AI_SEATS, topic: unknown = BUILTIN_AI_CONTEXT) =>
  ({ topic, config: { activePovers: seats }, taxonomy: { edges: edges && { edges } } }) as unknown as DebateEngineInternals;
const EMPTY = { text: '', edges_used: [] };
const pairs = (r: { edges_used: Array<{ source: string; target: string }> }) => r.edges_used.map(e => `${e.source}>${e.target}`);

describe('formatDebaterEdgeContext on the AI camps (t/2778 slice 3)', () => {
  const run = (edges: Edge[] | undefined, pov = 'accelerationist') => formatDebaterEdgeContext(engineOf(edges), pov);

  it('gives nothing with no edges, no matching edge, or a debater that is not a camp', () => {
    expect(run(undefined)).toEqual(EMPTY);
    expect(run([])).toEqual(EMPTY);
    expect(run([edge('saf-1', 'skp-1')])).toEqual(EMPTY);
    expect(run([edge('acc-1', 'saf-1')], 'nobody')).toEqual(EMPTY);
  });

  it('writes the header, each edge and its rationale cut at 150 characters', () => {
    const r = run([edge('acc-1', 'saf-1', { rationale: 'r'.repeat(200) }), edge('skp-1', 'acc-2', { type: 'WEAKENS', confidence: 0.8 })]);
    expect(r.text.split('\n')).toEqual([
      '',
      '=== KNOWN TENSIONS WITH OPPOSING POSITIONS ===',
      'These are documented structural disagreements between your position and other perspectives.',
      'Use these to target your arguments at real fault lines rather than talking past opponents.',
      'acc-1 CONTRADICTS saf-1',
      `  ${'r'.repeat(150)}`,
      'skp-1 WEAKENS acc-2',
    ]);
    expect(r.edges_used).toEqual([
      { source: 'acc-1', target: 'saf-1', type: 'CONTRADICTS', confidence: 0.9 },
      { source: 'skp-1', target: 'acc-2', type: 'WEAKENS', confidence: 0.8 },
    ]);
  });

  it('keeps only edges between the debater\'s camp and another camp, either way round', () => {
    const edges = [edge('acc-1', 'acc-2'), edge('acc-1', 'sit-1'), edge('zzz-1', 'acc-1'), edge('saf-1', 'skp-1'), edge('acc-1', 'skp-1'), edge('saf-1', 'acc-1')];
    expect(pairs(run(edges))).toEqual(['acc-1>skp-1', 'saf-1>acc-1']);
    expect(pairs(run(edges, 'safetyist'))).toEqual(['saf-1>skp-1', 'saf-1>acc-1']);
    expect(pairs(run(edges, 'skeptic'))).toEqual(['saf-1>skp-1', 'acc-1>skp-1']);
  });

  it('takes CONTRADICTS, TENSION_WITH and WEAKENS only', () => {
    const edges = ['CONTRADICTS', 'TENSION_WITH', 'WEAKENS', 'RESPONDS_TO', 'SUPPORTS'].map((type, i) => edge(`acc-${i}`, 'saf-1', { type }));
    expect(run(edges).edges_used.map(e => e.type)).toEqual(['CONTRADICTS', 'TENSION_WITH', 'WEAKENS']);
  });
});

describe('formatModeratorEdgeContext on the AI camps (t/2778 slice 3)', () => {
  const run = (edges: Edge[] | undefined, seats?: string[]) => formatModeratorEdgeContext(engineOf(edges, seats));

  it('gives nothing with no edges or no matching edge', () => {
    expect(run(undefined)).toEqual(EMPTY);
    expect(run([])).toEqual(EMPTY);
    expect(run([edge('acc-1', 'acc-2')])).toEqual(EMPTY);
  });

  it('writes the header and each edge with its confidence to two places', () => {
    const r = run([edge('acc-1', 'saf-1', { confidence: 0.876, rationale: 'not shown' })]);
    expect(r.text.split('\n')).toEqual(['', '=== KNOWN TENSIONS BETWEEN POSITIONS ===', 'acc-1 CONTRADICTS saf-1 (confidence: 0.88)']);
    expect(r.edges_used).toEqual([{ source: 'acc-1', target: 'saf-1', type: 'CONTRADICTS', confidence: 0.876 }]);
  });

  it('keeps only edges between two different seated camps', () => {
    const edges = [edge('acc-1', 'acc-2'), edge('acc-1', 'sit-1'), edge('sit-1', 'acc-1'), edge('sit-1', 'sit-2'), edge('acc-1', 'saf-1'), edge('skp-1', 'acc-1'), edge('saf-1', 'skp-1')];
    expect(pairs(run(edges))).toEqual(['acc-1>saf-1', 'skp-1>acc-1', 'saf-1>skp-1']);
    expect(pairs(run(edges, ['accelerationist', 'safetyist']))).toEqual(['acc-1>saf-1']);
    expect(run(edges, ['skeptic'])).toEqual(EMPTY);
  });

  it('also takes RESPONDS_TO, and no support edge', () => {
    const edges = ['CONTRADICTS', 'TENSION_WITH', 'WEAKENS', 'RESPONDS_TO', 'SUPPORTS'].map((type, i) => edge(`acc-${i}`, 'saf-1', { type }));
    expect(run(edges).edges_used.map(e => e.type)).toEqual(['CONTRADICTS', 'TENSION_WITH', 'WEAKENS', 'RESPONDS_TO']);
  });
});

describe.each([
  ['debater', (edges: Edge[]) => formatDebaterEdgeContext(engineOf(edges), 'accelerationist')],
  ['moderator', (edges: Edge[]) => formatModeratorEdgeContext(engineOf(edges))],
])('the %s edge context: confidence gate, order and cap (t/2778 slice 3)', (_name, run) => {
  it('an unapproved edge needs the confidence floor; an approved one does not', () => {
    const at = NON_APPROVED_EDGE_CONFIDENCE_FILTER;
    expect(pairs(run([
      edge('acc-1', 'saf-1', { status: 'proposed', confidence: at }),
      edge('acc-2', 'saf-1', { status: 'proposed', confidence: at - 0.01 }),
      edge('acc-3', 'saf-1', { confidence: 0.1 }),
    ]))).toEqual(['acc-1>saf-1', 'acc-3>saf-1']);
  });

  it('orders by confidence, highest first, and stops at the cap', () => {
    const n = EDGE_CONTEXT_TOP_N + 3;
    const r = run(Array.from({ length: n }, (_, i) => edge(`acc-${i}`, 'saf-1', { confidence: (i + 1) / 100 })));
    expect(r.edges_used.map(e => e.source)).toEqual(Array.from({ length: EDGE_CONTEXT_TOP_N }, (_, i) => `acc-${n - 1 - i}`));
  });
});

describe('the edge contexts on another topic (t/2778 slice 3: orchard-trade)', () => {
  const edges = [edge('grw-1', 'brk-1'), edge('crt-1', 'grw-1'), edge('brk-1', 'crt-1'), edge('grw-1', 'grw-2'), edge('acc-1', 'saf-1'), edge('grw-1', 'acc-1')];

  it('the debater sees its own camp against the pack\'s other camps; an AI prefix or an AI debater is no camp', () => {
    expect(pairs(formatDebaterEdgeContext(engineOf(edges, [], orchard), 'grower'))).toEqual(['grw-1>brk-1', 'crt-1>grw-1']);
    expect(formatDebaterEdgeContext(engineOf(edges, [], orchard), 'accelerationist')).toEqual(EMPTY);
  });

  it('the moderator sees the seated pack camps only; a seat that is not a camp adds none', () => {
    expect(pairs(formatModeratorEdgeContext(engineOf(edges, ['grower', 'broker', 'critic'], orchard)))).toEqual(['grw-1>brk-1', 'crt-1>grw-1', 'brk-1>crt-1']);
    expect(pairs(formatModeratorEdgeContext(engineOf(edges, ['grower', 'critic', 'accelerationist'], orchard)))).toEqual(['crt-1>grw-1']);
  });
});
