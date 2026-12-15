// @vitest-environment node
// t/2248: the lead image of a published community debate. Pins: approval copies the submitter's image under the COMMUNITY id and stores the
// record rebuilt from explicit keys; a missing/invalid image or a bad record publishes WITHOUT lead_image (WARN with the community id only, never
// a throw); a submitted lead_image and an admin edit are never published as is; the public read drops blob_key, a STORED re-read keeps it;
// removing a debate deletes its image files, and a failed delete never fails the removal.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const files = new Map<string, string>();
const norm = (p: string) => p.replace(/\\/g, '/');
const ctl = vi.hoisted(() => ({ copy: vi.fn(), del: vi.fn() }));

vi.mock('../storage/fileIO.js', () => ({
  getUserContentBackend: () => ({
    readFile: vi.fn(async (p: string) => files.get(norm(p)) ?? null),
    writeFile: vi.fn(async (p: string, c: string) => { files.set(norm(p), c); }),
    deleteFile: vi.fn(async (p: string) => { files.delete(norm(p)); }),
    listDirectory: vi.fn(async (dir: string) => { const pre = `${norm(dir)}/`; return [...files.keys()].filter(k => k.startsWith(pre)).map(k => k.slice(pre.length)); }),
  }),
  assertSafeId: (id: string, label: string) => { if (!id || id.includes('..') || id.includes('/')) throw new Error(`Unsafe ${label}: ${id}`); },
  readTaxonomyFile: async () => ({ nodes: [{ id: 'x-1' }] }),
}));
vi.mock('../storage/debateLeadImage.js', () => ({ copyLeadImageToCommunity: ctl.copy }));
vi.mock('../storage/leadImageStore.js', () => ({ deleteLeadImages: ctl.del }));
vi.mock('../runtimeConfig.js', () => ({ getConfig: () => ({ community: { maxPendingPerUser: 20, globalPendingCap: 500 } }) }));
vi.mock('../security/userContext.js', async (orig) => ({
  ...(await orig<typeof import('../security/userContext.js')>()),
  getStorageUserId: () => 'alice',
  getStableId: () => undefined, // not an admin: the submission stays pending until approveSubmission
}));
vi.mock('../config.js', () => ({ resolveDataPath: (p: string) => `/data/${p}` }));
vi.mock('../logger.js', () => ({ log: { server: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() } } }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { submitToCommunity, approveSubmission, loadCommunityItem, projectStoredForRead, removeCommunityItem } from '../community/community.js';
import { STORED } from '../community/debatePublicAdditions.js';
import { log } from '../logger.js';

const SHA = 'a'.repeat(64);
const record = (debateId: string, over: Record<string, unknown> = {}) => ({
  source: 'openverse', openverse_id: 'ov-1', title: 'A picture', creator: 'Someone', creator_url: 'https://example.org/c', license: 'by', license_version: '4.0',
  license_url: 'https://creativecommons.org/licenses/by/4.0/', landing_url: 'https://example.org/p', query: 'ai policy', matched_terms: ['ai'], alt: 'A picture',
  content_type: 'image/png', bytes: 1234, width: 800, height: 600, sha256: SHA, blob_key: `debate-${debateId}.lead.png`, stored_at: '2026-12-14T00:00:00Z', ...over,
});
const seed = (id: string, data: Record<string, unknown>) => files.set(`/data/community/_submissions/sub-${id}.json`, JSON.stringify({
  id, type: 'debate', status: 'pending', submittedBy: 'alice', originalId: 'src-1', data: { id: 'src-1', title: 'T', phase: 'complete', transcript: [], ...data },
}));
const published = (cid: string) => JSON.parse(files.get(`/data/community/debates/debate-${cid}.json`) as string) as Record<string, unknown>;

beforeEach(() => { files.clear(); ctl.copy.mockReset(); ctl.del.mockReset(); vi.mocked(log.server.warn).mockClear(); });

describe('approval', () => {
  it('copies under the community id and stores the record rebuilt from explicit keys (no extra key, blob_key rewritten)', async () => {
    ctl.copy.mockImplementation(async (_o: string, _d: string, cid: string, li: Record<string, unknown>) => ({ record: { ...li, blob_key: `debate-${cid}.lead.png` } }));
    seed('s1', { lead_image: { ...record('src-1'), evil_extra: 'PRIVATE_X' } });
    const { communityId } = await approveSubmission('s1');
    expect(ctl.copy).toHaveBeenCalledWith('alice', 'src-1', communityId, expect.objectContaining({ openverse_id: 'ov-1' }));
    const li = published(communityId).lead_image as Record<string, unknown>;
    expect(li.blob_key).toBe(`debate-${communityId}.lead.png`);
    expect(JSON.stringify(li)).not.toContain('PRIVATE_X');
    expect(li.sha256).toBe(SHA);
  });

  it('a skipped copy (missing or invalid) publishes without lead_image and WARNs with the community id only', async () => {
    for (const skipped of [{ skipped: 'missing' }, { skipped: 'invalid', code: 'lead_image_sha' }]) {
      vi.mocked(log.server.warn).mockClear();
      ctl.copy.mockResolvedValueOnce(skipped);
      seed('s2', { lead_image: record('src-1') });
      const { communityId } = await approveSubmission('s2');
      expect(published(communityId).lead_image).toBeUndefined();
      const warn = vi.mocked(log.server.warn).mock.calls.find(c => String(c[1]).includes('without its lead image'));
      expect(warn?.[0]).toMatchObject({ communityId });
      expect(JSON.stringify(warn?.[0])).not.toContain('src-1');
      files.delete('/data/community/_submissions/sub-s2.json');
    }
  });

  it('an invalid or foreign record (key of another debate) is never copied and the debate still publishes', async () => {
    seed('s3', { lead_image: record('someone-else') });
    const { communityId } = await approveSubmission('s3');
    expect(ctl.copy).not.toHaveBeenCalled();
    expect(published(communityId).lead_image).toBeUndefined();
  });

  it('an admin edit carrying a lead_image is ignored: the record comes from the submission', async () => {
    ctl.copy.mockImplementation(async (_o: string, _d: string, cid: string, li: Record<string, unknown>) => ({ record: { ...li, blob_key: `debate-${cid}.lead.png` } }));
    seed('s4', { lead_image: record('src-1', { openverse_id: 'from-submission' }) });
    const { communityId } = await approveSubmission('s4', { lead_image: record('src-1', { openverse_id: 'from-edit' }) });
    expect((published(communityId).lead_image as Record<string, unknown>).openverse_id).toBe('from-submission');
  });

  it('a debate without lead_image publishes as before and never calls the copy', async () => {
    seed('s5', {});
    const { communityId } = await approveSubmission('s5');
    expect(ctl.copy).not.toHaveBeenCalled();
    expect(published(communityId).lead_image).toBeUndefined();
  });
});

describe('submit, then approve (Security t/2243#10): the stored submission keeps the raw record until approval', () => {
  it('submitToCommunity stores the raw lead_image, approveSubmission copies the image and publishes the record, the public item has no blob_key', async () => {
    ctl.copy.mockImplementation(async (_o: string, _d: string, cid: string, li: Record<string, unknown>) => ({ record: { ...li, blob_key: `debate-${cid}.lead.png` } }));
    const { submissionId } = await submitToCommunity('debate', { id: 'src-9', title: 'T', phase: 'complete', transcript: [], lead_image: record('src-9') });
    const pending = JSON.parse(files.get(`/data/community/_submissions/sub-${submissionId}.json`) as string) as { data: { lead_image: Record<string, unknown> } };
    expect(pending.data.lead_image.blob_key).toBe('debate-src-9.lead.png'); // the sanitize delete does not touch the stored submission
    const { communityId } = await approveSubmission(submissionId);
    expect(ctl.copy).toHaveBeenCalledWith('alice', 'src-9', communityId, expect.objectContaining({ blob_key: 'debate-src-9.lead.png', sha256: SHA }));
    expect((published(communityId).lead_image as Record<string, unknown>).blob_key).toBe(`debate-${communityId}.lead.png`);
    const served = await loadCommunityItem('debates', communityId) as { lead_image: Record<string, unknown> };
    expect(served.lead_image.blob_key).toBeUndefined();
    expect(served.lead_image).toMatchObject({ openverse_id: 'ov-1', sha256: SHA });
    const after = JSON.parse(files.get(`/data/community/_submissions/sub-${submissionId}.json`) as string) as { status: string; data: { lead_image: unknown } };
    expect(after.status).toBe('approved');
    expect(after.data.lead_image).toBeDefined(); // still the raw record after approval
  });
});

describe('the read projection', () => {
  const stored = () => ({ id: 'c1', title: 'T', created_at: 'a', updated_at: 'b', phase: 'complete', transcript: [], lead_image: { ...record('c1'), evil_extra: 'PRIVATE_X' } });

  it('the public read drops blob_key and any extra key; a STORED re-read keeps blob_key (cleanup must not lose it)', () => {
    const pub = projectStoredForRead('debates', stored() as Record<string, unknown>, undefined).lead_image as Record<string, unknown>;
    expect(pub.blob_key).toBeUndefined();
    expect(JSON.stringify(pub)).not.toContain('PRIVATE_X');
    expect(pub).toMatchObject({ openverse_id: 'ov-1', license: 'by', sha256: SHA });
    const own = projectStoredForRead('debates', stored() as Record<string, unknown>, STORED).lead_image as Record<string, unknown>;
    expect(own.blob_key).toBe('debate-c1.lead.png');
    expect(JSON.stringify(own)).not.toContain('PRIVATE_X');
  });

  it('GET serves the record without blob_key', async () => {
    files.set('/data/community/debates/debate-c1.json', JSON.stringify(stored()));
    const item = await loadCommunityItem('debates', 'c1') as { lead_image: Record<string, unknown> };
    expect(item.lead_image.blob_key).toBeUndefined();
    expect(item.lead_image.alt).toBe('A picture');
  });
});

describe('removal', () => {
  it('deleting a community debate deletes its image files; a failed delete does not fail the removal', async () => {
    files.set('/data/community/debates/debate-c2.json', JSON.stringify({ id: 'c2', title: 'T', community_metadata: {} }));
    await removeCommunityItem('debates', 'c2', 'test');
    expect(ctl.del).toHaveBeenCalledWith(expect.anything(), '/data/community/debates', 'c2');
    ctl.del.mockRejectedValueOnce(new Error('storage down'));
    files.set('/data/community/debates/debate-c3.json', JSON.stringify({ id: 'c3', title: 'T', community_metadata: {} }));
    await expect(removeCommunityItem('debates', 'c3', 'test')).resolves.toBeUndefined();
    expect(files.has('/data/community/debates/debate-c3.json')).toBe(false);
  });
});
