// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node
// t/2208 (TL, from Security's base-URL trace, t/2121 p/102#826): a hosted user cannot choose an outbound model server. That holds because the desktop-only model
// discovery that takes a caller-supplied base URL (`discoverOllamaModels`) and registers dynamic models with one (`registerDynamicModels`) is never reached by
// the hosted server. This guard fails if any non-test source file under taxonomy-editor/src/server names either one.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, '..', '..', 'taxonomy-editor', 'src', 'server');
const FORBIDDEN = ['registerDynamicModels', 'discoverOllamaModels'];

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' || e.name === 'node_modules' ? [] : sourceFiles(full);
    return /\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(e.name) && !/\.test\.[a-z]+$/.test(e.name) ? [full] : [];
  });
}

describe('the hosted server never reaches the desktop-only model discovery (t/2208)', () => {
  const files = sourceFiles(SERVER);

  it('the scan sees the server (a moved folder would otherwise pass for free)', () => {
    expect(files.length).toBeGreaterThan(30);
    expect(files.some((f) => f.replace(/\\/g, '/').endsWith('/server.ts'))).toBe(true);
  });

  it.each(FORBIDDEN)('no non-test file under taxonomy-editor/src/server names %s', (name) => {
    const hits = files.filter((f) => fs.readFileSync(f, 'utf8').includes(name)).map((f) => path.relative(SERVER, f));
    expect(hits).toEqual([]);
  });

  it('the guard can fail: the names are real exports of the lib files it protects', () => {
    const lib = path.join(HERE, '..');
    expect(fs.readFileSync(path.join(lib, 'ai-client', 'registry.ts'), 'utf8')).toContain('export function registerDynamicModels');
    expect(fs.readFileSync(path.join(lib, 'electron-shared', 'modelDiscovery.ts'), 'utf8')).toContain('export async function discoverOllamaModels');
  });
});
