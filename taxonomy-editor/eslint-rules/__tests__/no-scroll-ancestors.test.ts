// Rule-level Gate Verification for local/no-scroll-ancestors (t/1689).
// invalid = scrollIntoView and focus() without preventScroll:true report (bootstrap mode, over baseline, unlisted file);
// valid = focus({ preventScroll: true }), a non-inline options argument and within-baseline files stay silent.
// A parity block proves the generator counts exactly what the rule reports, and that the committed baseline is current.
import { describe, it, expect, afterAll } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import rule, { PACKAGE_ROOT } from '../no-scroll-ancestors.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;
RuleTester.afterAll = afterAll;

const rt = new RuleTester({ languageOptions: { ecmaVersion: 2022, sourceType: 'module', parser: tseslint.parser } });
const FILE = 'src/renderer/some/file.ts';

// The real config wires the baseline as a path string, keyed relative to taxonomy-editor/: exercise that route against the committed file.
const BASELINE_PATH = 'eslint-rules/scroll-ancestors-baseline.json';
const { __meta__, ...COMMITTED } = JSON.parse(readFileSync(resolve(PACKAGE_ROOT, BASELINE_PATH), 'utf-8')) as Record<string, number> & { __meta__: unknown };
const [LISTED, LISTED_COUNT] = Object.entries(COMMITTED)[0];
const LISTED_FILE = resolve(PACKAGE_ROOT, LISTED);
const calls = (n: number) => Array.from({ length: n }, () => 'el.focus();').join(' ');

rt.run('no-scroll-ancestors', rule, {
  valid: [
    { code: 'el.focus({ preventScroll: true });', filename: FILE },
    { code: "el.focus({ 'preventScroll': true, focusVisible: true });", filename: FILE },
    { code: 'el.focus(opts);', filename: FILE },
    { code: 'scrollWithin(scroller, target);', filename: FILE },
    { code: 'focus();', filename: FILE }, // a bare function named focus is not an element method
    { code: 'el.scrollIntoView();', filename: FILE, options: [{ baseline: { [FILE]: 1 } }] },
    { code: 'a.focus(); b.scrollIntoView();', filename: FILE, options: [{ baseline: { [FILE]: 2 } }] },
    // string route (as the real config): a listed file is allowed exactly its committed count
    { code: calls(LISTED_COUNT), filename: LISTED_FILE, options: [{ baseline: BASELINE_PATH }] },
  ],
  invalid: [
    { code: 'el.scrollIntoView();', filename: FILE, errors: [{ messageId: 'scrollIntoView' }] },
    { code: "el.scrollIntoView({ block: 'center' });", filename: FILE, errors: [{ messageId: 'scrollIntoView' }] },
    { code: "el?.scrollIntoView?.({ block: 'nearest' });", filename: FILE, errors: [{ messageId: 'scrollIntoView' }] },
    { code: 'el.focus();', filename: FILE, errors: [{ messageId: 'focus' }] },
    { code: 'el.focus({});', filename: FILE, errors: [{ messageId: 'focus' }] },
    { code: 'el.focus({ preventScroll: false });', filename: FILE, errors: [{ messageId: 'focus' }] },
    { code: 'el.focus({ preventScroll });', filename: FILE, errors: [{ messageId: 'focus' }] },
    { code: "el['scrollIntoView']();", filename: FILE, errors: [{ messageId: 'scrollIntoView' }] },
    // over the baseline: every hit in the file reports
    { code: 'a.focus(); b.scrollIntoView();', filename: FILE, options: [{ baseline: { [FILE]: 1 } }], errors: [{ messageId: 'focus' }, { messageId: 'scrollIntoView' }] },
    // string route: one over the committed count reports every hit in the file; an unlisted file has 0
    { code: calls(LISTED_COUNT + 1), filename: LISTED_FILE, options: [{ baseline: BASELINE_PATH }], errors: Array.from({ length: LISTED_COUNT + 1 }, (_, i) => ({ messageId: 'focus' as const, line: 1, column: 1 + i * 'el.focus(); '.length })) },
    { code: 'el.focus();', filename: resolve(PACKAGE_ROOT, 'src/renderer/notListed.ts'), options: [{ baseline: BASELINE_PATH }], errors: [{ messageId: 'focus', line: 1, column: 1 }] },
    // a missing baseline path is reported on the file, never swallowed
    { code: 'el.focus();', filename: FILE, options: [{ baseline: 'eslint-rules/no-such-baseline.json' }], errors: [{ messageId: 'baselineLoadError', line: 1, column: 1 }] },
    // a computed key is not a verifiable preventScroll
    { code: 'el.focus({ [preventScroll]: true });', filename: FILE, errors: [{ messageId: 'focus' }] },
    // an unlisted file has an allowance of 0
    { code: 'el.focus();', filename: FILE, options: [{ baseline: { 'src/renderer/other.ts': 3 } }], errors: [{ messageId: 'focus' }] },
  ],
});

describe('the committed baseline', () => {
  // The check spawns node and parses ~1,500 renderer files: 1-3 s idle, over vitest's 5 s default under load.
  it('is current: the generator reproduces it from the tree', { timeout: 60_000 }, () => {
    const script = resolve(__dirname, '../generate-scroll-ancestors-baseline.mjs');
    const out = execFileSync(process.execPath, [script, '--check'], { cwd: resolve(__dirname, '../..'), encoding: 'utf-8' });
    expect(out).toMatch(/baseline is current/);
  });

  it('--check fails with the stale message when the baseline differs from the tree', { timeout: 60_000 }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'scroll-baseline-'));
    try {
      const stale = join(dir, 'stale.json');
      const edited = { __meta__, ...COMMITTED, [LISTED]: LISTED_COUNT + 1 };
      writeFileSync(stale, JSON.stringify(edited, null, 2) + '\n');
      const script = resolve(__dirname, '../generate-scroll-ancestors-baseline.mjs');
      let failure: { status?: number; stderr?: string } | null = null;
      try { execFileSync(process.execPath, [script, '--check', `--baseline=${stale}`], { cwd: PACKAGE_ROOT, encoding: 'utf-8', stdio: 'pipe' }); } catch (err) { failure = err as { status?: number; stderr?: string }; }
      expect(failure?.status).toBe(1);
      expect(failure?.stderr).toMatch(/stale/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
