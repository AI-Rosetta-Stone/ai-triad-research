// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2161 (Phase 6, PR1 stage B): the CLOSED list of the AI (default) topic's data roots, each classified for a NON-default topic (Platform Architect's ruling, t/2161#22-#23).
 *
 * The rule: a root is classified by who writes it and whether it is versioned with the pack.
 *   1. Pack content (the topic's repository, changed by review): `taxonomy`, `summaries`, `dictionary`, `sources`, `conflicts`: through the topic's backend (t/2173), never a blob kind.
 *   2. Written by the running site and not part of the pack: a blob kind with a class (topicBlobKinds.ts).
 *   3. Written by the running site INTO the pack's repository (`harvests`, `calibration/core`, `calibration/integration-log.jsonl`; all in dataRepoWriteAllowlist.ts):
 *      through the topic's backend, named on t/2173#7.
 * The shared `debates` root is the `_local` single-owner store: not served for a non-default topic on the hosted site.
 *
 * A root with NO entry here is REFUSED (`TOPIC_ROOT_UNCLASSIFIED`), never resolved against the default topic's data root. `_local` as a user segment is refused
 * (`TOPIC_LOCAL_REFUSED`). Adding a root is a deliberate edit of this table and of its golden test. Nothing here reads the file system or a store, and it is not
 * wired into any store yet: the AI topic's own paths are untouched.
 */

import { ActionableError } from '../../../../lib/debate/errors.js';
import { plainSegments } from './topicPaths.js';
import type { TopicBlobKind } from './topicBlobKinds.js';

export const TOPIC_ROOT_UNCLASSIFIED = 'TOPIC_ROOT_UNCLASSIFIED';
export const TOPIC_LOCAL_REFUSED = 'TOPIC_LOCAL_REFUSED';
export const TOPIC_ROOT_NOT_BLOB = 'TOPIC_ROOT_NOT_BLOB';

/** Where a root goes for a non-default topic: a blob kind and the parts after `<kind>/<topicId>/`, or not a blob at all (the reason is the ruling). */
export type TopicRootRoute =
  | { route: 'blob'; kind: TopicBlobKind; parts: string[] }
  | { route: 'not-blob'; why: string }
  | { route: 'site'; why: string };

/** Roots that belong to the SITE, not to a topic: the one operator inbox of the deployment. A non-default topic's address resolves to the same place as the default topic's (t/2170, ServerStorage answer). */
export const SITE_LEVEL_ROOTS: Readonly<Record<string, string>> = Object.freeze({
  'admin/feedback': 'site level: the operators read one feedback inbox for the whole deployment; a save under any topic address lands in it',
  'admin/errors': 'site level: error reports are about the running server, not a topic; one list for the operators',
});

/** Roots that are NOT topic blob kinds, with the reason (the golden test pins each). */
export const NOT_A_TOPIC_BLOB_KIND: Readonly<Record<string, string>> = Object.freeze({
  taxonomy: 'rule 1: pack content, served through the topic\'s repository backend (t/2173)',
  summaries: 'rule 1: pack content, served through the topic\'s repository backend (t/2173)',
  dictionary: 'rule 1: pack content, served through the topic\'s repository backend (t/2173)',
  sources: 'rule 1: pack content, served through the topic\'s repository backend (t/2173)',
  conflicts: 'rule 1: pack content, served through the topic\'s repository backend (t/2173)',
  harvests: 'rule 3: the server writes it into the pack repository; through the topic\'s backend (t/2173#7)',
  'calibration/core': 'rule 3: the server writes it into the pack repository (admin promote); through the topic\'s backend (t/2173#7)',
  'calibration/integration-log.jsonl': 'rule 3: the server writes it into the pack repository (admin promote); through the topic\'s backend (t/2173#7)',
  debates: '(c): the `_local` single-owner store, not served for a non-default topic on the hosted site',
});

function refuse(code: string, problem: string, nextSteps: string[]): never {
  throw new ActionableError({ goal: 'Resolve a data path for a non-default topic', problem, location: 'server/storage/topicRoots.ts', nextSteps, code });
}

function user(uid: string | undefined, root: string): string {
  if (uid === undefined) return refuse(TOPIC_ROOT_UNCLASSIFIED, `${root} needs a user segment`, ['Pass users/<userId>/... with the user id as its own segment.']);
  if (uid === '_local') return refuse(TOPIC_LOCAL_REFUSED, 'the single-owner `_local` id is refused under a topic on the hosted site', ['Use a signed-in or anonymous-session user id; `_local` is the owner\'s local store only.']);
  return uid;
}

/** One rule: the first whose `when` holds for the segments gives the route. Rules are plain data so the table is the golden list. */
interface RootRule { when: (seg: string[]) => boolean; route: (seg: string[]) => TopicRootRoute }

const blob = (kind: TopicBlobKind, parts: string[]): TopicRootRoute => ({ route: 'blob', kind, parts });
const site = (key: string): TopicRootRoute => ({ route: 'site', why: SITE_LEVEL_ROOTS[key]! });
const notBlob = (key: string): TopicRootRoute => ({ route: 'not-blob', why: NOT_A_TOPIC_BLOB_KIND[key]! });
const at = (seg: string[], i: number, v: string): boolean => seg[i] === v;
const oneOf = (v: string | undefined, list: readonly string[]): boolean => v !== undefined && list.includes(v);

/** First match wins; order matters only where one root is a prefix of another (`calibration/users` before `calibration/core`). */
const RULES: readonly RootRule[] = [
  { when: s => oneOf(s[0], Object.keys(NOT_A_TOPIC_BLOB_KIND)), route: s => notBlob(s[0]!) },
  { when: s => at(s, 0, 'calibration') && at(s, 1, 'users'), route: s => blob('users', [user(s[2], 'calibration/users'), 'calibration', ...s.slice(3)]) },
  { when: s => at(s, 0, 'calibration') && at(s, 1, 'core'), route: () => notBlob('calibration/core') },
  { when: s => at(s, 0, 'calibration') && at(s, 1, 'integration-log.jsonl') && s.length === 2, route: () => notBlob('calibration/integration-log.jsonl') },
  { when: s => at(s, 0, 'admin') && at(s, 1, 'feedback'), route: () => site('admin/feedback') },
  { when: s => at(s, 0, 'admin') && at(s, 1, 'errors'), route: () => site('admin/errors') },
  { when: s => at(s, 0, 'users'), route: s => blob('users', [user(s[1], 'users'), ...s.slice(2)]) },
  // `preferences/<userId>.json` or `preferences/<userId>/...`: the id is checked without the suffix, the name keeps it.
  { when: s => at(s, 0, 'preferences'), route: s => { user(s[1]?.replace(/\.json$/, ''), 'preferences'); return blob('preferences', s.slice(1)); } },
  { when: s => at(s, 0, 'support-cases'), route: s => blob('support-cases', [user(s[1], 'support-cases'), ...s.slice(2)]) },
  { when: s => at(s, 0, 'anon-oped'), route: s => blob('anon-oped', s.slice(1)) },
  { when: s => at(s, 0, 'community') && at(s, 1, '_submissions'), route: s => blob('community-moderation', s.slice(2)) },
  // A debate's admin glossary holds admin ids: private, so it comes BEFORE the published rule for `community/debates/` (t/2161#24, t/2176).
  { when: s => at(s, 0, 'community') && at(s, 1, 'debates') && s.length === 3 && /^debate-.+-glossary\.json$/i.test(s[2]!), route: s => blob('community-glossary', s.slice(1)) },
  { when: s => at(s, 0, 'community') && oneOf(s[1], ['debates', 'chats', 'opeds', 'inquiries']), route: s => blob('community-published', s.slice(1)) },
  { when: s => at(s, 0, 'community') && at(s, 1, 'oped-shares.json') && s.length === 2, route: s => blob('community-moderation', s.slice(1)) },
  { when: s => at(s, 0, 'public') && oneOf(s[1], ['opeds', 'inquiries', 'debate-shares', 'chat-shares']), route: s => blob('community-published', s) },
];

/**
 * The route of one relative data path (`users/u1/debates/d.json`, `community/debates/x.json`) for a non-default topic. Every segment is checked as a plain
 * segment first. A user's own id is always the first part after the kind, so removing or exporting one person's data covers every file of theirs.
 */
export function classifyTopicRoot(relPath: string): TopicRootRoute {
  const seg = plainSegments(relPath);
  const rule = RULES.find(r => r.when(seg));
  if (rule) return rule.route(seg);
  return refuse(TOPIC_ROOT_UNCLASSIFIED, `no classification for the data root "${seg[0] ?? ''}${seg[1] ? `/${seg[1]}` : ''}" under a non-default topic`,
    ['Add the root to topicRoots.ts (and its golden test) as a blob kind or a not-a-blob entry with its reason; it is never resolved against the default topic.']);
}
