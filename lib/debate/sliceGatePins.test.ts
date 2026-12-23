// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// aipack-exempt: writes its own temp .aitriad.json and data folder; the AI data is not read

// t/2061, t/2062, t/2063: tests-only pins for the ranges RefactorerComplex's re-gate at 3ff7bcb1d named (p/396#19). They pass on the code as it is:
//   B1  nodeIdUtils: the sit-pol / pol-sit corrections and the non-string warning text; validateNodeId: every category constant and the node-type texts.
//   B2  situationInterpretationEvolution: the threshold boundaries (attribution and attack strength, primary and secondary refs, the cc- situation id).
//   B3  taxonomyLoader: the converter's exact ActionableError, and the system.error records loadTaxonomyIn writes.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '../topic/browser.js';
import { setGlobalRecorder, clearGlobalRecorder } from '../flight-recorder/index.js';
import { fuzzyCorrectNodeIdIn, sanitizeNodeIdsIn } from './nodeIdUtils.js';
import { validateNodeIdIn, validatePovNodeIdIn } from './validateNodeId.js';
import { computeInterpretationRevisionProposalsIn } from './situationInterpretationEvolution.js';
import { ATTRIBUTION_THRESHOLD, ATTACK_STRENGTH_THRESHOLD } from './confidenceEvolution.js';
import { ActionableError } from './errors.js';
import { loadTaxonomyIn, legacyTaxonomy } from './taxonomyLoader.js';

const ctx = BUILTIN_AI_CONTEXT;

describe('B1 nodeIdUtils: the non-camp prefix corrections, each in isolation', () => {
  it('sit-pol-NNN -> pol-NNN and pol-sit-NNN -> sit-NNN, only at the start of the id', () => {
    expect(fuzzyCorrectNodeIdIn(ctx, 'sit-pol-123', new Set(['pol-123', 'other-123']))).toBe('pol-123');
    expect(fuzzyCorrectNodeIdIn(ctx, 'pol-sit-001', new Set(['sit-001', 'other-001']))).toBe('sit-001');
    // with two ids sharing the numeric suffix the suffix fallback cannot guess, so only the prefix rewrite could correct these; anchored at the start:
    expect(fuzzyCorrectNodeIdIn(ctx, 'xsit-pol-123', new Set(['xpol-123', 'other-123']))).toBeNull();
    expect(fuzzyCorrectNodeIdIn(ctx, 'xpol-sit-001', new Set(['xsit-001', 'other-001']))).toBeNull();
  });
  it('cc-sit-NNN -> sit-NNN and pov-cc-NNN -> cc-NNN', () => {
    expect(fuzzyCorrectNodeIdIn(ctx, 'cc-sit-051', new Set(['sit-051', 'other-051']))).toBe('sit-051');
    expect(fuzzyCorrectNodeIdIn(ctx, 'pov-sit-051', new Set(['sit-051', 'other-051']))).toBe('sit-051');
    expect(fuzzyCorrectNodeIdIn(ctx, 'pov-cc-040', new Set(['cc-040', 'other-040']))).toBe('cc-040');
  });
  it('an id that is already known is returned as it is, and one with no candidate is null', () => {
    expect(fuzzyCorrectNodeIdIn(ctx, 'acc-beliefs-001', new Set(['acc-beliefs-001']))).toBe('acc-beliefs-001');
    expect(fuzzyCorrectNodeIdIn(ctx, 'zzz', new Set(['acc-beliefs-001']))).toBeNull();
  });
  it('sanitizeNodeIdsIn drops a non-string id with a console warning of exactly this text, and lists it in removed', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const r = sanitizeNodeIdsIn(ctx, ['acc-beliefs-001', null as never, 5 as never], new Set(['acc-beliefs-001']));
      expect(r).toEqual({ sanitized: ['acc-beliefs-001'], corrections: [], removed: ['(non-string:null)', '(non-string:number)'] });
      expect(warn.mock.calls.map(c => c[0])).toEqual([
        '[sanitizeNodeIds] dropping non-string node_id (got null); model response may be missing the node_id field',
        '[sanitizeNodeIds] dropping non-string node_id (got number); model response may be missing the node_id field',
      ]);
    } finally { warn.mockRestore(); }
  });
});

