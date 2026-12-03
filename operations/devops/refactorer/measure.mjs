// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1068: the ONE cyclomatic-complexity measure shared by packets.mjs and verify.mjs (t/1069), so a packet's number and the
// number verify re-measures can never disagree.
//
// TypeScript/JavaScript: ESLint's built-in `complexity` rule, applied through the ESLint Node API with `max: 0` so that the
// rule reports EVERY function with its complexity (the rule only reports a function above its max). That is the same rule
// t/1031's numbers came from (the Refactorer's refactorer/measure-cc.mjs, which is not on main). Checked against it on
// 2026-12-03 (DevOps Lead, t/1068; and by this file's own run over the 11 issues): on taxonomy-editor/src/server/routes/inquiry.ts
// both give the same four top functions, line:cc = 190:20, 263:13, 100:11, 297:11. That comparison is recorded here, not tested:
// the source file keeps changing, and the Refactorer's script is untracked. ESLint and the TypeScript parser come from
// taxonomy-editor's own node_modules.
//
// PowerShell: the repo's Measure-CodeComplexity (the one the complexity ratchet uses), run in pwsh over a one-file temp
// folder, plus an AST pass for each function's end line.
//
// Every function returns plain objects and throws ActionableError-shaped Errors (Goal / Problem / Location / Next Steps);
// nothing is skipped silently.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/** An Error whose message has the repo's Goal / Problem / Location / Next Steps shape (docs/error-handling.md). */
export function actionableError({ goal, problem, location, nextSteps }) {
  const e = new Error(`Goal: ${goal}\nProblem: ${problem}\nLocation: ${location}\nNext Steps:\n${nextSteps.map((s) => `  - ${s}`).join('\n')}`);
  e.actionable = true;
  return e;
}

const TS_EXT = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/i;
export const isTsFile = (file) => TS_EXT.test(file);
export const isPsFile = (file) => /\.(?:ps1|psm1)$/i.test(file);

/** An inline ESLint plugin whose one rule reports every function node's span as JSON in the message. */
const EXTENT_PLUGIN = {
  rules: {
    fn: {
      meta: { type: 'problem', schema: [] },
      create(ctx) {
        const rep = (n) => ctx.report({ node: n, message: JSON.stringify({ sl: n.loc.start.line, sc: n.loc.start.column, el: n.loc.end.line }) });
        return { FunctionDeclaration: rep, FunctionExpression: rep, ArrowFunctionExpression: rep };
      },
    },
  },
};

/** Reads `Function 'name' has a complexity of 17. Maximum allowed is 0.` into { name, cc }. */
export function parseComplexityMessage(message) {
  const m = /^(.*?)\s+has a complexity of (\d+)\./.exec(message);
  if (!m) return null;
  const quoted = /'([^']*)'/.exec(m[1]);
  return { name: quoted ? quoted[1] : null, kind: m[1].replace(/\s*'[^']*'/, '').trim(), cc: Number(m[2]) };
}

let eslintCache = null;
async function loadEslint(repoRoot) {
  if (eslintCache?.root === repoRoot) return eslintCache;
  const teDir = path.join(repoRoot, 'taxonomy-editor');
  const req = createRequire(path.join(teDir, 'package.json'));
  try {
    const { ESLint } = await import(pathToFileURL(req.resolve('eslint')).href);
    const tseslint = (await import(pathToFileURL(req.resolve('typescript-eslint')).href)).default;
    eslintCache = { root: repoRoot, ESLint, parser: tseslint.parser };
    return eslintCache;
  } catch (err) {
    throw actionableError({
      goal: 'Load ESLint to measure cyclomatic complexity',
      problem: `eslint or typescript-eslint could not be resolved from ${teDir} (${err.message})`,
      location: 'operations/devops/refactorer/measure.mjs loadEslint',
      nextSteps: ['Run `pnpm install --frozen-lockfile --filter taxonomy-editor` in this worktree', 'Then run the command again'],
    });
  }
}

/**
 * Every function in a TS/JS file with its complexity: [{ function, startLine, endLine, cc }], in source order.
 * `function` is the name ESLint reports, or `<anonymous@LINE>` for a function it does not name.
 */
