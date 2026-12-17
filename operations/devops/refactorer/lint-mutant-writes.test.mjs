// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2363: the lint that flags a hand-made mutant script which writes a file without safe-mutant-write.mjs. Pure tests: file text in, verdict out; git is injected; nothing is written.
// Run: node --test operations/devops/refactorer/lint-mutant-writes.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codeOf, lintFile, lintFiles, filesToScan, main, EXEMPT_PATHS } from './lint-mutant-writes.mjs';

const JS_BAD = "import fs from 'node:fs';\nconst p = 'src/a.mjs';\nfs.writeFileSync(p, mutated);\nrun();\nfs.writeFileSync(p, original);\n";
const PS_BAD = "$p = 'tests/Pester.ps1'\n$mutantText = Get-Content $p -Raw\nSet-Content -LiteralPath $p -Value $mutantText\n& pwsh -File x.ps1\nSet-Content -LiteralPath $p -Value $orig\n";

test('FLAGS a JS or PowerShell script that says mutant, writes a file, and does not use the helper (the shape of t/2231 and t/2355)', () => {
  const a = lintFile('operations/devops/worker/scratch/t2120-mutants.mjs', JS_BAD);
  assert.equal(a.flagged, true); assert.match(a.reason, /does not use safe-mutant-write\.mjs/);
  assert.equal(lintFile('scratch/run.ps1', PS_BAD).flagged, true, 'the word is in the code, not only the path');
  assert.equal(lintFile('scratch/ps-mutants.ps1', 'Set-Content -Path $f -Value $x\n').flagged, true, 'the word is in the path');
  for (const w of ['fs.appendFileSync(f, x)', 'fs.copyFileSync(a, b)', 'fs.renameSync(a, b)', 'fs.rmSync(f)', 'fs.unlinkSync(f)', 'await fs.promises.writeFile(f, x)', 'fs.createWriteStream(f)']) assert.equal(lintFile('x-mutants.mjs', `${w};\n`).flagged, true, w);
  for (const w of ['Out-File $f', 'Add-Content $f $x', 'Remove-Item $f', 'Copy-Item $a $b', 'Move-Item $a $b', 'New-Item $f', '[System.IO.File]::WriteAllText($f, $x)', '[IO.File]::Delete($f)']) assert.equal(lintFile('x-mutants.ps1', `${w}\n`).flagged, true, w);
});

test('does NOT flag: a script that uses the helper, one that writes nothing, ordinary data-mutation code, comments only, tests, the helper itself, or a non-script', () => {
  assert.equal(lintFile('scratch/t-mutants.mjs', "import { withMutant } from '../safe-mutant-write.mjs';\nfs.writeFileSync(log, 'x');\n").flagged, false, 'uses the helper');
  assert.equal(lintFile('scratch/t-mutants.mjs', "const m = 'mutant';\nconsole.log(m);\n").flagged, false, 'writes nothing');
  assert.equal(lintFile('taxonomy-editor/src/server/storage/dataMutationCore.ts', 'export function applyMutation() { fs.writeFileSync(p, x); }\n').flagged, false, 'data mutation is not a mutant script');
  assert.equal(lintFile('scratch/a.mjs', '// this mutant script used fs.writeFileSync(p, x) once\nconsole.log(1);\n').flagged, false, 'a write named only in a comment');
  assert.equal(lintFile('scratch/a.ps1', '# mutant\n<#\nSet-Content $p $x mutant\n#>\nWrite-Host 1\n').flagged, false, 'comments and block comments');
  assert.equal(lintFile('operations/devops/refactorer/mutation.test.mjs', JS_BAD).flagged, false);
  assert.equal(lintFile('tests/MutantGuard.Tests.ps1', PS_BAD).flagged, false);
  assert.equal(lintFile('operations/devops/refactorer/safe-mutant-write.mjs', JS_BAD).flagged, false, 'the helper itself');
  assert.equal(lintFile('notes/mutants.md', JS_BAD).flagged, false); assert.equal(lintFile('data/mutants.json', JS_BAD).flagged, false);
});

test('an exemption needs a visible reason: `lint:mutant-write-ok <reason>` in the file, or a reviewed path in EXEMPT_PATHS; a marker with no reason does not count', () => {
  const ok = lintFile('scratch/t-mutants.mjs', `// lint:mutant-write-ok writes only its own report file, never a mutant\n${JS_BAD}`);
  assert.equal(ok.flagged, false); assert.match(ok.exempt, /^lint:mutant-write-ok: writes only its own report file/);
  assert.equal(lintFile('scratch/t-mutants.mjs', `// lint:mutant-write-ok\n${JS_BAD}`).flagged, true, 'no reason, still flagged');
  const d = lintFile('operations/devops/refactorer/drive.ps1', PS_BAD);
  assert.equal(d.flagged, false); assert.match(d.exempt, /the refactor driver/);
  assert.deepEqual(Object.keys(EXEMPT_PATHS), ['operations/devops/refactorer/drive.ps1']);
  assert.equal(lintFile('operations/devops/refactorer/other/drive.ps1', PS_BAD).flagged, true, 'only the exact path is exempt');
});

test('codeOf drops whole-line and block comments for both languages', () => {
  assert.equal(codeOf('a\n// b\n/* c\nd */\ne', false), 'a\ne');
  assert.equal(codeOf('a\n# b\n<# c\nd #>\ne', true), 'a\ne');
  assert.equal(codeOf('a\n/* one line */\nb', false), 'a\nb');
});

