// @vitest-environment node
// t/2176 (Security condition (b), t/2161#26): the admin glossary file `debate-<id>-glossary.json` sits beside the published debate items and is never an item.
// Every bulk walk of community/debates goes through communityDebateIdFromFile, and the walkers that scan the folder skip the glossary file.

import { describe, it, expect, vi } from 'vitest';

vi.mock('../storage/fileIO.js', () => ({ assertSafeId: () => undefined, getUserContentBackend: () => ({}) }));
vi.mock('../config.js', () => ({ resolveDataPath: (p: string) => `/data/${p}` }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../logger.js', () => ({ log: { server: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() } } }));

import { communityDebateIdFromFile } from '../community/debateItemFile.js';
import { planPublicAdditionsBackfill } from '../community/communityPublicAdditionsPlan.js';
import { planCleanup, type CleanupStore } from '../community/communityCleanup.js';

describe('communityDebateIdFromFile', () => {
  it.each([
    ['debate-abc.json', 'abc'], ['community/debates/debate-abc-123.json', 'abc-123'],
    ['debate-abc-glossary.json', null], ['community/debates/debate-abc-glossary.json', null],
    ['debate-abc.lead.jpg', null], ['_index.json', null], ['oped-x.json', null],
  ])('%s -> %s', (file, id) => { expect(communityDebateIdFromFile(file)).toBe(id); });
});

describe('the walkers of community/debates skip the admin glossary file', () => {
  it('the public-additions plan lists only the real items', async () => {
    const files: Record<string, string> = {
      'community/debates/debate-d1.json': JSON.stringify({ id: 'd1', community_metadata: {} }),
      'community/debates/debate-d1-glossary.json': JSON.stringify({ entries: [{ approved_by: 'github:admin' }] }),
    };
    const backend = {
      readFile: async (p: string) => files[p.replaceAll('\\', '/')] ?? null,
      listDirectory: async (dir: string) => Object.keys(files).filter(k => k.startsWith(`${dir}/`)).map(k => k.slice(dir.length + 1)),
      writeFile: async () => undefined,
    } as never;
    const plan = await planPublicAdditionsBackfill(backend, new Set(['x']));
    expect(plan.items.map(i => i.id)).toEqual(['d1']);
  });

  it('the cleanup scan never plans the glossary file', async () => {
    const blobs: Record<string, string> = {
      'community/debates/debate-d1.json': JSON.stringify({ id: 'd1', title: 'T', diagnostics: { turns: [] }, community_metadata: {} }),
      'community/debates/debate-d1-glossary.json': JSON.stringify({ entries: [], approved_by: 'github:admin' }),
    };
    const store = {
      list: async (dir: string) => Object.keys(blobs).filter(k => k.startsWith(`${dir}/`)).map(k => k.slice(dir.length + 1)),
      read: async (p: string) => (p in blobs ? { text: blobs[p], etag: '1' } : null),
    } as unknown as CleanupStore;
    const rec = await planCleanup(store);
    expect(rec.targets.map(t => t.blob)).not.toContain('community/debates/debate-d1-glossary.json');
    expect(rec.counts.scanned).toBe(1);
  });
});
