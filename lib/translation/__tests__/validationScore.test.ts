// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createLoader } from '../../dictionary/loader.js';
import {
  DEFAULT_ENSEMBLE,
  baselineFirstListed,
  campDefaultSense,
  computeMetric,
  documentCamps,
  parseValidationSet,
  resolveOccurrence,
  resolverVersion,
  scoreValidation,
  type Gold,
  type ResolverDeps,
} from '../validationScore.js';
import { formatScore, runCli } from '../scoreValidationCli.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const write = (p: string, v: unknown): void => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(v));
};

const sense = (name: string, phrases: string[]) => ({
  $schema_version: '1.0.0',
  canonical_form: name,
  display_form: name,
  definition: name,
  primary_camp_origin: 'safetyist',
  characteristic_phrases: phrases,
});

/** A tiny dictionary: 'risk' resolves to risk_existential (safetyist default) or risk_empirical (accelerationist). */
function fixtureDictionary(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'translation-'));
  dirs.push(dir);
  write(path.join(dir, 'schema', 'version.json'), { schema_version: '1.0.0', created_at: 'x', updated_at: 'x' });
  write(path.join(dir, 'standardized', 'risk_existential.json'), sense('risk_existential', ['extinction risk catastrophic', 'existential catastrophe']));
  write(path.join(dir, 'standardized', 'risk_empirical.json'), sense('risk_empirical', ['measured failure rate', 'benchmark results']));
  write(path.join(dir, 'colloquial', 'risk.json'), {
    $schema_version: '1.0.0',
    colloquial_term: 'risk',
    status: 'do_not_use_bare',
    translation_required: true,
    resolves_to: [
      { standardized_term: 'risk_existential', when: 'x', default_for_camp: 'safetyist' },
      { standardized_term: 'risk_empirical', when: 'y', default_for_camp: 'accelerationist' },
    ],
    entries: {},
  });
  write(path.join(dir, 'sense_embeddings.json'), {
    $schema_version: '1.0.0',
    model: 'fixture-model',
    dimensions: 2,
    entries: { risk_existential: { hash: 'a', embedding: [1, 0] }, risk_empirical: { hash: 'b', embedding: [0, 1] } },
  });
  return dir;
}

const occ = (id: string, doc: string, before: string, after: string, gold: string, camp: string): Gold => ({
  id, document: doc, term: 'risk', contextBefore: before, contextAfter: after, goldSense: gold, goldCamp: camp, goldConfidence: 'high',
});

const deps = (dir: string, embed: ResolverDeps['embedContext']): ResolverDeps => ({
  loader: createLoader(dir),
  senseEmbeddings: new Map([['risk_existential', { hash: 'a', embedding: [1, 0] }], ['risk_empirical', { hash: 'b', embedding: [0, 1] }]]),
  embedContext: embed,
  warn: vi.fn(),
});

describe('resolveOccurrence: each stage on fixtures (t/1401)', () => {
  it('the phrase stage settles when the characteristic phrases match, with no embedding call', async () => {
    const embed = vi.fn(async () => [0, 1]);
    const r = await resolveOccurrence(
      { id: 'o1', document: 'd', term: 'risk', contextBefore: 'extinction', contextAfter: 'catastrophic' },
      deps(fixtureDictionary(), embed),
    );
    expect(r).toMatchObject({ sense: 'risk_existential', method: 'phrase', confidence: 'high' });
    expect(embed).not.toHaveBeenCalled();
  });

  it('the ensemble stage settles by embedding when no phrase matches', async () => {
    const r = await resolveOccurrence(
      { id: 'o2', document: 'd', term: 'risk', contextBefore: 'plain words here', contextAfter: 'nothing else' },
      deps(fixtureDictionary(), async () => [0, 1]),
    );
    expect(r).toMatchObject({ sense: 'risk_empirical', method: 'ensemble', confidence: 'high' });
  });

  it('is unresolved (the leftover) when neither stage clears the thresholds, and calls no model', async () => {
    const r = await resolveOccurrence(
      { id: 'o3', document: 'd', term: 'risk', contextBefore: 'plain words', contextAfter: 'nothing' },
      deps(fixtureDictionary(), async () => [1, 1]),
    );
    expect(r).toMatchObject({ sense: null, method: 'unresolved', confidence: 'ambiguous' });
  });

  it('without an embedder the ensemble stage settles nothing; a failing embedder warns and falls through', async () => {
    const d = fixtureDictionary();
    const none = await resolveOccurrence({ id: 'o4', document: 'd', term: 'risk', contextBefore: 'a', contextAfter: 'b' }, deps(d, null));
    expect(none.method).toBe('unresolved');
    const bad = deps(d, async () => { throw new Error('no model'); });
    const r = await resolveOccurrence({ id: 'o5', document: 'd', term: 'risk', contextBefore: 'a', contextAfter: 'b' }, bad);
    expect(r.method).toBe('unresolved');
    expect(bad.warn).toHaveBeenCalledWith(expect.stringContaining('embedding failed for o5'));
  });

  it('an unknown term is unresolved', async () => {
    const r = await resolveOccurrence({ id: 'o6', document: 'd', term: 'nope', contextBefore: '', contextAfter: '' }, deps(fixtureDictionary(), null));
    expect(r.method).toBe('unresolved');
  });
});

