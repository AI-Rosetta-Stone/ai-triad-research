// The camp-literal baseline generator (t/2025, from Quality's review of #6770): its source filter, directory skips and excluded
// paths are pinned on a fixture tree, and the committed baseline is checked against a fresh regeneration. Each skip is counted
// by its absence: remove a skip, widen the filter, or drop an exclusion and the expected baseline below no longer matches.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildBaseline, EXCLUDED_PATHS, scanTree, summarize } from '../../../lib/eslint-rules/generate-camp-literal-baseline.mjs';

const LIT = "export const x = 'accelerationist';\n"; // exactly one camp-literal site

let root: string;
const put = (rel: string, text = LIT): void => {
  const f = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'camp-gen-'));
  // counted
  put('lib/a.ts');
  put('lib/deep/b.tsx');
  put('lib/debate/promptParityX/near-miss.ts'); // shares a prefix with an excluded path but is not under it
  put('taxonomy-editor/src/c.ts');
  // skipped directories
  for (const d of ['node_modules', 'dist', 'build', 'out', 'coverage', '.vite', '__tests__', '__fixtures__', '__snapshots__', 'fixtures', 'tests', 'e2e', '.hidden']) put(`lib/${d}/skipped.ts`);
  // not platform source
  put('lib/a.test.ts');
  put('lib/a.spec.tsx');
  put('lib/types.d.ts');
  put('lib/readme.md');
  put('lib/data.json', '{"k":"accelerationist"}');
  put('lib/script.js', LIT);
  // excluded paths
  put('lib/debate/promptParity/case.ts');
  put('lib/debate/promptParity/sub/deeper.ts');
  put('lib/topic/builtinAi.ts');
  put('lib/topic/builtinAi.tsx.ts'); // a different file whose name merely starts like an excluded one: still counted
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('scanTree on a fixture tree', () => {
  it('counts only platform source: skips the directories, tests, declarations and non-ts files, and the excluded paths', () => {
    const tree = scanTree(['lib', 'taxonomy-editor'], root);
    const { __meta__: meta, ...files } = buildBaseline(tree, ['lib', 'taxonomy-editor']) as { __meta__: Record<string, unknown>; [k: string]: unknown };
    expect(files).toEqual({
      'lib/a.ts': 1,
      'lib/debate/promptParityX/near-miss.ts': 1,
      'lib/deep/b.tsx': 1,
      'lib/topic/builtinAi.tsx.ts': 1,
      'taxonomy-editor/src/c.ts': 1,
    });
    // No totals in the file (t/2087): they were rewritten by every regeneration and made unrelated PRs conflict. They are computed on demand.
    expect(Object.keys(meta).sort()).toEqual(['excluded', 'mode', 'rule', 'scan']);
    expect(summarize(tree)).toMatchObject({ total: 5, files: 5, byKind: expect.any(Object), byArea: { lib: { sites: 4, files: 4 }, 'taxonomy-editor': { sites: 1, files: 1 } } });
  });
  it('records the exclusions in the baseline so a reader sees what was left out', () => {
    expect(EXCLUDED_PATHS).toEqual(['lib/debate/promptParity', 'lib/topic/builtinAi.ts']);
    expect((buildBaseline({}) as { __meta__: { excluded: string[] } }).__meta__.excluded).toEqual(EXCLUDED_PATHS);
  });
  it('an exclusion given as an argument is honoured and an empty list counts everything', () => {
    expect(Object.keys(scanTree(['lib'], root, []))).toContain('lib/topic/builtinAi.ts');
    expect(Object.keys(scanTree(['lib'], root, ['lib/deep']))).not.toContain('lib/deep/b.tsx');
  });
});

describe('the committed baseline', () => {
  it('equals a fresh regeneration of the real tree (run: node lib/eslint-rules/generate-camp-literal-baseline.mjs)', () => {
    const committed = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'lib', 'eslint-rules', 'camp-literal-baseline.json'), 'utf-8'));
    expect(JSON.parse(JSON.stringify(buildBaseline(scanTree())))).toEqual(committed);
  }, 120_000);
});
