// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2388 (t/2377 design B v4; Comp-Linguist's condition 1a, TL t/2377#10 point 2): the SAME-FUNCTION PROOF.
 * For each of the last N commits (first parent of <ref>) that touched a hashed file, compute the revision with the NEW code over that commit's own files and compare it with the
 * BEHAVIOUR_REVISION committed at that commit. Also recompute with every hashed file rewritten to CRLF (what a Windows checkout with autocrlf=true has): it must be the same value.
 * Nothing is checked out: each commit's hashed files are extracted with `git archive` into a temp folder (no worktree, no change to the repository, safe to run from Windows and from WSL
 * on the same repo). The list of files at a commit comes from THAT commit's own behaviourRevisionFiles.ts (transpiled, run from the temp folder).
 *
 * Run (bundled so that the same bytes run on Windows and Linux, which cannot share node_modules):
 *   npx esbuild operations/devops/prove-behaviour-revision.ts --bundle --platform=node --format=esm --define:import.meta.url='"file:///proof/prove.mjs"' --outfile=<dir>/prove.mjs
 *   node <dir>/prove.mjs --repo <path> [--ref origin/main] [--count 20] [--json <file>]
 * Exit 0 when every non-exempt commit is equal on LF and on CRLF; exit 1 otherwise. Commits that predate the last change of the hash FUNCTION (genBehaviourRevision.ts) are listed as
 * EXEMPT, not hidden: the committed value at those commits was made by an older function.
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { computeBehaviourRevision } from '../../lib/debate/calibrationLogger/genBehaviourRevision.js';

const HASHED_PATHS = [
  'lib/debate/prompts', 'lib/debate/turnPipeline', 'lib/debate/soul-docs', 'lib/debate/convergenceSignals.ts', 'lib/debate/phaseTransitions.ts', 'lib/debate/cruxResolution.ts',
  'lib/debate/debateEngine/modelResolution.ts', 'taxonomy-editor/src/renderer/hooks/useDebateStore/shared/modelConfig.ts', 'lib/debate/calibrationLogger/behaviourRevisionFiles.ts',
  // t/2821: the seven the list had fallen behind on, then the five this change adds.
  'lib/debate/calibration-config.json', 'lib/debate/openingRule.ts', 'lib/debate/drafterRules.ts', 'lib/debate/citationResolution.ts', 'lib/debate/policySelect.ts', 'lib/debate/policyRanker.ts', 'lib/debate/taxonomyContext.ts',
  'lib/debate/argumentNetwork/prompts.ts', 'lib/debate/documentAnalysis.ts', 'lib/debate/turnValidator/repair.ts', 'lib/debate/topicCritique.ts', 'lib/debate/moderator.ts',
];
const GEN = 'lib/debate/calibrationLogger/genBehaviourRevision.ts';
const GENERATED = 'lib/debate/calibrationLogger/behaviourRevision.generated.ts';

export interface Row { commit: string; subject: string; committed: string | null; lf: string | null; crlf: string | null; files: number; status: 'equal' | 'MISMATCH' | 'EXEMPT' | 'ERROR'; note?: string }

function git(repo: string, args: string[], binary = false): { ok: boolean; out: string; buf: Buffer; err: string } {
  const r = spawnSync('git', ['-c', 'safe.directory=*', '-C', repo, ...args], { maxBuffer: 1024 * 1024 * 1024 });
  return { ok: !r.error && r.status === 0, out: binary ? '' : String(r.stdout ?? ''), buf: (r.stdout ?? Buffer.alloc(0)) as Buffer, err: String(r.stderr ?? r.error?.message ?? '') };
}

/** Extracts the hashed paths of one commit into a fresh temp folder: `git ls-tree` for the names, ONE `git cat-file --batch` for the blobs (no tar, no worktree, nothing written to the repository). */
function extract(repo: string, commit: string, dest: string): void {
  const ls = git(repo, ['ls-tree', '-r', '--name-only', commit, '--', ...HASHED_PATHS]);
  if (!ls.ok) throw new Error(`git ls-tree ${commit} failed: ${ls.err.trim().slice(0, 200)}`);
  const names = ls.out.split('\n').map((n) => n.trim()).filter(Boolean);
  const r = spawnSync('git', ['-c', 'safe.directory=*', '-C', repo, 'cat-file', '--batch'], { input: names.map((n) => `${commit}:${n}`).join('\n') + '\n', maxBuffer: 1024 * 1024 * 1024 });
  if (r.error || r.status !== 0) throw new Error(`git cat-file --batch failed: ${r.error?.message ?? String(r.stderr).slice(0, 200)}`);
  const buf = r.stdout as Buffer; let pos = 0;
  for (const name of names) {
    const nl = buf.indexOf(0x0a, pos);
    const header = buf.subarray(pos, nl).toString('utf8').split(' ');
    if (header[1] !== 'blob') throw new Error(`${commit}:${name} is not a blob (${header.join(' ')})`);
    const size = Number(header[2]);
    const content = buf.subarray(nl + 1, nl + 1 + size);
    pos = nl + 1 + size + 1;
    const out = path.join(dest, name);
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(out, content);
  }
}

