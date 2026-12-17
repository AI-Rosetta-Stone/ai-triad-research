// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2388 (t/2377 design B v4): the revision states, line-ending independence, the generator's command line and the module's fallbacks.
 * No repository and no real git: git is a fake `GitReader`, files are an in-memory map.
 */

import { describe, it, expect } from 'vitest';
import path from 'node:path';
import {
  computeBehaviourRevision,
  computeRevisionResult,
  normalizeFile,
  lfNormalize,
  runGenerator,
  generatedFileText,
  type GitReader,
} from './genBehaviourRevision.js';
import { resolveRevision, isModuleMissing, UNKNOWN_REVISION } from './behaviourRevision.js';
import { PLAIN_REVISION, REVISION_FORM, isPlainRevision } from './revisionForm.js';

const ROOT = path.resolve('/repo');
const abs = (rel: string) => path.join(ROOT, rel);
const A = 'lib/debate/a.ts';
const B = 'lib/debate/soul-docs/x.soul.json';
const SRC_A = 'export const a = 1;\n// a comment\nexport function f() {\n  return `line one\nline two`;\n}\n';
const SRC_B = '{ "b": 2, "a": [1, 2] }\n';

const store = (m: Record<string, string>) => (f: string) => {
  const rel = path.relative(ROOT, f).split(path.sep).join('/');
  if (!(rel in m)) throw new Error(`ENOENT ${rel}`);
  return m[rel];
};
const fakeGit = (head: Record<string, string> | null): GitReader => ({
  available: () => head !== null,
  show: (rel) => (head && rel in head ? head[rel] : null),
});
const files = [abs(A), abs(B)];

describe('line endings (TL t/2377#10): one value for LF, CRLF and mixed', () => {
  it('lfNormalize turns CRLF and a lone CR into LF and leaves LF alone', () => {
    expect(lfNormalize('a\r\nb\rc\nd')).toBe('a\nb\nc\nd');
  });
  it('the same TypeScript file with LF, CRLF and mixed endings hashes to ONE value, also when a template literal spans lines', () => {
    const lf = SRC_A;
    const crlf = SRC_A.replace(/\n/g, '\r\n');
    const mixed = SRC_A.replace(/\n/, '\r\n');
    const h = (t: string) => computeBehaviourRevision([abs(A)], store({ [A]: t }));
    expect(h(crlf)).toBe(h(lf));
    expect(h(mixed)).toBe(h(lf));
    expect(normalizeFile(A, crlf)).toBe(normalizeFile(A, lf));
  });
  it('a template literal that spans lines is normalised, so CRLF inside it does not change the value, but changing its text does', () => {
    const h = (t: string) => computeBehaviourRevision([abs(A)], store({ [A]: t }));
    expect(h('export const s = `x\r\ny`;')).toBe(h('export const s = `x\ny`;'));
    expect(h('export const s = `x\ny`;')).not.toBe(h('export const s = `x\nz`;'));
  });
  it('the same JSON file with LF and CRLF hashes to one value', () => {
    const h = (t: string) => computeBehaviourRevision([abs(B)], store({ [B]: t }));
    expect(h(SRC_B.replace(/\n/g, '\r\n'))).toBe(h(SRC_B));
  });
});

