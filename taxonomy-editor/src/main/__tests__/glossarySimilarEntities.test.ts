// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1530: similar-entity wiring over Shared Lib's rankSimilarEntities (t/1537), with injected reads.

import crypto from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { computeEntityVectorSourceHash } from '../../../../lib/entities/entityVectors.js';
import type { Entity } from '../../../../lib/entities/types.js';
import { clearGlobalRecorder, setGlobalRecorder, type FlightRecorder } from '../../../../lib/flight-recorder/index.js';
import { findSimilarEntities, type SimilarEntityDeps } from '../glossarySimilarEntities.js';

const digest = (b: Uint8Array) => crypto.createHash('sha256').update(b).digest('hex');
const Q = [1, 0, 0];

function ent(id: string, name: string, aliases: string[] = [], over: Partial<Entity> = {}): Entity {
  return { id, name, aliases, entity_type: 'organization', dolce_category: 'social-object', description: `${name} description`, status: 'approved', created_at: 'x', last_modified: 'x', ...over } as Entity;
}
function embeddingsFor(es: Entity[], vecs: Record<string, number[]>) {
  return {
    vectors: Object.fromEntries(Object.entries(vecs).map(([id, v]) => [id, { name_vector: v }])),
    _src_hashes: Object.fromEntries(es.map((e) => [e.id, computeEntityVectorSourceHash(e.name, e.aliases, e.description, digest)])),
  };
}
function deps(over: Partial<SimilarEntityDeps> = {}): SimilarEntityDeps {
  return { entities: [], embeddings: { vectors: {}, _src_hashes: {} }, embedQuery: async () => Q, digest, ...over };
}

describe('findSimilarEntities (t/1530)', () => {
  const record = vi.fn();
  beforeEach(() => { record.mockReset(); setGlobalRecorder({ record } as unknown as FlightRecorder); });
  afterEach(() => { clearGlobalRecorder(); });
  const warned = () => record.mock.calls.filter(([e]) => e.level === 'warn').map(([e]) => e.message as string);
  const cppa = ent('ent-467', 'California Privacy Protection Agency', ['CPPA']);
  const other = ent('ent-001', 'Federal Trade Commission', ['FTC']);
  const es = [other, cppa];

  it('preselects an exact alias hit and carries what the editor shows', async () => {
    const r = await findSimilarEntities('cppa', deps({ entities: es, embeddings: embeddingsFor(es, { 'ent-467': [0.9, 0.1, 0], 'ent-001': [0, 1, 0] }) }));
    expect(r.preselect).toBe(true);
    expect(r.candidates[0]).toMatchObject({ ref: 'ent-467', via: 'alias', name: 'California Privacy Protection Agency', entity_type: 'organization' });
  });

  it('offers nothing for "the merged design" when no entity is near, so Draft with AI is the path', async () => {
    const r = await findSimilarEntities('the merged design', deps({ entities: es, embeddings: embeddingsFor(es, { 'ent-467': [0, 1, 0], 'ent-001': [0, 0, 1] }) }));
    expect(r).toEqual({ candidates: [], preselect: false });
  });

  it('suggests by cosine when no alias matches', async () => {
    const r = await findSimilarEntities('state privacy regulator', deps({ entities: es, embeddings: embeddingsFor(es, { 'ent-467': [0.95, 0.05, 0], 'ent-001': [0, 1, 0] }) }));
    expect(r.candidates.map((c) => c.ref)).toEqual(['ent-467']);
    expect(r.candidates[0].via).toBe('embedding');
    expect(r.candidates[0].score).toBeGreaterThan(0.9);
  });

  it('never suggests a proposed or merged entity', async () => {
    const proposed = ent('ent-900', 'Draft Body', ['CPPA'], { status: 'proposed' });
    const merged = ent('ent-901', 'Old Body', ['CPPA'], { status: 'deprecated', merged_into: 'ent-467' });
    const r = await findSimilarEntities('cppa', deps({ entities: [proposed, merged, cppa], embeddings: embeddingsFor([cppa], { 'ent-467': [1, 0, 0] }) }));
    expect(r.candidates.map((c) => c.ref)).toEqual(['ent-467']);
  });

  it('falls back to alias-only with a WARN when the query embedding fails', async () => {
    const r = await findSimilarEntities('CPPA', deps({ entities: es, embeddings: embeddingsFor(es, { 'ent-467': [1, 0, 0] }), embedQuery: async () => { throw new Error('model not loaded'); } }));
    expect(r.candidates.map((c) => c.ref)).toEqual(['ent-467']);
    expect(warned()).toEqual(['query embedding failed; suggesting entities by exact name or alias only']);
    expect(JSON.stringify(record.mock.calls[0][0].error)).toContain('model not loaded');
  });

  it('falls back to alias-only with a WARN, and never embeds, when entity_embeddings.json is missing', async () => {
    const embedQuery = vi.fn(async () => Q);
    const r = await findSimilarEntities('CPPA', deps({ entities: es, embeddings: null, embedQuery }));
    expect(r.candidates.map((c) => c.ref)).toEqual(['ent-467']);
    expect(embedQuery).not.toHaveBeenCalled();
    expect(warned()).toEqual([expect.stringContaining('entity_embeddings.json')]);
  });

  it('returns no candidates for a blank term without embedding', async () => {
    const embedQuery = vi.fn(async () => Q);
    expect(await findSimilarEntities('   ', deps({ entities: es, embedQuery }))).toEqual({ candidates: [], preselect: false });
    expect(embedQuery).not.toHaveBeenCalled();
  });
});