/** Runs THAT commit's getBehaviourFiles() (transpiled to ESM next to the extracted files, so its own path logic is the one used). */
async function listFiles(dest: string): Promise<string[]> {
  const src = path.join(dest, 'lib/debate/calibrationLogger/behaviourRevisionFiles.ts');
  const js = ts.transpileModule(readFileSync(src, 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  const out = path.join(dest, 'lib/debate/calibrationLogger/behaviourRevisionFiles.proof.mjs');
  writeFileSync(out, js);
  const mod = await import(pathToFileURL(out).href + `?t=${Date.now()}`);
  return (mod.getBehaviourFiles() as string[]).sort();
}

export async function prove(opts: { repo: string; ref: string; count: number }): Promise<{ rows: Row[]; functionChange: string | null }> {
  const excl = [':(exclude)*.test.ts', ':(exclude)*.generated.ts'];
  const log = git(opts.repo, ['log', '--first-parent', '--format=%H', '-n', String(opts.count), opts.ref, '--', ...HASHED_PATHS.filter((p) => !p.endsWith('behaviourRevisionFiles.ts')), ...excl]);
  if (!log.ok) throw new Error(`git log failed: ${log.err.trim().slice(0, 200)}`);
  const commits = log.out.split('\n').map((s) => s.trim()).filter(Boolean);
  // The most recent commit that changed the hash FUNCTION: commits before it were committed with an older function.
  const gl = git(opts.repo, ['log', '--first-parent', '--format=%H', '-n', '1', opts.ref, '--', GEN]);
  const functionChange = gl.ok ? gl.out.trim() || null : null;
  const rows: Row[] = [];
  for (const commit of commits) {
    const subject = git(opts.repo, ['log', '-n', '1', '--format=%s', commit]).out.trim().slice(0, 90);
    const dest = mkdtempSync(path.join(tmpdir(), 'brproof-'));
    try {
      const show = git(opts.repo, ['show', `${commit}:${GENERATED}`]);
      const m = /BEHAVIOUR_REVISION\s*=\s*'([^']+)'/.exec(show.out);
      const committed = m ? m[1] : null;
      extract(opts.repo, commit, dest);
      const files = await listFiles(dest);
      const lf = computeBehaviourRevision(files);
      // CRLF pass: rewrite every hashed file to CRLF in the temp copy (a Windows checkout with autocrlf=true), recompute.
      for (const f of files) { const t = readFileSync(f, 'utf8').replace(/\r\n?/g, '\n').replace(/\n/g, '\r\n'); writeFileSync(f, t); }
      const crlf = computeBehaviourRevision(files);
      let status: Row['status'] = lf === committed && crlf === committed ? 'equal' : 'MISMATCH';
      let note: string | undefined;
      if (status === 'MISMATCH' && lf === crlf && functionChange) {
        const older = git(opts.repo, ['merge-base', '--is-ancestor', commit, functionChange]);
        if (older.ok && commit !== functionChange) { status = 'EXEMPT'; note = `predates the last change of the hash function (${functionChange.slice(0, 9)})`; }
      }
      if (lf !== crlf) note = 'the LF and CRLF values DIFFER: the line-ending normalisation is broken';
      rows.push({ commit, subject, committed, lf, crlf, files: files.length, status, note });
    } catch (e) {
      rows.push({ commit, subject, committed: null, lf: null, crlf: null, files: 0, status: 'ERROR', note: (e as Error).message.slice(0, 200) });
    } finally { rmSync(dest, { recursive: true, force: true }); }
  }
  return { rows, functionChange };
}

function arg(name: string, def: string | null): string | null { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] ?? def : def; }

async function main(): Promise<number> {
  const repo = arg('--repo', null);
  if (!repo) { console.error('prove-behaviour-revision: --repo <path> is required'); return 2; }
  const ref = arg('--ref', 'origin/main') as string; const count = Number(arg('--count', '20'));
  const { rows, functionChange } = await prove({ repo, ref, count });
  console.log(`platform=${process.platform} node=${process.version} ref=${ref} commits=${rows.length} functionChange=${functionChange?.slice(0, 9) ?? 'none'}`);
  for (const r of rows) console.log(`${r.commit.slice(0, 9)} ${r.status.padEnd(8)} committed=${r.committed} lf=${r.lf} crlf=${r.crlf} files=${r.files} ${r.subject}${r.note ? `  [${r.note}]` : ''}`);
  const bad = rows.filter((r) => r.status === 'MISMATCH' || r.status === 'ERROR');
  console.log(`equal=${rows.filter((r) => r.status === 'equal').length} exempt=${rows.filter((r) => r.status === 'EXEMPT').length} bad=${bad.length}`);
  const jf = arg('--json', null);
  if (jf) writeFileSync(jf, JSON.stringify(rows.map((r) => ({ commit: r.commit, committed: r.committed, lf: r.lf, crlf: r.crlf, status: r.status })), null, 1));
  return bad.length || rows.length === 0 ? 1 : 0;
}

if (process.argv[1] && /prove(?:-behaviour-revision)?\.(?:mjs|ts)$/.test(process.argv[1])) process.exitCode = await main();