describe('revision states (t/2377 v4)', () => {
  const read = store({ [A]: SRC_A, [B]: SRC_B });
  const hexOf = computeBehaviourRevision(files, read);

  it('clean: every hashed file equals HEAD, the value is the plain 12 hex', () => {
    const r = computeRevisionResult({ files, repoRoot: ROOT, git: fakeGit({ [A]: SRC_A, [B]: SRC_B }), read });
    expect(r).toMatchObject({ revision: hexOf, hex: hexOf, state: 'clean', dirtyFiles: [] });
    expect(PLAIN_REVISION.test(r.revision)).toBe(true);
  });
  it('a pure line-ending difference between the working tree and HEAD is NOT dirty (autocrlf on Windows)', () => {
    const crlfWork = store({ [A]: SRC_A.replace(/\n/g, '\r\n'), [B]: SRC_B.replace(/\n/g, '\r\n') });
    const r = computeRevisionResult({ files, repoRoot: ROOT, git: fakeGit({ [A]: SRC_A, [B]: SRC_B }), read: crlfWork });
    expect(r.state).toBe('clean'); expect(r.revision).toBe(hexOf);
  });
  it('a comment-only edit is not dirty either (the revision does not move)', () => {
    const r = computeRevisionResult({ files, repoRoot: ROOT, git: fakeGit({ [A]: SRC_A.replace('a comment', 'another comment'), [B]: SRC_B }), read });
    expect(r.state).toBe('clean');
  });
  it('dirty: a changed hashed file gives <hex of the working-tree bytes>+dirty, naming the file', () => {
    const edited = store({ [A]: SRC_A.replace('= 1', '= 2'), [B]: SRC_B });
    const r = computeRevisionResult({ files, repoRoot: ROOT, git: fakeGit({ [A]: SRC_A, [B]: SRC_B }), read: edited });
    expect(r.state).toBe('dirty'); expect(r.dirtyFiles).toEqual([A]);
    expect(r.revision).toBe(`${computeBehaviourRevision(files, edited)}+dirty`);
    expect(r.revision.startsWith(hexOf)).toBe(false);
    expect(REVISION_FORM.test(r.revision)).toBe(true); expect(isPlainRevision(r.revision)).toBe(false);
  });
  it('two DIFFERENT dirty trees give two different values (never one constant label)', () => {
    const git = fakeGit({ [A]: SRC_A, [B]: SRC_B });
    const d1 = computeRevisionResult({ files, repoRoot: ROOT, git, read: store({ [A]: SRC_A.replace('= 1', '= 2'), [B]: SRC_B }) });
    const d2 = computeRevisionResult({ files, repoRoot: ROOT, git, read: store({ [A]: SRC_A.replace('= 1', '= 3'), [B]: SRC_B }) });
    expect([d1.state, d2.state]).toEqual(['dirty', 'dirty']); expect(d1.revision).not.toBe(d2.revision);
  });
  it('a hashed file that HEAD does not have (untracked) is dirty', () => {
    const r = computeRevisionResult({ files, repoRoot: ROOT, git: fakeGit({ [A]: SRC_A }), read });
    expect(r.state).toBe('dirty'); expect(r.dirtyFiles).toEqual([B]);
  });
  it('nogit: git unavailable gives <hex>+nogit, so it can never pass for a clean commit', () => {
    const r = computeRevisionResult({ files, repoRoot: ROOT, git: fakeGit(null), read });
    expect(r).toMatchObject({ revision: `${hexOf}+nogit`, state: 'nogit' }); expect(isPlainRevision(r.revision)).toBe(false);
  });
});

