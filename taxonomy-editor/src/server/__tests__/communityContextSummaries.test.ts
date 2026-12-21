// @vitest-environment node

// t/918 (Security ruling t/917#3): `context_summaries` is in the community debate allowlist, projected to
// exactly { up_to_entry_id, summary, tier }. Extra keys and non-string values are dropped, and a debate
// without the field publishes without it (no backfill; the renderer guard covers those items).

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
import { projectContextSummaries } from '../community/argumentNetworkProjection.js';
import { aiTopic } from './communityTopics.js';

function seed(id: string, data: Record<string, unknown>) {
  files.set(normalize(`/data/community/_submissions/sub-${id}.json`), JSON.stringify({ id, type: 'debate', status: 'pending', submittedBy: 'alice', data }));
}
function published(communityId: string): Record<string, unknown> {
  const key = [...files.keys()].find(k => k.startsWith('/data/community/') && !k.includes('_submissions') && k.endsWith(`${communityId}.json`));
  expect(key, `no community copy written for ${communityId}`).toBeDefined();
  return JSON.parse(files.get(key!)!) as Record<string, unknown>;
}
const BASE = { id: 'deb-cs', title: 'T', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z', topic: { original: 'Q', final: 'Q' }, phase: 'debate', transcript: [] };

describe('context_summaries projection (t/918)', () => {
  beforeEach(() => files.clear());

  it('keeps exactly up_to_entry_id, summary and tier, in order', () => {
    expect(projectContextSummaries([
      { up_to_entry_id: 'e1', summary: 'S1', tier: 'recent' },
      { up_to_entry_id: 'e2', summary: 'S2', tier: 'medium' },
      { up_to_entry_id: 'e3', summary: 'S3', tier: 'distant' },
    ])).toEqual([
      { up_to_entry_id: 'e1', summary: 'S1', tier: 'recent' },
      { up_to_entry_id: 'e2', summary: 'S2', tier: 'medium' },
      { up_to_entry_id: 'e3', summary: 'S3', tier: 'distant' },
    ]);
  });

  it('drops an extra key on a summary entry (a future prompt, model or source_content)', () => {
    const out = projectContextSummaries([
      { up_to_entry_id: 'e1', summary: 'S1', tier: 'medium', prompt: 'PRIVATE PROMPT', model: 'private-model', source_content: 'PRIVATE SRC' },
    ]);
    expect(out).toEqual([{ up_to_entry_id: 'e1', summary: 'S1', tier: 'medium' }]);
    expect(JSON.stringify(out)).not.toMatch(/PRIVATE/);
  });

  it('drops an entry whose summary or up_to_entry_id is not a string, and non-object entries', () => {
    expect(projectContextSummaries([
      { up_to_entry_id: 'e1', summary: { nested: 'PRIVATE' }, tier: 'medium' },
      { up_to_entry_id: 7, summary: 'S', tier: 'medium' },
      { up_to_entry_id: 'e2' },
      null, 'str', 5,
      { up_to_entry_id: 'e3', summary: 'ok', tier: 'recent' },
    ])).toEqual([{ up_to_entry_id: 'e3', summary: 'ok', tier: 'recent' }]);
  });

  it('omits a tier that is not recent, medium or distant, and an absent tier stays absent', () => {
    expect(projectContextSummaries([
      { up_to_entry_id: 'e1', summary: 'S', tier: 'secret-tier' },
      { up_to_entry_id: 'e2', summary: 'S', tier: 4 },
      { up_to_entry_id: 'e3', summary: 'S' },
    ])).toEqual([{ up_to_entry_id: 'e1', summary: 'S' }, { up_to_entry_id: 'e2', summary: 'S' }, { up_to_entry_id: 'e3', summary: 'S' }]);
  });

  it('a non-array value projects to undefined', () => {
    for (const v of [undefined, null, 'x', 5, {}, true]) expect(projectContextSummaries(v)).toBeUndefined();
  });

  it('publishing a debate carries the projected summaries and nothing else of the entries', async () => {
    seed('deb-cs', { ...BASE, context_summaries: [{ up_to_entry_id: 'e1', summary: 'S1', tier: 'medium', prompt: 'PRIVATE PROMPT', model: 'private-model' }], source_content: 'PRIVATE SOURCE' });
    const copy = published((await approveSubmission('deb-cs', undefined, aiTopic)).communityId);
    expect(copy.context_summaries).toEqual([{ up_to_entry_id: 'e1', summary: 'S1', tier: 'medium' }]);
    expect(JSON.stringify(copy)).not.toMatch(/PRIVATE/);
  });

  it('a debate with no context_summaries publishes without the key (no backfill)', async () => {
    seed('deb-cs', BASE);
    const copy = published((await approveSubmission('deb-cs', undefined, aiTopic)).communityId);
    expect(Object.prototype.hasOwnProperty.call(copy, 'context_summaries')).toBe(false);
  });

  it('the summary projection never reads source_content: it is a pure function of the entry list', () => {
    const holder = { get source_content(): string { throw new Error('source_content was read'); } };
    expect(() => projectContextSummaries([{ up_to_entry_id: 'e1', summary: 'S', tier: 'medium' }, holder])).not.toThrow();
  });
});
