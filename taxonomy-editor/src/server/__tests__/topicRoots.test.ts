// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/2161 PR1 stage B: the closed root list for a non-default topic (Platform Architect t/2161#22-#23). */

import { describe, it, expect } from 'vitest';
import {
  classifyTopicRoot, NOT_A_TOPIC_BLOB_KIND, SITE_LEVEL_ROOTS, TOPIC_ROOT_UNCLASSIFIED, TOPIC_LOCAL_REFUSED,
} from '../storage/topicRoots.js';
import { TOPIC_BLOB_KIND_CLASS } from '../storage/topicBlobKinds.js';
import { topicBlobName, TOPIC_PATH_ESCAPE } from '../storage/topicPaths.js';

const codeOf = (fn: () => unknown): string | undefined => { try { fn(); return undefined; } catch (e) { return (e as { code?: string }).code; } };

describe('classifyTopicRoot: the golden list of the AI topic\'s roots', () => {
  const blobs: [string, string, string[]][] = [
    ['users/u1/debates/d1.json', 'users', ['u1', 'debates', 'd1.json']],
    ['users/u1/chats', 'users', ['u1', 'chats']],
    ['users/u1/brief-exports', 'users', ['u1', 'brief-exports']],
    ['calibration/users/u1/log.jsonl', 'users', ['u1', 'calibration', 'log.jsonl']],
    ['preferences/u1.json', 'preferences', ['u1.json']],
    ['support-cases/u1/c1/case.json', 'support-cases', ['u1', 'c1', 'case.json']],
    ['anon-oped/uuid-1/o.json', 'anon-oped', ['uuid-1', 'o.json']],
    ['community/_submissions/s1.json', 'community-moderation', ['s1.json']],
    ['community/debates/debate-x.json', 'community-published', ['debates', 'debate-x.json']],
    ['community/debates/debate-x-glossary.json', 'community-glossary', ['debates', 'debate-x-glossary.json']],
    ['community/chats/c.json', 'community-published', ['chats', 'c.json']],
    ['community/opeds/o.json', 'community-published', ['opeds', 'o.json']],
    ['community/inquiries/i.json', 'community-published', ['inquiries', 'i.json']],
    ['community/oped-shares.json', 'community-moderation', ['oped-shares.json']],
    ['public/opeds/s.json', 'community-published', ['public', 'opeds', 's.json']],
    ['public/debate-shares/s.json', 'community-published', ['public', 'debate-shares', 's.json']],
  ];
  it.each(blobs)('%s -> kind %s', (rel, kind, parts) => {
    expect(classifyTopicRoot(rel)).toEqual({ route: 'blob', kind, parts });
    expect(kind in TOPIC_BLOB_KIND_CLASS).toBe(true);
  });

  it('calibration/users data sits under that person\'s own id, so removing or exporting one person covers it (t/2161#23)', () => {
    const r = classifyTopicRoot('calibration/users/u1/log.jsonl');
    expect(r).toMatchObject({ route: 'blob', kind: 'users' });
    expect(topicBlobName('users', 'energy', ...(r as { parts: string[] }).parts).startsWith('users/energy/u1/')).toBe(true);
  });

  const notBlobs: [string, string][] = [
    ['taxonomy/Origin/x.json', 'taxonomy'], ['summaries/s.json', 'summaries'], ['dictionary/d.json', 'dictionary'], ['sources/s', 'sources'],
    ['conflicts/c.json', 'conflicts'], ['harvests/concept-1.json', 'harvests'], ['calibration/core/calibration-log.jsonl', 'calibration/core'],
    ['calibration/integration-log.jsonl', 'calibration/integration-log.jsonl'], ['debates/d.json', 'debates'],
  ];
  it.each(notBlobs)('%s is NOT a topic blob kind, with its reason', (rel, key) => {
    const r = classifyTopicRoot(rel);
    expect(r).toEqual({ route: 'not-blob', why: NOT_A_TOPIC_BLOB_KIND[key] });
    expect(NOT_A_TOPIC_BLOB_KIND[key]).toMatch(/rule [13]|\(c\)/);
  });

  it('every not-a-blob entry has a reason naming the rule, and none of them is also a kind', () => {
    for (const [k, why] of Object.entries(NOT_A_TOPIC_BLOB_KIND)) { expect(why.length).toBeGreaterThan(20); expect(k in TOPIC_BLOB_KIND_CLASS).toBe(false); }
  });

  it('the admin feedback inbox and the error list are SITE-level roots, with a reason; no other admin path is', () => {
    expect(classifyTopicRoot('admin/feedback/feedback-1-abc.json')).toMatchObject({ route: 'site' });
    expect(classifyTopicRoot('admin/errors/error-1-abc.json')).toMatchObject({ route: 'site' });
    for (const why of Object.values(SITE_LEVEL_ROOTS)) expect(why.length).toBeGreaterThan(20);
    expect(Object.keys(SITE_LEVEL_ROOTS).sort()).toEqual(['admin/errors', 'admin/feedback']);
  });

  it('an unclassified root is REFUSED, never resolved against the default topic (condition 1)', () => {
    for (const rel of ['unknown/x.json', 'community/other/x.json', 'public/other/x', 'calibration/other', 'admin/x.json', 'cache/x.json', 'users']) {
      expect(codeOf(() => classifyTopicRoot(rel)), rel).toBe(TOPIC_ROOT_UNCLASSIFIED);
    }
  });

  it('`_local` as a user segment is refused under a topic (condition 2)', () => {
    for (const rel of ['users/_local/debates/d.json', 'preferences/_local.json', 'support-cases/_local/c/case.json', 'calibration/users/_local/x']) {
      expect(codeOf(() => classifyTopicRoot(rel)), rel).toBe(TOPIC_LOCAL_REFUSED);
    }
  });

  it('a path with .., an absolute path, a backslash or an empty segment escapes nothing', () => {
    for (const rel of ['users/../community/debates/x', '/users/u1/x', 'users\\u1\\x', 'users//x', 'users/u1/./x', '']) {
      expect(codeOf(() => classifyTopicRoot(rel)), rel).toBe(TOPIC_PATH_ESCAPE);
    }
  });

  it('ids that share a prefix never meet: energy and energy-policy get different blob names for the same path', () => {
    const r = classifyTopicRoot('users/u1/debates/d.json') as { kind: 'users'; parts: string[] };
    const a = topicBlobName(r.kind, 'energy', ...r.parts);
    const b = topicBlobName(r.kind, 'energy-policy', ...r.parts);
    expect(a).toBe('users/energy/u1/debates/d.json');
    expect(b).toBe('users/energy-policy/u1/debates/d.json');
    expect(b.startsWith('users/energy/')).toBe(false);
  });
});