describe('the generator command line', () => {
  const read = store({ [A]: SRC_A, [B]: SRC_B });
  const hexOf = computeBehaviourRevision(files, read);
  const run = (argv: string[], over: Record<string, unknown> = {}) => {
    const out: string[] = []; const errs: string[] = []; const writes: Array<[string, string]> = [];
    const code = runGenerator(argv, { files, repoRoot: ROOT, read, git: fakeGit({ [A]: SRC_A, [B]: SRC_B }), write: (f, t) => writes.push([f, t]), log: (s) => out.push(s), err: (s) => errs.push(s), ...over });
    return { code, out, errs, writes };
  };

  it('NO FLAG is the commit-time run: it writes the PLAIN 12 hex even from a dirty tree, with or without git (what everyone runs before committing a hashed file, and during a merge-conflict resolution)', () => {
    const clean = run([]);
    expect(clean.code).toBe(0); expect(clean.writes).toHaveLength(1);
    expect(clean.writes[0][0].replace(/\\/g, '/')).toMatch(/calibrationLogger\/behaviourRevision\.generated\.ts$/);
    expect(clean.writes[0][1]).toBe(generatedFileText(hexOf, 2)); expect(clean.out[0]).toBe(`behaviour_revision: ${hexOf}`);
    const edited = store({ [A]: SRC_A.replace('= 1', '= 2'), [B]: SRC_B });
    const dirty = run([], { read: edited });
    expect(dirty.code).toBe(0); expect(dirty.writes[0][1]).toBe(generatedFileText(computeBehaviourRevision(files, edited), 2)); expect(dirty.writes[0][1]).not.toContain('+');
    const nogit = run([], { git: fakeGit(null) });
    expect(nogit.writes[0][1]).toBe(generatedFileText(hexOf, 2)); expect(nogit.out[0]).toBe(`behaviour_revision: ${hexOf}`);
  });
  it('--stamp (a local BUILD) writes the plain value on a clean tree and the +dirty or +nogit form otherwise', () => {
    const clean = run(['--stamp']);
    expect(clean.code).toBe(0); expect(clean.writes[0][1]).toBe(generatedFileText(hexOf, 2)); expect(clean.out[0]).toBe(`behaviour_revision: ${hexOf}`);
    const nogit = run(['--stamp'], { git: fakeGit(null) });
    expect(nogit.code).toBe(0); expect(nogit.writes[0][1]).toContain(`'${hexOf}+nogit'`); expect(nogit.out[0]).toContain('a local run, never a CI or prod value');
    const edited = store({ [A]: SRC_A.replace('= 1', '= 2'), [B]: SRC_B });
    expect(run(['--stamp'], { read: edited }).writes[0][1]).toContain('+dirty');
  });
  it('--print prints the 12 hex of a clean tree and writes nothing; a dirty or git-less tree is exit 1', () => {
    const ok = run(['--print']);
    expect(ok.code).toBe(0); expect(ok.out).toEqual([hexOf]); expect(ok.writes).toEqual([]);
    const dirty = run(['--print'], { read: store({ [A]: SRC_A.replace('= 1', '= 2'), [B]: SRC_B }) });
    expect(dirty.code).toBe(1); expect(dirty.errs[0]).toMatch(/the tree is dirty \(lib\/debate\/a\.ts\)/); expect(dirty.writes).toEqual([]);
    const nogit = run(['--print'], { git: fakeGit(null) });
    expect(nogit.code).toBe(1); expect(nogit.errs[0]).toMatch(/the tree is nogit/);
  });
  it('--expect: a matching 12 hex writes the plain value and NEVER touches git (the Docker stage has no .git)', () => {
    const noGit: GitReader = { available: () => { throw new Error('git must not be used'); }, show: () => { throw new Error('git must not be used'); } };
    const r = run(['--expect', hexOf], { git: noGit });
    expect(r.code).toBe(0); expect(r.writes[0][1]).toContain(`'${hexOf}'`); expect(r.out[0]).toBe(`behaviour_revision: ${hexOf} (matches the build arg)`);
  });
  it('--expect REFUSES, writing nothing: a mismatch, a missing or empty value, a +dirty or +nogit value, a short one', () => {
    const wrong = 'f'.repeat(12) === hexOf ? '0'.repeat(12) : 'f'.repeat(12);
    const mismatch = run(['--expect', wrong]);
    expect(mismatch.code).toBe(1); expect(mismatch.errs[0]).toContain(`the build arg says ${wrong} but the bytes in this build hash to ${hexOf}`);
    for (const argv of [['--expect'], ['--expect', ''], ['--expect', `${hexOf}+dirty`], ['--expect', `${hexOf}+nogit`], ['--expect', 'unknown'], ['--expect', hexOf.slice(0, 8)], ['--expect', hexOf.toUpperCase()]]) {
      const r = run(argv);
      expect(r.code, JSON.stringify(argv)).toBe(1); expect(r.writes, JSON.stringify(argv)).toEqual([]);
    }
    expect(run(['--expect']).errs[0]).toContain('missing or empty');
  });
  it('a failure (an unreadable file, invalid JSON) exits 1 with the actionable text and writes nothing', () => {
    const r = run([], { read: (f: string) => { if (f.endsWith('a.ts')) throw new Error('EACCES a.ts'); return SRC_B; } });
    expect(r.code).toBe(1); expect(r.writes).toEqual([]); expect(r.errs[0]).toMatch(/^Goal: compute behaviour_revision\nProblem: computing the revision failed: EACCES a\.ts\nLocation: .*genBehaviourRevision\.ts\nNext Steps:/);
    const bad = run([], { read: store({ [A]: SRC_A, [B]: '{ not json' }) });
    expect(bad.code).toBe(1); expect(bad.writes).toEqual([]);
  });
  it('an unknown argument exits 1', () => {
    expect(run(['--nope']).code).toBe(1);
  });
});