test('filesToScan: named files, base...HEAD added/modified files, all tracked files and untracked files, script extensions only, no duplicates', () => {
  const calls = [];
  const run = (root, args) => { calls.push(args.join(' ')); if (args[0] === 'diff') return ['a.mjs', 'notes.md', 'b.ps1']; if (args[0] === 'ls-files' && args[1] === '--others') return ['scratch/x-mutants.mjs', 'a.mjs']; if (args[0] === 'ls-files') return ['c.ts', 'd.json']; return []; };
  assert.deepEqual(filesToScan({ root: '.', files: ['z.mjs', 'z.txt'] }, run).sort(), ['z.mjs']);
  assert.deepEqual(filesToScan({ root: '.', base: 'origin/main', untracked: true }, run).sort(), ['a.mjs', 'b.ps1', 'scratch/x-mutants.mjs']);
  assert.deepEqual(filesToScan({ root: '.', all: true }, run).sort(), ['c.ts']);
  assert.ok(calls.includes('diff --name-only --diff-filter=AM origin/main...HEAD'));
});

test('lintFiles counts, collects flagged and exempt, and skips an unreadable file', () => {
  const texts = { 'a-mutants.mjs': JS_BAD, 'b.mjs': 'export const x = 1;\n', 'c-mutants.ps1': `# lint:mutant-write-ok report only\n${PS_BAD}` };
  const r = lintFiles({ root: '.', files: ['a-mutants.mjs', 'b.mjs', 'c-mutants.ps1', 'gone.mjs'], read: (f) => { if (!(f in texts)) throw new Error('ENOENT'); return texts[f]; } });
  assert.equal(r.scanned, 3); assert.deepEqual(r.flagged.map((x) => x.file), ['a-mutants.mjs']); assert.deepEqual(r.exempt.map((x) => x.file), ['c-mutants.ps1']);
});

test('main: exit 1 when something is flagged (with the way out), 0 when clean, 3 for a usage or git error; --base must be a ref name', () => {
  const out = []; const errs = [];
  const io = { log: (l) => out.push(l), err: (l) => errs.push(l) };
  const texts = { 'a-mutants.mjs': JS_BAD, 'ok.mjs': 'export const x = 1;\n' };
  const read = (f) => texts[f];
  const stub = { ...io, run: () => [], read };
  assert.equal(main(['--nope'], stub), 3); assert.equal(main([], stub), 3); assert.equal(main(['--base', '--evil'], stub), 3); assert.equal(main(['--base', 'a b'], stub), 3);
  assert.equal(main(['--base', 'main'], { ...io, run: () => { throw new Error('git diff failed: bad ref'); } }), 3);
  assert.match(errs.join('\n'), /git diff failed/);
  assert.equal(main(['a-mutants.mjs', 'ok.mjs'], stub), 1);
  assert.match(errs.join('\n'), /FLAGGED a-mutants\.mjs mentions mutant and writes a file but does not use safe-mutant-write\.mjs/); assert.match(errs.join('\n'), /withMutant\(\)/);
  assert.match(out.join('\n'), /2 script\(s\) scanned, 1 flagged/);
  out.length = 0;
  assert.equal(main(['ok.mjs'], stub), 0); assert.match(out.join('\n'), /1 script\(s\) scanned, 0 flagged/);
});

test('t/2374: the ok marker counts only on a COMMENT line; a read failure other than a deleted file is counted as unreadable, never a flag and never silent', () => {
  assert.equal(lintFile('scratch/t-mutants.mjs', `const m = 'lint:mutant-write-ok because I said so';\n${JS_BAD}`).flagged, true, 'a marker inside a string does not exempt');
  assert.equal(lintFile('scratch/t-mutants.mjs', `  // lint:mutant-write-ok indented comment reason\n${JS_BAD}`).flagged, false);
  assert.equal(lintFile('scratch/t-mutants.ps1', `  # lint:mutant-write-ok report only\n${PS_BAD}`).flagged, false);
  const r = lintFiles({ root: '.', files: ['a-mutants.mjs', 'denied.mjs', 'gone.mjs'], read: (f) => { if (f === 'denied.mjs') { const e = new Error('EACCES: permission denied'); e.code = 'EACCES'; throw e; } if (f === 'gone.mjs') { const e = new Error('ENOENT: no such file'); e.code = 'ENOENT'; throw e; } return JS_BAD; } });
  assert.deepEqual(r.unreadable.map((x) => x.file), ['denied.mjs'], 'a deleted file is not unreadable, a denied one is'); assert.equal(r.scanned, 1);
  const errs = []; const logs = [];
  const code = main(['denied.mjs'], { log: (l) => logs.push(l), err: (l) => errs.push(l), run: () => [], read: () => { const e = new Error('EACCES: permission denied'); e.code = 'EACCES'; throw e; } });
  assert.equal(code, 0, 'unreadable is not a flag'); assert.deepEqual(errs, ['WARN: lint-mutant-writes could not read denied.mjs (EACCES: permission denied); it was NOT linted']); assert.deepEqual(logs, ['lint-mutant-writes: 0 script(s) scanned, 0 flagged, 0 exempt, 1 unreadable (a heuristic: it only sees scripts that say "mutant")']);
});
