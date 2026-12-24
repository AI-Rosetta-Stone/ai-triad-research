// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node
// t/3264: node selection and engagement ranking work on a topic whose camps are not the AI topic's.

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { engagementByNode } from './reflectionScope.js';
import { selectRelevantNodes } from './taxonomyRelevance.js';

const node = (id: string) => ({ id, label: id, description: 'd', category: 'Beliefs' });

describe('other camp keys', () => {
  // The revision pass needs a finished argument network, which a stubbed debate has none of; its camp handling is tested in
  // situationInterpretationEvolution's own tests, so this pins that the engine hands it the debate's topic.
  it('asks for situation-reading revisions with the debate\'s topic', () => {
    const engine = fs.readFileSync(fileURLToPath(new URL('./debateEngine.ts', import.meta.url)), 'utf8');
    expect(engine).toContain('computeInterpretationRevisionProposalsIn(this.topic, {');
    expect(engine).not.toMatch(/computeInterpretationRevisionProposals\(/);
  });

  it('gives each camp of the topic its minimum number of nodes', () => {
    const nodes = [node('bld-beliefs-001'), node('bld-beliefs-002'), node('grd-beliefs-001'), node('grd-beliefs-002')];
    const scores = new Map([['bld-beliefs-001', 0.9], ['bld-beliefs-002', 0.8], ['grd-beliefs-001', 0.02], ['grd-beliefs-002', 0.01]]);
    const picked = selectRelevantNodes(nodes as never, scores, { threshold: 0.5, minPerCategory: 2, campPrefixes: { 'bld-': 'builders', 'grd-': 'guardians' } });
    expect(picked.map(s => s.node.id).filter(id => id.startsWith('grd-')).sort()).toEqual(['grd-beliefs-001', 'grd-beliefs-002']);
  });

  it('scores the nodes the debate used, whatever their camp prefix', () => {
    const transcript = [{ id: 'S1', type: 'statement', speaker: 'builder', content: 'x', taxonomy_refs: [{ node_id: 'grd-beliefs-001', relevance: 'r' }] }];
    const scores = engagementByNode({ transcript: transcript as never, anNodes: [], anEdges: [] }, ['bld-', 'grd-']);
    expect(scores.get('grd-beliefs-001')).toBeGreaterThan(0);
  });
});
