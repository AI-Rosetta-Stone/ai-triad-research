// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node
// t/3370: under the dev server a Node module is a stub that throws as soon as a NAMED import is read, so one `import { x } from 'node:y'`
// anywhere the renderer reaches stops the app on its first screen. The build only warns (vite.config.ts, t/2551), so the import graph is
// walked here. A default import is allowed: it throws only if the page really uses it.

import fs from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const RENDERER = path.join(REPO, 'taxonomy-editor/src/renderer');
const SUFFIXES = ['', '.ts', '.tsx', '/index.ts', '/index.tsx'];
const IMPORT = /^[ \t]*(?:import|export)\s+(?!type\b)(?:([^'";]*?)\s*from\s*)?['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/gm;

function resolveImport(from: string, spec: string): string | null {
  const base = spec === '@bridge' ? path.join(RENDERER, 'bridge/index')
    : spec.startsWith('@lib/') ? path.join(REPO, 'lib', spec.slice('@lib/'.length))
    : spec.startsWith('@renderer/') ? path.join(RENDERER, spec.slice('@renderer/'.length))
    : spec.startsWith('.') ? path.resolve(path.dirname(from), spec) : null;
  if (!base) return null;
  return SUFFIXES.map(s => base.replace(/\.js$/, '') + s).find(f => fs.statSync(f, { throwIfNoEntry: false })?.isFile()) ?? null;
}

/** The value names in an import's braces; `type` names are gone when the code runs. */
const namedValues = (clause = ''): string[] =>
  (/\{([^}]*)\}/.exec(clause)?.[1] ?? '').split(',').map(n => n.trim()).filter(n => n !== '' && !n.startsWith('type '));

function namedNodeImports(source: string): string[] {
  return [...source.matchAll(IMPORT)]
    .filter(([, , spec]) => spec !== undefined && builtinModules.includes(spec.replace(/^node:/, '')))
    .flatMap(([, clause, spec]) => namedValues(clause).map(name => `${name} from ${spec}`));
}

function walk(entry: string): { files: Set<string>; found: string[] } {
  const files = new Set([entry]);
  const found: string[] = [];
  for (const file of files) {
    if (!/\.tsx?$/.test(file)) continue;
    const source = fs.readFileSync(file, 'utf-8').replace(/\/\*[\s\S]*?\*\//g, '');
    found.push(...namedNodeImports(source).map(i => `${path.relative(REPO, file).replaceAll('\\', '/')}: ${i}`));
    for (const [, , spec, lazy] of source.matchAll(IMPORT)) {
      const next = resolveImport(file, spec ?? lazy);
      if (next) files.add(next);
    }
  }
  return { files, found };
}

describe('named imports from Node modules (t/3370)', () => {
  it('finds a value name, and leaves types and default imports alone', () => {
    expect(namedNodeImports("import { randomBytes } from 'node:crypto';\nimport fs, { type Stats } from 'fs';\nimport type { Dirent } from 'node:fs';"))
      .toEqual(['randomBytes from node:crypto']);
  });

  it('there are none in any file the renderer reaches', () => {
    const { files, found } = walk(path.join(RENDERER, 'index.tsx'));
    expect([...files].some(f => f.endsWith('packFiles.ts'))).toBe(true);   // the walk really crosses into lib
    expect(found, "use a default import, e.g. import crypto from 'node:crypto'").toEqual([]);
  });
});