describe('B1 validateNodeId: the category constants and the node-type texts', () => {
  it.each([['Beliefs', 'beliefs'], ['Desires', 'desires'], ['Intentions', 'intentions']] as const)('category %s: the id segment %s maps to it and back in the mismatch text', (category, segment) => {
    const ok = validatePovNodeIdIn(ctx, `acc-${segment}-001`, category);
    expect(ok).toEqual({ valid: true, pov: 'acc', idCategory: category, nodeType: 'pov' });
    const others = (['Beliefs', 'Desires', 'Intentions'] as const).filter(c => c !== category);
    for (const other of others) {
      const bad = validatePovNodeIdIn(ctx, `acc-${segment}-001`, other);
      expect(bad.valid).toBe(false);
      expect(bad.error).toBe(`Category mismatch: node ID "acc-${segment}-001" has category "${category}" but node.category is "${other}". Expected ID to contain "-${({ Beliefs: 'beliefs', Desires: 'desires', Intentions: 'intentions' })[other]}-"`);
    }
  });
  it('a situation, a cross-cutting and a policy id are not POV nodes: the text names the node type', () => {
    for (const [id, type] of [['sit-001', 'situation'], ['cc-001', 'cross-cutting'], ['pol-001', 'policy']] as const) {
      expect(validateNodeIdIn(ctx, id).nodeType).toBe(type);
      expect(validatePovNodeIdIn(ctx, id, 'Beliefs')).toEqual({
        valid: false,
        error: `Node ID "${id}" is a ${type} ID, not a POV node ID. POV nodes must use format: {acc|saf|skp}-{beliefs|desires|intentions}-{NNN}`,
      });
    }
  });
  it('3 digits or more are required; 2 are not enough, for pov, situation, cross-cutting and policy ids', () => {
    for (const id of ['acc-beliefs-01', 'sit-01', 'cc-01', 'pol-01']) expect(validateNodeIdIn(ctx, id).valid).toBe(false);
    for (const id of ['acc-beliefs-0001', 'sit-0001', 'cc-0001', 'pol-0001']) expect(validateNodeIdIn(ctx, id).valid).toBe(true);
  });
});

describe('B2 situationInterpretationEvolution: the threshold boundaries', () => {
  const interp = { belief: 'b', desire: 'd', intention: 'i', summary: 's' };
  const sit = (id: string) => ({ id, label: 'Sit', description: 'd', interpretations: { accelerationist: interp, safetyist: interp, skeptic: interp }, linked_nodes: [], conflict_ids: [] });
  const run = (over: { primary?: string; confidence?: number; secondary?: { node_id: string; similarity: number }[]; strength?: number; sitIds?: string[]; edgeType?: string }) => computeInterpretationRevisionProposalsIn(ctx, {
    nodes: [
      { id: 'c1', speaker: 'accelerationist', computed_strength: 1, claim_taxonomy_attribution: { primary_ref: over.primary ?? 'sit-001', attribution_confidence: over.confidence ?? 0.9, secondary_refs: over.secondary ?? [] } },
      { id: 'a1', speaker: 'skeptic', computed_strength: over.strength ?? 0.9 },
    ] as never,
    edges: [{ source: 'a1', target: 'c1', type: over.edgeType ?? 'attacks' }] as never,
    situations: (over.sitIds ?? ['sit-001', 'cc-001']).map(sit) as never, debateId: 'd1',
  });
  it('the primary ref counts at exactly the attribution threshold and not just below it', () => {
    expect(run({ confidence: ATTRIBUTION_THRESHOLD })).toHaveLength(1);
    expect(run({ confidence: ATTRIBUTION_THRESHOLD - 0.001 })).toHaveLength(0);
  });
  it('a secondary ref counts at exactly the threshold (similarity) and not just below it', () => {
    expect(run({ confidence: 0, secondary: [{ node_id: 'sit-001', similarity: ATTRIBUTION_THRESHOLD }] })).toHaveLength(1);
    expect(run({ confidence: 0, secondary: [{ node_id: 'sit-001', similarity: ATTRIBUTION_THRESHOLD - 0.001 }] })).toHaveLength(0);
  });
  it('the attacking claim counts at exactly the attack strength threshold and not just below it', () => {
    expect(run({ strength: ATTACK_STRENGTH_THRESHOLD })).toHaveLength(1);
    expect(run({ strength: ATTACK_STRENGTH_THRESHOLD - 0.001 })).toHaveLength(0);
  });
  it('only an attacks edge counts; a supports edge does not', () => {
    expect(run({ edgeType: 'supports' })).toHaveLength(0);
  });
  it('a situation id is sit- or cc-; anything else is not a situation', () => {
    expect(run({ primary: 'cc-001' })).toHaveLength(1);
    expect(run({ primary: 'acc-beliefs-001', sitIds: ['sit-001'] })).toHaveLength(0);
  });
  it('a situation the list does not hold yields nothing, and a duplicate attacker is counted once', () => {
    expect(run({ primary: 'sit-009' })).toHaveLength(0);
    const r = computeInterpretationRevisionProposalsIn(ctx, {
      nodes: [
        { id: 'c1', speaker: 'accelerationist', computed_strength: 1, claim_taxonomy_attribution: { primary_ref: 'sit-001', attribution_confidence: 0.9, secondary_refs: [{ node_id: 'sit-001', similarity: 0.9 }] } },
        { id: 'a1', speaker: 'skeptic', computed_strength: 0.9 },
      ] as never,
      edges: [{ source: 'a1', target: 'c1', type: 'attacks' }] as never, situations: [sit('sit-001')] as never, debateId: 'd1',
    });
    expect(r).toHaveLength(1);
    expect(r[0].attacking_claims).toHaveLength(1);
    expect(r[0].reason).toBe("1 material attack(s) on claims attributed to accelerationist's interpretation of Sit");
  });
});

