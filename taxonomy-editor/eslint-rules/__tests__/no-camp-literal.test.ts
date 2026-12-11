// Rule-level tests for local/no-camp-literal (t/1955, platform separation phase 0). Counting mode only: the rule is enabled in no
// ESLint config; the counts come from generate-camp-literal-baseline.mjs, which uses the rule's own campLiteralKind().
// Both arms: `invalid` = each shape of camp literal reports with its kind; `valid` = ordinary words, accumulators called `acc`,
// import sources and comments stay silent. A parity block proves the generator counts exactly what the rule reports.
import { describe, it, expect, afterAll } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import rule, { classifyText } from '../../../lib/eslint-rules/no-camp-literal.js';
import { findCampLiterals } from '../../../lib/eslint-rules/generate-camp-literal-baseline.mjs';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;
RuleTester.afterAll = afterAll;

const rt = new RuleTester({
  languageOptions: { ecmaVersion: 2022, sourceType: 'module', parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
});

const camp = (kind: string, n = 1) => Array.from({ length: n }, () => ({ messageId: 'camp' as const, data: { kind } }));

const VALID_SHAPES = [
  "const label = 'Skeptical review';",                               // an ordinary word
  "const a = 'accessible';",                                         // 'acc' inside a word
  "const x = 'safe' + 'safety' + 'skip';",
  "const total = items.reduce((acc, i) => acc + i, 0);",             // an accumulator is a variable, not a camp prefix
  "function f(acc: number, saf: number) { return acc + saf; }",
  "const { acc } = counts;",                                         // destructuring a variable
  "const o = { acc };",                                              // shorthand: the key is a variable name
  "import x from './skeptic.js';",                                   // module sources are skipped
  "export * from './accelerationist';",
  "const m = import('./safetyist');",
  "// the skeptic camp\nconst y = 1;",                               // comments are not counted
  "const k = obj[acc];",                                             // computed access of a variable
  "const n = 'acc-ount';",                                           // not an id prefix
  "const s = 'saf-e';",
  "const t = 'bacc|saf';",                                           // a pipe after a word that merely ends in acc
];

const INVALID_SHAPES: [string, string, number?][] = [
  ["const c = 'skeptic';", 'name'],
  ["const c = 'Accelerationist';", 'name'],
  ['const c = `the safetyist view`;', 'name'],
  ["const c = 'two skeptics disagree';", 'name'],
  ["const o = { accelerationist: 1 };", 'name'],
  ["const o = { 'safetyist': 1 };", 'name'],
  ["type K = 'accelerationist' | 'safetyist' | 'skeptic';", 'name', 3],
  ["interface I { skeptic: string }", 'name'],
  ["const v = node.interpretations.skeptic;", 'name'],
  ["const f = 'skeptic.json';", 'file'],
  ["const f = `${dir}/accelerationist.json`;", 'file'],
  ["const p = 'acc';", 'prefix'],
  ["const p = 'saf-';", 'prefix'],
  ["const p = 'saf-beliefs-001';", 'prefix'],
  ["const r = /^(acc|saf|skp)-/;", 'prefix'],
  ["const r = new RegExp('(acc|saf|skp)-(desires|beliefs|intentions)');", 'prefix'],
  ["const o = { acc: 1, saf: 2 };", 'prefix', 2],
  ["const v = counts.skp;", 'prefix'],
  ["const css = 'var(--color-saf)';", 'prefix'],
];

rt.run('no-camp-literal', rule, {
  valid: VALID_SHAPES.map((code) => ({ code })),
  invalid: [
    ...INVALID_SHAPES.map(([code, kind, n]) => ({ code, errors: camp(kind, n ?? 1) })),
    { code: 'const e = <b>Skeptic</b>;', errors: camp('name') },
    { code: 'const e = <Camp name="acc" />;', errors: camp('prefix') },
  ],
});

describe('classifyText', () => {
  it('file beats name; name beats prefix', () => {
    expect(classifyText('skeptic.json')).toBe('file');
    expect(classifyText('the skeptic')).toBe('name');
    expect(classifyText('acc')).toBe('prefix');
    expect(classifyText('plain text')).toBeNull();
  });
});

describe('generate-camp-literal-baseline parity (t/1955)', () => {
  it('finds exactly the sites the rule reports, with kind and line', () => {
    const src = [
      "const a = 'skeptic';",
      'const sum = xs.reduce((acc, x) => acc + x, 0);',
      "const f = { saf: 'safetyist.json' };",
      "import q from './skeptic.js';",
      '// accelerationist in a comment',
    ].join('\n');
    const sites = findCampLiterals(src, 'x.ts');
    expect(sites.map((s) => [s.line, s.kind])).toEqual([[1, 'name'], [3, 'prefix'], [3, 'file']]);
  });

  it('every shape the rule flags is found by the generator, and none it ignores', () => {
    for (const code of VALID_SHAPES) expect(findCampLiterals(code, 'x.ts'), code).toEqual([]);
    for (const [code, , n] of INVALID_SHAPES) expect(findCampLiterals(code, 'x.ts').length, code).toBe(n ?? 1);
  });

  it('parses tsx', () => {
    expect(findCampLiterals('const e = <b>Skeptic</b>;', 'x.tsx').map((s) => s.kind)).toEqual(['name']);
  });
});
