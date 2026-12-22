// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778: the gap analysis classifies unmapped arguments against the topic's camps. On a three-camp non-AI pack (pack-b,
// orchard-trade: grower grw-, broker brk-, critic crt-), another camp's prefix makes an argument cross_cutting; with no topic
// camps the built-in AI camps stay, and a speaker they cannot place is named in one WARN.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeTaxonomyGapAnalysis } from './taxonomyGapAnalysis.js';
import { runTaxonomyGapAnalysisPass } from './claimExtractionPipeline/gapAndDrift.js';
import type { ClaimExtractionContext } from './claimExtractionPipeline/context.js';
import type { ArgumentNetworkNode } from './types.js';
import { BUILTIN_AI_CONTEXT, createTopicContext, parseTopicManifest } from '../topic/browser.js';
import { setGlobalRecorder, clearGlobalRecorder } from '../flight-recorder/index.js';

const packDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'topic', '__fixtures__', 'two-pack', 'pack-b');
const orchard = createTopicContext(parseTopicManifest(JSON.parse(readFileSync(path.join(packDir, 'topic.json'), 'utf8')), 'pack-b'), { packRoot: 'pack-b' });

const an = (id: string, speaker: string, text: string, turn = 1): ArgumentNetworkNode =>
  ({ id, text, speaker, source_entry_id: `e-${id}`, taxonomy_refs: [], turn_number: turn } as unknown as ArgumentNetworkNode);
const gapIn = (camps: typeof orchard | undefined, speaker: string, text: string, turn = 1) =>
  computeTaxonomyGapAnalysis([], [an('n1', speaker, text, turn)], {}, [], camps).unmapped_arguments[0]?.gap_type;
const warnsOf = (record: ReturnType<typeof vi.fn>) => record.mock.calls.map(c => c[0]).filter(e => e.level === 'warn');

afterEach(() => clearGlobalRecorder());

describe('computeTaxonomyGapAnalysis with the topic camps (t/2778)', () => {
  it('orchard-trade: another camp prefix is cross_cutting, the own prefix is not, case-insensitively', () => {
    expect(gapIn(orchard, 'grower', 'see brk-beliefs-001')).toBe('cross_cutting');
    expect(gapIn(orchard, 'grower', 'see CRT-desires-002')).toBe('cross_cutting');
    expect(gapIn(orchard, 'critic', 'see grw-')).toBe('cross_cutting');
    expect(gapIn(orchard, 'grower', 'see grw-beliefs-001')).toBe('novel_argument');
    expect(gapIn(orchard, 'broker', 'see brk-beliefs-001', 3)).toBe('refinement_needed');
  });

  it('orchard-trade: the AI prefixes are not camp prefixes, and an AI alias is no camp', () => {
    expect(gapIn(orchard, 'grower', 'see acc-beliefs-001 and saf-')).toBe('novel_argument');
    expect(gapIn(orchard, 'prometheus', 'see grw-')).toBe('cross_cutting');
  });

  it('orchard-trade: records no WARN when every speaker is a pack camp or user', () => {
    const record = vi.fn();
    setGlobalRecorder({ record } as never);
    computeTaxonomyGapAnalysis([], [an('a', 'grower', 'x'), an('u', 'user', 'x'), an('c', 'critic', 'x')], {}, [], orchard);
    expect(warnsOf(record)).toEqual([]);
  });

  it('orchard-trade: a speaker the topic does not have is named in one WARN with the topic (PA t/2778#33 item 3)', () => {
    const record = vi.fn();
    setGlobalRecorder({ record } as never);
    computeTaxonomyGapAnalysis([], [an('a', 'grower', 'x'), an('b', 'skeptic', 'x'), an('c', 'skeptic', 'y'), an('p', 'prometheus', 'x')], {}, [], orchard);
    expect(warnsOf(record)).toEqual([{
      type: 'system.error', component: 'debate-engine', level: 'warn',
      message: `Taxonomy gap analysis (computeUnmappedArguments): 2 speaker(s) are not camps of topic "${orchard.id}", so every camp prefix counts as another camp's for them; the debate may have been read under the wrong topic`,
      data: { speakers: ['skeptic', 'prometheus'], topic: orchard.id },
    }]);
  });

  it('the AI topic context classifies exactly as passing no camps, aliases included', () => {
    const nodes = ['accelerationist', 'safetyist', 'skeptic', 'prometheus', 'sentinel', 'cassandra', 'user']
      .flatMap((sp, i) => ['acc-', 'SAF-', 'skp-', 'plain'].map((t, j) => an(`${sp}-${j}`, sp, `see ${t}`, i % 4)));
    expect(computeTaxonomyGapAnalysis([], nodes, {}, [], BUILTIN_AI_CONTEXT)).toEqual(computeTaxonomyGapAnalysis([], nodes, {}, [], BUILTIN_AI_CONTEXT));
  });

  it('the engine pass hands its camps to the analysis', () => {
    const session = { transcript: [], argument_network: { nodes: [an('g1', 'grower', 'see brk-')] } } as unknown as ClaimExtractionContext['session'];
    const ctx = { session, taxonomy: { camps: { grower: { nodes: [] }, broker: { nodes: [] }, critic: { nodes: [] } } }, contextManifests: [], camps: orchard, warn: vi.fn() } as unknown as ClaimExtractionContext;
    runTaxonomyGapAnalysisPass(ctx);
    expect(ctx.session.taxonomy_gap_analysis?.unmapped_arguments.map(u => u.gap_type)).toEqual(['cross_cutting']);
    expect(ctx.warn).not.toHaveBeenCalled();
  });
});

