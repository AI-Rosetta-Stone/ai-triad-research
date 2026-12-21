// @vitest-environment node

// t/940 (Security ruling t/939#3): a concluding entry's `metadata.synthesis` survives the community
// projection, restricted to a fixed key set, as plain JSON, with deny-listed keys removed at any depth
// and a size cap. taxonomy_proposals and taxonomy_modifications are excluded. No backfill: an entry
// without `synthesis` publishes without it.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const files = new Map<string, string>();
const normalize = (p: string) => p.replace(/\\/g, '/');

vi.mock('../storage/fileIO.js', () => ({
  getUserContentBackend: () => ({
    readFile: vi.fn(async (p: string) => files.get(normalize(p)) ?? null),
    writeFile: vi.fn(async (p: string, content: string) => { files.set(normalize(p), content); }),
    listDirectory: vi.fn(async (dir: string) => {
      const prefix = `${normalize(dir)}/`;
      return [...new Set([...files.keys()].filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length)))];
    }),
  }),
  assertSafeId: (id: string, label: string) => {
    if (!id || id.includes('..') || id.includes('/')) throw new Error(`Unsafe ${label}: ${id}`);
  },
}));
vi.mock('../config.js', () => ({ resolveDataPath: (p: string) => `/data/${p}` }));
vi.mock('../logger.js', () => ({ log: { server: { warn: vi.fn(), info: vi.fn(), debug: vi.fn() } } }));

import { approveSubmission } from '../community/community.js';
import { projectSynthesis, narrowTranscriptMetadata, SYNTHESIS_MAX_BYTES } from '../community/argumentNetworkProjection.js';
import { aiTopic } from './communityTopics.js';

const PLANTED = { prompt: 'PRIVATE_PROMPT', raw_response: 'PRIVATE_RAW', model: 'PRIVATE_MODEL', diagnostics: { x: 'PRIVATE_DIAG' }, source_content: 'PRIVATE_SRC' };

function goodSynthesis(): Record<string, unknown> {
  return {
    topic_resolution: { restated_question: 'Q?', where_it_landed: 'Somewhere.', what_would_resolve_it: 'Data.', ...PLANTED },
    areas_of_agreement: [{ point: 'A', povers: ['skeptic'], entry_id: 'e1', ...PLANTED, nested: { deeper: { ...PLANTED } } }],
    areas_of_disagreement: [{ point: 'D', positions: [{ pover: 'skeptic', stance: 'no', entry_id: 'e2', ...PLANTED }] }],
    cruxes: [{ question: 'C?', type: 'empirical' }],
    unresolved_questions: ['U?'],
    unresolved_question_themes: ['T'],
    argument_map: [{ claim: 'x', ...PLANTED }],
    preferences: [{ conflict: 'c', prevails: 'a', criterion: 'evidence', rationale: 'r' }],
    policy_implications: [{ text: 'p' }],
    taxonomy_coverage: [{ node: 'n', ...PLANTED }],
    unreadable_lists: ['cruxes'],
    degraded: true,
    degraded_phases: ['map'],
    taxonomy_proposals: [{ node_id: 'saf-new-001', label: 'NOT YET PUBLIC' }],
    taxonomy_modifications: [{ node_id: 'saf-old-002', change: 'NOT YET PUBLIC' }],
    ...PLANTED,
    some_future_key: 'FUTURE',
  };
}

