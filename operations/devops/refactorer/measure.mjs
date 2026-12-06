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
        // t/1078 items 1, 2: `ps` is the PARENT's start for a method, class property or object property (ESLint's complexity rule reports
        // such a function at its parent's start, not its own, so that is the location a complexity message is joined on); `name` is the
        // name the binding or key gives the function, for the forms ESLint leaves unnamed (`const f = () => {}`).
        const keyName = (k, computed) => (!computed && k?.type === 'Identifier' ? k.name : (k?.type === 'Literal' ? String(k.value) : null));
        const nameOf = (n) => {
          const p = n.parent;
          if (!p) return null;
          if (p.type === 'VariableDeclarator' && p.init === n && p.id.type === 'Identifier') return p.id.name;
          if (p.type === 'AssignmentExpression' && p.right === n && p.left.type === 'Identifier') return p.left.name;
          if (['Property', 'MethodDefinition', 'PropertyDefinition'].includes(p.type) && p.value === n) return keyName(p.key, p.computed);
          return null;
        };
        // t/1153: the qualifier is the chain of enclosing class names and named functions (outermost first), so `A.get` and `B.get` differ.
        const qualifierOf = (n) => {
          const parts = [];
          for (let a = n.parent; a; a = a.parent) {
            if ((a.type === 'ClassDeclaration' || a.type === 'ClassExpression') && a.id) parts.push(a.id.name);
            else if (['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(a.type)) {
              const nm = a.id?.name ?? nameOf(a);
              if (nm) parts.push(nm);
            }
          }
          return parts.reverse().join('.');
        };
        const rep = (n) => {
          const p = n.parent;
          const viaParent = p && ['Property', 'MethodDefinition', 'PropertyDefinition'].includes(p.type) && p.value === n;
          ctx.report({ node: n, message: JSON.stringify({
            sl: n.loc.start.line, sc: n.loc.start.column, el: n.loc.end.line,
            ...(viaParent ? { pl: p.loc.start.line, pc: p.loc.start.column } : {}),
            ...(nameOf(n) ? { name: nameOf(n) } : {}),
            ...(qualifierOf(n) ? { q: qualifierOf(n) } : {}),
          }) });
        };
        return { FunctionDeclaration: rep, FunctionExpression: rep, ArrowFunctionExpression: rep, StaticBlock: rep };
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
  // t/1078 items 1, 2: first try the function whose own start, or whose method/property parent's start, IS the message's location (a
  // method's head is at its key or modifiers, before the inner FunctionExpression starts); only then fall back to the innermost node
  // that starts at or before the head.
  const extentFor = (line, col) => {
    const exact = extents.filter((e) => (e.sl === line && e.sc === col - 1) || (e.pl === line && e.pc === col - 1))
      .sort((a, b) => (a.el - a.sl) - (b.el - b.sl))[0];
    if (exact) return exact;
    return extents.filter((e) => (e.sl < line || (e.sl === line && e.sc <= col - 1)) && e.el >= line)
      .sort((a, b) => b.sl - a.sl || b.sc - a.sc)[0];
  };
  const endOf = (line, col) => extentFor(line, col)?.el ?? line;
  const out = [];
  for (const m of res.messages) {
    if (m.ruleId !== 'complexity') continue;
    const p = parseComplexityMessage(m.message);
    if (!p) {
      throw actionableError({ goal: `Measure the complexity of ${file}`, problem: `unrecognised complexity message: ${m.message}`, location: `${file}:${m.line}`, nextSteps: ['ESLint changed its message format: update parseComplexityMessage and its test'] });
    }
    const ext = extentFor(m.line, m.column);
    // Name from ESLint, else from the binding or key (item 2): never for a class field initializer or static block, which are not the
    // function their parent names. (ESLint reports an arrow at its `=>`, so the extent found is the innermost one around that token.)
    const own = ext && !/initializer|static block/i.test(p.kind) ? ext.name : undefined;
    const short = p.name ?? own ?? `<anonymous@${m.line}>`;
    // t/1153: qname = enclosing classes/functions + the short name, so two functions called `get` in different classes are told apart.
    // The function a complexity message names is the node whose extent it matched, so `ext.q` is that node's qualifier.
    out.push({ function: short, qname: ext?.q && !short.startsWith('<anonymous@') ? `${ext.q}.${short}` : short, startLine: m.line, endLine: ext?.el ?? m.line, cc: p.cc, _q: ext?.q, _col: (ext?.sc ?? m.column - 1) + 1 });
  }
  // t/1174: two DIFFERENT functions can share a name and a start line (and even the same line span): `post('/x', (req, res) => wrap(res, async () => {...}))`
  // measures an outer arrow (cc 1) and the inner async arrow (cc 11), both reported on that line, both ending on the same closing line. The extents are each
  // their own node's (they differ in columns); what was missing is an identity. Where more than one function shares name AND start line, each gets its
  // 1-based START COLUMN in its name (`<anonymous@1022:29>`); a function whose name+line is unique keeps its old name, so no other packet id changes.
  const key = (f) => `${f.function}|${f.startLine}`;
  const counts = new Map();
  for (const f of out) counts.set(key(f), (counts.get(key(f)) ?? 0) + 1);
  for (const f of out) {
    if (counts.get(key(f)) > 1) {
      f.function = f.function.startsWith('<anonymous@') ? `${f.function.slice(0, -1)}:${f._col}>` : `${f.function}:${f._col}`;
      f.qname = f._q && !f.function.startsWith('<anonymous@') ? `${f._q}.${f.function}` : f.function;
    }
    delete f._q; delete f._col;
  }
  return out.sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
}

