// @vitest-environment node

// t/940 (Security t/940#8): a community item stored before the t/196 allowlist reached prod still holds
// owner-only fields. loadCommunityItem projects on the way out, so a stored extra is never served.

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

import { loadCommunityItem, approveSubmission } from '../community/community.js';
import { log } from '../logger.js';
import { aiTopic } from './communityTopics.js';

const OWNER = { diagnostics: { turns: [{ prompt: 'PRIVATE_PROMPT', raw_response: 'PRIVATE_RAW' }] }, debate_model: 'PRIVATE_MODEL', model_api_id: 'PRIVATE_API', origin: { mode: 'cli' }, run_id: 'PRIVATE_RUN', calibration_log: [1] };
const SYN = { cruxes: [{ question: 'C?' }], taxonomy_proposals: [{ node_id: 'x' }], model: 'PRIVATE_NESTED_MODEL' };
const put = (kind: string, prefix: string, id: string, body: unknown) => files.set(`/data/community/${kind}/${prefix}${id}.json`, JSON.stringify(body));
const META = { submitted_by_display: 'Contributor-abcd1234', approved_at: '2026-11-24T00:00:00Z', original_id: 'private-uuid' };

describe('read-time projection of stored community items (t/940)', () => {
  beforeEach(() => { files.clear(); vi.clearAllMocks(); });

  it('a legacy debate blob with diagnostics and model ids is served without them', async () => {
    put('debates', 'debate-', 'd1', {
      id: 'd1', title: 'T', created_at: 'a', updated_at: 'b', topic: { original: 'Q', final: 'Q' }, phase: 'complete', audience: 'x',
      transcript: [{ id: 'e1', timestamp: 't', type: 'opening', speaker: 'skeptic', content: 'Hi', taxonomy_refs: [], model: 'PRIVATE_ENTRY_MODEL', metadata: { moderator_trace: 'PRIVATE_TRACE', fact_check: { ok: 1 } } }],
      community_metadata: META, ...OWNER,
    });
    const item = await loadCommunityItem('debates', 'd1', aiTopic) as Record<string, unknown>;
    const text = JSON.stringify(item);
    expect(text).not.toMatch(/PRIVATE_/);
    for (const k of ['diagnostics', 'debate_model', 'model_api_id', 'origin', 'run_id', 'calibration_log']) expect(item).not.toHaveProperty(k);
    expect(item).toMatchObject({ id: 'd1', title: 'T', phase: 'complete' });
    const entry = (item.transcript as { metadata: Record<string, unknown> }[])[0];
    expect(entry.metadata).toEqual({ fact_check: { ok: 1 } });
    expect(item.community_metadata).toMatchObject({ approved_at: '2026-11-24T00:00:00Z' });
    expect(JSON.stringify(item.community_metadata)).not.toContain('private-uuid'); // t/856 still holds
    expect(vi.mocked(log.server.info).mock.calls.some(c => String(c[1]).includes('non-allowlisted'))).toBe(true);
  });

  it('a stored debate whose topic carries a drafted title keeps the title and its provenance but not the model id (t/2150)', async () => {
    put('debates', 'debate-', 'd3', {
      id: 'd3', title: 'T', created_at: 'a', updated_at: 'b', phase: 'complete', transcript: [],
      topic: { original: 'Q', final: 'Q', background: 'PRIVATE_BG', title: 'A short title', title_provenance: 'ai-drafted', title_model: 'PRIVATE_TITLE_MODEL' },
      community_metadata: META,
    });
    const item = await loadCommunityItem('debates', 'd3', aiTopic) as { topic: Record<string, unknown> };
    expect(item.topic).toEqual({ original: 'Q', final: 'Q', title: 'A short title', title_provenance: 'ai-drafted' });
    expect(JSON.stringify(item)).not.toMatch(/PRIVATE_/);
  });

  it('every topic key the public views read survives projection (title, description, refined, scope, clauses)', async () => {
    const topic = { original: 'Q', refined: 'R', final: 'F', title: 'T', description: 'D', title_provenance: 'ai-drafted', scope: 'S', clauses: ['c1', 'c2'] };
    put('debates', 'debate-', 'd5', {
      id: 'd5', title: 'T', created_at: 'a', updated_at: 'b', phase: 'complete', transcript: [],
      topic: { ...topic, background: 'PRIVATE_BG', title_model: 'PRIVATE_TITLE_MODEL' },
      community_metadata: META,
    });
    const item = await loadCommunityItem('debates', 'd5', aiTopic) as { topic: Record<string, unknown> };
    expect(item.topic).toEqual(topic);
  });

  it('a stored topic key outside the allowlist is dropped (t/2150 follow-up)', async () => {
    put('debates', 'debate-', 'd4', {
      id: 'd4', title: 'T', created_at: 'a', updated_at: 'b', phase: 'complete', transcript: [],
      topic: { original: 'Q', final: 'Q', title: 'X', title_provenance: 'human', some_future_key: 'PRIVATE_FUTURE' },
      community_metadata: META,
    });
    const item = await loadCommunityItem('debates', 'd4', aiTopic) as { topic: Record<string, unknown> };
    expect(item.topic).toEqual({ original: 'Q', final: 'Q', title: 'X', title_provenance: 'human' });
    expect(JSON.stringify(item)).not.toMatch(/PRIVATE_/);
  });

  it('round_titles: a stored item serves only items {entry_id, round, title}; model, generated_at, extra keys and round_titles_attempt never reach the public JSON (t/2291)', async () => {
    put('debates', 'debate-', 'd6', {
      id: 'd6', title: 'T', created_at: 'a', updated_at: 'b', phase: 'complete', transcript: [],
      round_titles: {
        model: 'PRIVATE_MODEL', generated_at: 'PRIVATE_AT', extra: 'PRIVATE_EXTRA',
        items: [
          { entry_id: 's1', round: 1, title: 'Early lever', model: 'PRIVATE_ITEM_MODEL' },
          { entry_id: 's3', round: 2, title: `  ${'x'.repeat(90)}  ` },
          { entry_id: '../bad', round: 3, title: 'bad id' }, { entry_id: 's4', round: 'two', title: 'bad round' },
          { entry_id: 's5', round: 4, title: 7 }, { entry_id: 's6', round: 5, title: '   ' }, null, 'str',
        ],
      },
      round_titles_attempt: { outcome: 'stored', reason: 'PRIVATE_ATTEMPT' }, round_titles_x: 'PRIVATE_X',
      community_metadata: META,
    });
    const item = await loadCommunityItem('debates', 'd6', aiTopic) as { round_titles: unknown };
    expect(item.round_titles).toEqual({ items: [{ entry_id: 's1', round: 1, title: 'Early lever' }, { entry_id: 's3', round: 2, title: 'x'.repeat(60) }] });
    expect(JSON.stringify(item)).not.toMatch(/PRIVATE_/);
  });

  it('round_titles of a bad shape is omitted whole (t/2291)', async () => {
    for (const [i, bad] of [['a', 'text'], ['b', ['x']], ['c', { items: 'nope' }], ['d', { items: [{ entry_id: 'ok', round: 1 }] }]] as const) {
      put('debates', 'debate-', `d7${i}`, { id: `d7${i}`, title: 'T', created_at: 'a', updated_at: 'b', phase: 'complete', transcript: [], round_titles: bad, community_metadata: META });
      expect('round_titles' in (await loadCommunityItem('debates', `d7${i}`, aiTopic) as object)).toBe(false);
    }
  });

  it('a blob with synthesis keeps the projected synthesis (not the taxonomy keys or nested model)', async () => {
    put('debates', 'debate-', 'd2', {
      id: 'd2', title: 'T', created_at: 'a', updated_at: 'b', phase: 'complete',
      transcript: [{ id: 'c1', timestamp: 't', type: 'concluding', speaker: 'system', content: 'x', taxonomy_refs: [], metadata: { synthesis: SYN } }],
      community_metadata: META,
    });
    const item = await loadCommunityItem('debates', 'd2', aiTopic) as { transcript: { metadata: { synthesis: Record<string, unknown> } }[] };
    expect(item.transcript[0].metadata.synthesis).toEqual({ cruxes: [{ question: 'C?' }] });
  });

  it('a legacy op-ed loses source_mode, source_url and stray keys; a legacy chat loses its extras', async () => {
    put('opeds', 'oped-', 'o1', { id: 'o1', topic: 'T', opeds: [{ pov: 'acc', headline: 'h', status: 'complete', body: 'b' }], source_mode: 'PRIVATE_MODE', source_url: 'PRIVATE_URL', source_key_claims_count: 3, title: 'PRIVATE_TITLE', community_metadata: META });
    put('chats', 'chat-', 'c1', { id: 'c1', title: 'T', mode: 'inform', transcript: [], regenerated_from_version: 'PRIVATE_V', regenerated_at: 'PRIVATE_AT', community_metadata: META });
    const o = await loadCommunityItem('opeds', 'o1', aiTopic) as Record<string, unknown>;
    const c = await loadCommunityItem('chats', 'c1', aiTopic) as Record<string, unknown>;
    expect(JSON.stringify([o, c])).not.toMatch(/PRIVATE_/);
    expect(o).toMatchObject({ id: 'o1', topic: 'T' });
    expect(c).toMatchObject({ id: 'c1', title: 'T', mode: 'inform' });
  });

  it('an item projected at publish is served unchanged (the read projection is idempotent)', async () => {
    files.set('/data/community/_submissions/sub-s1.json', JSON.stringify({ id: 's1', type: 'debate', status: 'pending', submittedBy: 'alice', data: {
      id: 'deb-x', title: 'T', created_at: 'a', updated_at: 'b', topic: { original: 'Q', final: 'Q', background: 'PRIVATE_BG' }, phase: 'complete',
      transcript: [{ id: 'c1', timestamp: 't', type: 'concluding', speaker: 'system', content: 'x', taxonomy_refs: [], metadata: { synthesis: SYN, fact_check: {} } }],
      argument_network: { nodes: [{ id: 'n1', text: 't', speaker: 's' }], edges: [] }, context_summaries: [{ up_to_entry_id: 'c1', summary: 's', tier: 'medium' }],
      neutral_evaluations: [{ checkpoint: 'final', cruxes: [{ id: 'k', description: 'd' }] }], ...OWNER } }));
    const { communityId } = await approveSubmission('s1', undefined, aiTopic);
    const stored = JSON.parse(files.get(`/data/community/debates/debate-${communityId}.json`)!);
    const served = await loadCommunityItem('debates', communityId, aiTopic) as Record<string, unknown>;
    const { community_metadata: _a, ...storedRest } = stored; const { community_metadata: _b, ...servedRest } = served;
    expect(servedRest).toEqual(storedRest);
  });

  it('a missing item is null; an inquiry is returned as stored', async () => {
    expect(await loadCommunityItem('debates', 'nope', aiTopic)).toBeNull();
    files.set('/data/community/inquiries/inquiry-i1.json', JSON.stringify({ id: 'i1', created_at: 'a', request: { question: 'Q' } }));
    expect(await loadCommunityItem('inquiries', 'i1', aiTopic)).toMatchObject({ id: 'i1', request: { question: 'Q' } });
  });
});
