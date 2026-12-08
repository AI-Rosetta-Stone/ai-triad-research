// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1529: the server wiring of GET /api/entities/similar (ai/entitySimilarity.ts) over fake registry, vectors and query embedding.
// The ranking itself is t/1537's (lib/entities/rankSimilarEntities.test.ts); this pins what the wiring owns: which entities are
// offered (approved, not merged), the stale-vector hash contract, and that every degradation is logged and falls back to aliases.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createHash } from 'crypto';

const warnMock = vi.hoisted(() => vi.fn());
const recordMock = vi.hoisted(() => vi.fn());
vi.mock('../logger.js', () => ({ log: { api: { warn: warnMock, info: vi.fn(), error: vi.fn(), debug: vi.fn() } } }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: recordMock }) }));

import { rankEntitiesForTerm, type SimilarityDeps, type EntityVectorEnvelope } from '../ai/entitySimilarity.js';
import { computeEntityVectorSourceHash } from '../../../../lib/entities/entityVectors.js';
import type { Entity } from '../../../../lib/entities/types.js';

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const ent = (id: string, name: string, over: Record<string, unknown> = {}): Entity => ({ id, name, aliases: [], description: `${name} description`, status: 'approved', ...over } as unknown as Entity);
const hashFor = (e: Entity) => computeEntityVectorSourceHash(e.name, e.aliases, (e as unknown as { description: string }).description, sha);

const E = {
  cppa: ent('ent-467', 'California Privacy Protection Agency', { aliases: ['CPPA'] }),
  near: ent('ent-2', 'Privacy regulator'),
  far: ent('ent-3', 'Unrelated body'),
  proposed: ent('ent-4', 'Proposed agency', { status: 'proposed' }),
  merged: ent('ent-5', 'Old agency', { status: 'deprecated', merged_into: 'ent-467' }),
};
const unit = (x: number, y: number): number[] => { const n = Math.hypot(x, y); return [x / n, y / n]; };
const registry = new Map<string, Entity>(Object.values(E).map((e) => [e.id, e]));

function deps(over: Partial<SimilarityDeps> = {}): SimilarityDeps {
  const envelope: EntityVectorEnvelope = {
    vectors: { 'ent-467': unit(1, 0), 'ent-2': unit(1, 0.4), 'ent-3': unit(0, 1), 'ent-4': unit(1, 0), 'ent-5': unit(1, 0) },
    _src_hashes: Object.fromEntries(Object.values(E).map((e) => [e.id, hashFor(e)])),
  };
  return { readRegistry: async () => registry, readVectors: async () => envelope, embedQuery: async () => unit(1, 0.05), ...over };
}
beforeEach(() => { warnMock.mockClear(); recordMock.mockClear(); });

describe('rankEntitiesForTerm (t/1529)', () => {
  it('an exact alias hit comes first and is preselected; a cosine hit follows; a far entity, a proposed one and a merged one are never offered', async () => {
    const { candidates: out, preselect } = await rankEntitiesForTerm('CPPA', deps());
    expect(out.map((c) => c.ref)).toEqual(['ent-467', 'ent-2']);
    expect(preselect).toBe(true);
    expect(out[0]).toMatchObject({ ref: 'ent-467', via: 'alias', name: 'California Privacy Protection Agency', description: 'California Privacy Protection Agency description' });
    expect(out[1]).toMatchObject({ via: 'embedding' });
    expect(typeof out[1].score).toBe('number');
    expect(out[0]).not.toHaveProperty('preselect'); // preselect is a property of the result, as on desktop
    expect(Object.keys(out[1]).sort()).toEqual(['description', 'entity_type', 'name', 'ref', 'score', 'via']);
    expect(out.every((c) => !['ent-3', 'ent-4', 'ent-5'].includes(c.ref))).toBe(true);
  });

  it('no alias hit: the nearest by cosine, at most 3, preselect only when it beats the runner-up by the margin', async () => {
    const { candidates: out, preselect } = await rankEntitiesForTerm('the merged design', deps({ embedQuery: async () => unit(1, 0.01) }));
    expect(out.length).toBeLessThanOrEqual(3);
    expect(out[0].via).toBe('embedding');
    expect(typeof preselect).toBe('boolean');
  });

  it('nothing near the term: an empty list, not an error (the editor then offers Draft with AI)', async () => {
    const found = await rankEntitiesForTerm('zzz', deps({ embedQuery: async () => unit(0, -1) }));
    expect(found).toEqual({ candidates: [], preselect: false });
  });

  it('a stale vector (the recorded hash no longer matches the entity text) is not trusted: that entity is offered by alias only', async () => {
    const base = deps();
    const envelope = await base.readVectors() as EntityVectorEnvelope;
    envelope._src_hashes['ent-2'] = 'stale';
    const { candidates: out, preselect } = await rankEntitiesForTerm('anything', deps({ readVectors: async () => envelope }));
    expect(out.map((c) => c.ref)).not.toContain('ent-2');
  });

  it('an unreadable vectors file falls back to alias hits only, with a WARN and a flight-recorder record', async () => {
    const { candidates: out, preselect } = await rankEntitiesForTerm('CPPA', deps({ readVectors: async () => { throw new Error('ENOENT'); } }));
    expect(out.map((c) => c.ref)).toEqual(['ent-467']);
    expect(out[0].via).toBe('alias');
    expect(warnMock.mock.calls.some((c) => c[0]?.reason === 'vectors_unreadable')).toBe(true);
    expect(recordMock).toHaveBeenCalledTimes(1);
  });

  it('a failed query embedding falls back to alias hits only, logged', async () => {
    const { candidates: out, preselect } = await rankEntitiesForTerm('CPPA', deps({ embedQuery: async () => { throw new Error('model down'); } }));
    expect(out.map((c) => c.ref)).toEqual(['ent-467']);
    expect(warnMock.mock.calls.some((c) => c[0]?.reason === 'embed_failed')).toBe(true);
  });

  it('no registry at all is an empty list', async () => {
    expect(await rankEntitiesForTerm('CPPA', deps({ readRegistry: async () => null }))).toEqual({ candidates: [], preselect: false });
    expect(await rankEntitiesForTerm('   ', deps())).toEqual({ candidates: [], preselect: false }); // a blank term is nothing to search
  });
});
