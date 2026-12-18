// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/2161 PR1 stage B2: the wrappers. The default topic's paths are today's byte for byte; a non-default topic never reaches the default data root. */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { resolveDataPath, resolveStatePath } from '../config.js';
import { runWithRequestContext } from '../logger.js';
import { resolveTopicDataTarget, resolveTopicStateTarget, requestTopicTarget } from '../storage/topicResolve.js';
import { TOPIC_ROOT_UNCLASSIFIED, TOPIC_LOCAL_REFUSED, TOPIC_ROOT_NOT_BLOB } from '../storage/topicRoots.js';

const codeOf = (fn: () => unknown): string | undefined => { try { fn(); return undefined; } catch (e) { return (e as { code?: string }).code; } };

/** The AI (default) topic's data paths as the stores build them today: the golden list. Each must resolve to exactly `resolveDataPath(rel)`. */
const GOLDEN_DATA = [
  'debates', 'community/debates', 'community/chats', 'community/opeds', 'community/inquiries', 'community/_submissions', 'community/oped-shares.json', 'public/opeds', 'public/inquiries',
  'public/debate-shares', 'public/chat-shares', 'inquiry-jobs', 'summaries', 'harvests', 'dictionary', 'taxonomy/Origin', 'users', 'users/u1/debates', 'users/u1/chats',
  'users/u1/brief-exports', 'users/u1/brief-export-jobs', 'users/u1/oped-sets', 'users/u1/oped-runs', 'users/u1/inquiry-results', 'oped-sets', 'oped-runs', 'inquiry-results',
  'calibration/users', 'calibration/core/calibration-log.jsonl', 'calibration/integration-log.jsonl', 'calibration/core/lineage-enrichments.json', 'preferences/u1.json', 'anon-oped/uuid-1',
  'unlisted/root-that-the-default-topic-keeps-resolving',
];
const GOLDEN_STATE = ['cache/node-source-index-snapshot-hashes.json', 'admin/x.json'];

let dataRoot: string;
let saved: string | undefined;
beforeAll(() => { dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'resolve-')); saved = process.env.AI_TRIAD_DATA_ROOT; process.env.AI_TRIAD_DATA_ROOT = dataRoot; });
afterAll(() => { if (saved === undefined) delete process.env.AI_TRIAD_DATA_ROOT; else process.env.AI_TRIAD_DATA_ROOT = saved; fs.rmSync(dataRoot, { recursive: true, force: true }); });

describe('topicResolve: the default topic is untouched', () => {

  it.each(GOLDEN_DATA)('default topic data path %s is exactly resolveDataPath', (rel) => {
    expect(resolveTopicDataTarget('ai', 'ai', rel)).toEqual({ route: 'default', path: resolveDataPath(rel) });
    expect(resolveTopicDataTarget('ai', 'ai', rel)).toMatchObject({ path: path.resolve(dataRoot, rel) });
  });
  it.each(GOLDEN_STATE)('default topic state path %s is exactly resolveStatePath', (rel) => {
    expect(resolveTopicStateTarget('ai', 'ai', rel)).toEqual({ route: 'default', path: resolveStatePath(rel) });
  });
  it('the default id is only compared: even a legacy id that is not a valid topic id keeps the default behaviour', () => {
    expect(resolveTopicDataTarget('ai', 'ai', 'users/u1/chats').route).toBe('default');
    expect(codeOf(() => resolveTopicDataTarget('ai', 'ai-triad', 'users/u1/chats'))).toBe('topic_id_invalid'); // `ai` is not the default HERE, and not a valid id: refused, not resolved
  });
});

