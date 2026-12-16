// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1304: the PowerShell side of `verify.mjs --mutation`. Sites and the parse check come from PowerShell's own parser
// (System.Management.Automation.Language.Parser, in ps-mutants.ps1, run by pwsh); everything else (sampling, scoring, restore) is mutation.mjs.
//  - psSites: every applicable site of the nine operators in the packet function's line range, as { op, start, end, replacement, line }.
//    `start`/`end` are indexes into the SAME string the caller read from the file's bytes. Each site carries the text the parser says it
//    covers, and this module checks source.slice(start, end) equals it, so an offset that is off by one (CRLF, a BOM, a non-ASCII char)
//    throws instead of becoming a quiet survivor.
//  - psParseErrorCounts: the parser's error count for each text; 0 = parses. A mutant with a count above 0 is INVALID (never killed).
// Skipped on purpose: `&&` and `||` (pipeline-chain operators in PowerShell, not conditions; `-and`/`-or` are the C1 operators here).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { safeMutantWrite } from './safe-mutant-write.mjs';
import { actionableError } from './measure.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'ps-mutants.ps1');

function runPs(args, { pwsh = process.env.AITRIAD_PWSH || 'pwsh' } = {}) {
  const r = spawnSync(pwsh, ['-NoProfile', '-NonInteractive', '-File', SCRIPT, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 300000 });
  if (r.error || r.status !== 0) {
    const parse = r.status === 3 && /PARSE_ERROR:/.test(r.stderr || '');
    throw actionableError({
      goal: 'Run the PowerShell mutation parser',
      problem: parse ? `the file does not parse: ${(r.stderr.match(/PARSE_ERROR: (.*)/) || [])[1]}` : `pwsh failed: ${r.error?.message ?? (r.stderr || r.stdout).trim().slice(0, 300)}`,
      location: 'operations/devops/refactorer/ps-mutants.ps1',
      nextSteps: parse ? ['Fix the syntax error: mutation runs on the original, which must parse'] : ['Check that pwsh is on PATH (or set AITRIAD_PWSH)'],
    });
  }
  return JSON.parse((r.stdout.trim().split(/\r?\n/).pop()) || '[]');
}

/**
 * Writes `text` to a temp file as UTF-8 WITHOUT adding a BOM (a BOM in `text` is kept as the character it is).
 * t/2362: with `opts.scratchDir` (the worktree root; mutation.mjs always passes it) the scratch dir is made INSIDE the worktree, never in os.tmpdir() (world-modifiable on this
 * machine, t/1595), and the write goes through safe-mutant-write.mjs (inside the worktree, outside PSModulePath and node_modules). Without it (a direct unit-test call) the old os.tmpdir() is kept.
 */
function withTempFile(name, text, fn, opts = {}) {
  const dir = fs.mkdtempSync(path.join(opts.scratchDir ?? os.tmpdir(), '.t1304-'));
  try {
    const file = path.join(dir, name);
    if (opts.scratchDir) safeMutantWrite(opts.scratchDir, file, Buffer.from(text, 'utf8'), opts.safeWrite ?? {});
    else fs.writeFileSync(file, Buffer.from(text, 'utf8'));
    return fn(file);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** Throws unless every site's offsets cover exactly the text the parser reported for it (an off-by-one must be loud, never a quiet survivor). */
export function checkSiteOffsets(source, sites) {
  for (const s of sites) {
    if (source.slice(s.start, s.end) !== s.text) {
      throw actionableError({ goal: 'Find the PowerShell mutation sites', problem: `site ${s.op} at line ${s.line} covers ${JSON.stringify(source.slice(s.start, s.end))} at offsets ${s.start}-${s.end}, but the parser says ${JSON.stringify(s.text)}: the offsets disagree with the text`, location: 'operations/devops/refactorer/mutation-ps.mjs', nextSteps: ['Do not trust a mutation run with wrong offsets: check the file for a BOM, CRLF or non-BMP characters'] });
    }
  }
}

/** Every mutant site of `source` inside startLine..endLine. Throws if any site's offsets do not match the text the parser reported. */
export function psSites(source, { startLine, endLine }, opts = {}) {
  const sites = withTempFile('source.ps1', source, (file) => runPs(['-Mode', 'sites', '-Path', file, '-StartLine', String(startLine), '-EndLine', String(endLine)], opts), opts);
  checkSiteOffsets(source, sites);
  return sites.map(({ op, start, end, replacement, line }) => ({ op, start, end, replacement, line }));
}

/** The PowerShell parser's error count for each text, in order (0 = it parses). One pwsh run for all of them. */
export function psParseErrorCounts(texts, opts = {}) {
  if (texts.length === 0) return [];
  const counts = withTempFile('texts.json', JSON.stringify(texts), (file) => runPs(['-Mode', 'validate', '-Path', file], opts), opts);
  if (!Array.isArray(counts) || counts.length !== texts.length) {
    throw actionableError({ goal: 'Validate the PowerShell mutants', problem: `the parser returned ${Array.isArray(counts) ? counts.length : 'no'} results for ${texts.length} texts`, location: 'operations/devops/refactorer/mutation-ps.mjs', nextSteps: ['Run ps-mutants.ps1 -Mode validate by hand'] });
  }
  return counts;
}
