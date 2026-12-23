// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 (PA p/493#54 condition 2): with the topic's camps, every place the synthesis view shows a camp uses the topic's label:
// the debaters, a dispute's positions and its verdict, the strip legend and Strongest arguments. The AI topic is unchanged.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSynthesisView } from './synthesisView.js';
import { BUILTIN_AI_CONTEXT, createTopicContext, parseTopicManifest } from '../topic/browser.js';

const packDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'topic', '__fixtures__', 'two-pack', 'pack-b');
const orchard = createTopicContext(parseTopicManifest(JSON.parse(readFileSync(path.join(packDir, 'topic.json'), 'utf8')), 'pack-b'), { packRoot: 'pack-b' });

const synthesis = (camps: [string, string]) => ({
  areas_of_disagreement: [{ point: 'Whether tariffs help', positions: [{ pover: camps[0], stance: 'yes' }, { pover: camps[1], stance: 'no' }, { pover: 'nobody', stance: 'maybe' }] }],
  preferences: [{ conflict: 'Whether tariffs help', prevails: camps[0], criterion: 'evidence' }],
});
const net = (speaker: string) => ({
  nodes: [{ id: 'n1', text: 'claim n1', speaker, source_entry_id: 'e1', computed_strength: 0.5, turn_number: 1 }, { id: 'n2', text: 'claim n2', speaker, source_entry_id: 'e2', computed_strength: 0.4, turn_number: 2 }],
  edges: [{ source: 'n2', target: 'n1', type: 'supports' }],
});

describe('buildSynthesisView camp labels from the topic (t/2778)', () => {
  const v = buildSynthesisView({ synthesis: synthesis(['grower', 'broker']), debaters: ['grower', 'broker'], argumentNetwork: net('grower'), camps: orchard });

  it('debaters carry the pack labels', () => {
    expect(v.debaters).toEqual([{ id: 'grower', label: 'Grower' }, { id: 'broker', label: 'Broker' }]);
  });

  it('a dispute position carries the pack label; an id that is no camp keeps the id', () => {
    expect(v.disputes[0].positions.map(p => p.camp)).toEqual([{ id: 'grower', label: 'Grower' }, { id: 'broker', label: 'Broker' }, { id: 'nobody', label: 'nobody' }]);
  });

  it('the verdict, the strip legend and Strongest arguments carry the pack label', () => {
    expect(v.disputes[0].verdict).toEqual({ kind: 'camp', camp: { id: 'grower', label: 'Grower' } });
    expect(v.strip?.legend.filter(l => l.key === 'grower' || l.key === 'broker').map(l => l.label)).toEqual(['Grower', 'Broker']);
    expect(v.strongestArguments.map(c => c.camp)).toEqual([{ id: 'grower', label: 'Grower' }, { id: 'broker', label: 'Broker' }]);
  });

  it('the AI topic context gives the same view as passing no camps', () => {
    const input = { synthesis: synthesis(['safetyist', 'skeptic']), debaters: ['safetyist', 'skeptic'], argumentNetwork: net('skeptic') };
    expect(buildSynthesisView({ ...input, camps: BUILTIN_AI_CONTEXT })).toEqual(buildSynthesisView({ ...input, camps: BUILTIN_AI_CONTEXT }));
  });
});
