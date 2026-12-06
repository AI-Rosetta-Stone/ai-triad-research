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
  CI_LEVEL,
  DEFAULT_SEED,
  SOURCE_FILES,
  contextText,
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


describe('computeMetric pins: level, seed, method', () => {
  it('uses a 95% level and the default seed 1381', () => {
    expect(CI_LEVEL).toBe(0.95);
    expect(DEFAULT_SEED).toBe(1381);
    // 8 documents of 4: correct counts 0..4 spread so the bootstrap interval is a fixed number for this seed.
    const per = [0, 1, 2, 3, 4, 2, 3, 1];
    const preds = per.flatMap((c, i) => Array.from({ length: 4 }, (_, k) => ({ doc: `d${i}`, predicted: 'x', correct: k < c })));
    const m = computeMetric(preds);
    expect(m.recall).toBeCloseTo(16 / 32);
    expect(m.recallCI![0]).toBeCloseTo(0.28125, 5);
    expect(m.recallCI![1]).toBeCloseTo(0.71875, 5);
    expect(computeMetric(preds, { seed: DEFAULT_SEED })).toEqual(m); // the default seed is DEFAULT_SEED
  });
});

describe('documentCamps: the most frequent gold camp', () => {
  it('counts occurrences, not distinct camps', () => {
    const g = [occ('a', 'd', '', '', 'x', 'skeptic'), occ('b', 'd', '', '', 'x', 'safetyist'), occ('c', 'd', '', '', 'x', 'safetyist'), occ('d', 'd', '', '', 'x', 'accelerationist')];
    expect(documentCamps(g).get('d')).toBe('safetyist');
  });
});

describe('resolverVersion', () => {
  const copyDir = (): string => {
    const src = path.resolve(import.meta.dirname, '..');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rv-'));
    dirs.push(dir);
    for (const f of SOURCE_FILES) fs.copyFileSync(path.join(src, f), path.join(dir, f));
    return dir;
  };

  it('carries the embedding model and changes with the config and the matcher, not on a repeat', () => {
    const a = resolverVersion({ embeddingModelId: 'm1' });
    expect(a).toMatch(/^code:[0-9a-f]{12}\|embed:m1$/);
    expect(resolverVersion({ embeddingModelId: 'm1' })).toBe(a);
    expect(resolverVersion({ embeddingModelId: 'm2' })).not.toBe(a);
    expect(resolverVersion({ embeddingModelId: 'm1', ensemble: { ...DEFAULT_ENSEMBLE, w_e: 0.5, w_p: 0.5 } })).not.toBe(a);
    expect(resolverVersion({ embeddingModelId: 'm1', phraseMatcher: 'v1_token_sort' })).not.toBe(a);
  });

  it('changes when any hashed source file changes, and refuses a missing one', () => {
    const dir = copyDir();
    const base = resolverVersion({ embeddingModelId: 'm', sourceDir: dir });
    for (const f of SOURCE_FILES) {
      const p = path.join(dir, f);
      const orig = fs.readFileSync(p, 'utf8');
      fs.writeFileSync(p, `${orig}\n// changed`);
      expect(resolverVersion({ embeddingModelId: 'm', sourceDir: dir }), f).not.toBe(base);
      fs.writeFileSync(p, orig);
    }
    expect(resolverVersion({ embeddingModelId: 'm', sourceDir: dir })).toBe(base);
    fs.rmSync(path.join(dir, 'phraseMatch.ts'));
    expect(() => resolverVersion({ embeddingModelId: 'm', sourceDir: dir })).toThrow(/phraseMatch\.ts not found/);
  });
});

describe('resolveOccurrence: matcher selection (v1 stays selectable)', () => {
  it('v1 token-sort and v2 containment settle differently on the same context', async () => {
    const d = fixtureDictionary();
    const o = { id: 'o', document: 'd', term: 'risk', contextBefore: 'extinction', contextAfter: 'catastrophic' };
    expect((await resolveOccurrence(o, { ...deps(d, null), phraseMatcher: 'v2_containment' })).method).toBe('phrase');
    // a long sentence around the phrase: v1 scores a short phrase against the whole text low; v2 contains it.
    const long = { ...o, contextBefore: 'many careful people have argued over the years that the extinction', contextAfter: 'catastrophic outcome deserves more attention than it gets today' };
    expect((await resolveOccurrence(long, { ...deps(d, null), phraseMatcher: 'v2_containment' })).sense).toBe('risk_existential');
    expect((await resolveOccurrence(long, { ...deps(d, null), phraseMatcher: 'v1_token_sort' })).method).toBe('unresolved');
  });

  it('reports the top sense and score even for a leftover', async () => {
    const r = await resolveOccurrence({ id: 'o', document: 'd', term: 'risk', contextBefore: 'plain', contextAfter: 'words' }, deps(fixtureDictionary(), async () => [1, 1]));
    expect(r.method).toBe('unresolved');
    expect(r.topSense).not.toBeNull();
    expect(r.topScore).toBeGreaterThan(0);
  });
});

