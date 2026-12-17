// @vitest-environment node
/** t/2161 PR1 (stage A): the kind table, the container by class, the blob-name builder and its containment check. Pure; no store. */
import { describe, it, expect } from 'vitest';
import {
  TOPIC_BLOB_KINDS, TOPIC_BLOB_KIND_CLASS, TOPIC_CONTAINERS, isTopicBlobKind, type TopicBlobKind,
} from '../storage/topicBlobKinds.js';
import {
  topicBlobName, assertBlobNameInTopic, resolveTopicPath, plainSegments, topicBlobTarget, topicKindPrefixes, requestTopicBlobName,
  TOPIC_PATH_ESCAPE, TOPIC_KIND_INVALID,
} from '../storage/topicPaths.js';
import { runWithRequestContext } from '../logger.js';

const code = (fn: () => unknown): string | undefined => { try { fn(); } catch (e) { return (e as { code?: string }).code; } return undefined; };
const A = 'energy'; const B = 'energy-policy'; // one id is a prefix of the other

describe('the kind table', () => {
  it('has the twelve agreed kinds, each with an explicit class, and exactly ONE published kind: community-published', () => {
    expect([...TOPIC_BLOB_KINDS].sort()).toEqual([
      'admin', 'anon-oped', 'brief-exports', 'community-drafts', 'community-glossary', 'community-moderation', 'community-published',
      'glossary-draft', 'preferences', 'state', 'support-cases', 'users',
    ]);
    for (const k of TOPIC_BLOB_KINDS) expect(['private', 'published']).toContain(TOPIC_BLOB_KIND_CLASS[k]);
    expect(TOPIC_BLOB_KINDS.filter(k => TOPIC_BLOB_KIND_CLASS[k] === 'published')).toEqual(['community-published']);
  });
  it('kind names are lowercase letters and hyphens only (a lifecycle prefix, never a topic id shape clash)', () => {
    for (const k of TOPIC_BLOB_KINDS) expect(k).toMatch(/^[a-z]+(-[a-z]+)*$/);
  });
  it('recognises only table members, not inherited object members', () => {
    expect(isTopicBlobKind('users')).toBe(true);
    for (const bad of ['constructor', 'toString', '__proto__', 'Users', '', 'users/', undefined, 3]) expect(isTopicBlobKind(bad as never)).toBe(false);
  });
});

describe('containers come from the CLASS, and are never an AI-topic container', () => {
  const AI_CONTAINERS = ['user-content', 'community', 'staging-community', 'staging-user-content', 'brief-exports', 'overlay-state', 'poll-coordination'];
  it('private kinds go to topics / staging-topics, the published kind to topics-published / staging-topics-published', () => {
    for (const k of TOPIC_BLOB_KINDS) {
      const published = TOPIC_BLOB_KIND_CLASS[k] === 'published';
      expect(topicBlobTarget(k, A, 'prod').container).toBe(published ? 'topics-published' : 'topics');
      expect(topicBlobTarget(k, A, 'staging').container).toBe(published ? 'staging-topics-published' : 'staging-topics');
    }
  });
  it('no topic container equals an AI container', () => {
    for (const env of ['prod', 'staging'] as const) for (const c of Object.values(TOPIC_CONTAINERS[env])) expect(AI_CONTAINERS).not.toContain(c);
  });
});

describe('topicBlobName: <kind>/<topicId>/...', () => {
  it('builds the kind-first name for every kind, and the whole-topic prefix with no parts', () => {
    for (const k of TOPIC_BLOB_KINDS) {
      expect(topicBlobName(k, A, 'debates', 'debate-1.json')).toBe(`${k}/${A}/debates/debate-1.json`);
      expect(topicBlobName(k, A)).toBe(`${k}/${A}/`);
    }
  });
  it('refuses an invalid topic id, including the AI topic id (not a valid id), reserved words and device names', () => {
    for (const id of ['ai', 'AI', 'x', 'Energy', 'energy/', '../energy', 'energy-', 'api', 't', 'public', 'constructor', 'con', '']) expect(code(() => topicBlobName('users', id, 'a'))).toBeTruthy();
  });
  it('refuses a kind that is not in the list', () => {
    expect(code(() => topicBlobName('home' as TopicBlobKind, A))).toBe(TOPIC_KIND_INVALID);
    expect(code(() => topicBlobName('users/x' as TopicBlobKind, A))).toBe(TOPIC_KIND_INVALID);
  });
  it('refuses a part that holds a separator, "..", a drive, a device name or is empty', () => {
    for (const bad of ['a/b', '..', '.', '', 'a\\b', 'C:', 'con', '../x']) expect(code(() => topicBlobName('users', A, bad))).toBeTruthy();
  });
});