function seed(id: string, data: Record<string, unknown>) {
  files.set(normalize(`/data/community/_submissions/sub-${id}.json`), JSON.stringify({ id, type: 'debate', status: 'pending', submittedBy: 'alice', data }));
}
function published(communityId: string): Record<string, unknown> {
  const key = [...files.keys()].find(k => k.startsWith('/data/community/') && !k.includes('_submissions') && k.endsWith(`${communityId}.json`));
  expect(key, `no community copy written for ${communityId}`).toBeDefined();
  return JSON.parse(files.get(key!)!) as Record<string, unknown>;
}
const debate = (transcript: unknown[]) => ({ id: 'deb-syn', title: 'T', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z', topic: { original: 'Q', final: 'Q' }, phase: 'complete', transcript });
const concluding = (metadata: Record<string, unknown>) => ({ id: 'c1', timestamp: '2026-01-01T00:00:00Z', type: 'concluding', speaker: 'system', content: 'Summary text.', taxonomy_refs: [], metadata });

describe('metadata.synthesis community projection (t/940)', () => {
  beforeEach(() => files.clear());

  it('keeps the reader keys, with entry_id refs, and nothing else', () => {
    const out = projectSynthesis(goodSynthesis())!;
    expect(Object.keys(out).sort()).toEqual([
      'areas_of_agreement', 'areas_of_disagreement', 'argument_map', 'cruxes', 'degraded', 'degraded_phases',
      'policy_implications', 'preferences', 'taxonomy_coverage', 'topic_resolution', 'unreadable_lists',
      'unresolved_question_themes', 'unresolved_questions',
    ]);
    expect((out.areas_of_agreement as { entry_id: string }[])[0].entry_id).toBe('e1');
    expect(((out.areas_of_disagreement as { positions: { entry_id: string }[] }[])[0].positions[0]).entry_id).toBe('e2');
    expect(out.degraded).toBe(true);
  });

  it('excludes taxonomy_proposals and taxonomy_modifications, and unknown top-level keys', () => {
    const out = projectSynthesis(goodSynthesis())!;
    for (const k of ['taxonomy_proposals', 'taxonomy_modifications', 'some_future_key', 'prompt', 'model', 'raw_response', 'diagnostics', 'source_content']) {
      expect(Object.prototype.hasOwnProperty.call(out, k), k).toBe(false);
    }
    expect(JSON.stringify(out)).not.toContain('NOT YET PUBLIC');
  });

  it('deep-key test: prompt, raw_response, model, diagnostics, source_content planted in nested objects never appear', () => {
    const text = JSON.stringify(projectSynthesis(goodSynthesis()));
    expect(text).not.toMatch(/PRIVATE_/);
    for (const k of ['"prompt"', '"raw_response"', '"model"', '"diagnostics"', '"source_content"']) expect(text).not.toContain(k);
  });

  it('plain JSON only: functions, non-finite numbers, and over-deep nesting are dropped', () => {
    let deep: Record<string, unknown> = { leaf: 'DEEP_LEAF' };
    for (let i = 0; i < 12; i++) deep = { n: deep };
    const out = projectSynthesis({ cruxes: [{ question: 'q', fn: () => 'x', bad: Number.NaN, inf: Infinity, ok: 1 }], preferences: [deep] })!;
    const text = JSON.stringify(out);
    expect(out.cruxes).toEqual([{ question: 'q', ok: 1 }]);
    expect(text).not.toContain('DEEP_LEAF');
  });

  it('a nested __proto__ key is dropped and does not change the copy prototype (SO p/252#134)', () => {
    const out = projectSynthesis({ cruxes: [JSON.parse('{"__proto__":{"polluted":"YES"},"question":"q"}')] })!;
    const item = (out.cruxes as Record<string, unknown>[])[0];
    expect(Object.getPrototypeOf(item)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(item, '__proto__')).toBe(false);
    expect((item as { polluted?: string }).polluted).toBeUndefined();
    expect(item.question).toBe('q');
  });

  it('an object over the size cap is omitted whole', () => {
    expect(projectSynthesis({ cruxes: [{ question: 'x'.repeat(SYNTHESIS_MAX_BYTES + 10) }] })).toBeUndefined();
    expect(projectSynthesis({ cruxes: [{ question: 'x'.repeat(1000) }] })).toBeDefined();
  });

  it('a non-object value projects to undefined', () => {
    for (const v of [undefined, null, 'x', 5, [], true]) expect(projectSynthesis(v)).toBeUndefined();
  });

  it('narrowTranscriptMetadata keeps synthesis next to the existing keys and still drops moderator_trace and the rest', () => {
    const out = narrowTranscriptMetadata({
      synthesis: goodSynthesis(), fact_check: { ok: 1 }, turn_symbols: ['s'],
      moderator_trace: 'PRIVATE_TRACE', injection_manifest: 'PRIVATE_MANIFEST', key_assumptions: 'PRIVATE_ASSUMPTIONS',
    })!;
    expect(Object.keys(out).sort()).toEqual(['fact_check', 'synthesis', 'turn_symbols']);
  });

  it('publishing a debate keeps the concluding entry synthesis (the viewer sees the v2 panel data)', async () => {
    seed('deb-syn', debate([concluding({ synthesis: goodSynthesis(), moderator_trace: 'PRIVATE_TRACE' })]));
    const copy = published((await approveSubmission('deb-syn', undefined, aiTopic)).communityId);
    const meta = ((copy.transcript as { metadata: Record<string, unknown> }[])[0]).metadata;
    expect(Object.keys(meta)).toEqual(['synthesis']);
    expect((meta.synthesis as Record<string, unknown>).cruxes).toEqual([{ question: 'C?', type: 'empirical' }]);
    expect(JSON.stringify(copy)).not.toMatch(/PRIVATE_|NOT YET PUBLIC/);
  });

  it('a concluding entry without synthesis publishes without it (no backfill; old items render without it)', async () => {
    seed('deb-syn', debate([concluding({ key_assumptions: 'PRIVATE_ASSUMPTIONS' })]));
    const copy = published((await approveSubmission('deb-syn', undefined, aiTopic)).communityId);
    const meta = ((copy.transcript as { metadata: Record<string, unknown> }[])[0]).metadata;
    expect(meta).toEqual({});
  });
});
