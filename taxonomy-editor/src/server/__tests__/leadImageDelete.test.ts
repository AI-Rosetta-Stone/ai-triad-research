// @vitest-environment node
/** t/2248 (TL p/50#407): deleting a debate deletes its stored lead image too. Real debateStore over an in-memory StorageBackend. */
import { describe, it, expect, beforeEach } from 'vitest';
import type { StorageBackend } from '../storage/storageBackend.js';
import * as fileIO from '../storage/fileIO.js';
import * as userContext from '../security/userContext.js';
import { saveDebateSession, deleteDebateSession } from '../storage/debateStore.js';
import { writeLeadImage, deleteLeadImages } from '../storage/leadImageStore.js';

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

const USER = { principalName: 'alice', idp: 'github', storageUserId: 'alice', isAnonymous: false };
const asUser = <T>(fn: () => Promise<T>) => userContext.runWithUser(USER, fn);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 5)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 2)]);

describe('deleting a debate deletes its lead image', () => {
  let uc: MemoryBackend; let dir: string;
  beforeEach(async () => {
    uc = new MemoryBackend(); fileIO.setUserContentBackend(uc);
    await asUser(() => saveDebateSession({ id: 'd1', title: 'T', phase: 'closed', transcript: [] }, 'test'));
    dir = uc.keys().find(k => k.endsWith('debate-d1.json'))!.replace(/\/debate-d1\.json$/, '');
  });

  it('removes the image stored beside the debate, and only that debate\'s', async () => {
    await writeLeadImage(uc, dir, { debateId: 'd1', bytes: PNG, contentType: 'image/png', width: 800, height: 400 });
    await writeLeadImage(uc, dir, { debateId: 'd2', bytes: JPG, contentType: 'image/jpeg', width: 800, height: 400 });
    expect(uc.keys().some(k => k.endsWith('debate-d1.lead.png'))).toBe(true);
    await asUser(() => deleteDebateSession('d1'));
    expect(uc.keys().some(k => k.includes('debate-d1'))).toBe(false); // the debate file and its image are both gone
    expect(uc.keys().some(k => k.endsWith('debate-d2.lead.jpg'))).toBe(true); // another debate's image is untouched
  });
  it('removes an image whatever its type (jpeg and png written; the delete covers all three), and deleting a debate with no image is fine', async () => {
    for (const [ct, b] of [['image/jpeg', JPG], ['image/png', PNG]] as const) {
      await writeLeadImage(uc, dir, { debateId: 'd1', bytes: b, contentType: ct, width: 100, height: 100 });
    }
    await asUser(() => deleteDebateSession('d1'));
    expect(uc.keys().filter(k => k.includes('lead'))).toEqual([]);
    await expect(asUser(() => deleteDebateSession('d9'))).resolves.toBeUndefined();
  });
  it('deleteLeadImages refuses an id that is not plain (no path built from it)', async () => {
    await expect(deleteLeadImages(uc, dir, '../x')).rejects.toThrow(/plain id/);
  });
});
