// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/2899 item 3: the one builder of a path the client fetches. Refuses, never repairs (Security t/2889#3). */

import { describe, it, expect } from 'vitest';
import { topicClientPath, sourceDocumentFilePath, TOPIC_CLIENT_PATH_REFUSED } from '../storage/topicClientPath.js';

const registry = { defaultId: 'ai-triad', has: (id: string) => id === 'ai-triad' || id === 'pack-a' || id === 'pack-b' };
const FILE = '/api/source-documents/doc-1/file';
const refused = { code: TOPIC_CLIENT_PATH_REFUSED };

describe('topicClientPath (t/2899)', () => {
  it('the default topic keeps the exact shape it has always had; another listed topic gets its own prefix', () => {
    expect(topicClientPath(registry, 'ai-triad', FILE)).toBe(FILE);
    expect(topicClientPath(registry, 'pack-a', FILE)).toBe(`/t/pack-a${FILE}`);
    expect(topicClientPath(registry, 'pack-b', FILE)).toBe(`/t/pack-b${FILE}`);
    expect(sourceDocumentFilePath(registry, 'pack-a', 'doc-1')).toBe('/t/pack-a/api/source-documents/doc-1/file');
    expect(sourceDocumentFilePath(registry, 'ai-triad', 'doc-1')).toBe(FILE);
  });

  it('an unknown topic id is refused, and so is anything that is not a topic id at all (never request text)', () => {
    for (const id of ['pack-c', '', 'AI-TRIAD', '../pack-a', 'pack-a/x', 'constructor', '__proto__', 'pack-a\n']) {
      expect(() => topicClientPath(registry, id, FILE), JSON.stringify(id)).toThrow(expect.objectContaining(refused));
    }
  });

  it('a dot-segment path that names another topic is refused, in every spelling (the t/2383 rule, applied to the path)', () => {
    for (const p of [
      '/api/../t/pack-b/api/x', '/api/./source-documents/d/file', '/api/source-documents/../../t/pack-b/x',
      '/api/%2e%2e/t/pack-b/x', '/api/%2E%2E/x', '/api/.%2e/x', '/api/source-documents/%2e%2e/%2e%2e/t/pack-b',
    ]) {
      expect(() => topicClientPath(registry, 'pack-a', p), p).toThrow(expect.objectContaining(refused));
    }
  });

  it('a double-encoded dot segment, an encoded separator, a backslash and a leading // are refused', () => {
    for (const p of [
      '/api/%252e%252e/x', '/api/source-documents/%252e%252e/file', '/api/a%2fb/file', '/api/a%2Fb', '/api/a%5cb', '/api/a\\b', '//api/x', '//evil.example/api/x',
      '/api//x', '/api/x/', '/api/%00x', '/api/a%0ab',
    ]) {
      expect(() => topicClientPath(registry, 'pack-a', p), p).toThrow(expect.objectContaining(refused));
    }
  });

  it('a query, a fragment, a scheme, a relative path, a path outside /api/ and a non-string are refused (and not repaired)', () => {
    for (const p of ['/api/x?y=1', '/api/x#frag', 'https://evil.example/api/x', 'api/x', '/t/pack-b/api/x', '/other/x', '/api', '/API/x', '']) {
      expect(() => topicClientPath(registry, 'pack-a', p), p).toThrow(expect.objectContaining(refused));
    }
    expect(() => topicClientPath(registry, 'pack-a', undefined as unknown as string)).toThrow(expect.objectContaining(refused));
    expect(() => topicClientPath(registry, 'pack-a', `/api/${'a'.repeat(2100)}`)).toThrow(expect.objectContaining(refused));
  });

  it('a path that the URL parser would change is refused rather than changed (a space, a non-canonical encoding)', () => {
    for (const p of ['/api/a b/file', '/api/café/file']) {
      expect(() => topicClientPath(registry, 'pack-a', p), p).toThrow(expect.objectContaining(refused));
    }
  });

  it('an id with characters that must be encoded is built as ONE segment, and an id that would climb is refused', () => {
    expect(sourceDocumentFilePath(registry, 'pack-a', 'a b.pdf')).toBe('/t/pack-a/api/source-documents/a%20b.pdf/file');
    expect(() => sourceDocumentFilePath(registry, 'pack-a', '..')).toThrow(expect.objectContaining(refused)); // encodeURIComponent('..') is '..'
    expect(() => sourceDocumentFilePath(registry, 'pack-a', '../x')).toThrow(expect.objectContaining(refused)); // one segment that holds a separator once decoded: refused, never a climb
  });

  it('the result of a prefixed path reads back as the same topic with the same path', () => {
    const out = topicClientPath(registry, 'pack-b', '/api/source-evidence-index');
    expect(out).toBe('/t/pack-b/api/source-evidence-index');
  });
});
