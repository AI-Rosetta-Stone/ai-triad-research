// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1018 (TL p/16#637; Debate Engine t/723#43): an ANONYMOUS save drops the 384-float `embedding` and `attribution_embedding`
// from argument-network nodes (about 29% of a saved Quick Take), in a full PUT and in a PATCH delta's changedNodes. A
// signed-in save keeps them. Real request context (runWithUser), real strip; nothing else on the node changes.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../logger.js', () => {
  const l = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });
  return { log: { server: l(), api: l(), ai: l(), security: l() }, getRequestId: () => 'r' };
});
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { runWithUser } from '../security/userContext.js';
import { stripAnonEmbeddings, anonDebateShapeViolation } from '../routes/anonDebateLimits.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';

const vec = (n = 384) => Array.from({ length: n }, (_, i) => i / n);
const node = (id: string) => ({
  id, text: `claim ${id}`, speaker: 'skeptic', turn_number: 1, computed_strength: 0.6, taxonomy_refs: ['acc-beliefs-001'],
  embedding: vec(), attribution_embedding: vec(),
});
const session = () => ({
  id: 'd1', protocol_id: 'structured', active_povers: ['accelerationist', 'safetyist', 'skeptic'], transcript: [],
  argument_network: { nodes: [node('an-1'), node('an-2')], edges: [{ id: 'e1', source: 'an-1', target: 'an-2' }] },
});
const delta = () => ({ debateId: 'd1', baseVersion: 1, newTranscriptEntries: [], changedNodes: [node('an-3')], changedEdges: [], newMutations: [] });

const ANON = { userId: 'anonymous', storageUserId: 'anon-0f8fad5b-d9cb-469f-a165-8c7c0e2c1a11', isAnonymous: true, anonymousSessionId: '0f8fad5b-d9cb-469f-a165-8c7c0e2c1a11' };
const SIGNED_IN = { userId: 'github:1', storageUserId: 'github-1', isAnonymous: false };
const as = <T>(ctx: object, fn: () => T): T => runWithUser(ctx as never, fn);
const savedAuth = process.env.AUTH_OPTIONAL;
beforeEach(() => { process.env.AUTH_OPTIONAL = '1'; delete process.env.AUTH_DISABLED; });
afterEach(() => { if (savedAuth === undefined) delete process.env.AUTH_OPTIONAL; else process.env.AUTH_OPTIONAL = savedAuth; });

describe('t/1018: anonymous saves carry no node embeddings', () => {
  it('a full anonymous save: both embeddings gone from every node, nothing else changed, bytes counted', () => {
    const s = session();
    const before = Buffer.byteLength(JSON.stringify(s));
    const bytes = as(ANON, () => stripAnonEmbeddings(s, 'PUT /api/debates'));
    for (const n of s.argument_network.nodes as Array<Record<string, unknown>>) {
      expect(n).not.toHaveProperty('embedding');
      expect(n).not.toHaveProperty('attribution_embedding');
      expect(n).toMatchObject({ speaker: 'skeptic', turn_number: 1, computed_strength: 0.6, taxonomy_refs: ['acc-beliefs-001'] });
    }
    expect(s.argument_network.edges).toHaveLength(1);
    expect(bytes).toBeGreaterThan(0);
    // The count is the VALUE bytes (the function's existing convention); what came off also includes the key names and commas.
    const removed = before - Buffer.byteLength(JSON.stringify(s));
    expect(removed).toBeGreaterThanOrEqual(bytes);
    expect(removed - bytes).toBeLessThan(200);
    expect(bytes).toBeGreaterThan(2 * 2 * 384 * 3); // four 384-float vectors
  });
  it('a PATCH delta: changedNodes lose both embeddings', () => {
    const d = delta();
    as(ANON, () => stripAnonEmbeddings(d, 'PATCH /api/debates/:id'));
    expect(d.changedNodes[0]).not.toHaveProperty('embedding');
    expect(d.changedNodes[0]).not.toHaveProperty('attribution_embedding');
    expect(d.changedNodes[0]).toMatchObject({ id: 'an-3', text: 'claim an-3' });
  });
  it('a signed-in save keeps every embedding (nothing stripped, 0 bytes)', () => {
    const s = session();
    const d = delta();
    expect(as(SIGNED_IN, () => stripAnonEmbeddings(s, 'PUT /api/debates'))).toBe(0);
    expect(as(SIGNED_IN, () => stripAnonEmbeddings(d, 'PATCH /api/debates/:id'))).toBe(0);
    for (const n of s.argument_network.nodes) { expect(n.embedding).toHaveLength(384); expect(n.attribution_embedding).toHaveLength(384); }
    expect(d.changedNodes[0].embedding).toHaveLength(384);
  });
  it('odd shapes do not throw: no network, nodes not an array, a null node', () => {
    for (const p of [{ id: 'd' }, { argument_network: {} }, { argument_network: { nodes: 'x' } }, { argument_network: { nodes: [null, 5, 'a'] } }, { changedNodes: null }]) {
      expect(() => as(ANON, () => stripAnonEmbeddings(p, 'PUT /api/debates'))).not.toThrow();
    }
  });
  it('a stripped Quick Take still passes the shape check (the strip cannot make a save refusable)', () => {
    const s = session();
    as(ANON, () => stripAnonEmbeddings(s, 'PUT /api/debates'));
    expect(anonDebateShapeViolation({ ...s, adaptive_staging: { enabled: true, step_mode: false, phase_bounds_override: { maxConfrontationRounds: 1, maxArgumentationRounds: 1, maxConcludingRounds: 1 } } }, BUILTIN_AI_CONTEXT)).toBeNull();
  });
});
