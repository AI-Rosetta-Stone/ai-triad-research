// @vitest-environment node
/** t/2248, t/2247: the debate-level lead-image functions the route calls (own, of-user for a public share, community, store, publish copy). */
import { describe, it, expect, beforeEach } from 'vitest';
import type { StorageBackend } from '../storage/storageBackend.js';
import * as fileIO from '../storage/fileIO.js';
import * as userContext from '../security/userContext.js';
import { sha256Hex, type LeadImage } from '../../../../lib/debate/leadImage.js';
import {
  loadOwnDebateLeadImage, loadDebateLeadImageOfUser, loadCommunityDebateLeadImage, storeOwnDebateLeadImage, copyLeadImageToCommunity,
} from '../storage/debateLeadImage.js';

class MemoryBackend implements StorageBackend {
  files = new Map<string, Buffer | string>();
  private norm(p: string) { return p.replace(/\\/g, '/'); }
  async readFile(p: string): Promise<string | null> { const v = this.files.get(this.norm(p)); return v === undefined ? null : v.toString(); }
  async writeFile(p: string, c: string): Promise<{ version: string }> { this.files.set(this.norm(p), c); return { version: 'v' }; }
  async listDirectory(): Promise<string[]> { return []; }
  async deleteFile(p: string): Promise<void> { this.files.delete(this.norm(p)); }
  async fileExists(p: string): Promise<boolean> { return this.files.has(this.norm(p)); }
  async readBinaryFile(p: string): Promise<Buffer | null> { const v = this.files.get(this.norm(p)); return Buffer.isBuffer(v) ? v : null; }
  async writeBinaryFile(p: string, c: Buffer): Promise<void> { this.files.set(this.norm(p), c); }
  keys(): string[] { return [...this.files.keys()]; }
}

const ALICE = { principalName: 'alice', idp: 'github', storageUserId: 'alice', isAnonymous: false };
const BOB = { principalName: 'bob', idp: 'github', storageUserId: 'bob', isAnonymous: false };
const ANON = { principalName: 'anon', idp: 'anonymous', storageUserId: 'anon-1', isAnonymous: true };
const as = <T>(u: typeof ALICE, fn: () => Promise<T>) => userContext.runWithUser(u, fn);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(60, 9)]);
const li = (id: string, b: Buffer): LeadImage => ({
  source: 'openverse', openverse_id: 'ov1', license: 'cc0', license_url: 'https://creativecommons.org/publicdomain/zero/1.0/', landing_url: 'https://example.org/p',
  query: 'q', matched_terms: ['a', 'b'], alt: 'alt', content_type: 'image/png', bytes: b.length, width: 800, height: 400, sha256: sha256Hex(b),
  blob_key: `debate-${id}.lead.png`, stored_at: '2026-12-16T00:00:00.000Z',
});