describe('scoreValidation and the CLI', () => {
  const gold = (): Gold[] => [
    occ('v1', 'd1', 'extinction', 'catastrophic', 'risk_existential', 'safetyist'),
    occ('v2', 'd1', 'plain words', 'nothing else', 'risk_empirical', 'accelerationist'),
    occ('v3', 'd2', 'plain words', 'nothing', 'risk_existential', 'safetyist'),
  ];
  const run = async (embed: ResolverDeps['embedContext']) => {
    const dir = fixtureDictionary();
    const warn = vi.fn();
    const score = await scoreValidation(gold(), { ...deps(dir, embed), embeddingModelId: 'fixture-model', warn, iterations: 200 });
    return { score, warn };
  };
  const row = (s: Awaited<ReturnType<typeof run>>['score'], name: string) => s.rows.find((r) => r.stage.startsWith(name))!.metric;

  it('reports baselines, v1 and v2 rows, the leftover, both versions, and warns that the LLM stage is off', async () => {
    const { score, warn } = await run(async (t) => (t.includes('plain words') ? [0, 1] : [1, 0]));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('LLM fallback stage is OFF'));
    expect(score.llm_fallback).toBe('off');
    expect(score.resolver_version).toContain('embed:fixture-model');
    expect(score.resolver_version_v1).not.toBe(score.resolver_version);
    expect(score.n).toBe(3);
    expect(score.documents).toBe(2);
    expect(row(score, 'baseline: first listed').correct).toBe(2); // risk_existential for v1 and v3
    expect(row(score, '[v2 containment] phrase').settled).toBe(1);
    expect(row(score, '[v2 containment] phrase + ensemble').correct).toBe(2);
    expect(score.leftover.count + row(score, '[v2 containment] phrase + ensemble').settled).toBe(3);
    expect(formatScore(score).join('\n')).toContain('resolver_version');
  });

  it('the first baseline is labelled first listed, not camp default', async () => {
    const { score } = await run(null);
    expect(score.rows[0].stage).toContain('first listed');
    expect(score.rows[0].stage).not.toContain('camp default');
  });

  it('lists the leftover ids', async () => {
    const { score } = await run(null);
    expect(score.leftover.ids).toEqual(['v2', 'v3']);
    expect(score.leftover.count).toBe(2);
  });

  it('embeds the "before term after" text, once per occurrence however many stages and matchers ask', async () => {
    const embed = vi.fn(async () => [0, 1]);
    await run(embed);
    const texts = embed.mock.calls.map((c) => (c as unknown as [string])[0]);
    expect(texts.sort()).toEqual(gold().map(contextText).sort());
    expect(new Set(texts).size).toBe(texts.length);
  });

  it('the ensemble-alone row counts only occurrences that clear the thresholds', async () => {
    const { score } = await run(async (t) => (t.includes('nothing else') ? [0, 1] : [1, 1]));
    const alone = row(score, 'ensemble alone');
    expect(alone.settled).toBe(2); // v1 (a phrase boost on a tied embedding) and v2 (a clean embedding); v3 stays unsettled
    expect(alone.correct).toBe(2);
  });

  it('writes one row per occurrence per matcher with stage, top sense, score, margin and correctness', async () => {
    const { score } = await run(async () => [0, 1]);
    expect(score.occurrences).toHaveLength(6);
    const v2 = score.occurrences.filter((o) => o.matcher === 'v2_containment');
    expect(v2.map((o) => o.id)).toEqual(['v1', 'v2', 'v3']);
    expect(v2[0]).toMatchObject({ stage: 'phrase', topSense: 'risk_existential', correct: true, goldSense: 'risk_existential', document: 'd1', term: 'risk' });
    expect(v2[1]).toMatchObject({ stage: 'ensemble', correct: true });
    expect(v2[2]).toMatchObject({ stage: 'ensemble', correct: false });
    expect(typeof v2[1].topScore).toBe('number');
    expect(typeof v2[1].margin).toBe('number');
  });

  it('parseValidationSet refuses a file with no occurrences', () => {
    expect(() => parseValidationSet({})).toThrow(/occurrences/);
  });

  it('the CLI writes the result and a per-occurrence csv and exits 0 with a stub embedder; exits 2 for a missing dictionary', async () => {
    const dir = fixtureDictionary();
    write(path.join(dir, 'validation_set.json'), {
      occurrences: gold().map((g) => ({ id: g.id, document: g.document, colloquial_term: g.term, context_before: g.contextBefore, context_after: g.contextAfter, gold_standardized_term: g.goldSense, gold_camp: g.goldCamp, gold_confidence: g.goldConfidence })),
    });
    const out = path.join(dir, 'out', 'scores.json');
    const csv = path.join(dir, 'out', 'rows.csv');
    const log = vi.fn();
    const code = await runCli(['--dictionary', dir, '--out', out, '--rows', csv], { embedContext: async () => [0, 1], log, warn: vi.fn() });
    expect(code).toBe(0);
    expect(JSON.parse(fs.readFileSync(out, 'utf8')).n).toBe(3);
    const lines = fs.readFileSync(csv, 'utf8').trim().split('\n');
    expect(lines[0]).toBe('matcher,document,id,term,gold_sense,stage,top_sense,top_score,margin,correct');
    expect(lines).toHaveLength(7);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('llm_fallback=off'));
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await runCli(['--dictionary', path.join(dir, 'missing')], { embedContext: null })).toBe(2);
    err.mockRestore();
  });
});
