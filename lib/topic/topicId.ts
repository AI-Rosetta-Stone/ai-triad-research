// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The one way a topic id becomes part of a key (D-158, ADR-0004 section 4 condition 2, t/2167). One site hosts several topics, so every
 * cache key, blob prefix, branch name and log field that holds a topic id is built from the VALIDATED id through `topicKey`; nothing
 * else concatenates an id into a path or a key. Browser-safe: no node: import, and nothing beyond the schema constants and the error type.
 *
 * The id rule is the manifest's (`TOPIC_ID`: lowercase slug, 3 to 40 characters, no trailing newline because JS `$` does not match
 * before one) PLUS what a request-supplied id must also never be: a Windows device name (t/2144), a reserved route segment, or the
 * name of an Object.prototype member, which would reach inherited state from a plain-object lookup. Look topics up in a `Map`.
 */

import { ActionableError } from '../debate/errors.js';
import { TOPIC_ID, hasReservedDeviceName } from './schema.js';

/**
 * Ids the site's own routes and storage use as a path segment (Security, t/2155#4: t, api, share, public; and the other top-level route words, p/232#75), and names that are properties of
 * every object. 'constructor' and 'prototype' match the id pattern; `__proto__` and 'toString' cannot (underscore, capital).
 */
export const RESERVED_TOPIC_IDS: readonly string[] = Object.freeze(['t', 'api', 'share', 'public', 'auth', 'health', 'readyz', 'assets', 'static', 'constructor', 'prototype']);

/**
 * The events wire's site-wide marker (t/2177 S3-2, Platform Architect p/494#47): a message for every topic rather than one. It is defined here ONCE, and the renderer's
 * event socket and the server both import it. It can never be a topic id: `isTopicId('*')` is false (topicId.test.ts pins that), so no topic can collide with it.
 */
export const SITE_WIDE_TOPIC = '*';

const ID_CODE = 'topic_id_invalid';
const KEY_CODE = 'topic_key_part_invalid';

/** One segment after the topic: letters, digits, '_' and '-', with single dots inside; never '.', '..', a device name, or a separator. */
const KEY_PART = /^[A-Za-z0-9_][A-Za-z0-9_-]*([.][A-Za-z0-9_-]+)*$/;
const MAX_PART = 128;

function idError(problem: string, value: unknown): ActionableError {
  const shown = typeof value === 'string' ? JSON.stringify(value.slice(0, 60)) : typeof value;
  return new ActionableError({
    goal: 'Use a topic id as part of a key or path',
    problem: `${problem} (got ${shown})`,
    location: 'lib/topic/topicId.ts',
    nextSteps: ['Use the id the site\'s topic list declares: 3 to 40 lowercase letters, digits and hyphens, starting with a letter and not ending with a hyphen.'],
    code: ID_CODE,
  });
}

/** True when `id` is a valid topic id (a type guard that never throws). */
export function isTopicId(id: unknown): id is string {
  return typeof id === 'string' && TOPIC_ID.test(id) && !RESERVED_TOPIC_IDS.includes(id) && !hasReservedDeviceName(id);
}

/** Returns the id when it is valid; throws an ActionableError (code `topic_id_invalid`) otherwise. The message never echoes more than 60 characters. */
export function assertTopicId(id: unknown): string {
  if (typeof id !== 'string') throw idError('a topic id must be a string', id);
  if (!TOPIC_ID.test(id)) throw idError('not a topic id (3 to 40 lowercase letters, digits and hyphens, starting with a letter, not ending with a hyphen)', id);
  if (RESERVED_TOPIC_IDS.includes(id)) throw idError('a reserved name (a route segment or an object member), not a topic id', id);
  if (hasReservedDeviceName(id)) throw idError('a Windows device name, not a topic id', id);
  return id;
}

/**
 * A key that starts with the validated topic id as its own segment: `<id>/<part>/<part>`; with no parts, `<id>/` (the trailing separator is
 * the prefix of everything under the topic, and it is why the key of `ai` is never a prefix of a key of `ai-policy`). Each part is one
 * segment: no '/', '\', ':', '..', no empty or dot-only segment, no device name, at most 128 characters. Throws an ActionableError
 * (`topic_id_invalid`, or `topic_key_part_invalid` for a part).
 */
export function topicKey(topicId: unknown, ...parts: readonly string[]): string {
  const id = assertTopicId(topicId);
  for (const part of parts) {
    if (typeof part !== 'string' || part.length > MAX_PART || !KEY_PART.test(part) || hasReservedDeviceName(part)) {
      throw new ActionableError({
        goal: 'Build a key under a topic',
        problem: `a key part must be one segment of letters, digits, '_', '-' and inner dots, at most ${MAX_PART} characters, and not a Windows device name (got ${typeof part === 'string' ? JSON.stringify(part.slice(0, 60)) : typeof part})`,
        location: 'lib/topic/topicId.ts',
        nextSteps: ['Pass each path segment as its own argument; never a string that already holds "/" or "..".'],
        code: KEY_CODE,
      });
    }
  }
  return parts.length === 0 ? `${id}/` : `${id}/${parts.join('/')}`;
}
