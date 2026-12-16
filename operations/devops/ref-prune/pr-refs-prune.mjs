// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2371 (Lead p/233#1601, t/2165#18; Security's conditions t/2165#6 point 2): prune the NOT-OPEN `refs/remotes/pr/*` refs of the shared clone. The PR doctor's wrapper timed out
// because git's post-fetch connectivity check walks EVERY ref (13,505; 4,732 of them refs/remotes/pr/*). These refs are local-only copies of PR heads: GitHub keeps `refs/pull/N/head`.
//
//   node pr-refs-prune.mjs list  --out <file> [--repo owner/repo]        read-only: writes the reviewed LIST (and a bucket summary to stdout)
//   node pr-refs-prune.mjs apply --list <file> [--record <file>] [--apply]   dry-run unless --apply
//
// A ref is in the LIST only if ALL hold: its name is exactly `refs/remotes/pr/<digits>` (a suffixed name such as 3300b, 12-v2 or 7new is NOT matched by its number: it may hold other
// work), PR <digits> is not open, GitHub has a `refs/pull/<digits>/head`, and our local sha EQUALS that head (so nothing local-only is lost). Everything else is reported by bucket and kept.
// `apply` is stricter than the list: it re-reads every input, and if ANY entry is no longer valid (the ref moved, the PR reopened, the head changed, the name is off-pattern) it
// aborts BEFORE deleting anything (the list is stale: regenerate and have it read again). It writes name+sha of every entry to the RECORD file before the first delete, deletes
// with `git update-ref --stdin` (`delete <name> <old sha>`, the old value verified by git), and requires count(before) - count(after) == deleted. Never a pattern delete.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const PREFIX = 'refs/remotes/pr/';
export const NAME_RE = /^refs\/remotes\/pr\/(\d+)$/;
const SHA_RE = /^[0-9a-f]{40}$/;
export const LIST_MAGIC = '# pr-refs-prune list v1';
export const CHUNK = 250;
const LOCATION = 'operations/devops/ref-prune/pr-refs-prune.mjs';

export function actionable({ goal, problem, nextSteps }) {
  const e = new Error(`Goal: ${goal}\nProblem: ${problem}\nLocation: ${LOCATION}\nNext Steps:\n${nextSteps.map((s) => `  - ${s}`).join('\n')}`);
  e.actionable = true;
  return e;
}

/**
 * PURE. Bucket every ref of refs/remotes/pr/*. `refs`: [{ name, sha }]; `remoteHeads`: Map<number, sha> (GitHub's refs/pull/N/head); `openPrs`: Set<number>.
 * Returns { del: [{ name, sha, pr }], keep: { open, suffixed, shaDiffers, noRemoteHead, other } } (each keep bucket: [{ name, sha, pr? }]).
 */
export function classify({ refs, remoteHeads, openPrs }) {
  const del = [];
  const keep = { open: [], suffixed: [], shaDiffers: [], noRemoteHead: [], other: [] };
  for (const r of refs) {
    if (!String(r.name).startsWith(PREFIX)) { keep.other.push(r); continue; }
    const m = NAME_RE.exec(r.name);
    if (!m) { keep.suffixed.push(r); continue; }
    const pr = Number(m[1]);
    if (openPrs.has(pr)) { keep.open.push({ ...r, pr }); continue; }
    const head = remoteHeads.get(pr);
    if (!head) { keep.noRemoteHead.push({ ...r, pr }); continue; }
    if (head !== r.sha) { keep.shaDiffers.push({ ...r, pr }); continue; }
    del.push({ name: r.name, sha: r.sha, pr });
  }
  del.sort((a, b) => a.pr - b.pr);
  return { del, keep };
}

/** PURE. The LIST file text. */
export function formatList({ del, generatedAt, repo, summary }) {
  const lines = [LIST_MAGIC, `# generated ${generatedAt}`, `# repo ${repo}`, `# count ${del.length}`, ...Object.entries(summary).map(([k, v]) => `# kept ${k} ${v}`), '# name\tsha\tpr'];
  for (const d of del) lines.push(`${d.name}\t${d.sha}\t${d.pr}`);
  return `${lines.join('\n')}\n`;
}