describe('behaviourRevision.ts: where the value comes from', () => {
  const HEX = 'abcdef012345';
  const mk = (over: Partial<Parameters<typeof resolveRevision>[0]> = {}) => {
    const warns: string[] = [];
    return { warns, deps: { loadGenerated: async () => HEX, compute: async () => { throw new Error('compute must not run'); }, warn: (m: string) => warns.push(m), ...over } };
  };
  const missing = () => Object.assign(new Error('Cannot find module ./behaviourRevision.generated.js'), { code: 'ERR_MODULE_NOT_FOUND' });

  it('the generated file wins, and the computation never runs', async () => {
    const { deps, warns } = mk();
    expect(await resolveRevision(deps)).toBe(HEX); expect(warns).toEqual([]);
  });
  it('no generated file: the value is computed from the sources (plain, +dirty or +nogit)', async () => {
    for (const v of [HEX, `${HEX}+dirty`, `${HEX}+nogit`]) {
      const { deps, warns } = mk({ loadGenerated: async () => { throw missing(); }, compute: async () => v });
      expect(await resolveRevision(deps)).toBe(v); expect(warns).toEqual([]);
    }
  });
  it("neither works: the literal 'unknown' and ONE WARN naming the cause, never a made-up hex", async () => {
    const { deps, warns } = mk({ loadGenerated: async () => { throw missing(); }, compute: async () => { throw new Error('EACCES soul-docs/x.soul.json'); } });
    expect(await resolveRevision(deps)).toBe(UNKNOWN_REVISION); expect(UNKNOWN_REVISION).toBe('unknown');
    expect(warns).toHaveLength(1); expect(warns[0]).toContain('computing it from the sources failed (EACCES soul-docs/x.soul.json)');
  });
  it("a generated file that exists but is broken is 'unknown' with a WARN, and the sources are NOT used to paper over it", async () => {
    const { deps, warns } = mk({ loadGenerated: async () => { throw new SyntaxError('Unexpected token'); } });
    expect(await resolveRevision(deps)).toBe('unknown'); expect(warns[0]).toContain('could not be loaded (Unexpected token)');
    const bad = mk({ loadGenerated: async () => 'dev' });
    expect(await resolveRevision(bad.deps)).toBe('unknown'); expect(bad.warns[0]).toContain('"dev", which is not 12 hex');
  });
  it('a computation that returns a malformed value is unknown too', async () => {
    const { deps, warns } = mk({ loadGenerated: async () => { throw missing(); }, compute: async () => 'abc' });
    expect(await resolveRevision(deps)).toBe('unknown'); expect(warns[0]).toContain('"abc", which is not 12 hex');
  });
  it('isModuleMissing knows the node, vite-node and vitest "missing" errors and nothing else', () => {
    expect(isModuleMissing(Object.assign(new Error('x'), { code: 'ERR_MODULE_NOT_FOUND' }))).toBe(true);
    expect(isModuleMissing(new Error('Failed to load url ./x.js (resolved id: ./x.js). Does the file exist?'))).toBe(true);
    expect(isModuleMissing(new Error('Cannot find module ./x'))).toBe(true);
    expect(isModuleMissing(new SyntaxError('Unexpected token'))).toBe(false); expect(isModuleMissing(null)).toBe(false);
  });
});

