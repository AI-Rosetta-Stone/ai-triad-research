// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import { rankSimilarEntities, type RankableEntityView } from './rankSimilarEntities.js';
import { computeEntityVectorSourceHash } from './entityVectors.js';

const sha256Hex = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const ent = (id: string, name: string, aliases: string[] = [], extra: Partial<RankableEntityView> = {}): RankableEntityView => ({
  id, name, aliases, description: '', ...extra,
});
const hashOf = (e: RankableEntityView) => computeEntityVectorSourceHash(e.name, e.aliases, e.description, sha256Hex);
const fresh = (es: RankableEntityView[]) => {
  const m = new Map(es.map((e) => [e.id, hashOf(e)]));
  return (id: string) => m.get(id);
};
const vecs = (m: Record<string, number[]>) => (id: string) => m[id];

// Unit-ish vectors against query [1,0]: cosine = x / |v|.
const Q = [1, 0];
const V_HIGH = [0.9, 0.436]; // ~0.90
const V_MID = [0.8, 0.6]; // 0.80
const V_NEAR = [0.78, 0.626]; // ~0.78
const V_LOW = [0.5, 0.866]; // 0.50

afterEach(() => vi.restoreAllMocks());

describe('rankSimilarEntities', () => {
  it('lists an alias hit first and preselects it even without a vector', () => {
    const a = ent('ent-001', 'Frontier Model Forum', ['FMF']);
    const b = ent('ent-002', 'Other');
    const r = rankSimilarEntities('fmf', undefined, [b, a], vecs({}), fresh([a, b]), sha256Hex);
    expect(r.candidates).toHaveLength(1);
    expect(r.candidates[0]).toMatchObject({ via: 'alias', ref: { id: 'ent-001' } });
    expect(r.preselect).toBe(true);
  });

  it('puts alias hits ahead of a higher-cosine entity', () => {
    const a = ent('ent-001', 'Alias One', ['term']);
    const b = ent('ent-002', 'Close');
    const r = rankSimilarEntities('term', Q, [b, a], vecs({ 'ent-001': V_LOW, 'ent-002': V_HIGH }), fresh([a, b]), sha256Hex);
    expect(r.candidates.map((c) => c.via)).toEqual(['alias', 'embedding']);
    expect(r.preselect).toBe(true);
  });

  it('returns cosine hits ordered by score, capped at k=3', () => {
    const es = ['a', 'b', 'c', 'd'].map((n, i) => ent(`ent-00${i + 1}`, n));
    const v = { 'ent-001': V_MID, 'ent-002': V_HIGH, 'ent-003': V_NEAR, 'ent-004': [0.7, 0.714] };
    const r = rankSimilarEntities('zzz', Q, es, vecs(v), fresh(es), sha256Hex);
    expect(r.candidates.map((c) => c.ref.id)).toEqual(['ent-002', 'ent-001', 'ent-003']);
  });

  it('omits entities below the cosine minimum', () => {
    const a = ent('ent-001', 'Low');
    const r = rankSimilarEntities('zzz', Q, [a], vecs({ 'ent-001': V_LOW }), fresh([a]), sha256Hex);
    expect(r).toEqual({ candidates: [], preselect: false });
  });

  it('preselects a cosine top only when it beats the runner-up by the margin', () => {
    const a = ent('ent-001', 'A');
    const b = ent('ent-002', 'B');
    const clear = rankSimilarEntities('zzz', Q, [a, b], vecs({ 'ent-001': V_HIGH, 'ent-002': V_MID }), fresh([a, b]), sha256Hex);
    expect(clear.preselect).toBe(true);
    const close = rankSimilarEntities('zzz', Q, [a, b], vecs({ 'ent-001': V_MID, 'ent-002': V_NEAR }), fresh([a, b]), sha256Hex);
    expect(close.candidates).toHaveLength(2);
    expect(close.preselect).toBe(false);
  });

  it('does not preselect when 2+ entities share the alias (collision)', () => {
    const a = ent('ent-001', 'CPPA One', ['CPPA']);
    const b = ent('ent-002', 'CPPA Two', ['CPPA']);
    const r = rankSimilarEntities('cppa', Q, [a, b], vecs({ 'ent-001': V_HIGH, 'ent-002': V_LOW }), fresh([a, b]), sha256Hex);
    expect(r.candidates.map((c) => c.via)).toEqual(['alias', 'alias']);
    expect(r.preselect).toBe(false);
  });

  it('preselects a lone cosine hit', () => {
    const a = ent('ent-001', 'A');
    const r = rankSimilarEntities('zzz', Q, [a], vecs({ 'ent-001': V_MID }), fresh([a]), sha256Hex);
    expect(r.preselect).toBe(true);
  });

  it('never lists proposed or merged entities', () => {
    const p = ent('ent-001', 'Term', [], { status: 'proposed' });
    const m = ent('ent-002', 'Term', [], { status: 'approved', merged_into: 'ent-003' });
    const ok = ent('ent-003', 'Term', [], { status: 'approved' });
    const all = [p, m, ok];
    const r = rankSimilarEntities('term', Q, all, vecs({ 'ent-001': V_HIGH, 'ent-002': V_HIGH, 'ent-003': V_MID }), fresh(all), sha256Hex);
    expect(r.candidates.map((c) => c.ref.id)).toEqual(['ent-003']);
  });

  it('skips a stale vector with a single WARN and the callback, keeping alias hits', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const stale = ent('ent-001', 'Renamed');
    const alias = ent('ent-002', 'Thing', ['term']);
    const onSkip = vi.fn();
    const r = rankSimilarEntities(
      'term', Q, [stale, alias],
      vecs({ 'ent-001': V_HIGH, 'ent-002': V_MID }),
      (id) => (id === 'ent-001' ? 'old-hash' : hashOf(alias)),
      sha256Hex, { onStaleVectorSkipped: onSkip },
    );
    expect(r.candidates.map((c) => c.ref.id)).toEqual(['ent-002']);
    expect(onSkip).toHaveBeenCalledWith('ent-001', 'stale');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('WARN');
  });

  it('returns nothing for an empty query without a vector', () => {
    const a = ent('ent-001', 'A');
    expect(rankSimilarEntities('  ', undefined, [a], vecs({}), fresh([a]), sha256Hex)).toEqual({ candidates: [], preselect: false });
  });
});