describe('B3 taxonomyLoader: the converter error and the loader\'s records', () => {
  let root: string; let taxDir: string;
  const savedEnv = process.env.AI_TRIAD_DATA_ROOT;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'taxload-pins-'));
    const dataDir = path.join(root, 'data');
    taxDir = path.join(dataDir, 'taxonomy', 'Origin');
    fs.mkdirSync(taxDir, { recursive: true });
    fs.writeFileSync(path.join(root, '.aitriad.json'), JSON.stringify({ data_root: dataDir, taxonomy_dir: 'taxonomy/Origin', conflicts_dir: 'conflicts', debates_dir: 'debates' }));
    delete process.env.AI_TRIAD_DATA_ROOT;
    vi.spyOn(process.stderr, 'write').mockImplementation((() => true) as never);
  });
  afterEach(() => {
    vi.restoreAllMocks(); clearGlobalRecorder(); fs.rmSync(root, { recursive: true, force: true });
    if (savedEnv === undefined) delete process.env.AI_TRIAD_DATA_ROOT; else process.env.AI_TRIAD_DATA_ROOT = savedEnv;
  });
  const node = (id: string, extra: Record<string, unknown> = {}) => ({ id, category: 'Beliefs', label: id, description: id, parent_id: null, children: [], situation_refs: [], ...extra });

  function twoCamps() {
    const m = structuredClone(BUILTIN_AI_MANIFEST) as unknown as TopicManifest;
    m.camps = m.camps.slice(0, 2) as TopicManifest['camps'];
    return createTopicContext(m, { packRoot: '<pins>' });
  }

  it('legacyTaxonomy throws an ActionableError with exactly this goal, problem, location and next steps', () => {
    const c = twoCamps();
    let err: unknown;
    try { legacyTaxonomy(loadTaxonomyIn(c, root), c); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(ActionableError);
    const e = err as ActionableError;
    expect(e.goal).toBe('Convert a topic taxonomy to the legacy three-camp shape');
    expect(e.problem).toBe(`topic ${c.id} has the camps [accelerationist, safetyist], but the legacy shape holds exactly [accelerationist, safetyist, skeptic]`);
    expect(e.location).toBe('taxonomyLoader.legacyTaxonomy');
    expect(e.nextSteps).toEqual(['Use the TopicTaxonomy from loadTaxonomyIn(ctx, repoRoot) and read its camps map', 'Only the built-in AI topic can use the deprecated loadTaxonomy(repoRoot)']);
  });

  it('an unreadable camp file writes one system.error WARN record naming the file, with the error', () => {
    fs.writeFileSync(path.join(taxDir, 'safetyist.json'), '{ not json');
    const record = vi.fn(); setGlobalRecorder({ record } as never);
    loadTaxonomyIn(ctx, root);
    const parse = record.mock.calls.map(c => c[0]).filter(r => /Failed to parse/.test(r.message));
    expect(parse).toHaveLength(1);
    expect(parse[0]).toMatchObject({ type: 'system.error', component: 'taxonomy-loader', level: 'warn', message: `Failed to parse ${path.join(taxDir, 'safetyist.json')} — using empty default` });
    expect(parse[0].error).toMatchObject({ name: 'SyntaxError' });
    expect(typeof parse[0].error.message).toBe('string');
    expect(typeof parse[0].error.stack).toBe('string');
  });

  it('a supersession problem found while loading is recorded as a system.error WARN of the taxonomy-loader', () => {
    fs.writeFileSync(path.join(taxDir, 'accelerationist.json'), JSON.stringify({ nodes: [node('acc-beliefs-001', { superseded_by: 'acc-beliefs-999' })] }));
    const record = vi.fn(); setGlobalRecorder({ record } as never);
    loadTaxonomyIn(ctx, root);
    const dangling = record.mock.calls.map(c => c[0]).filter(r => /superseded_by "acc-beliefs-999" not found/.test(r.message));
    expect(dangling).toHaveLength(1);
    expect(dangling[0]).toEqual({ type: 'system.error', component: 'taxonomy-loader', level: 'warn', message: 'loadTaxonomy: node acc-beliefs-001 superseded_by "acc-beliefs-999" not found in taxonomy — treating as no survivor' });
  });
});
