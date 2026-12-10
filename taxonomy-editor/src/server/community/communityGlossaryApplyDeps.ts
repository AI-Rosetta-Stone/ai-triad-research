// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1639 (t/1607): the server-side deps for Debate Engine's apply loop (lib/debate/communityGlossaryApply.ts, which cannot import
 * server code). Structural match for its ApplyDeps: { set, read, restore, publicGlossary }. One place builds them, over ONE backend,
 * so the write, the rollback, the read and the public-read check all see the same blobs.
 */

import path from 'path';
import type { StorageBackend } from '../storage/storageBackend.js';
import { assertSafeId } from '../storage/fileIO.js';
import { readGlossaryFile } from '../storage/debateStore.js';
import { communityDirAndPrefix, readCommunityFileWithVersion, projectStoredForRead } from './community.js';
import { STORED } from './debatePublicAdditions.js';
import { composeCommunityGlossary, strictReader, type CommunityGlossaryBody } from './communityGlossary.js';
import { setCommunityDebateGlossary, restoreCommunityDebateRaw, type SetGlossaryResult } from './communityGlossaryWrite.js';

export interface GlossaryApplyDeps {
  set(id: string, glossary: unknown, opts: { expectedVersion: string; overwrite: false }): Promise<SetGlossaryResult>;
  read(id: string): Promise<{ raw: string; version: string } | null>;
  restore(id: string, raw: string, expectedVersion: string): Promise<{ version: string }>;
  publicGlossary(id: string): Promise<PublicGlossaryResult>;
}

/** The public GET's body for one id. `version` is the admin file's numeric _saveVersion (the apply loop must accept number or string). */
export interface PublicGlossaryResult { found: boolean; debate_id: string; version: number; generated: { id?: string }[]; admin: { id?: string }[] }

const asResult = (found: boolean, b: CommunityGlossaryBody): PublicGlossaryResult => ({ found, debate_id: b.debate_id, version: b.version, generated: b.generated as { id?: string }[], admin: b.admin as { id?: string }[] });

/** `dir` defaults to the server's community debates directory; the CLI passes the relative `community/debates`. */
export function buildGlossaryApplyDeps(backend: StorageBackend, opts: { dir?: string } = {}): GlossaryApplyDeps {
  const dir = opts.dir ?? communityDirAndPrefix('debates').dir;
  return {
    set: (id, glossary, o) => setCommunityDebateGlossary(backend, id, glossary, { expectedVersion: o.expectedVersion, overwrite: o.overwrite, dir }),
    read: async (id) => {
      assertSafeId(id, 'community id');
      const r = await readCommunityFileWithVersion(backend, path.join(dir, `debate-${id}.json`));
      return r === null ? null : { raw: r.content, version: r.version };
    },
    restore: (id, raw, expectedVersion) => restoreCommunityDebateRaw(backend, id, raw, expectedVersion, { dir }),
    // What an anonymous reader gets: the item projected exactly as loadCommunityItem does, the admin file read forAdmin:false, both
    // composed by the route's own composeCommunityGlossary. Fails closed like the route: an unreadable admin file throws.
    publicGlossary: async (id) => {
      assertSafeId(id, 'community id');
      const r = await readCommunityFileWithVersion(backend, path.join(dir, `debate-${id}.json`));
      if (r === null) return asResult(false, { debate_id: id, version: 0, generated: [], admin: [] });
      // Re-reading our own blob: STORED (no taxonomy in hand); only item.glossary is used from this projection (t/1837).
      const item = projectStoredForRead('debates', JSON.parse(r.content) as Record<string, unknown>, STORED);
      const file = await readGlossaryFile(strictReader(backend), dir, id, { forAdmin: false });
      return asResult(true, composeCommunityGlossary(id, item.glossary, file, false));
    },
  };
}
