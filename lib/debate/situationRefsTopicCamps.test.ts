// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778: the situation-ref match reads the interpretations under the topic's camp keys (PA t/2778#9 Q3: `interpretations` is a camp
// map). On pack-b (orchard-trade: grower, broker, critic) a grower interpretation matches; with no topic camps the AI keys stay,
// and the keys they do not read are named in one WARN.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractSituationDebateRefs } from './situationRefs.js';
import { runSituationRefExtraction } from './claimExtractionPipeline/gapAndDrift.js';
import type { ClaimExtractionContext } from './claimExtractionPipeline/context.js';
import type { SituationNode } from './taxonomyTypes.js';
import type { TranscriptEntry } from './types.js';
import { BUILTIN_AI_CONTEXT, createTopicContext, parseTopicManifest } from '../topic/browser.js';
import { setGlobalRecorder, clearGlobalRecorder } from '../flight-recorder/index.js';

const packDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'topic', '__fixtures__', 'two-pack', 'pack-b');
const orchard = createTopicContext(parseTopicManifest(JSON.parse(readFileSync(path.join(packDir, 'topic.json'), 'utf8')), 'pack-b'), { packRoot: 'pack-b' });

const turn = (id: string, content: string): TranscriptEntry =>
  ({ id, type: 'statement', speaker: 'grower', content, taxonomy_refs: [] } as unknown as TranscriptEntry);
const sit = (id: string, interpretations: Record<string, unknown>): SituationNode =>
  ({ id, label: 'Alpha', description: 'Beta', interpretations, linked_nodes: [], conflict_ids: [] } as unknown as SituationNode);
const words = 'orchards tariffs harvest pruning';
const warnsOf = (record: ReturnType<typeof vi.fn>) => record.mock.calls.map(c => c[0]).filter(e => e.level === 'warn');

afterEach(() => clearGlobalRecorder());

describe('extractSituationDebateRefs with the topic camps (t/2778)', () => {
  it('orchard-trade: matches through each pack camp interpretation, and not through an AI key', () => {
    for (const key of ['grower', 'broker', 'critic']) {
      expect(extractSituationDebateRefs('d1', [turn('t1', words)], [sit('sit-001', { [key]: words })], orchard).refs.get('sit-001')?.match_type).toBe('semantic_match');
    }
    expect(extractSituationDebateRefs('d1', [turn('t1', words)], [sit('sit-001', { safetyist: words })], orchard).refs.size).toBe(0);
  });

  it('orchard-trade: records no WARN', () => {
    const record = vi.fn();
    setGlobalRecorder({ record } as never);
    extractSituationDebateRefs('d1', [turn('t1', words)], [sit('sit-001', { grower: words })], orchard);
    expect(warnsOf(record)).toEqual([]);
  });

  it('the AI topic context matches exactly as passing no camps', () => {
    const sits = [sit('sit-001', { accelerationist: words }), sit('sit-002', { skeptic: { summary: 'harvest pruning', belief: 'b' } }), sit('sit-003', { grower: words })];
    const turns = [turn('t1', words), turn('t2', 'harvest pruning ladders')];
    const a = extractSituationDebateRefs('d1', turns, sits, BUILTIN_AI_CONTEXT);
    const b = extractSituationDebateRefs('d1', turns, sits, BUILTIN_AI_CONTEXT);
    expect([...a.refs]).toEqual([...b.refs]);
    expect(a.stats).toEqual(b.stats);
  });

  it('the engine pass hands its camps to the extraction', () => {
    const session = { id: 'd1', transcript: [turn('t1', words)] } as unknown as ClaimExtractionContext['session'];
    const ctx = { session, taxonomy: { situations: { nodes: [sit('sit-001', { grower: words })] } }, camps: orchard } as unknown as ClaimExtractionContext;
    runSituationRefExtraction(ctx);
    expect(Object.keys(ctx.session.situation_debate_refs?.refs ?? {})).toEqual(['sit-001']);
  });
});

describe('extractSituationDebateRefs on the AI topic records no WARN (t/2778)', () => {
  it('records no WARN when every key is an AI camp, or a situation has no interpretations', () => {
    const record = vi.fn();
    setGlobalRecorder({ record } as never);
    const bare = { id: 'sit-002', label: 'a', description: 'b', linked_nodes: [], conflict_ids: [] } as unknown as SituationNode;
    extractSituationDebateRefs('d1', [turn('t1', words)], [sit('sit-001', { accelerationist: 'a', safetyist: 'b', skeptic: 'c' }), bare], BUILTIN_AI_CONTEXT);
    expect(warnsOf(record)).toEqual([]);
  });

  it('records no WARN when there are no turns or no situations (the early return)', () => {
    const record = vi.fn();
    setGlobalRecorder({ record } as never);
    extractSituationDebateRefs('d1', [], [sit('sit-001', { grower: words })], BUILTIN_AI_CONTEXT);
    expect(warnsOf(record)).toEqual([]);
  });
});
