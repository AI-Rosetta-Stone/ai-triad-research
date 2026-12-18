// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/** t/2553 (t/2158 residuals a, b, d): the containment helper for resolveDataPath / resolveStatePath. */

import { describe, it, expect } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import { containedSubPath, findCaseTwin, PATH_NOT_CONTAINED } from '../storage/containedSubPath.js';

const codeOf = (fn: () => unknown): string | undefined => { try { fn(); return undefined; } catch (e) { return (e as { code?: string }).code; } };
const ROOT = path.resolve(os.tmpdir(), 'contained-root');

/** Today's callers' relative paths for the default topic's DATA root and STATE root (the golden lists of topicResolve.test.ts): each must resolve exactly as `path.resolve(root, rel)` does today. */
const GOLDEN_DATA = [
  'debates', 'community/debates', 'community/chats', 'community/opeds', 'community/inquiries', 'community/_submissions', 'community/oped-shares.json', 'public/opeds', 'public/inquiries',
  'public/debate-shares', 'public/chat-shares', 'inquiry-jobs', 'summaries', 'harvests', 'dictionary', 'taxonomy/Origin', 'users', 'users/u1/debates', 'users/u1/chats',
  'users/u1/brief-exports', 'users/u1/brief-export-jobs', 'users/u1/oped-sets', 'users/u1/oped-runs', 'users/u1/inquiry-results', 'oped-sets', 'oped-runs', 'inquiry-results',
  'calibration/users', 'calibration/core/calibration-log.jsonl', 'calibration/integration-log.jsonl', 'calibration/core/lineage-enrichments.json', 'preferences/u1.json',
  'unlisted/root-that-the-default-topic-keeps-resolving',
];
const GOLDEN_STATE = ['cache/node-source-index-snapshot-hashes.json', 'admin/x.json', 'authorized-users.json', 'proxy-tiers.json', 'role-records.json', 'runtime-config.json'];

describe('containedSubPath: today\'s callers resolve byte for byte', () => {
  it.each([...GOLDEN_DATA, ...GOLDEN_STATE])('%s', (rel) => { expect(containedSubPath(ROOT, rel)).toBe(path.resolve(ROOT, rel)); });
  it('a normalised-but-inside path still resolves (a/./b, a//b, a/b/../c)', () => {
    for (const rel of ['a/./b', 'a//b', 'a/b/../c']) expect(containedSubPath(ROOT, rel)).toBe(path.resolve(ROOT, rel));
  });
  it('an absolute path INSIDE the root (callers that built one from the root) is returned as it is today', () => {
    const inside = path.join(ROOT, 'users', 'u1', 'chats');
    expect(containedSubPath(ROOT, inside)).toBe(inside);
  });
});

describe('containedSubPath: refusals', () => {
  it.each([
    ['empty', ''],
    ['a lone dot', '.'],
    ['dot slash', './'],
    ['parent', '..'],
    ['parent slash x', '../x'],
    ['a/../../b', 'a/../../b'],
    ['a deep escape', 'users/u1/../../../etc/passwd'],
    ['NUL', 'a\0b'],
    ['a drive path', 'C:\\Windows\\system32'],
    ['a drive-relative path', 'C:x'],
    ['a UNC path', '\\\\srv\\share\\x'],
    ['a UNC path with slashes', '//srv/share/x'],
    ['the root itself', ROOT],
    ['an absolute POSIX path outside the root', '/etc/passwd'],
    ['an absolute path outside the root', path.resolve(os.tmpdir(), 'other-root', 'x')],
    ['a sibling that shares the root as a name prefix', `${ROOT}-evil/x`],
  ])('refuses %s', (_n, rel) => { expect(codeOf(() => containedSubPath(ROOT, rel))).toBe(PATH_NOT_CONTAINED); });
  it('refuses an empty root and non-string input', () => {
    expect(codeOf(() => containedSubPath('', 'a'))).toBe(PATH_NOT_CONTAINED);
    expect(codeOf(() => containedSubPath(ROOT, undefined as unknown as string))).toBe(PATH_NOT_CONTAINED);
  });
  it('the error is an HTTP 400 and its text never carries the offending path', () => {
    try { containedSubPath(ROOT, '../SECRET-NAME'); } catch (e) { expect((e as { httpStatus?: number }).httpStatus).toBe(400); expect(String(e)).not.toContain('SECRET-NAME'); }
  });
});

describe('findCaseTwin (residual d)', () => {
  it('finds an id that differs only by case', () => { expect(findCaseTwin('Alice', ['bob', 'alice'])).toBe('alice'); });
  it('the id itself is not its own twin; no twin gives undefined', () => {
    expect(findCaseTwin('alice', ['alice', 'bob'])).toBeUndefined();
    expect(findCaseTwin('alice', [])).toBeUndefined();
  });
});
