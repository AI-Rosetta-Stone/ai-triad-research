// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2371: the reviewed-list prune of refs/remotes/pr/*. The delete tests run against a REAL scratch git repo made inside this worktree (never os.tmpdir() or C:\tmp) and removed after;
// GitHub's answers (open PRs, refs/pull/N/head) are injected, so nothing here touches the network or the shared clone.
// Run: node --test operations/devops/ref-prune/pr-refs-prune.test.mjs
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { classify, formatList, parseList, buildList, applyList, readRefs, readOpenPrs, readRemoteHeads, validateEntries, CHUNK, LIST_MAGIC } from './pr-refs-prune.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const made = [];
afterEach(() => { while (made.length) fs.rmSync(made.pop(), { recursive: true, force: true }); });

/** A scratch repo with `n` distinct commits; `git(args, input)` runs in it. */
function repo(n = 4) {
  const dir = fs.mkdtempSync(path.join(here, '.t2371-tmp-')); made.push(dir);
  const git = (args, input) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] });
  git(['init', '-q', '-b', 'main']);
  const shas = [];
  for (let i = 0; i < n; i++) { git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', `c${i}`]); shas.push(git(['rev-parse', 'HEAD']).trim()); }
  return { dir, git, shas, setRef: (name, sha) => git(['update-ref', name, sha]), has: (name) => { try { git(['rev-parse', '-q', '--verify', name]); return true; } catch { return false; } } };
}
const S = (c) => c.repeat(40);

test('classify: every bucket, and only an exact-digits ref of a NOT-open PR whose sha equals GitHub\'s head is deletable', () => {
  const refs = [
    { name: 'refs/remotes/pr/100', sha: S('a') },     // closed, sha == head          -> delete
    { name: 'refs/remotes/pr/101', sha: S('b') },     // open                         -> keep (open)
    { name: 'refs/remotes/pr/102', sha: S('c') },     // closed, sha differs          -> keep (shaDiffers)
    { name: 'refs/remotes/pr/103', sha: S('d') },     // no GitHub head               -> keep (noRemoteHead)
    { name: 'refs/remotes/pr/3300b', sha: S('e') },   // suffixed                     -> keep (suffixed), never matched by the number 3300
    { name: 'refs/remotes/pr/12-v2', sha: S('f') },
    { name: 'refs/remotes/pr/7new', sha: S('a') },
    { name: 'refs/remotes/pr/', sha: S('a') },
    { name: 'refs/heads/main', sha: S('a') },         // outside the prefix           -> keep (other)
    { name: 'refs/remotes/pr/0105', sha: S('a') },    // leading zero is not the PR number 105's ref: suffixed bucket? it matches \\d+ so it is checked by number
  ];
  const remoteHeads = new Map([[100, S('a')], [101, S('b')], [102, S('x')], [105, S('a')]]);
  const c = classify({ refs, remoteHeads, openPrs: new Set([101]) });
  assert.deepEqual(c.del.map((d) => d.name), ['refs/remotes/pr/100', 'refs/remotes/pr/0105'].sort((a, b) => Number(a.split('/').pop()) - Number(b.split('/').pop())));
  assert.deepEqual(c.keep.open.map((r) => r.name), ['refs/remotes/pr/101']);
  assert.deepEqual(c.keep.shaDiffers.map((r) => r.name), ['refs/remotes/pr/102']);
  assert.deepEqual(c.keep.noRemoteHead.map((r) => r.name), ['refs/remotes/pr/103']);
  assert.deepEqual(c.keep.suffixed.map((r) => r.name).sort(), ['refs/remotes/pr/', 'refs/remotes/pr/12-v2', 'refs/remotes/pr/3300b', 'refs/remotes/pr/7new']);
  assert.deepEqual(c.keep.other.map((r) => r.name), ['refs/heads/main']);
});