/**
 * t/1081 change 7. The text of every string literal in a TS/JS source, as a MULTISET: a Map text -> count. Literal nodes with a string value
 * (import and export sources included) and the cooked text of template elements; the same typescript-eslint parser measureTs uses.
 * Moving a literal into a constant keeps the text and so the multiset; splitting or joining a literal changes it.
 */
export async function stringLiterals(repoRoot, file, text, { toolsRoot = repoRoot } = {}) {
  const { parser } = await loadEslint(toolsRoot);
  let ast;
  try {
    ast = parser.parseForESLint(text, { filePath: path.resolve(repoRoot, file), ecmaFeatures: { jsx: true }, sourceType: 'module' }).ast;
  } catch (err) {
    throw actionableError({ goal: `Read the string literals of ${file}`, problem: `the file does not parse: ${err.message}`, location: file, nextSteps: ['Fix the syntax error first'] });
  }
  const counts = new Map();
  const add = (v) => counts.set(v, (counts.get(v) ?? 0) + 1);
  const skip = new Set(['parent', 'loc', 'range', 'tokens', 'comments']);
  const walk = (n) => {
    if (Array.isArray(n)) { for (const c of n) walk(c); return; }
    if (!n || typeof n.type !== 'string') return;
    if (n.type === 'Literal' && typeof n.value === 'string') add(n.value);
    if (n.type === 'TemplateElement') add(n.value.cooked ?? n.value.raw);
    for (const k of Object.keys(n)) if (!skip.has(k)) walk(n[k]);
  };
  walk(ast);
  return counts;
}

/** The ESLint-parser AST (with range and loc) of a TS/JS source. Throws the parser's own error when the text does not parse. */
export async function parseTs(repoRoot, file, text, { toolsRoot = repoRoot } = {}) {
  const { parser } = await loadEslint(toolsRoot);
  return parser.parseForESLint(text, { filePath: path.resolve(repoRoot, file), ecmaFeatures: { jsx: true }, sourceType: 'module' }).ast;
}

/** The top-level statements of a TS/JS source as [{ sl, el }] (1-based lines), from the same parser as measureTs. */
export async function topLevelSpans(repoRoot, file, text, { toolsRoot = repoRoot } = {}) {
  const { parser } = await loadEslint(toolsRoot);
  let ast;
  try {
    ast = parser.parseForESLint(text, { filePath: path.resolve(repoRoot, file), ecmaFeatures: { jsx: true }, sourceType: 'module' }).ast;
  } catch (err) {
    throw actionableError({ goal: `Read the top-level declarations of ${file}`, problem: `the file does not parse: ${err.message}`, location: file, nextSteps: ['Fix the syntax error first'] });
  }
  return ast.body.map((n) => ({ sl: n.loc.start.line, el: n.loc.end.line }));
}

/**
 * t/1111. The comment LINES of a TS/JS source, trimmed (a block comment's leading `*` is dropped, blank lines are skipped), as
 * { text, line }. With `range` ({ startLine, endLine }) only comments lying wholly inside those lines are returned.
 */
export async function commentLines(repoRoot, file, text, opts = {}, range = null) {
  const raw = isPsFile(file) ? psComments(text, opts) : (await parseTs(repoRoot, file, text, opts)).comments.map((c) => ({
    startLine: c.loc.start.line, startCol: c.loc.start.column, endLine: c.loc.end.line, block: c.type === 'Block', value: String(c.value),
  }));
  return commentLinesFrom(raw, text, range);
}