describe('topicResolve: a non-default topic', () => {
  it('a blob root gives kind, class and the checked blob name', () => {
    expect(resolveTopicDataTarget('energy', 'ai', 'users/u1/debates/d.json')).toEqual({ route: 'blob', kind: 'users', blobClass: 'private', name: 'users/energy/u1/debates/d.json' });
    expect(resolveTopicDataTarget('energy', 'ai', 'community/debates/x.json')).toEqual({ route: 'blob', kind: 'community-published', blobClass: 'published', name: 'community-published/energy/debates/x.json' });
    expect(resolveTopicStateTarget('energy', 'ai', 'users/u1/x')).toMatchObject({ route: 'blob', kind: 'users' });
  });

  it('prefix-sharing ids never meet: A cannot be given B\'s names, in either direction', () => {
    const a = resolveTopicDataTarget('energy', 'ai', 'users/u1/chats/c.json');
    const b = resolveTopicDataTarget('energy-policy', 'ai', 'users/u1/chats/c.json');
    expect(a).toMatchObject({ name: 'users/energy/u1/chats/c.json' });
    expect(b).toMatchObject({ name: 'users/energy-policy/u1/chats/c.json' });
    expect((b as { name: string }).name.startsWith('users/energy/')).toBe(false);
    expect((a as { name: string }).name.startsWith('users/energy-policy/')).toBe(false);
  });

  it('is never resolved against the default topic: unclassified, pack, not-a-blob, `_local` and escapes are all refused', () => {
    expect(codeOf(() => resolveTopicDataTarget('energy', 'ai', 'unlisted/root-that-the-default-topic-keeps-resolving'))).toBe(TOPIC_ROOT_UNCLASSIFIED);
    for (const rel of ['taxonomy/Origin', 'summaries/s.json', 'harvests/concept-1.json', 'dictionary/d.json', 'debates/d.json', 'calibration/core/x.jsonl']) {
      expect(codeOf(() => resolveTopicDataTarget('energy', 'ai', rel)), rel).toBe(TOPIC_ROOT_NOT_BLOB);
    }
    expect(codeOf(() => resolveTopicDataTarget('energy', 'ai', 'users/_local/debates/d.json'))).toBe(TOPIC_LOCAL_REFUSED);
    for (const rel of ['users/../community/debates/x', '/etc/passwd', 'users/u1/../../x', 'users\\u1']) expect(codeOf(() => resolveTopicDataTarget('energy', 'ai', rel)), rel).toBe('TOPIC_PATH_ESCAPE');
    for (const t of ['', 'Energy', 'e', 'api', '../energy', 'energy/x']) expect(codeOf(() => resolveTopicDataTarget(t, 'ai', 'users/u1/x')), t).toBe('topic_id_invalid');
    expect(codeOf(() => resolveTopicDataTarget('energy', '', 'users/u1/x'))).toBe('TOPIC_DEFAULT_MISSING');
    expect(codeOf(() => resolveTopicDataTarget('Energy', 'ai', 'taxonomy/Origin'))).toBe('topic_id_invalid'); // the id is checked first, even for a root that is refused anyway
  });

  it('requestTopicTarget reads the request\'s topic and throws outside a request (never a default)', () => {
    runWithRequestContext({ requestId: 'r1', topicId: 'energy' } as never, () => {
      expect(requestTopicTarget('ai', 'users/u1/chats/c.json')).toMatchObject({ route: 'blob', name: 'users/energy/u1/chats/c.json' });
    });
    runWithRequestContext({ requestId: 'r2', topicId: 'ai' } as never, () => {
      expect(requestTopicTarget('ai', 'users/u1/chats').route).toBe('default');
    });
    expect(codeOf(() => requestTopicTarget('ai', 'users/u1/chats'))).toBe('request_topic_unresolved');
  });
});

describe('topicResolve: site-level roots (the admin feedback inbox and the error list; t/2170)', () => {
  it('a non-default topic address of a site-level root is the one site location, the same as the default topic has', () => {
    for (const rel of ['admin/feedback/feedback-1-abc.json', 'admin/feedback', 'admin/errors/error-1-abc.json']) {
      const forTopic = resolveTopicDataTarget('energy', 'ai-policy', rel);
      expect(forTopic).toEqual({ route: 'site', path: resolveDataPath(rel) });
      expect(forTopic.route === 'site' && forTopic.path).toBe((resolveTopicDataTarget('ai-policy', 'ai-policy', rel) as { path: string }).path);
    }
  });
  it('the rest of admin stays refused: only the two named roots are site-level', () => {
    for (const rel of ['admin/x.json', 'admin/feature-flags.json', 'admin/quotas.json', 'admin/flight-recorder-dumps/d.json']) {
      expect(codeOf(() => resolveTopicDataTarget('energy', 'ai-policy', rel)), rel).toBe(TOPIC_ROOT_UNCLASSIFIED);
    }
  });
});
