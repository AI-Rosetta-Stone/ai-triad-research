// @vitest-environment node

// t/2653 (TL p/77#461; the t/2615 pattern): the public `unresolved_question_disagreement_ids` is a parallel array of short plain dispute ids, built by its own function.
// The contract test feeds every kind of bad value and asserts the exact output; the end-to-end test reads a stored debate through loadCommunityItem.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const files = new Map<string, string>();
const norm = (p: string) => p.split('\\').join('/');

vi.mock('../storage/fileIO.js', () => ({
  getUserContentBackend: () => ({
    readFile: vi.fn(async (p: string) => files.get(norm(p)) ?? null),
    writeFile: vi.fn(async (p: string, c: string) => { files.set(norm(p), c); }),
    listDirectory: vi.fn(async () => []),
  }),
  assertSafeId: (id: string) => { if (!id || id.includes('..') || id.includes('/')) throw new Error(`Unsafe id: ${id}`); },
}));
vi.mock('../config.js', () => ({ resolveDataPath: (p: string) => `/data/${p}` }));
vi.mock('../logger.js', () => ({ log: { server: { warn: vi.fn(), info: vi.fn(), debug: vi.fn() } } }));

import { projectQuestionDisputeIds, projectSynthesis, QUESTION_DISPUTE_IDS_MAX } from '../community/argumentNetworkProjection.js';
import { loadCommunityItem } from '../community/community.js';
import { aiTopic } from './communityTopics.js';

const PUBLISHED = new Set(['d1', 'd2', 'd12', 'dispute-3', 'a.b_c:d', 'a'.repeat(40)]);

describe('projectQuestionDisputeIds (Security t/2653#3)', () => {
  it('keeps ids of published disputes in their positions, with "" for no link', () => {
    expect(projectQuestionDisputeIds(['d1', '', 'd12', 'dispute-3', 'a.b_c:d'], PUBLISHED, 5)).toEqual(['d1', '', 'd12', 'dispute-3', 'a.b_c:d']);
  });

  it('an id that names no published dispute becomes "", even when it is a well-formed id', () => {
    expect(projectQuestionDisputeIds(['d1', 'd99', 'x'], PUBLISHED, 3)).toEqual(['d1', '', '']);
    expect(projectQuestionDisputeIds(['d99'], PUBLISHED, 1)).toBeUndefined();
    expect(projectQuestionDisputeIds(['d1'], new Set(), 1)).toBeUndefined(); // nothing is published, so nothing links
  });

  it('anything else becomes "" so the array stays parallel to the questions: non-strings, long, spaced or unsafe text', () => {
    const bad = [7, null, undefined, {}, ['d1'], true, 'x'.repeat(41), 'd 1', '<script>', 'd1\n', '../x', 'd1;drop', ''];
    expect(projectQuestionDisputeIds(['d1', ...bad], PUBLISHED, 20)).toEqual(['d1', ...bad.map(() => '')]);
  });

  it('an id of exactly 40 characters is kept (when published), one more is not', () => {
    expect(projectQuestionDisputeIds(['a'.repeat(40)], PUBLISHED, 1)).toEqual(['a'.repeat(40)]);
    expect(projectQuestionDisputeIds(['a'.repeat(40), 'a'.repeat(41)], new Set(['a'.repeat(40), 'a'.repeat(41)]), 2)).toEqual(['a'.repeat(40), '']);
  });

  it('the key is omitted when nothing links: not an array, an empty array, or only blanks and bad entries', () => {
    for (const v of [undefined, null, 'd1', 5, {}, { 0: 'd1', length: 1 }, [], ['', ''], [7, {}, 'bad id']]) expect(projectQuestionDisputeIds(v, PUBLISHED, 3)).toBeUndefined();
  });

  it('never more entries than there are questions, and at most QUESTION_DISPUTE_IDS_MAX', () => {
    expect(projectQuestionDisputeIds(['d1', 'd2', 'd1', 'd2'], PUBLISHED, 2)).toEqual(['d1', 'd2']);
    expect(projectQuestionDisputeIds(['d1'], PUBLISHED, 0)).toBeUndefined();
    const many = Array.from({ length: QUESTION_DISPUTE_IDS_MAX + 5 }, () => 'd1');
    expect(projectQuestionDisputeIds(many, PUBLISHED, 10_000)).toHaveLength(QUESTION_DISPUTE_IDS_MAX);
  });

  it('QUESTION_DISPUTE_IDS_MAX is pinned', () => { expect(QUESTION_DISPUTE_IDS_MAX).toBe(200); });
});