test('the LIST round-trips, and parseList refuses every tampering (bad magic, off-pattern names, suffixed names, bad sha, number mismatch, duplicates, a wrong count)', () => {
  const del = [{ name: 'refs/remotes/pr/100', sha: S('a'), pr: 100 }, { name: 'refs/remotes/pr/200', sha: S('b'), pr: 200 }];
  const text = formatList({ del, generatedAt: '2026-12-16T00:00:00Z', repo: 'o/r', summary: { open: 1 } });
  assert.deepEqual(parseList(text), del);
  const bad = (t, re) => assert.throws(() => parseList(t), (e) => e.actionable === true && re.test(e.message), t.slice(0, 80));
  bad(text.replace(LIST_MAGIC, '# something else'), /first line/);
  bad(text.replace('refs/remotes/pr/200', 'refs/heads/main'), /not "refs\/remotes\/pr/);
  bad(text.replace('refs/remotes/pr/200\t' + S('b') + '\t200', 'refs/remotes/pr/3300b\t' + S('b') + '\t3300'), /not "refs\/remotes\/pr/);
  bad(text.replace(S('b'), 'zz'), /not "refs\/remotes\/pr/);
  bad(text.replace('\t200\n', '\t201\n'), /not "refs\/remotes\/pr/);
  bad(text.replace('# count 2', '# count 3'), /header says 3/);
  bad(text.replace('refs/remotes/pr/200\t' + S('b') + '\t200', 'refs/remotes/pr/100\t' + S('a') + '\t100'), /listed twice/);
  bad(text.replace('# count 2\n', ''), /no "# count N"/);
  bad(text.replace('refs/remotes/pr/100\t' + S('a') + '\t100', 'refs/remotes/pr/0100\t' + S('a') + '\t0100'), /not "refs\/remotes\/pr/);
});

function fixture() {
  const r = repo(6);
  r.setRef('refs/remotes/pr/100', r.shas[0]);   // closed, head matches   -> deletable
  r.setRef('refs/remotes/pr/200', r.shas[1]);   // closed, head matches   -> deletable
  r.setRef('refs/remotes/pr/300', r.shas[2]);   // open                   -> kept
  r.setRef('refs/remotes/pr/400', r.shas[3]);   // closed, head differs   -> kept
  r.setRef('refs/remotes/pr/3300b', r.shas[4]); // suffixed               -> kept
  r.setRef('refs/remotes/other/x', r.shas[5]);  // another namespace      -> untouched
  const remoteHeads = new Map([[100, r.shas[0]], [200, r.shas[1]], [300, r.shas[2]], [400, r.shas[5]]]);
  const deps = (over = {}) => ({ git: r.git, remoteHeads: () => remoteHeads, openPrs: () => new Set([300]), repo: 'o/r', ...over });
  return { r, remoteHeads, deps };
}

test('buildList over a real repo: exactly the two deletable names, the rest reported by bucket', () => {
  const { deps } = fixture();
  const b = buildList({ ...deps(), now: () => new Date('2026-12-16T00:00:00Z') });
  assert.deepEqual(b.del.map((d) => d.name), ['refs/remotes/pr/100', 'refs/remotes/pr/200']);
  assert.deepEqual(b.summary, { open: 1, suffixed: 1, shaDiffers: 1, noRemoteHead: 0, other: 0 });
  assert.match(b.text, /# count 2/);
});

test('apply is a DRY RUN by default: nothing is deleted and no record is written', () => {
  const { r, deps } = fixture();
  const list = buildList(deps()).text; const rec = path.join(r.dir, 'record.tsv');
  const out = applyList(list, { ...deps(), record: rec, log: () => {} });
  assert.equal(out.dryRun, true); assert.equal(out.would, 2);
  assert.equal(readRefs(r.git).length, 5); assert.equal(fs.existsSync(rec), false);
});

test('apply --apply deletes EXACTLY the listed refs, writes name+sha to the record first, leaves every other ref alone, and checks before-after', () => {
  const { r, deps } = fixture();
  const list = buildList(deps()).text; const rec = path.join(r.dir, 'record.tsv');
  const out = applyList(list, { ...deps(), apply: true, record: rec, log: () => {} });
  assert.deepEqual([out.before, out.after, out.deleted], [5, 3, 2]);
  assert.equal(r.has('refs/remotes/pr/100'), false); assert.equal(r.has('refs/remotes/pr/200'), false);
  for (const keep of ['refs/remotes/pr/300', 'refs/remotes/pr/400', 'refs/remotes/pr/3300b', 'refs/remotes/other/x', 'refs/heads/main']) assert.equal(r.has(keep), true, keep);
  const text = fs.readFileSync(rec, 'utf8');
  assert.match(text, new RegExp(`refs/remotes/pr/100\\t${r.shas[0]}`)); assert.match(text, new RegExp(`refs/remotes/pr/200\\t${r.shas[1]}`));
  assert.doesNotMatch(text, /refs\/remotes\/pr\/300/);
  assert.equal(r.git(['cat-file', '-t', r.shas[0]]).trim(), 'commit', 'the objects are untouched (no gc, no prune)');
});

test('a STALE list aborts BEFORE deleting anything: a ref that moved, a PR that reopened, a head that changed, a ref that is gone, an off-pattern name', () => {
  const stale = (mutateLive, re) => {
    const { r, deps } = fixture();
    const list = buildList(deps()).text; const rec = path.join(r.dir, 'record.tsv');
    const d = mutateLive(r, deps());
    const countBefore = readRefs(r.git).length;
    assert.throws(() => applyList(list, { ...d, apply: true, record: rec, log: () => {} }), (e) => e.actionable === true && /NOTHING was deleted/.test(e.message) && re.test(e.message));
    assert.equal(readRefs(r.git).length, countBefore, 'nothing deleted'); assert.equal(fs.existsSync(rec), false, 'no record written');
  };
  stale((r, d) => { r.setRef('refs/remotes/pr/100', r.shas[5]); return d; }, /the ref moved/);
  stale((r, d) => ({ ...d, openPrs: () => new Set([300, 200]) }), /PR 200 is open now/);
  stale((r, d) => ({ ...d, remoteHeads: () => new Map([[100, r.shas[0]], [200, r.shas[5]]]) }), /GitHub's head for PR 200/);
  stale((r, d) => { r.git(['update-ref', '-d', 'refs/remotes/pr/200']); return d; }, /no longer exists/);
  stale((r, d) => ({ ...d, remoteHeads: () => new Map([[100, r.shas[0]]]) }), /GitHub's head for PR 200 is absent/);
  const { r, deps } = fixture();
  const forged = formatList({ del: [{ name: 'refs/heads/main', sha: r.shas[5], pr: 1 }], generatedAt: 'x', repo: 'o/r', summary: {} });
  assert.throws(() => applyList(forged, { ...deps(), apply: true, record: path.join(r.dir, 'rec'), log: () => {} }), /not "refs\/remotes\/pr/);
  assert.equal(r.has('refs/heads/main'), true);
});

test('--apply without a record file refuses (the record is the way back), and a failed old-value check inside a chunk deletes nothing of that chunk', () => {
  const { r, deps } = fixture();
  const list = buildList(deps()).text;
  assert.throws(() => applyList(list, { ...deps(), apply: true, record: null, log: () => {} }), /--record <file> is required/);
  assert.equal(readRefs(r.git).length, 5);
  // a ref moves AFTER validation, before the delete: git's old-value check fails and the whole chunk is refused
  const racing = (args, input) => { if (args[0] === 'update-ref') r.setRef('refs/remotes/pr/200', r.shas[5]); return r.git(args, input); };
  assert.throws(() => applyList(list, { ...deps({ git: racing }), apply: true, record: path.join(r.dir, 'record.tsv'), log: () => {} }));
  assert.equal(r.has('refs/remotes/pr/100'), true, 'the transaction is all-or-nothing');
  assert.equal(r.has('refs/remotes/pr/200'), true);
});

test('a chunked delete (more than CHUNK refs) removes every listed ref and the count check passes', () => {
  const r = repo(2);
  const n = CHUNK * 2 + 37;
  r.git(['update-ref', '--stdin'], Array.from({ length: n }, (_, i) => `create refs/remotes/pr/${1000 + i} ${r.shas[0]}`).join('\n') + '\n');
  const heads = new Map(Array.from({ length: n }, (_, i) => [1000 + i, r.shas[0]]));
  const d = { git: r.git, remoteHeads: () => heads, openPrs: () => new Set(), repo: 'o/r' };
  const out = applyList(buildList(d).text, { ...d, apply: true, record: path.join(r.dir, 'record.tsv'), log: () => {} });
  assert.deepEqual([out.before, out.after, out.deleted], [n, 0, n]);
  assert.equal(fs.readFileSync(path.join(r.dir, 'record.tsv'), 'utf8').split('\n').filter((l) => l.startsWith('refs/')).length, n);
});

test('a failed or cut read is an ERROR, never "nothing is open" or "no PR has a head"', () => {
  assert.throws(() => readOpenPrs('o/r', () => { throw new Error('gh: HTTP 502'); }), /HTTP 502/);
  assert.throws(() => readOpenPrs('o/r', () => 'not json'));
  assert.throws(() => readOpenPrs('o/r', () => JSON.stringify(Array.from({ length: 1000 }, (_, i) => ({ number: i })))), /its limit/);
  assert.deepEqual([...readOpenPrs('o/r', () => '[{"number":5},{"number":9}]')], [5, 9]);
  assert.throws(() => readRemoteHeads(() => `${S('a')}\trefs/pull/1/head\n`), (e) => e.actionable === true && /returned only 1 heads/.test(e.message));
  assert.throws(() => readRemoteHeads(() => { throw new Error('network'); }), /network/);
  const many = Array.from({ length: 150 }, (_, i) => `${S('a')}\trefs/pull/${i + 1}/head\n${S('b')}\trefs/pull/${i + 1}/merge`).join('\n');
  assert.equal(readRemoteHeads(() => many).size, 150, 'only /head lines count, never /merge');
});

test('validateEntries: a clean list has no problems', () => {
  const { r, deps } = fixture();
  const b = buildList(deps());
  assert.deepEqual(validateEntries(parseList(b.text), { refs: readRefs(r.git), remoteHeads: deps().remoteHeads(), openPrs: deps().openPrs() }), []);
});
