// t/937: finds `run:` blocks whose LAST executable command is a guard list: `[ ... ] && cmd`, `[[ ... ]] && cmd` or
// `test ... && cmd`, with no `||`. Such a list returns 1 when its test is false, and a step runs under `bash -e`
// (the runner's default for `shell: bash`), so the STEP FAILS on the path where the guard does nothing. t/891 shipped
// this: the gate's final line was `[ -z "$last" ] && echo ...`, so the step exited 1 exactly when it had written
// `due=true`, and the RATE-LIMITED re-run was skipped on every workflow_run for ~7 hours.
//
// THIS IS A TEXT HEURISTIC, NOT A SHELL PARSER. Known limits (a clean scan is not proof of a clean step):
//  - It reads only `run: |` / `run: >` blocks and single-line `run: cmd`; it does not read scripts a step calls,
//    heredocs or here-strings, `shell:` overrides, or JavaScript (`actions/github-script`).
//  - "Last command" is judged by lines: the final command line, or the final command of a branch of a trailing
//    if/else (only fi/done/esac/`}` and alternate `else`/`elif` branches follow it). Anything fancier (a `case`
//    arm, a `while` body, a function whose last call is the guard, `trap`) can hide one or be misjudged.
//  - A guard list that is not last never fails a step under -e, so it is not reported; one followed only by `exit 0`
//    is not last either.
//  - Only `[`, `[[` and `test` guards are recognised, not `(( ... )) && cmd`, `grep -q ... && cmd` or `cmd1 && cmd2`.
//  - A guard whose false result IS the step's verdict (exit 1 when a check failed) is a deliberate last line; it goes
//    in ALLOWLIST by file and line TEXT (not number), with a reason, and a stale entry fails the standing test.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

/** Deliberate verdict lines. Keyed by repo-relative file + the command's whitespace-normalised text. */
export const ALLOWLIST = Object.freeze([
  {
    file: '.github/workflows/ci.yml',
    text: '[ "$build_rc" -eq 0 ] && [ "$check_rc" -eq 0 ]',
    why: "the cold-store step's final line is its verdict: exit 1 when either the build or the checker failed (t/4883); the comment above it says so",
  },
]);

const GUARD = /^\s*(\[\[?|test\s)[^|]*\]?\]?\s*&&\s*\S/;
const CLOSER = /^\s*(fi|done|esac|\})\s*(;|$)/;
const indentOf = (s) => /^\s*/.exec(s)[0].length;
export const normalise = (s) => s.replace(/\s+/g, ' ').trim();

/** PURE. Guard lists that can be the last command executed in `block` ([{ n, t }] lines): [{ n, cmd }]. */
function lastCommandGuards(block) {
  const hits = [];
  const cmds = block.filter((b) => b.t.trim() !== '' && !/^\s*#/.test(b.t));
  for (let g = 0; g < cmds.length; g++) {
    if (g > 0 && /\\\s*$/.test(cmds[g - 1].t)) continue; // a continuation of the previous command
    let cmd = cmds[g].t.trim();
    let end = g;
    while (/\\\s*$/.test(cmds[end].t) && end + 1 < cmds.length) { end++; cmd = `${cmd.replace(/\\$/, '')} ${cmds[end].t.trim()}`; }
    if (!GUARD.test(cmd) || /\|\|/.test(cmd) || /;\s*(then|fi)\b/.test(cmd)) continue;
    let skipping = false;
    let elseIndent = -1;
    let isLast = true;
    for (let k = end + 1; k < cmds.length; k++) {
      const t = cmds[k].t;
      if (skipping) { if (/^\s*fi\b/.test(t) && indentOf(t) === elseIndent) skipping = false; continue; }
      if (CLOSER.test(t)) continue;
      if (/^\s*(else|elif)\b/.test(t)) { skipping = true; elseIndent = indentOf(t); continue; }
      isLast = false;
      break;
    }
    if (isLast) hits.push({ n: cmds[g].n, cmd: normalise(cmd) });
  }
  return hits;
}

/** PURE. Every last-command guard list in one yml file's text: [{ file, line, cmd }]. `file` is as given. */
export function scanText(file, yml) {
  const lines = yml.replace(/\r\n/g, '\n').split('\n');
  const hits = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)(?:- )?run:\s*([|>][-+]?)?\s*$/.exec(lines[i]);
    if (m && m[2]) {
      const ind = m[1].length;
      const block = [];
      for (let j = i + 1; j < lines.length; j++) {
        if (lines[j].trim() === '') continue;
        if (indentOf(lines[j]) <= ind) break;
        block.push({ n: j + 1, t: lines[j] });
      }
      for (const h of lastCommandGuards(block)) hits.push({ file, line: h.n, cmd: h.cmd });
      continue;
    }
    const one = /^\s*(?:- )?run:\s+(.+)$/.exec(lines[i]);
    if (one && GUARD.test(one[1]) && !/\|\|/.test(one[1])) hits.push({ file, line: i + 1, cmd: normalise(one[1]) });
  }
  return hits;
}

/** PURE. Splits hits into { flagged, allowed } by ALLOWLIST (file + command text). */
export function applyAllowlist(hits, allowlist = ALLOWLIST) {
  const flagged = [];
  const allowed = [];
  for (const h of hits) (allowlist.some((a) => a.file === h.file && normalise(a.text) === h.cmd) ? allowed : flagged).push(h);
  return { flagged, allowed };
}

/** Walks .github and operations under `root` for yml/yaml files; returns repo-relative, forward-slash paths. */
export function ymlFiles(root) {
  const out = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir)) {
      if (e === 'node_modules' || e === '.git' || e === '.worktrees') continue;
      const p = path.join(dir, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.ya?ml$/.test(e)) out.push(path.relative(root, p).replace(/\\/g, '/'));
    }
  };
  for (const d of ['.github', 'operations']) { try { walk(path.join(root, d)); } catch { /* absent */ } }
  return out.sort();
}

/** Scans the repo tree at `root`: { files, hits }. */
export function scanRepo(root) {
  const files = ymlFiles(root);
  return { files, hits: files.flatMap((f) => scanText(f, readFileSync(path.join(root, f), 'utf8'))) };
}