/** PURE. Parse a LIST file strictly: wrong magic, a bad name, a bad sha, a name/pr mismatch, a duplicate or a wrong count all throw. */
export function parseList(text) {
  const lines = String(text).split(/\r?\n/).filter((l) => l !== '');
  if (lines[0] !== LIST_MAGIC) throw actionable({ goal: 'Read the reviewed list', problem: `the first line is not "${LIST_MAGIC}"`, nextSteps: ['Regenerate it with: node pr-refs-prune.mjs list --out <file>'] });
  const declared = lines.map((l) => /^# count (\d+)$/.exec(l)).find(Boolean);
  if (!declared) throw actionable({ goal: 'Read the reviewed list', problem: 'there is no "# count N" header', nextSteps: ['Regenerate the list'] });
  const entries = []; const seen = new Set();
  for (const l of lines) {
    if (l.startsWith('#')) continue;
    const [name, sha, pr, ...rest] = l.split('\t');
    const m = NAME_RE.exec(name ?? '');
    if (rest.length || !m || !SHA_RE.test(sha ?? '') || String(Number(m[1])) !== String(pr) || m[1] !== String(Number(m[1]))) {
      throw actionable({ goal: 'Read the reviewed list', problem: `an entry is not "refs/remotes/pr/<digits><TAB><40-hex sha><TAB><same number>": ${JSON.stringify(l).slice(0, 160)}`, nextSteps: ['Regenerate the list; never edit it by hand'] });
    }
    if (seen.has(name)) throw actionable({ goal: 'Read the reviewed list', problem: `${name} is listed twice`, nextSteps: ['Regenerate the list'] });
    seen.add(name); entries.push({ name, sha, pr: Number(pr) });
  }
  if (entries.length !== Number(declared[1])) throw actionable({ goal: 'Read the reviewed list', problem: `the header says ${declared[1]} entries and the file has ${entries.length}`, nextSteps: ['Regenerate the list'] });
  return entries;
}

// ---- impure readers (injectable) ----
const defaultGit = (args, input) => execFileSync('git', args, { encoding: 'utf8', input, maxBuffer: 512 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });

export function readRefs(git = defaultGit) {
  return git(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/remotes/pr']).split('\n').filter(Boolean).map((l) => { const [name, sha] = l.split(' '); return { name, sha }; });
}
/** GitHub's heads: ONE ls-remote. An empty answer is an error (a network failure must never look like "no PR has a head"). */
export function readRemoteHeads(git = defaultGit) {
  const out = git(['ls-remote', 'origin', 'refs/pull/*/head']);
  const m = new Map();
  for (const l of out.split('\n')) { const x = /^([0-9a-f]{40})\trefs\/pull\/(\d+)\/head$/.exec(l); if (x) m.set(Number(x[2]), x[1]); }
  if (m.size < 100) throw actionable({ goal: 'Read GitHub\'s PR heads', problem: `git ls-remote origin refs/pull/*/head returned only ${m.size} heads`, nextSteps: ['Check the network and the origin remote, then retry; nothing was changed'] });
  return m;
}
/** The open PR numbers. A failed read throws: it is NEVER treated as "no PR is open". */
export function readOpenPrs(repo, gh = (args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })) {
  const arr = JSON.parse(gh(['pr', 'list', '--repo', repo, '--state', 'open', '--limit', '1000', '--json', 'number']));
  if (!Array.isArray(arr)) throw actionable({ goal: 'Read the open PRs', problem: 'gh pr list did not return a list', nextSteps: ['Retry; nothing was changed'] });
  if (arr.length >= 1000) throw actionable({ goal: 'Read the open PRs', problem: 'gh returned 1000 open PRs, which is its limit: the answer may be cut', nextSteps: ['Raise the limit in the script before running it'] });
  return new Set(arr.map((p) => p.number));
}

const DEFAULT_REPO = 'AI-Rosetta-Stone/ai-triad-research';

/** Build the LIST from the live state. Returns { text, del, keep }. */
export function buildList({ repo = DEFAULT_REPO, now = () => new Date(), git = defaultGit, remoteHeads = () => readRemoteHeads(git), openPrs = () => readOpenPrs(repo) } = {}) {
  const c = classify({ refs: readRefs(git), remoteHeads: remoteHeads(), openPrs: openPrs() });
  const summary = Object.fromEntries(Object.entries(c.keep).map(([k, v]) => [k, v.length]));
  return { ...c, summary, text: formatList({ del: c.del, generatedAt: now().toISOString(), repo, summary }) };
}

/**
 * Validate every LIST entry against the LIVE state: the ref exists with exactly the recorded sha, the PR is not open, and GitHub's head is that sha. Returns the problems (empty: valid).
 */
export function validateEntries(entries, { refs, remoteHeads, openPrs }) {
  const live = new Map(refs.map((r) => [r.name, r.sha]));
  const problems = [];
  for (const e of entries) {
    if (!NAME_RE.test(e.name)) problems.push(`${e.name}: not refs/remotes/pr/<digits>`);
    else if (live.get(e.name) === undefined) problems.push(`${e.name}: the ref no longer exists`);
    else if (live.get(e.name) !== e.sha) problems.push(`${e.name}: the ref moved (list ${e.sha.slice(0, 9)}, now ${live.get(e.name).slice(0, 9)})`);
    else if (openPrs.has(e.pr)) problems.push(`${e.name}: PR ${e.pr} is open now`);
    else if (remoteHeads.get(e.pr) !== e.sha) problems.push(`${e.name}: GitHub's head for PR ${e.pr} is ${String(remoteHeads.get(e.pr) ?? 'absent').slice(0, 9)}, not ${e.sha.slice(0, 9)}`);
  }
  return problems;
}

/**
 * Apply a LIST. Dry-run unless `apply` is true. Aborts before deleting anything when any entry is stale. Returns a result object; throws an ActionableError on a refusal or a failed count check.
 */
export function applyList(listText, { apply = false, record, repo = DEFAULT_REPO, git = defaultGit, remoteHeads = () => readRemoteHeads(git), openPrs = () => readOpenPrs(repo), log = console.log } = {}) {
  const entries = parseList(listText);
  const live = { refs: readRefs(git), remoteHeads: remoteHeads(), openPrs: openPrs() };
  const problems = validateEntries(entries, live);
  if (problems.length) {
    throw actionable({ goal: 'Delete only the reviewed refs', problem: `${problems.length} of ${entries.length} entries are no longer valid, so NOTHING was deleted. First: ${problems.slice(0, 5).join('; ')}`, nextSteps: ['The list is stale: regenerate it, have Security read the new list, then apply'] });
  }
  const before = live.refs.length;
  if (!apply) { log(`DRY RUN: ${entries.length} refs would be deleted of ${before} under ${PREFIX}; every entry is valid now. Add --apply to delete.`); return { dryRun: true, would: entries.length, before }; }
  if (!record) throw actionable({ goal: 'Keep a record of what is deleted', problem: '--record <file> is required with --apply', nextSteps: ['Pass --record <file>'] });
  fs.mkdirSync(path.dirname(path.resolve(record)), { recursive: true });
  const fd = fs.openSync(record, 'a');
  try { fs.writeSync(fd, `# ${new Date().toISOString()} deleting ${entries.length} refs (before ${before})\n${entries.map((e) => `${e.name}\t${e.sha}`).join('\n')}\n`); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  let deleted = 0;
  for (let i = 0; i < entries.length; i += CHUNK) {
    const chunk = entries.slice(i, i + CHUNK);
    git(['update-ref', '--stdin'], `${chunk.map((e) => `delete ${e.name} ${e.sha}`).join('\n')}\n`);
    deleted += chunk.length;
  }
  const after = readRefs(git).length;
  if (before - after !== deleted) throw actionable({ goal: 'Delete exactly the reviewed refs', problem: `deleted ${deleted} but the count went ${before} -> ${after} (expected ${before - deleted})`, nextSteps: [`Compare against the record ${record}; do not run again until it is explained`] });
  log(`DELETED ${deleted} refs under ${PREFIX}: ${before} -> ${after}. Record: ${record}`);
  return { dryRun: false, deleted, before, after };
}

export function main(argv) {
  const [cmd, ...rest] = argv;
  const opt = (k) => { const i = rest.indexOf(k); return i >= 0 ? rest[i + 1] : null; };
  const repo = opt('--repo') ?? DEFAULT_REPO;
  try {
    if (cmd === 'list') {
      const out = opt('--out');
      if (!out) throw actionable({ goal: 'Write the list', problem: '--out <file> is required', nextSteps: ['Pass --out <file>'] });
      const r = buildList({ repo });
      fs.writeFileSync(out, r.text);
      // `--kept-out <file>`: the refs that are NOT in the list, by bucket, so a reader sees what stays (informational: apply never reads it).
      const keptOut = opt('--kept-out');
      if (keptOut) fs.writeFileSync(keptOut, `${Object.entries(r.keep).map(([k, v]) => `# ${k} (${v.length})\n${v.map((x) => `${x.name}\t${x.sha}${x.pr ? `\tPR ${x.pr}` : ''}`).join('\n')}`).join('\n')}\n`);
      console.log(`LIST written to ${out}: ${r.del.length} refs to delete; kept: ${JSON.stringify(r.summary)}`);
      return 0;
    }
    if (cmd === 'apply') {
      const list = opt('--list');
      if (!list) throw actionable({ goal: 'Apply the list', problem: '--list <file> is required', nextSteps: ['Pass --list <file>'] });
      // The record lives in %LOCALAPPDATA%\aitriad by default, never in a scratch dir (C:\tmp is world-modifiable, t/1595); with no LOCALAPPDATA the caller must say where.
      const record = opt('--record') ?? (process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'aitriad', `ref-prune-record-${new Date().toISOString().slice(0, 10)}.tsv`) : null);
      applyList(fs.readFileSync(list, 'utf8'), { apply: rest.includes('--apply'), record, repo });
      return 0;
    }
    console.error('usage: pr-refs-prune.mjs list --out <file> | apply --list <file> [--record <file>] [--apply]');
    return 2;
  } catch (e) { console.error(String(e?.message ?? e)); return e?.actionable ? 3 : 1; }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) process.exitCode = main(process.argv.slice(2));
