// @vitest-environment node
/** t/2248 (TL p/50#408, Security t/2243#10): submit -> approve -> image published, through the REAL community code and the real lead-image storage over an in-memory
 *  backend. A submission keeps the raw lead_image until approval re-validates it; approval is by someone other than the submitter; the published copy lives under
 *  the community id, the public read drops blob_key, and a client cannot slip a record in through the admin edits. */
import { pngBytes, jpegBytes } from './leadImageFixtures.js';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { StorageBackend } from '../storage/storageBackend.js';
import * as fileIO from '../storage/fileIO.js';
import * as userContext from '../security/userContext.js';
import { sha256Hex, type LeadImage } from '../../../../lib/debate/leadImage.js';

vi.mock('../community/publishedTaxonomyIds.js', () => ({ loadPublishedTaxonomyIds: async () => undefined }));
vi.mock('../logger.js', () => ({ log: { server: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() } } }));

import { submitToCommunity, approveSubmission, loadCommunityItem } from '../community/community.js';
import { storeOwnDebateLeadImage, loadCommunityDebateLeadImage } from '../storage/debateLeadImage.js';
import { aiTopic } from './communityTopics.js';

class MemoryBackend implements StorageBackend {
  files = new Map<string, Buffer | string>();
  private norm(p: string) { return p.replace(/\\/g, '/'); }
  async readFile(p: string): Promise<string | null> { const v = this.files.get(this.norm(p)); return v === undefined ? null : v.toString(); }
  async writeFile(p: string, c: string): Promise<{ version: string }> { this.files.set(this.norm(p), c); return { version: 'v' }; }
  async listDirectory(d: string): Promise<string[]> {
    const prefix = this.norm(d) + '/'; const out = new Set<string>();
    for (const k of this.files.keys()) if (k.startsWith(prefix)) out.add(k.slice(prefix.length).split('/')[0]);
    return [...out];
  }
  async deleteFile(p: string): Promise<void> { this.files.delete(this.norm(p)); }
  async fileExists(p: string): Promise<boolean> { return this.files.has(this.norm(p)); }
  async readBinaryFile(p: string): Promise<Buffer | null> { const v = this.files.get(this.norm(p)); return Buffer.isBuffer(v) ? v : null; }
  async writeBinaryFile(p: string, c: Buffer): Promise<void> { this.files.set(this.norm(p), c); }
  keys(): string[] { return [...this.files.keys()]; }
}

