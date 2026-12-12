// The topic-wrapper count (t/2067): the helpers that find the wrapper names, prefilter the files and keep only wrapper messages.
// The type-aware pass itself is exercised by the real run (node lib/eslint-rules/count-topic-wrappers.mjs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { candidateFiles, wrapperMessages, wrapperNames, WRAPPER_TAG } from '../../../lib/eslint-rules/count-topic-wrappers.mjs';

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
