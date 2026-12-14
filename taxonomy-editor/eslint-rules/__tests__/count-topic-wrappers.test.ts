// The topic-wrapper count (t/2067): the helpers that find the wrapper names, prefilter the files and keep only wrapper messages.
// The type-aware pass itself is exercised by the real run (node lib/eslint-rules/count-topic-wrappers.mjs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { candidateFiles, countBuiltinImports, importsBuiltinContext, wrapperMessages, wrapperNames, WRAPPER_TAG } from '../../../lib/eslint-rules/count-topic-wrappers.mjs';

describe('wrapperNames', () => {
  it('finds the exports whose doc comment carries @deprecated [topic-wrapper], of every declaration kind', () => {
    const src = [
      '/** @deprecated [topic-wrapper] Use createX(ctx). */',
      'export const POV_META = 1;',
      '/**',
      ' * Something.',
      ' * @deprecated [topic-wrapper] Use y(ctx).',
      ' */',
      'export function getPovMeta() {}',
      '/** @deprecated [topic-wrapper] z */',
      'export async function loadZ() {}',
      '/** @deprecated [topic-wrapper] t */',
      'export type OldT = string;',
    ].join('\n');
    expect(wrapperNames([src]).sort()).toEqual(['OldT', 'POV_META', 'getPovMeta', 'loadZ']);
  });
  it('ignores a deprecation without the tag, an undocumented export, and a tag with no export after it', () => {
    expect(wrapperNames(['/** @deprecated use other */\nexport const A = 1;', 'export const B = 2;', '/** @deprecated [topic-wrapper] x */\nconst notExported = 3;'])).toEqual([]);
  });
  it('does not run one doc comment into the next export', () => {
    const src = '/** plain */\nexport const A = 1;\n/** @deprecated [topic-wrapper] x */\nexport const B = 2;';
    expect(wrapperNames([src])).toEqual(['B']);
  });
});

describe('wrapperMessages', () => {
  const msg = (ruleId: string | null, message: string) => ({ ruleId, message, line: 1 });
  it('keeps only no-deprecated messages that carry the tag', () => {
    const kept = msg('@typescript-eslint/no-deprecated', `\`getPovMeta\` is deprecated. ${WRAPPER_TAG} Use createPovMeta.`);
    const out = wrapperMessages([
      kept,
      msg('@typescript-eslint/no-deprecated', '`oldThing` is deprecated. Use newThing.'),
      msg('no-unused-vars', `unused ${WRAPPER_TAG}`),
      msg(null, `parse error ${WRAPPER_TAG}`),
    ]);
    expect(out).toEqual([kept]);
  });
});

describe('candidateFiles', () => {
  let root: string;
  const put = (rel: string, text: string): void => {
    const f = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
  };
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cand-'));
    put('a.ts', 'import { getPovMeta } from "x";');
    put('b.tsx', 'const v = POV_META.skeptic;');
    put('c.ts', 'const getPovMetaX = 1; const unrelated = 2;'); // a longer identifier is not a use
    put('d.ts', 'const nothing = 1;');
    put('a.test.ts', 'getPovMeta()');
    put('x.d.ts', 'getPovMeta');
    put('node_modules/p/i.ts', 'getPovMeta');
    put('__tests__/t.ts', 'getPovMeta');
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
  it('returns the source files that mention a wrapper as a whole word, and nothing from tests, declarations or dependencies', () => {
    const rel = (xs: string[]) => xs.map((f) => path.relative(root, f).replace(/\\/g, '/')).sort();
    expect(rel(candidateFiles(root, ['getPovMeta', 'POV_META']))).toEqual(['a.ts', 'b.tsx']);
  });
  it('returns nothing when there are no wrapper names', () => {
    expect(candidateFiles(root, [])).toEqual([]);
  });
  it('escapes a $ in a name', () => {
    put('e.ts', 'const $cache = 1;');
    expect(path.basename(candidateFiles(root, ['$cache'])[0])).toBe('e.ts');
  });
});

describe('countBuiltinImports (criterion 2(b))', () => {
  let root = '';
  const put = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  const imp = "import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';\n";
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'bic-'));
    put('lib/a.ts', imp);
    put('lib/topic/inside.ts', imp);
    put('lib/comment.ts', '// BUILTIN_AI_CONTEXT is mentioned here, not imported\nexport const x = 1;\n');
    put('lib/typeImport.ts', "import type { BUILTIN_AI_CONTEXT as B } from '../topic/browser.js';\n");
    put('lib/a.test.ts', imp);
    put('taxonomy-editor/src/renderer/index.tsx', imp);
    put('taxonomy-editor/src/other.tsx', imp);
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it('counts the importers outside lib/topic, tests and the named edges, per area', () => {
    const roots = [{ name: 'lib', dir: 'lib' }, { name: 'taxonomy-editor', dir: 'taxonomy-editor/src' }, { name: 'summary-viewer', dir: 'summary-viewer/src' }];
    const out = countBuiltinImports(roots, ['taxonomy-editor/src/renderer/index.tsx'], root);
    expect(out.perFile).toEqual({ 'lib/a.ts': 1, 'lib/typeImport.ts': 1, 'taxonomy-editor/src/other.tsx': 1 });
    expect(out.byArea).toEqual({ lib: 2, 'taxonomy-editor': 1, 'summary-viewer': 0 });
    expect(out.total).toBe(3);
  });
  it('importsBuiltinContext also sees a re-export, a namespace import, export * and a dynamic import() of a topic module', () => {
    expect(importsBuiltinContext("export { BUILTIN_AI_CONTEXT as X } from '../topic/browser.js';")).toBe(true);
    expect(importsBuiltinContext("export type { BUILTIN_AI_MANIFEST } from '../topic/index.js';")).toBe(true);
    expect(importsBuiltinContext("import * as topic from '../topic/browser.js';")).toBe(true);
    expect(importsBuiltinContext("export * from '@lib/topic/builtinContext';")).toBe(true);
    expect(importsBuiltinContext("const t = await import('../topic/browser.js');")).toBe(true);
    // not the constants' modules, and not a mention
    expect(importsBuiltinContext("import * as fs from 'node:fs';")).toBe(false);
    expect(importsBuiltinContext("import * as t from '../topic/schema.js';")).toBe(false);
    expect(importsBuiltinContext("const t = await import('./other.js');")).toBe(false);
    expect(importsBuiltinContext("export { OTHER } from '../topic/browser.js';")).toBe(false);
  });
  it('importsBuiltinContext reads import statements, not mentions', () => {
    expect(importsBuiltinContext(imp)).toBe(true);
    expect(importsBuiltinContext("import { BUILTIN_AI_MANIFEST } from 'x';")).toBe(true);
    expect(importsBuiltinContext('// BUILTIN_AI_CONTEXT\n')).toBe(false);
    expect(importsBuiltinContext("import { NOT_BUILTIN_AI_CONTEXT_X } from 'x';")).toBe(false);
  });
});