const ALICE = { principalName: 'alice', idp: 'github', storageUserId: 'alice', isAnonymous: false };
const ADMIN = { principalName: 'root', idp: 'github', storageUserId: 'root', isAnonymous: false };
const as = <T>(u: typeof ALICE, fn: () => Promise<T>) => userContext.runWithUser(u, fn);
const PNG = pngBytes(800, 400, 80, 4);
const DEBATE = { id: 'deb1', title: 'T', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z', topic: { original: 'Q', final: 'Q' }, phase: 'debate', transcript: [] };
const record = (b: Buffer, over: Partial<LeadImage> = {}): LeadImage => ({
  source: 'openverse', openverse_id: 'ov1', license: 'cc0', license_url: 'https://creativecommons.org/publicdomain/zero/1.0/', landing_url: 'https://example.org/p',
  query: 'q', matched_terms: ['a', 'b'], alt: 'alt', content_type: 'image/png', bytes: b.length, width: 800, height: 400, sha256: sha256Hex(b),
  blob_key: 'debate-deb1.lead.png', stored_at: '2026-12-16T00:00:00.000Z', ...over,
});

/** The submitter's STORED debate with a lead_image: the debate through the normal save, then the image record through the TRUSTED write (the normal save
 *  always drops and re-carries the server-owned fields, so a client-side seed would lose it: ServerStorage 1e140c1ec). */
async function storeDebateWithLeadImage(li: LeadImage): Promise<void> {
  await as(ALICE, () => fileIO.saveDebateSession({ ...DEBATE }));
  const stored = await as(ALICE, () => fileIO.loadDebateSession(DEBATE.id)) as { _saveVersion?: number }; // the version the file holds, not the number the save returned
  await as(ALICE, () => fileIO.saveServerOwnedFields(DEBATE.id, { lead_image: li }, stored._saveVersion ?? 0));
}

describe('submit -> approve -> image published', () => {
  let uc: MemoryBackend;
  beforeEach(() => { uc = new MemoryBackend(); fileIO.setUserContentBackend(uc); });

  async function submitWithImage(): Promise<string> {
    const rec = await as(ALICE, () => storeOwnDebateLeadImage('deb1', { bytes: PNG, contentType: 'image/png', width: 800, height: 400 }));
    await storeDebateWithLeadImage(record(PNG, rec)); // approval trusts the submitter's STORED debate, not the body (Debate Engine, t/2243 item 3)
    const { submissionId } = await as(ALICE, () => submitToCommunity('debate', { ...DEBATE, lead_image: record(PNG, rec) }, undefined, aiTopic));
    return submissionId;
  }

  it('the SUBMISSION keeps the raw lead_image until approval', async () => {
    const id = await submitWithImage();
    const stored = JSON.parse(uc.keys().filter(k => k.endsWith(`sub-${id}.json`)).map(k => uc.files.get(k)!.toString())[0]) as { data: { lead_image?: { blob_key: string } } };
    expect(stored.data.lead_image?.blob_key).toBe('debate-deb1.lead.png');
  });

  it('an ADMIN approves later: the image is published under the COMMUNITY id, the public read has no blob_key, the bytes read back', async () => {
    const id = await submitWithImage();
    const { communityId } = await as(ADMIN, () => approveSubmission(id, undefined, aiTopic));
    expect(uc.keys().some(k => k.endsWith(`community/debates/debate-${communityId}.lead.png`))).toBe(true);
    expect(uc.keys().some(k => k.includes('community/debates/debate-deb1.lead'))).toBe(false); // the owner's key never reaches community
    const item = await loadCommunityItem('debates', communityId, aiTopic) as { lead_image?: Record<string, unknown> };
    expect(item.lead_image).toBeDefined();
    expect(item.lead_image).not.toHaveProperty('blob_key');
    expect(item.lead_image?.sha256).toBe(sha256Hex(PNG));
    const stored = JSON.parse(uc.keys().filter(k => k.endsWith(`community/debates/debate-${communityId}.json`)).map(k => uc.files.get(k)!.toString())[0]) as { lead_image: LeadImage };
    expect(stored.lead_image.blob_key).toBe(`debate-${communityId}.lead.png`); // STORED keeps it
    const bytes = await loadCommunityDebateLeadImage(communityId, stored.lead_image);
    expect(Buffer.from(bytes!.bytes).equals(PNG)).toBe(true);
  });

  it('if the owner removed the image between submit and approval, the debate is published WITHOUT lead_image (approval does not fail)', async () => {
    const id = await submitWithImage();
    for (const k of uc.keys()) if (k.endsWith('debate-deb1.lead.png')) uc.files.delete(k);
    const { communityId } = await as(ADMIN, () => approveSubmission(id, undefined, aiTopic));
    const item = await loadCommunityItem('debates', communityId, aiTopic) as { lead_image?: unknown };
    expect(item.lead_image).toBeUndefined();
  });

  it('a FORGED credit in the submission body is ignored: the published record is the stored one (real sha256, forged creator)', async () => {
    const rec = await as(ALICE, () => storeOwnDebateLeadImage('deb1', { bytes: PNG, contentType: 'image/png', width: 800, height: 400 }));
    await storeDebateWithLeadImage({ ...record(PNG, rec), creator: 'The real creator' });
    const { submissionId } = await as(ALICE, () => submitToCommunity('debate', { ...DEBATE, lead_image: { ...record(PNG, rec), creator: 'FORGED credit', title: 'FORGED' } }, undefined, aiTopic));
    const { communityId } = await as(ADMIN, () => approveSubmission(submissionId, undefined, aiTopic));
    const item = await loadCommunityItem('debates', communityId, aiTopic) as { lead_image?: { creator?: string } };
    expect(item.lead_image?.creator).toBe('The real creator');
    expect(JSON.stringify(item)).not.toContain('FORGED');
  });

  it('an admin edit cannot publish an image the submitter did not submit, even a real stored one of hers', async () => {
    const rec = await as(ALICE, () => storeOwnDebateLeadImage('deb1', { bytes: PNG, contentType: 'image/png', width: 800, height: 400 }));
    const { submissionId } = await as(ALICE, () => submitToCommunity('debate', { ...DEBATE }, undefined, aiTopic)); // submitted WITHOUT lead_image
    const { communityId } = await as(ADMIN, () => approveSubmission(submissionId, { lead_image: record(PNG, rec) }, aiTopic));
    const item = await loadCommunityItem('debates', communityId, aiTopic) as { lead_image?: unknown };
    expect(item.lead_image).toBeUndefined();
    expect(uc.keys().some(k => k.includes('community/debates') && k.includes('.lead.'))).toBe(false);
  });
});