const PS_COMMENTS_SCRIPT = String.raw`
param([string]$File)
# t/1357: pwsh writes stdout in the console code page (Windows: a non-ASCII char in a comment came out as 0x1A and JSON.parse threw); UTF-8, no BOM.
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$tokens = $null; $errs = $null
$null = [System.Management.Automation.Language.Parser]::ParseFile($File, [ref]$tokens, [ref]$errs)
$out = foreach ($t in $tokens) {
  if ($t.Kind -eq [System.Management.Automation.Language.TokenKind]::Comment) {
    [pscustomobject]@{ startLine = [int]$t.Extent.StartLineNumber; startCol = [int]$t.Extent.StartColumnNumber - 1; endLine = [int]$t.Extent.EndLineNumber; text = [string]$t.Text }
  }
}
ConvertTo-Json -InputObject @($out) -Compress -Depth 3
`;

/** t/1113. The comments of a PowerShell source (`#` and `<# #>`), from the PowerShell parser's own tokens, in the shape commentLinesFrom reads. */
function psComments(text, { pwsh = process.env.AITRIAD_PWSH || 'pwsh' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1113-'));
  try {
    const script = path.join(dir, 'comments.ps1');
    const src = path.join(dir, 'source.ps1');
    fs.writeFileSync(script, PS_COMMENTS_SCRIPT);
    fs.writeFileSync(src, text);
    const r = spawnSync(pwsh, ['-NoProfile', '-NonInteractive', '-File', script, src], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0) {
      throw actionableError({ goal: 'Read the comments of a PowerShell file', problem: `pwsh exited ${r.status}: ${(r.stderr || r.error?.message || r.stdout || '').trim().slice(0, 200)}`, location: 'measure.mjs commentLines', nextSteps: ['Check that pwsh is on PATH (or set AITRIAD_PWSH)'] });
    }
    const rows = JSON.parse(r.stdout || '[]');
    return rows.map((c) => {
      const block = c.text.startsWith('<#');
      const value = block ? c.text.replace(/^<#/, '').replace(/#>$/, '') : c.text.replace(/^#+/, '');
      return { startLine: c.startLine, startCol: c.startCol, endLine: c.endLine, block, value };
    });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/**
 * PURE. The comment lines of `raw` comments ({ startLine, startCol, endLine, block, value }) of `text`, as { text, line }. With `range` the
 * comments wholly inside startLine..endLine count, plus the doc comment block directly above startLine (t/1113): comments that are alone on
 * their line (no code before them) and end on the line just above, repeated upward. A comment that trails code on the line above is not one.
 */
export function commentLinesFrom(raw, text, range = null) {
  const srcLines = String(text).split(/\r?\n/);
  const aloneOnLine = (c) => (srcLines[c.startLine - 1] ?? '').slice(0, c.startCol).trim() === '';
  let from = range?.startLine;
  if (range) {
    for (let moved = true; moved;) {
      moved = false;
      const above = raw.find((c) => c.endLine === from - 1 && aloneOnLine(c));
      if (above) { from = above.startLine; moved = true; }
    }
  }
  const out = [];
  for (const c of raw) {
    if (range && !(c.startLine >= from && c.endLine <= range.endLine)) continue;
    String(c.value).split(/\r?\n/).forEach((l, i) => {
      const t = (c.block ? l.replace(/^\s*\*+/, '') : l).trim();
      if (t) out.push({ text: t, line: c.startLine + i });
    });
  }
  return out;
}

/** PURE. The literals whose count differs between two multisets, as { text, before, after }, in a stable order. */
export function diffStringLiterals(before, after) {
  const out = [];
  for (const k of new Set([...before.keys(), ...after.keys()])) {
    const b = before.get(k) ?? 0;
    const a = after.get(k) ?? 0;
    if (a !== b) out.push({ text: k, before: b, after: a });
  }
  return out.sort((x, y) => (x.text < y.text ? -1 : x.text > y.text ? 1 : 0));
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
  $tokens = $null; $errs = $null
  $ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $tmp $name), [ref]$tokens, [ref]$errs)
  if (@($errs).Count -gt 0) { [Console]::Error.WriteLine('PARSE_ERROR: ' + $errs[0].Message + ' (line ' + $errs[0].Extent.StartLineNumber + ')'); exit 3 }
  $rows = @(Measure-CodeComplexity -Path $tmp)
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
    if (!r.error && r.status === 3 && /PARSE_ERROR:/.test(r.stderr || '')) {
      // t/1131 review: ONE file that does not parse is a per-file problem, distinct from an environment failure (no pwsh, no module), which stays an abort.
      const err = actionableError({ goal: `Measure the complexity of ${file}`, problem: `the file does not parse: ${(r.stderr.match(/PARSE_ERROR: (.*)/) || [])[1] || 'parse error'}`, location: file, nextSteps: ['Skip this file (callers WARN with file and commit)', 'Fix the syntax error if the file is meant to parse'] });
      err.kind = 'parse';
      throw err;
    }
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
