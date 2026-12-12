// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1970 S0 (t/1944#13): a renderer bundle cannot take lib/topic/index (it re-exports the loader, node:crypto, and the readers, node:fs).
// Everything under src/renderer imports the browser-safe entry '@lib/topic/browser' and nothing else of lib/topic. The dependency-cruiser
// rule renderer-not-to-topic-node-entries is the transitive check; this test is the direct, fast one and fails with the offending file.

import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, resolve } from 'path';

const RENDERER = resolve(__dirname, '..');

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

describe('the renderer reads lib/topic through its browser-safe entry only', () => {
  it('no file under src/renderer imports lib/topic other than @lib/topic/browser', () => {
    const offenders: string[] = [];
    const topicImport = /from\s+['"]((?:@lib|(?:\.\.\/)+lib)\/topic(?:\/[^'"]*)?)['"]/g;
    for (const file of sourceFiles(RENDERER)) {
      if (file.endsWith('rendererImportGuard.test.ts')) continue;
      const text = readFileSync(file, 'utf-8');
      for (const m of text.matchAll(topicImport)) {
        if (m[1] !== '@lib/topic/browser') offenders.push(`${file.slice(RENDERER.length + 1)}: ${m[1]}`);
      }
    }
    expect(offenders).toEqual([]);
  }, 60_000); // reads every renderer source file once

  it('the guard sees the provider module (it imports the browser entry)', () => {
    const provider = readFileSync(join(RENDERER, 'topic', 'TopicProvider.tsx'), 'utf-8');
    expect(provider).toContain("from '@lib/topic/browser'");
  });
});