describe('baselines', () => {
  it('first-listed and per-camp defaults', () => {
    const loader = createLoader(fixtureDictionary());
    expect(baselineFirstListed(loader, 'risk')).toBe('risk_existential');
    expect(baselineFirstListed(loader, 'nope')).toBeNull();
    expect(campDefaultSense(loader, 'risk', 'accelerationist')).toBe('risk_empirical');
    expect(campDefaultSense(loader, 'risk', 'skeptic')).toBeNull();
  });

  it('a document camp is its most frequent gold camp, ties alphabetical', () => {
    const g = [occ('a', 'd1', '', '', 'x', 'safetyist'), occ('b', 'd1', '', '', 'x', 'safetyist'), occ('c', 'd1', '', '', 'x', 'skeptic'), occ('d', 'd2', '', '', 'x', 'skeptic'), occ('e', 'd2', '', '', 'x', 'accelerationist')];
    expect(documentCamps(g)).toEqual(new Map([['d1', 'safetyist'], ['d2', 'accelerationist']]));
  });
});

describe('computeMetric', () => {
  const p = (doc: string, predicted: string | null, correct: boolean) => ({ doc, predicted, correct });

  it('counts precision on settled, recall on n, and the leftover rate', () => {
    const m = computeMetric([p('a', 'x', true), p('a', 'y', false), p('b', null, false), p('b', 'z', true)]);
    expect(m).toMatchObject({ n: 4, settled: 3, correct: 2, documents: 2 });
    expect(m.precision).toBeCloseTo(2 / 3);
    expect(m.recall).toBeCloseTo(0.5);
    expect(m.leftoverRate).toBeCloseTo(0.25);
  });

  it('a document-clustered interval is deterministic for a seed, and absent under two documents', () => {
    const preds = ['a', 'b', 'c', 'd'].flatMap((d, i) => [p(d, 'x', i % 2 === 0), p(d, 'x', true)]);
    expect(computeMetric(preds, { seed: 7 })).toEqual(computeMetric(preds, { seed: 7 }));
    const m = computeMetric(preds);
    expect(m.precisionCI![0]).toBeLessThanOrEqual(m.precision!);
    expect(m.precisionCI![1]).toBeGreaterThanOrEqual(m.precision!);
    expect(computeMetric([p('a', 'x', true)]).precisionCI).toBeNull();
  });

  it('nothing settled gives null precision', () => {
    expect(computeMetric([p('a', null, false), p('b', null, false)]).precision).toBeNull();
  });
});

describe('resolverVersion', () => {
  it('carries the embedding model and changes with the config, not on a repeat', () => {
    const a = resolverVersion({ embeddingModelId: 'm1' });
    expect(a).toMatch(/^code:[0-9a-f]{12}\|embed:m1$/);
    expect(resolverVersion({ embeddingModelId: 'm1' })).toBe(a);
    expect(resolverVersion({ embeddingModelId: 'm2' })).not.toBe(a);
    expect(resolverVersion({ embeddingModelId: 'm1', ensemble: { ...DEFAULT_ENSEMBLE, w_e: 0.5, w_p: 0.5 } })).not.toBe(a);
  });
});

describe('scoreValidation and the CLI', () => {
  const gold = (): Gold[] => [
    occ('v1', 'd1', 'extinction', 'catastrophic', 'risk_existential', 'safetyist'),
    occ('v2', 'd1', 'plain words', 'nothing else', 'risk_empirical', 'accelerationist'),
    occ('v3', 'd2', 'plain words', 'nothing', 'risk_existential', 'safetyist'),
  ];

  it('reports baseline and cumulative rows, the leftover, resolver_version, and warns that the LLM stage is off', async () => {
    const dir = fixtureDictionary();
    const warn = vi.fn();
    const score = await scoreValidation(gold(), { ...deps(dir, async (t) => (t.includes('plain words here') ? [1, 1] : [0, 1])), embeddingModelId: 'fixture-model', warn, iterations: 200 });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('LLM fallback stage is OFF'));
    expect(score.llm_fallback).toBe('off');
    expect(score.resolver_version).toContain('embed:fixture-model');
    expect(score.n).toBe(3);
    expect(score.documents).toBe(2);
    const row = (s: string) => score.rows.find((r) => r.stage.startsWith(s))!.metric;
    expect(row('camp_default (first').correct).toBe(2); // risk_existential for v1 and v3
    expect(row('phrase').settled).toBe(1);
    expect(row('phrase + ensemble').correct).toBe(2); // v1 by phrase, v2 by embedding; v3 embeds to risk_empirical (wrong)
    expect(score.leftover.count + row('phrase + ensemble').settled).toBe(3);
    expect(formatScore(score).join('\n')).toContain('resolver_version');
  });

  it('parseValidationSet refuses a file with no occurrences', () => {
    expect(() => parseValidationSet({})).toThrow(/occurrences/);
  });

  it('the CLI writes the result and exits 0 with a stub embedder; exits 2 for a missing dictionary', async () => {
    const dir = fixtureDictionary();
    write(path.join(dir, 'validation_set.json'), {
      occurrences: gold().map((g) => ({ id: g.id, document: g.document, colloquial_term: g.term, context_before: g.contextBefore, context_after: g.contextAfter, gold_standardized_term: g.goldSense, gold_camp: g.goldCamp, gold_confidence: g.goldConfidence })),
    });
    const out = path.join(dir, 'out', 'scores.json');
    const log = vi.fn();
    const code = await runCli(['--dictionary', dir, '--out', out], { embedContext: async () => [0, 1], log, warn: vi.fn() });
    expect(code).toBe(0);
    expect(JSON.parse(fs.readFileSync(out, 'utf8')).n).toBe(3);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('llm_fallback=off'));
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await runCli(['--dictionary', path.join(dir, 'missing')], { embedContext: null })).toBe(2);
    err.mockRestore();
  });
});
