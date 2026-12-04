// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1131: ready-made extractors for index.mjs. Repo glue, not part of the general core: the TS/PS extractor delegates to a measure module
// passed in by the caller (operations/devops/refactorer/measure.mjs), so this file imports nothing from the repo itself.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { actionableError } from './index.mjs';

const HELPER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'py-extents.py');

/** Python extractor: `python -I py-extents.py`, source on stdin. Throws (so the caller WARNs and skips) on a syntax error or missing python. */
export function pythonExtractor({ python = 'python' } = {}) {
  return (file, text) => {
    const r = spawnSync(python, ['-I', HELPER], { input: text, encoding: 'utf8', maxBuffer: 1 << 28 });
    if (r.error) throw actionableError({ goal: `Extract Python function extents from ${file}`, problem: `could not run ${python}: ${r.error.message}`, location: HELPER, nextSteps: ['Put python on PATH or pass the python option (the repo config supplies it)'] });
    if (r.status !== 0) throw new Error(String(r.stderr).trim() || `python exited ${r.status}`);
    return JSON.parse(r.stdout);
  };
}

/**
 * PURE. Symbol extents from an ESLint-parser AST (the one measure.mjs parseTs returns). Identity is stable under edits elsewhere in the file:
 *   - a function declaration is `name`; a method or function-valued property is `Class.name` (or `binding.name` for an object literal);
 *   - a function or arrow bound to a variable is the binding name, with the extent widened to the whole declaration statement (and its
 *     `export`), so a one-line change to `const f = () => ...` maps to `f`;
 *   - a function nested in a named one is `outer.inner`; an anonymous callback is not a symbol (its lines belong to the enclosing one);
 *   - no line numbers in names; a repeated name gets `#2`, `#3` in source order.
 * Returns [{ name, startLine, endLine }].
 */
export function symbolsFromAst(ast) {
  const raw = []; const skip = new Set(['parent', 'loc', 'range', 'tokens', 'comments']);
  const isFn = (n) => n && (n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression');
  const key = (k, computed) => (!computed && k?.type === 'Identifier' ? k.name : (k?.type === 'Literal' ? String(k.value) : null));
  const span = (n) => ({ startLine: n.loc.start.line, endLine: n.loc.end.line });
  const join = (scope, name) => (scope ? `${scope}.${name}` : name);
  const walk = (n, scope, stmt) => {
    if (Array.isArray(n)) { for (const c of n) walk(c, scope, stmt); return; }
    if (!n || typeof n.type !== 'string') return;
    let next = scope; let nextStmt = stmt;
    if (n.type === 'ExportNamedDeclaration' || n.type === 'ExportDefaultDeclaration') nextStmt = n;
    else if (n.type === 'VariableDeclaration') nextStmt = (stmt && stmt.declaration === n) ? stmt : n;
    else if (n.type === 'ClassDeclaration' || n.type === 'ClassExpression') next = join(scope, n.id?.name ?? 'default');
    if (n.type === 'FunctionDeclaration') {
      const name = join(scope, n.id?.name ?? 'default');
      raw.push({ name, ...span(stmt && stmt.declaration === n ? stmt : n) }); next = name;
    } else if (n.type === 'MethodDefinition' || n.type === 'PropertyDefinition' || n.type === 'Property') {
      const k = key(n.key, n.computed);
      if (k !== null && isFn(n.value)) { const name = join(scope, k); raw.push({ name, ...span(n) }); next = name; walk(n.value.body, next, null); walk(n.value.params, next, null); return; }
      if (k !== null && n.value?.type === 'ObjectExpression') next = join(scope, k);
    } else if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier') {
      const name = join(scope, n.id.name);
      if (isFn(n.init)) { raw.push({ name, ...span(nextStmt ?? n) }); walk(n.init.body, name, null); walk(n.init.params, name, null); return; }
      if (n.init?.type === 'ObjectExpression' || n.init?.type === 'ClassExpression') next = name;
    } else if (n.type === 'ExportDefaultDeclaration' && isFn(n.declaration) && n.declaration.type !== 'FunctionDeclaration') {
      raw.push({ name: join(scope, 'default'), ...span(n) }); next = join(scope, 'default');
    }
    for (const k of Object.keys(n)) if (!skip.has(k)) walk(n[k], next, nextStmt);
  };
  walk(ast.body, '', null);
  raw.sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const seen = new Map();
  return raw.map((r) => { const c = (seen.get(r.name) ?? 0) + 1; seen.set(r.name, c); return c === 1 ? r : { ...r, name: `${r.name}#${c}` }; });
}

/**
 * TS/TSX extractor over measure.mjs `parseTs(repoRoot, file, text, { toolsRoot })` (the shared typescript-eslint parser) and `symbolsFromAst`.
 * A parse error propagates and becomes a WARN at the caller.
 */
export function tsExtractor({ parseTs, toolsRoot }) {
  return async (file, text) => symbolsFromAst(await parseTs(toolsRoot, file, text, { toolsRoot }));
}

/**
 * PowerShell extractor over a measure module's `measureFile(repoRoot, file, { toolsRoot })` -> [{ function, startLine, endLine }].
 * measureFile reads from disk, so the historical text is written to a scratch folder under the same relative path.
 */
export function measureExtractor({ measureFile, toolsRoot }) {
  return async (file, text) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cochange-'));
    try {
      const abs = path.join(dir, file);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, text);
      const rows = await measureFile(dir, file, { toolsRoot });
      return rows.map((r) => ({ name: r.function, startLine: r.startLine, endLine: r.endLine }));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
}

/** The standard extractor table for this repo's languages. `measure` is the refactorer/measure.mjs module namespace. */
export function defaultExtractors({ measure, toolsRoot, python }) {
  const ts = tsExtractor({ parseTs: measure.parseTs, toolsRoot });
  const ps = measureExtractor({ measureFile: measure.measureFile, toolsRoot });
  const py = pythonExtractor({ python });
  return { '.ts': ts, '.tsx': ts, '.js': ts, '.mjs': ts, '.ps1': ps, '.psm1': ps, '.py': py };
}