describe('projectSynthesis keeps the link through its own function', () => {
  const disputes = [{ id: 'd1', point: 'P1' }, { id: 'd2', point: 'P2' }];

  it('serves the checked array next to the questions and the disputes it names', () => {
    const ok = projectSynthesis({ areas_of_disagreement: disputes, unresolved_questions: ['Q1?', 'Q2?'], unresolved_question_disagreement_ids: ['d2', ''], model: 'PRIVATE_MODEL' })!;
    expect(ok.unresolved_question_disagreement_ids).toEqual(['d2', '']);
    expect(ok).not.toHaveProperty('model');
  });

  it('the exact public key set is pinned: the link key is present, an unknown key and the model are not', () => {
    const out = projectSynthesis({ areas_of_disagreement: disputes, unresolved_questions: ['Q?'], unresolved_question_disagreement_ids: ['d1'], model: 'PRIVATE_MODEL', prompt: 'PRIVATE_PROMPT', invented_key: 'X' })!;
    expect(Object.keys(out).sort()).toEqual(['areas_of_disagreement', 'unresolved_question_disagreement_ids', 'unresolved_questions']);
  });

  it('an invalid value, a link to a dispute that is not published, or a link with no questions leaves no key', () => {
    const base = { areas_of_disagreement: disputes, unresolved_questions: ['Q?'] };
    expect(projectSynthesis({ ...base, unresolved_question_disagreement_ids: 'd1' })).not.toHaveProperty('unresolved_question_disagreement_ids');
    expect(projectSynthesis({ ...base, unresolved_question_disagreement_ids: ['bad id', 5] })).not.toHaveProperty('unresolved_question_disagreement_ids');
    expect(projectSynthesis({ ...base, unresolved_question_disagreement_ids: ['d9'] })).not.toHaveProperty('unresolved_question_disagreement_ids');
    expect(projectSynthesis({ areas_of_disagreement: disputes, unresolved_question_disagreement_ids: ['d1'] })).not.toHaveProperty('unresolved_question_disagreement_ids');
    expect(projectSynthesis({ unresolved_questions: ['Q?'], unresolved_question_disagreement_ids: ['d1'] })).not.toHaveProperty('unresolved_question_disagreement_ids'); // no published disputes
  });
});

describe('a stored debate read through loadCommunityItem (what the public route serves)', () => {
  beforeEach(() => { files.clear(); });

  it('the concluding entry serves each Open question\'s dispute id, and no unchecked text', async () => {
    files.set('/data/community/debates/debate-d1.json', JSON.stringify({
      id: 'd1', title: 'T', created_at: 'a', updated_at: 'b', phase: 'complete', topic: { original: 'Q', final: 'Q' },
      transcript: [{ id: 'e9', timestamp: 't', type: 'concluding', speaker: 'moderator', content: 'Done.', taxonomy_refs: [],
        metadata: { synthesis: { areas_of_disagreement: [{ id: 'd1', point: 'P' }], unresolved_questions: ['Open one?', 'Open two?'], unresolved_question_disagreement_ids: ['d1', '<img src=x>'] } } }],
      community_metadata: { submitted_by_display: 'Contributor-abcd1234', approved_at: 'x', original_id: 'private-uuid' },
    }));
    const item = await loadCommunityItem('debates', 'd1', aiTopic) as { transcript: { metadata: { synthesis: Record<string, unknown> } }[] };
    expect(item.transcript[0].metadata.synthesis.unresolved_question_disagreement_ids).toEqual(['d1', '']);
    expect(JSON.stringify(item)).not.toMatch(/<img|private-uuid/);
  });
});