export async function measureTs(repoRoot, file, { toolsRoot = repoRoot } = {}) {
  const abs = path.resolve(repoRoot, file);
  if (!fs.existsSync(abs)) {
    throw actionableError({ goal: `Measure the complexity of ${file}`, problem: 'the file does not exist', location: abs, nextSteps: ['Check the path in the issue and that the worktree is on the right commit'] });
  }
  const { ESLint, parser } = await loadEslint(toolsRoot);
  const eslint = new ESLint({
    cwd: repoRoot,
    overrideConfigFile: true,
    overrideConfig: [{
      files: ['**/*.{ts,tsx,js,jsx,mjs,cjs}'],
      languageOptions: { parser, parserOptions: { ecmaFeatures: { jsx: true } } },
      plugins: { extent: EXTENT_PLUGIN },
      rules: { complexity: ['error', { max: 0 }], 'extent/fn': 'error' },
    }],
    warnIgnored: false,
  });
  const [res] = await eslint.lintFiles([abs]);
  // t/1078 item 5: ESLint returns NO result for a file an ignore pattern covers (node_modules, .git, ...): say so, never a TypeError.
  if (!res) {
    throw actionableError({ goal: `Measure the complexity of ${file}`, problem: 'ESLint returned no result for it: the file is covered by an ignore pattern (for example it is under node_modules/ or .git/)', location: abs, nextSteps: ['Measure a source file that ESLint does not ignore', 'Check the file path in the issue or the packet'] });
  }
  const fatal = res.messages.find((m) => m.fatal);
  if (fatal) {
    throw actionableError({ goal: `Measure the complexity of ${file}`, problem: `the file does not parse: ${fatal.message}`, location: `${file}:${fatal.line}:${fatal.column}`, nextSteps: ['Fix the syntax error first'] });
  }
  // The complexity rule reports a function's HEAD location, so its endLine is the head's. The extent rule records each function
  // node's real span; a complexity message is matched to the innermost function node that starts at or before its head.
  const extents = res.messages.filter((m) => m.ruleId === 'extent/fn').map((m) => JSON.parse(m.message));
  const endOf = (line, col) => {
    const c = extents.filter((e) => (e.sl < line || (e.sl === line && e.sc <= col - 1)) && e.el >= line)
      .sort((a, b) => b.sl - a.sl || b.sc - a.sc)[0];
    return c ? c.el : line;
  };
  const out = [];
  for (const m of res.messages) {
    if (m.ruleId !== 'complexity') continue;
    const p = parseComplexityMessage(m.message);
    if (!p) {
      throw actionableError({ goal: `Measure the complexity of ${file}`, problem: `unrecognised complexity message: ${m.message}`, location: `${file}:${m.line}`, nextSteps: ['ESLint changed its message format: update parseComplexityMessage and its test'] });
    }
    out.push({ function: p.name ?? `<anonymous@${m.line}>`, startLine: m.line, endLine: endOf(m.line, m.column), cc: p.cc });
  }
  return out.sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
}

const PS_SCRIPT = String.raw`
param([string]$RepoRoot, [string]$File)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $RepoRoot 'scripts/AITriad/AITriad.psm1') -Force -DisableNameChecking 3>$null 4>$null 5>$null 6>$null
$tmp = Join-Path ([IO.Path]::GetTempPath()) ("t1068-ps-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmp | Out-Null
try {
  $name = Split-Path $File -Leaf
  Copy-Item -LiteralPath $File -Destination (Join-Path $tmp $name)
  $rows = @(Measure-CodeComplexity -Path $tmp)
  $tokens = $null; $errs = $null
  $ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $tmp $name), [ref]$tokens, [ref]$errs)
  $fns = @($ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true))
  $out = foreach ($r in $rows) {
    $f = $fns | Where-Object { $_.Name -eq $r.Function -and $_.Extent.StartLineNumber -eq $r.StartLine } | Select-Object -First 1
    [pscustomobject]@{ function = [string]$r.Function; startLine = [int]$r.StartLine; endLine = $(if ($f) { [int]$f.Extent.EndLineNumber } else { [int]$r.StartLine }); cc = [int]$r.Complexity }
  }
  ConvertTo-Json -InputObject @($out) -Compress -Depth 3
} finally { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }
`;

/** Every function in a PowerShell file with its complexity, from the repo's own Measure-CodeComplexity. Same shape as measureTs. */
export function measurePs(repoRoot, file, { pwsh = process.env.AITRIAD_PWSH || 'pwsh', toolsRoot = repoRoot } = {}) {
  const abs = path.resolve(repoRoot, file);
  if (!fs.existsSync(abs)) {
    throw actionableError({ goal: `Measure the complexity of ${file}`, problem: 'the file does not exist', location: abs, nextSteps: ['Check the path in the issue and that the worktree is on the right commit'] });
  }
  const script = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 't1068-')), 'measure-ps.ps1');
  fs.writeFileSync(script, PS_SCRIPT);
  try {
    const r = spawnSync(pwsh, ['-NoProfile', '-NonInteractive', '-File', script, '-RepoRoot', toolsRoot, '-File', abs], { encoding: 'utf8', timeout: 300000 });
    if (r.error || r.status !== 0) {
      throw actionableError({ goal: `Measure the complexity of ${file}`, problem: `pwsh failed: ${r.error?.message ?? (r.stderr || r.stdout).trim().slice(0, 300)}`, location: 'operations/devops/refactorer/measure.mjs measurePs', nextSteps: ['Check that pwsh is on PATH', 'Run Measure-CodeComplexity by hand on the file'] });
    }
    const text = r.stdout.trim().split(/\r?\n/).pop() || '[]';
    return JSON.parse(text);
  } finally { fs.rmSync(path.dirname(script), { recursive: true, force: true }); }
}

/** Measures a file by its extension. */
export async function measureFile(repoRoot, file, opts = {}) {
  if (isTsFile(file)) return measureTs(repoRoot, file, opts);
  if (isPsFile(file)) return measurePs(repoRoot, file, opts);
  throw actionableError({ goal: `Measure the complexity of ${file}`, problem: 'the file type is not supported (TypeScript/JavaScript and PowerShell only)', location: file, nextSteps: ['Only .ts .tsx .js .jsx .mjs .cjs .ps1 .psm1 files can be measured'] });
}