describe('debate-level lead image storage', () => {
  let uc: MemoryBackend;
  beforeEach(() => { uc = new MemoryBackend(); fileIO.setUserContentBackend(uc); });

  it('store then read as the owner: lands under the owner\'s debates dir, reads back checked', async () => {
    const rec = await as(ALICE, () => storeOwnDebateLeadImage('d1', { bytes: PNG, contentType: 'image/png', width: 800, height: 400 }));
    expect(uc.keys().filter(k => k.endsWith('/debate-d1.lead.png')).every(k => k.includes('alice'))).toBe(true);
    const got = await as(ALICE, () => loadOwnDebateLeadImage('d1', { ...li('d1', PNG), ...rec }));
    expect(Buffer.from(got!.bytes).equals(PNG)).toBe(true);
  });
  it('the public share read goes to the OWNER\'s directory, whoever the caller is (even another user, even anonymous)', async () => {
    await as(ALICE, () => storeOwnDebateLeadImage('d1', { bytes: PNG, contentType: 'image/png', width: 800, height: 400 }));
    const viaBob = await as(BOB, () => loadDebateLeadImageOfUser('alice', 'd1', li('d1', PNG)));
    expect(Buffer.from(viaBob!.bytes).equals(PNG)).toBe(true);
    const viaAnon = await as(ANON, () => loadDebateLeadImageOfUser('alice', 'd1', li('d1', PNG)));
    expect(viaAnon).not.toBeNull();
    // and the caller's OWN read does not find another user's image
    expect(await as(BOB, () => loadOwnDebateLeadImage('d1', li('d1', PNG)))).toBeNull();
  });
  it('refuses an unsafe owner id or debate id (they become path segments)', async () => {
    await expect(loadDebateLeadImageOfUser('../alice', 'd1', li('d1', PNG))).rejects.toThrow(/storage user id/);
    await expect(loadDebateLeadImageOfUser('alice', '../d1', li('d1', PNG))).rejects.toThrow(/debate id/);
    await expect(as(ALICE, () => loadOwnDebateLeadImage('a/b', li('d1', PNG)))).rejects.toThrow(/debate id/);
  });
  it('an anonymous session reads null and cannot store (LEAD_IMAGE_ANON)', async () => {
    // even when a file sits where an anonymous user's debates dir would be, the anonymous read answers null (the anonymous store has no such files)
    await as(ALICE, () => storeOwnDebateLeadImage('d1', { bytes: PNG, contentType: 'image/png', width: 800, height: 400 }));
    const aliceKey = uc.keys().find(k => k.endsWith('/debate-d1.lead.png'))!;
    const anonKey = aliceKey.replace('/alice/', '/anon-1/'); expect(anonKey).not.toBe(aliceKey);
    uc.files.set(anonKey, PNG);
    expect(await as(ANON, () => loadOwnDebateLeadImage('d1', li('d1', PNG)))).toBeNull();
    await expect(as(ANON, () => storeOwnDebateLeadImage('d1', { bytes: PNG, contentType: 'image/png', width: 800, height: 400 }))).rejects.toMatchObject({ code: 'LEAD_IMAGE_ANON' });
    expect(uc.keys().sort()).toEqual([aliceKey, anonKey].sort()); // the refused write stored nothing new
  });
  it('publishing copies the SUBMITTER\'s image under the COMMUNITY id, called by someone else (an admin), and the community read finds it', async () => {
    const rec = await as(ALICE, () => storeOwnDebateLeadImage('d1', { bytes: PNG, contentType: 'image/png', width: 800, height: 400 }));
    const rec1 = { ...li('d1', PNG), ...rec };
    const out = await as(BOB, () => copyLeadImageToCommunity('alice', 'd1', 'c9', rec1)); // Bob is the approving admin: not the owner
    expect('record' in out && out.record.blob_key).toBe('debate-c9.lead.png');
    expect('record' in out && out.record.sha256).toBe(rec1.sha256);
    expect(uc.keys().some(k => k.endsWith('community/debates/debate-c9.lead.png'))).toBe(true);
    expect(uc.keys().some(k => k.includes('community/debates/debate-d1.'))).toBe(false); // the owner's key never reaches community
    const c = await loadCommunityDebateLeadImage('c9', (out as { record: LeadImage }).record);
    expect(Buffer.from(c!.bytes).equals(PNG)).toBe(true);
  });
  it('a missing image gives skipped:missing; a changed or damaged one gives skipped:invalid and writes nothing; neither throws', async () => {
    expect(await as(BOB, () => copyLeadImageToCommunity('alice', 'd1', 'c9', li('d1', PNG)))).toEqual({ skipped: 'missing' });
    const rec = await as(ALICE, () => storeOwnDebateLeadImage('d1', { bytes: PNG, contentType: 'image/png', width: 800, height: 400 }));
    const key = uc.keys().find(k => k.endsWith('/debate-d1.lead.png'))!;
    uc.files.set(key, Buffer.concat([PNG, Buffer.from('replaced since the submit')]));
    const out = await as(BOB, () => copyLeadImageToCommunity('alice', 'd1', 'c9', { ...li('d1', PNG), ...rec }));
    expect(out).toMatchObject({ skipped: 'invalid' });
    expect(uc.keys().some(k => k.includes('community/debates'))).toBe(false);
  });
  it('refuses an unsafe owner id or community id (they become path segments)', async () => {
    await expect(copyLeadImageToCommunity('../alice', 'd1', 'c9', li('d1', PNG))).rejects.toThrow(/storage user id/);
    await expect(copyLeadImageToCommunity('alice', 'd1', '../c9', li('d1', PNG))).rejects.toThrow(/community debate id/);
  });
});
