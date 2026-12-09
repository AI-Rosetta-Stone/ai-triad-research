// Rule-level Gate Verification for local/no-scroll-ancestors (t/1689).
// invalid = scrollIntoView and focus() without preventScroll:true report (bootstrap mode, over baseline, unlisted file);
// valid = focus({ preventScroll: true }), a non-inline options argument and within-baseline files stay silent.
// A parity block proves the generator counts exactly what the rule reports, and that the committed baseline is current.
import { describe, it, expect, afterAll } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import rule from '../no-scroll-ancestors.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;
RuleTester.afterAll = afterAll;

const rt = new RuleTester({ languageOptions: { ecmaVersion: 2022, sourceType: 'module', parser: tseslint.parser } });
const FILE = 'src/renderer/some/file.ts';

rt.run('no-scroll-ancestors', rule, {
  valid: [
    { code: 'el.focus({ preventScroll: true });', filename: FILE },
    { code: "el.focus({ 'preventScroll': true, focusVisible: true });", filename: FILE },
    { code: 'el.focus(opts);', filename: FILE },
    { code: 'scrollWithin(scroller, target);', filename: FILE },
    { code: 'focus();', filename: FILE }, // a bare function named focus is not an element method
    { code: 'el.scrollIntoView();', filename: FILE, options: [{ baseline: { [FILE]: 1 } }] },
    { code: 'a.focus(); b.scrollIntoView();', filename: FILE, options: [{ baseline: { [FILE]: 2 } }] },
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
    // an unlisted file has an allowance of 0
    { code: 'el.focus();', filename: FILE, options: [{ baseline: { 'src/renderer/other.ts': 3 } }], errors: [{ messageId: 'focus' }] },
  ],
});

describe('the committed baseline', () => {
  it('is current: the generator reproduces it from the tree', () => {
    const script = resolve(__dirname, '../generate-scroll-ancestors-baseline.mjs');
    const out = execFileSync(process.execPath, [script, '--check'], { cwd: resolve(__dirname, '../..'), encoding: 'utf-8' });
    expect(out).toMatch(/baseline is current/);
  });
});
