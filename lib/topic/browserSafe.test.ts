// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BUILTIN_AI_CONTEXT, BUILTIN_PACK_ROOT, createTopicContext, BUILTIN_AI_MANIFEST } from './browser.js';
import * as full from './index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const IMPORT = /(?:^|\n)\s*(?:import|export)\b(?!\s+type\b)[^'";]*?\bfrom\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g;

function importsOf(file: string): string[] {
  const src = fs.readFileSync(file, 'utf-8').replace(/\/\*[^]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  return [...src.matchAll(IMPORT)].map((m) => m[1] ?? m[2]);
}

/** Every file reachable from `entry` through relative imports, and every bare or node: specifier met on the way. */
function reach(entry: string): { files: string[]; external: { from: string; spec: string }[] } {
  const seen = new Set<string>();
  const external: { from: string; spec: string }[] = [];
  const visit = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const spec of importsOf(file)) {
      if (spec.startsWith('.')) visit(path.resolve(path.dirname(file), spec.replace(/\.js$/, '.ts')));
      else external.push({ from: path.relative(HERE, file).replace(/\\/g, '/'), spec });
    }
  };
  visit(entry);
  return { files: [...seen], external };
}

describe('lib/topic/browser.ts is browser-safe and the debate leaf stays a leaf', () => {
  it('reaches no node: module, and its only package is zod', () => {
    const { external } = reach(path.join(HERE, 'browser.ts'));
    expect(external.filter((e) => e.spec.startsWith('node:') || e.spec === 'fs' || e.spec === 'path' || e.spec === 'crypto')).toEqual([]);
    expect([...new Set(external.map((e) => e.spec))].sort()).toEqual(['zod']);
  });
  it('entity references stay browser-safe through their built-in topic wrappers', () => {
    const external = ['types.ts', 'scanRefs.ts'].flatMap((file) => reach(path.join(HERE, '..', 'entities', file)).external);
    expect(external.filter((e) => e.spec.startsWith('node:') || e.spec === 'fs' || e.spec === 'path' || e.spec === 'crypto')).toEqual([]);
  });
  it('the full index does reach node modules (so the check above is not vacuous)', () => {
    const { external } = reach(path.join(HERE, 'index.ts'));
    expect(external.some((e) => e.spec.startsWith('node:'))).toBe(true);
  });
  it('lib/debate/errors.ts imports nothing, so lib/debate importing lib/topic makes no cycle', () => {
    expect(importsOf(path.join(HERE, '..', 'debate', 'errors.ts'))).toEqual([]);
  });
});

describe('the one built-in context', () => {
  it('is built from the built-in manifest with the <built-in> sentinel root, and is the same object from both entries', () => {
    expect(BUILTIN_PACK_ROOT).toBe('<built-in>');
    expect(BUILTIN_AI_CONTEXT.packRoot).toBe('<built-in>');
    expect(BUILTIN_AI_CONTEXT.campKeys).toEqual(createTopicContext(BUILTIN_AI_MANIFEST, { packRoot: 'x' }).campKeys);
    expect(full.BUILTIN_AI_CONTEXT).toBe(BUILTIN_AI_CONTEXT);
  });
  it('is frozen: a caller cannot change what every legacy wrapper reads', () => {
    expect(Object.isFrozen(BUILTIN_AI_CONTEXT)).toBe(true);
    expect(() => { (BUILTIN_AI_CONTEXT as { id: string }).id = 'other'; }).toThrow();
  });
});
