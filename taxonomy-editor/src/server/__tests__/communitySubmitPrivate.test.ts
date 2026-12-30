// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3789 (t/3770#2): a debate shared to the community never carries the author's private answers or the restore point into any stored file or log,
// even when the client did not strip them. Real submit on a real tmp state root.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const h = vi.hoisted(() => ({ logged: [] as unknown[], defaultWrites: [] as string[] }));
vi.mock('../logger.js', () => {
  const note = (...a: unknown[]) => { h.logged.push(a); };
  const child = { info: note, warn: note, error: note, debug: note };
  return { log: new Proxy({}, { get: () => child }) };
});
vi.mock('../storage/fileIO.js', async (orig) => ({
  ...(await orig<typeof import('../storage/fileIO.js')>()),
  getUserContentBackend: () => ({
    backendName: 'default-user-content',
    readFile: async () => null,
    listDirectory: async () => [],
    writeFile: async (_p: string, content: string) => { h.defaultWrites.push(content); },
    deleteFile: async () => undefined,
  }),
}));

import { createTopicBlobBackends } from '../storage/topicBlobBackends.js';
import { configureCommunityTopicStores } from '../community/communityTopicStore.js';
import { submitToCommunity } from '../community/communitySubmissions.js';
import * as userContext from '../security/userContext.js';
import * as flightRecorder from '../../../../lib/flight-recorder/index.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';

const user = { principalName: 'someone', idp: 'github', storageUserId: 'someone', isAnonymous: false };
const energy = nonAiTopicContext({ id: 'energy' });
let root: string;
const topics = {
  defaultId: 'ai',
  forTopic: (id: string) => ({ id, dataRoot: path.join(root, id, 'data'), stateRoot: path.join(root, id, 'state') } as never),
};

const storedText = (): string => fs.readdirSync(root, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile())
  .map((e) => fs.readFileSync(path.join(e.parentPath, e.name), 'utf8'))
  .concat(h.defaultWrites)
  .join('\n');

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'community-submit-private-'));
  h.logged.length = 0; h.defaultWrites.length = 0;
  configureCommunityTopicStores({ defaultTopicId: 'ai', blobs: createTopicBlobBackends({ topics, env: 'prod' }) });
});
afterEach(() => { configureCommunityTopicStores(null); vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });

describe('community submit drops a debate\'s private fields (t/3789)', () => {
  it('stores neither author_private nor restore_point, and logs neither', async () => {
    const recorded: unknown[] = [];
    vi.spyOn(flightRecorder, 'getGlobalRecorder').mockReturnValue({ record: (e: unknown) => { recorded.push(e); } } as never);
    const debate = {
      id: 'd1', title: 'Public title', transcript: [],
      author_private: { decides: 'SECRET-DECIDES', fixed: 'SECRET-FIXED' },
      restore_point: { session: { note: 'SECRET-DELETED' } },
    };

    await userContext.runWithUser(user, () => submitToCommunity('debate', debate, undefined, energy));

    const stored = storedText();
    expect(stored).toContain('Public title'); // the scan does read the stored submission
    for (const text of [stored, JSON.stringify(h.logged), JSON.stringify(recorded)]) {
      expect(text).not.toContain('SECRET-');
      expect(text).not.toContain('author_private');
      expect(text).not.toContain('restore_point');
    }
    expect(h.logged.length).toBeGreaterThan(0); // the log capture does see the submit
    expect(debate.author_private.decides).toBe('SECRET-DECIDES'); // the caller's object is not changed
  });
});