describe('the module in this checkout', () => {
  it('exports a value of an allowed form (the committed generated file is still present until the build wiring, t/2390)', async () => {
    const m = await import('./behaviourRevision.js');
    expect(m.BEHAVIOUR_REVISION === 'unknown' || REVISION_FORM.test(m.BEHAVIOUR_REVISION)).toBe(true);
    const { BEHAVIOUR_REVISION: committed } = await import('./behaviourRevision.generated.js');
    expect(m.BEHAVIOUR_REVISION).toBe(committed);
  });
});

describe('defaultGit against a real repository (t/2388): the reader the generator really uses', () => {
  it('available() is true in a repository and false outside one; show() returns HEAD blob text, or null when HEAD lacks the file', async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { spawnSync } = await import('node:child_process');
    const { defaultGit } = await import('./genBehaviourRevision.js');
    const dir = mkdtempSync(path.join(tmpdir(), 'br-git-'));
    const outside = mkdtempSync(path.join(tmpdir(), 'br-nogit-'));
    try {
      const g = (...a: string[]) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { windowsHide: true, encoding: 'utf8' });
      expect(g('init', '-q').status).toBe(0);
      writeFileSync(path.join(dir, 'a.ts'), 'export const a = 1;\n');
      expect(g('add', 'a.ts').status).toBe(0);
      expect(g('commit', '-q', '-m', 'base').status).toBe(0);
      const git = defaultGit(dir);
      expect(git.available()).toBe(true);
      expect(git.show('a.ts')).toBe('export const a = 1;\n');
      expect(git.show('missing.ts')).toBeNull();
      expect(defaultGit(path.join(outside, 'no-such-dir')).available()).toBe(false);
      expect(defaultGit(path.join(outside, 'no-such-dir')).show('a.ts')).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe('the generator refusal texts (t/2388): each says what to do', () => {
  const read = store({ [A]: SRC_A, [B]: SRC_B });
  const run = (argv: string[]) => {
    const errs: string[] = []; const writes: Array<[string, string]> = [];
    const code = runGenerator(argv, { files, repoRoot: ROOT, read, git: fakeGit({ [A]: SRC_A, [B]: SRC_B }), write: (f, t) => writes.push([f, t]), log: () => {}, err: (s) => errs.push(s) });
    return { code, errs: errs.join('\n'), writes };
  };
  it('an unknown argument names the three valid forms', () => {
    const r = run(['--nope']); expect(r.code).toBe(1);
    expect(r.errs).toContain('Problem: unknown argument "--nope"'); expect(r.errs).toContain('  - Use no flag, --stamp, --print, or --expect <12 hex>');
  });
  it('a missing --expect value says how CI gets one; a malformed one says only plain revisions ship; a mismatch says rebuild from the clean checkout', () => {
    expect(run(['--expect']).errs).toContain('  - CI computes it on its clean checkout (`gen:behaviour-revision -- --print`) and passes --build-arg BEHAVIOUR_REVISION=<12 hex>');
    const bad = run(['--expect', 'abc']);
    expect(bad.errs).toContain('Problem: --expect "abc" is not exactly 12 lowercase hex'); expect(bad.errs).toContain('  - A shipped build accepts only a plain revision: no +dirty, no +nogit, no unknown');
    const wrong = run(['--expect', computeBehaviourRevision(files, read) === 'f'.repeat(12) ? '0'.repeat(12) : 'f'.repeat(12)]);
    expect(wrong.errs).toContain('  - The image is being built from different files than the checkout CI computed the value on'); expect(wrong.errs).toContain('  - Do not override: rebuild from the clean checkout');
  });
  it('--expect writes behaviourRevision.generated.ts, and --print on a dirty tree names the files', () => {
    const ok = run(['--expect', computeBehaviourRevision(files, read)]);
    expect(ok.code).toBe(0); expect(path.basename(ok.writes[0][0])).toBe('behaviourRevision.generated.ts');
    const errs: string[] = [];
    runGenerator(['--print'], { files, repoRoot: ROOT, read: store({ [A]: SRC_A.replace('= 1', '= 2'), [B]: SRC_B }), git: fakeGit({ [A]: SRC_A, [B]: SRC_B }), write: () => {}, log: () => {}, err: (s) => errs.push(s) });
    expect(errs.join('\n')).toContain('Problem: the tree is dirty (lib/debate/a.ts):');
  });
});

describe('one git spawn for all files (t/2388 review note 1)', () => {
  it('parseCatFileBatch reads blobs of any size, null for a missing name and for a non-blob', async () => {
    const { parseCatFileBatch } = await import('./genBehaviourRevision.js');
    const oid = 'a'.repeat(40);
    const buf = Buffer.concat([
      Buffer.from(`${oid} blob 5\nhello\n`), Buffer.from('HEAD:gone missing\n'), Buffer.from(`${oid} tree 3\nabc\n`), Buffer.from(`${oid} blob 0\n\n`),
    ]);
    expect(parseCatFileBatch(buf, 4)).toEqual(['hello', null, null, '']);
    expect(() => parseCatFileBatch(Buffer.from(''), 1)).toThrow('ended early');
  });
  it('showMany on a real repository returns HEAD text per path in order, and null where HEAD lacks the file', async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { spawnSync } = await import('node:child_process');
    const { defaultGit } = await import('./genBehaviourRevision.js');
    const dir = mkdtempSync(path.join(tmpdir(), 'br-many-'));
    try {
      const g = (...a: string[]) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { windowsHide: true, encoding: 'utf8' });
      g('init', '-q'); writeFileSync(path.join(dir, 'a.ts'), 'one\n'); writeFileSync(path.join(dir, 'b.ts'), 'two\r\nlines\n'); g('add', '.'); expect(g('commit', '-q', '-m', 'x').status).toBe(0);
      const many = defaultGit(dir).showMany!;
      expect(many(['b.ts', 'nope.ts', 'a.ts'])).toEqual([expect.stringContaining('two'), null, 'one\n']);
      expect(many([])).toEqual([]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it('computeRevisionResult uses showMany when the reader has it, and gives the same result as show', () => {
    const read = store({ [A]: SRC_A, [B]: SRC_B });
    const calls: string[] = [];
    const many: GitReader = { available: () => true, show: () => { throw new Error('show must not be used'); }, showMany: (rels) => { calls.push(rels.join(',')); return rels.map(r => ({ [A]: SRC_A, [B]: SRC_B } as Record<string, string>)[r] ?? null); } };
    const a = computeRevisionResult({ files, repoRoot: ROOT, git: many, read });
    const b = computeRevisionResult({ files, repoRoot: ROOT, git: fakeGit({ [A]: SRC_A, [B]: SRC_B }), read });
    expect(a).toEqual(b); expect(calls).toEqual([`${A},${B}`.split(',').sort().join(',')]);
  });
  it('isModuleMissing matches only the module-not-found shapes: a message that merely says "does not exist" is a real error', () => {
    expect(isModuleMissing(new Error('Cannot find module ./x'))).toBe(true);
    expect(isModuleMissing(new Error('Failed to load url ./x.js (resolved id: ./x.js). Does the file exist?'))).toBe(true);
    expect(isModuleMissing(new Error('Cannot read properties of undefined: key does not exist'))).toBe(false);
    expect(isModuleMissing(new Error('the thing inside the generated file does not exist'))).toBe(false);
  });
});
