// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2408 (t/2170 slice 1; ADR-0004 condition 1, Platform Architect t/2170#5): only the topic dispatch and the storage factory read the request-scoped topic;
// a handler receives its topic and passes it down. This guard lists the production files that call `getRequestTopicId()`. A new caller fails the build.
// The two files in KNOWN_EXCEPTIONS are the handler-side reads that exist today; each goes when F3 hands its handler a topic (t/2170), and the list can only shrink.

import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

/** The definition, the dispatch that resolves the topic and gates readiness, and the storage factory's two topic modules (t/2161: `topicPaths.ts` and `topicResolve.ts`, stage B2: the places a storage key or a data target takes the request topic). All within the rule. */
const ALLOWED = ['logger.ts', 'server.ts', 'storage/topicPaths.ts', 'storage/topicResolve.ts'];
/** Handler-side reads that exist today. Remove an entry when its read is gone; never add one. */
const KNOWN_EXCEPTIONS: Record<string, string> = {
  'routes/support.ts': 'GET /api/config/client reads the topic itself (t/2170#5, point 1)',
  'routes/frDumpAccess.ts': 'the dump topic scope is built from the request store (t/2170, F3)',
};

const root = path.resolve(__dirname, '..');
function callers(): string[] {
  const hits: string[] = [];
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === '__tests__' || e.name === 'node_modules') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!p.endsWith('.ts')) continue;
      const code = fs.readFileSync(p, 'utf-8').split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
      if (/\bgetRequestTopicId\s*\(/.test(code)) hits.push(path.relative(root, p).replace(/\\/g, '/'));
    }
  };
  walk(root);
  return hits.sort();
}

describe('only the dispatch reads the request-scoped topic (ADR-0004 condition 1, t/2408)', () => {
  it('no production file outside the allowed and the known-exception lists calls getRequestTopicId()', () => {
    const unexpected = callers().filter(f => !ALLOWED.includes(f) && !(f in KNOWN_EXCEPTIONS));
    expect(unexpected, 'a handler must receive its topic, not read the request store: pass it down from the dispatch (t/2170)').toEqual([]);
  });

  it('every known exception still calls it (a fixed read must leave the list)', () => {
    const found = callers();
    const stale = Object.keys(KNOWN_EXCEPTIONS).filter(f => !found.includes(f));
    expect(stale, 'remove the entry from KNOWN_EXCEPTIONS: its read is gone').toEqual([]);
  });

  it('the allowed files are real callers or the definition', () => {
    const found = callers();
    expect(ALLOWED.filter(f => !found.includes(f))).toEqual([]);
  });

  it('the scan sees a call (a broken pattern would pass everything)', () => {
    expect(callers().length).toBeGreaterThanOrEqual(ALLOWED.length);
  });
});