describe('containment: topic A can never address <kind>/B/ for any kind', () => {
  it('a name of A is accepted for A and refused for B, and the reverse, for every kind, with prefix-sharing ids', () => {
    for (const k of TOPIC_BLOB_KINDS) {
      const a = topicBlobName(k, A, 'x', 'y.json'); const b = topicBlobName(k, B, 'x', 'y.json');
      expect(() => assertBlobNameInTopic(a, k, A)).not.toThrow();
      expect(() => assertBlobNameInTopic(b, k, B)).not.toThrow();
      expect(code(() => assertBlobNameInTopic(a, k, B))).toBe(TOPIC_PATH_ESCAPE);
      expect(code(() => assertBlobNameInTopic(b, k, A))).toBe(TOPIC_PATH_ESCAPE);
      expect(b.startsWith(`${k}/${A}/`)).toBe(false); // the id of A is not a prefix of B's names: the trailing separator
      expect(topicBlobName(k, A).length).toBeLessThan(topicBlobName(k, B).length);
    }
  });
  it('a name of kind K is refused for any other kind, for the same topic', () => {
    for (const k of TOPIC_BLOB_KINDS) for (const other of TOPIC_BLOB_KINDS) if (other !== k) {
      expect(code(() => assertBlobNameInTopic(topicBlobName(k, A, 'x'), other, A))).toBe(TOPIC_PATH_ESCAPE);
    }
  });
  it('refuses ".." escapes, absolute and backslash names, a colon, an empty or dot segment, and a name with another root', () => {
    const bad = [
      `users/${A}/../${B}/x`, `users/${A}/./x`, `users/${A}//x`, `/users/${A}/x`, `users\\${A}\\x`, `users/${A}/c:/x`, `users/${A}/x\0y`,
      `${A}/users/x`, `topics/users/${A}/x`, `users/${A}`, `users`, '', `users//${A}/x`, `users/${A}/..`,
    ];
    for (const n of bad) expect(code(() => assertBlobNameInTopic(n, 'users', A)), JSON.stringify(n)).toBe(TOPIC_PATH_ESCAPE);
  });
  it('the AI layout cannot be reached: an AI-style path is not a topic name, and a topic name never starts with an AI prefix', () => {
    for (const aiPath of ['users/someone/debates/debate-1.json', 'community/debates/debate-1.json', 'topics/users/x', 'user-content/users/x']) {
      expect(code(() => assertBlobNameInTopic(aiPath, 'users', A))).toBe(TOPIC_PATH_ESCAPE);
    }
    for (const k of TOPIC_BLOB_KINDS) expect(topicBlobName(k, A, 'x').startsWith('topics/')).toBe(false);
  });
});

describe('resolveTopicPath / plainSegments', () => {
  it('joins a relative sub-path under the topic and refuses every escape with TOPIC_PATH_ESCAPE', () => {
    expect(resolveTopicPath('users', A, 'debates/debate-1.json')).toBe(`users/${A}/debates/debate-1.json`);
    for (const bad of ['', '/abs', 'a//b', 'a/../b', '../a', './a', 'a/', 'a\\b', 'c:/x', 'a/\0']) expect(code(() => resolveTopicPath('users', A, bad)), JSON.stringify(bad)).toBe(TOPIC_PATH_ESCAPE);
    expect(plainSegments('a/b.json')).toEqual(['a', 'b.json']);
  });
});

describe('topicKindPrefixes: one prefix per kind, none missed, none extra', () => {
  it('lists every kind once with its container and the <kind>/<id>/ prefix', () => {
    const p = topicKindPrefixes(A, 'prod');
    expect(p.map(x => x.kind)).toEqual([...TOPIC_BLOB_KINDS]);
    for (const x of p) { expect(x.prefix).toBe(`${x.kind}/${A}/`); expect(x.container).toBe(topicBlobTarget(x.kind, A, 'prod').container); }
    expect(new Set(p.map(x => x.prefix)).size).toBe(TOPIC_BLOB_KINDS.length);
    expect(p.filter(x => x.container === 'topics-published').map(x => x.kind)).toEqual(['community-published']);
  });
});

describe('requestTopicBlobName', () => {
  it('uses the request topic, and throws outside a request or in one with no topic (no default)', () => {
    const ctx = { requestId: 'r1', topicId: A } as never;
    expect(runWithRequestContext(ctx, () => requestTopicBlobName('users', 'x.json'))).toBe(`users/${A}/x.json`);
    expect(code(() => requestTopicBlobName('users', 'x.json'))).toBe('request_topic_unresolved');
    expect(code(() => runWithRequestContext({ requestId: 'r2' } as never, () => requestTopicBlobName('users', 'x.json')))).toBe('request_topic_unresolved');
  });
});
