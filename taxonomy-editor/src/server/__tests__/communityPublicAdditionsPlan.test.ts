// @vitest-environment node
// t/1838 step 1: the read-only dry-run of the public-additions backfill classifies each published debate and writes nothing.

import { describe, it, expect, vi } from 'vitest';

vi.mock('../storage/fileIO.js', () => ({ assertSafeId: () => undefined, getUserContentBackend: () => ({}) }));
vi.mock('../config.js', () => ({ resolveDataPath: (p: string) => `/data/${p}` }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../logger.js', () => ({ log: { server: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() } } }));

import { planPublicAdditionsBackfill } from '../community/communityPublicAdditionsPlan.js';

function fakeBackend(files: Record<string, unknown>) {
  const writes: string[] = [];
  const text = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));
  return {
    writes,
    backend: {
      readFile: async (p: string) => (p.replaceAll('\\', '/') in files ? text(files[p.replaceAll('\\', '/')]) : null),
      listDirectory: async (dir: string) => Object.keys(files).filter(k => k.startsWith(`${dir}/`)).map(k => k.slice(dir.length + 1)),
      writeFile: async (p: string) => { writes.push(p); },
    } as never,
  };
}

const sub = (id: string, originalId: string, data: unknown, over: Record<string, unknown> = {}) =>
  [`community/_submissions/sub-${id}.json`, { id, type: 'debate', originalId, status: 'approved', data, ...over }] as const;
const deb = (id: string, originalId: string | null, extra: Record<string, unknown> = {}) =>
  [`community/debates/debate-${id}.json`, { id, community_metadata: originalId ? { original_id: originalId } : {}, ...extra }] as const;

const rich = { commitments: { safetyist: { asserted: ['a'] } }, exclude_greatest_hits: true, gap_injections: [1, 2] };

describe('planPublicAdditionsBackfill (t/1838 dry-run)', () => {
  it('classifies each debate and totals without writing', async () => {
    const { backend, writes } = fakeBackend(Object.fromEntries([
      deb('d1', 'o1'), sub('s1', 'o1', rich),
      deb('d2', 'o2', { exclude_greatest_hits: true, commitments: { safetyist: { asserted: ['a'] } }, gap_injections_count: 2 }), sub('s2', 'o2', rich),
      deb('d3', 'o3', { public_additions_degraded: { manifest: 'taxonomy_lookup_unavailable', at: 'x' } }), sub('s3', 'o3', rich),
      deb('d4', 'o4'), sub('s4', 'o4', { topic: 'nothing here' }),
      deb('d5', 'o5'),
      deb('d6', null),
      deb('d7', 'o7'), sub('s7a', 'o7', rich), sub('s7b', 'o7', { exclude_greatest_hits: false }),
      deb('d8', 'o8'), sub('s8', 'o8', rich, { status: 'pending' }),
    ]));
    const plan = await planPublicAdditionsBackfill(backend, new Set(['x']));
    const by = Object.fromEntries(plan.items.map(i => [i.id, i.status]));
    expect(by).toEqual({ d1: 'recoverable', d2: 'already_complete', d3: 'degraded_rederive', d4: 'no_diagnostics', d5: 'no_source', d6: 'no_source', d7: 'ambiguous_source', d8: 'no_source' });
    expect(plan.counts).toMatchObject({ debates: 8, recoverable: 1, degraded_rederive: 1, recoverableTotal: 2, no_source: 3 });
    expect(plan.items.find(i => i.id === 'd1')?.wouldAdd).toEqual(['commitments', 'exclude_greatest_hits', 'gap_injections_count']);
    expect(plan.counts.bytesByKey.exclude_greatest_hits).toBe(8); // d1 and d3: 'true' is 4 bytes each
    expect(writes).toEqual([]);
    expect(JSON.stringify(plan)).not.toMatch(/o1|o3/); // no original_id in the output
  });

  it('counts an unparseable debate or submission instead of failing', async () => {
    const { backend } = fakeBackend({ 'community/debates/debate-bad.json': '{not json', 'community/_submissions/sub-bad.json': '{nope' });
    const plan = await planPublicAdditionsBackfill(backend, new Set(['x']));
    expect(plan.counts.unreadable).toBe(1);
    expect(plan.unreadableSubmissions).toBe(1);
  });
});