describe('computeTaxonomyGapAnalysis on the AI topic (t/2778 WARN)', () => {
  it('names each speaker the AI topic cannot place once, in one WARN with the topic id; user is not named', () => {
    const record = vi.fn();
    setGlobalRecorder({ record } as never);
    computeTaxonomyGapAnalysis([], [an('a', 'grower', 'x'), an('b', 'broker', 'x'), an('c', 'grower', 'y'), an('u', 'user', 'x'), an('k', 'skeptic', 'x')], {}, [], BUILTIN_AI_CONTEXT);
    expect(warnsOf(record)).toEqual([{
      type: 'system.error', component: 'debate-engine', level: 'warn',
      message: `Taxonomy gap analysis (computeUnmappedArguments): 2 speaker(s) are not camps of topic "${BUILTIN_AI_CONTEXT.id}", so every camp prefix counts as another camp's for them; the debate may have been read under the wrong topic`,
      data: { speakers: ['grower', 'broker'], topic: BUILTIN_AI_CONTEXT.id },
    }]);
  });

  it('does not WARN for a speaker whose node has refs or is system or document', () => {
    const record = vi.fn();
    setGlobalRecorder({ record } as never);
    const withRefs = { ...an('r', 'grower', 'x'), taxonomy_refs: [{ node_id: 'grw-beliefs-001' }] } as unknown as ArgumentNetworkNode;
    computeTaxonomyGapAnalysis([], [withRefs, an('s', 'system', 'x'), an('d', 'document', 'x')], {}, [], BUILTIN_AI_CONTEXT);
    expect(warnsOf(record)).toEqual([]);
  });

  it('does not throw with no recorder installed', () => {
    clearGlobalRecorder();
    expect(computeTaxonomyGapAnalysis([], [an('a', 'grower', 'see acc-')], {}, [], BUILTIN_AI_CONTEXT).unmapped_arguments[0].gap_type).toBe('cross_cutting');
  });
});

// t/2778 (PA t/2778#9 Q4, #88): the legacy speaker aliases belong to the built-in AI topic, chosen by its id, never by a key match.
describe('the legacy speaker aliases apply on the built-in AI topic only (t/2778)', () => {
  const gap = (camps: Parameters<typeof computeTaxonomyGapAnalysis>[4], speaker: string, text: string) =>
    computeTaxonomyGapAnalysis([], [an('n1', speaker, text)], {}, [], camps).unmapped_arguments[0]?.gap_type;

  it('on the AI topic, prometheus is the accelerationist camp: its own prefix is not another camp\'s', () => {
    expect(gap(BUILTIN_AI_CONTEXT, 'prometheus', 'see acc-')).toBe('novel_argument');
  });

  it('on another topic with the same camp keys, prometheus is no camp: every prefix counts as another camp\'s', () => {
    const lookalike = { ...BUILTIN_AI_CONTEXT, id: 'ai-lookalike' } as unknown as typeof BUILTIN_AI_CONTEXT;
    expect(gap(lookalike, 'prometheus', 'see acc-')).toBe('cross_cutting');
    expect(gap(lookalike, 'accelerationist', 'see acc-')).toBe('novel_argument');
  });
});
