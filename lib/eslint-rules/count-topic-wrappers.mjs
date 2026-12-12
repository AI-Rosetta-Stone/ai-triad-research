// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Two counts (t/2067, platform separation phase 2): (a) the references to `@deprecated [topic-wrapper]` exports outside lib/topic, and
// (b) the files that import BUILTIN_AI_CONTEXT or BUILTIN_AI_MANIFEST outside lib/topic, tests and the named app edges (an import scan, criterion 2(b)).
//
// A phase 2 slice turns a hard-coded camp list into a context-taking function and keeps the old export as a wrapper over the
// built-in AI context, tagged `@deprecated [topic-wrapper] ...`. Phase 2 ends when no platform code calls a wrapper, which the
// camp-literal count cannot see. This script counts those calls with typescript-eslint's `no-deprecated` rule, report only:
//
//   node lib/eslint-rules/count-topic-wrappers.mjs            print the total and the per-area and per-file counts as JSON
//   node lib/eslint-rules/count-topic-wrappers.mjs --sites    print every reference as file:line:message JSON lines
//
// NOT a "may only go down" count: it RISES when a slice turns an export into a wrapper (that is when its callers become visible)
// and is zero at the end of phase 2. Areas without a type-aware lint config cannot be counted and are listed under `skipped`
// (none today; summary-viewer was one until t/2068), never counted as zero. Production source only: tests, declaration files and lib/topic itself
// (where the wrappers are defined) are left out. Exit code 0 unless the scan could not run.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';

/** The tag every wrapper's @deprecated text starts with; the filter for this count. */
export const WRAPPER_TAG = '[topic-wrapper]';
const REPO_ROOT = join(fileURLToPath(import.meta.url), '..', '..', '..');

/**
 * The app edges allowed to import BUILTIN_AI_CONTEXT or BUILTIN_AI_MANIFEST: where an app chooses its topic (t/2067 criterion 2(b)). Every other importer
 * (the files that define a wrapper over it included, until the wrapper goes) is counted.
 */
export const BUILTIN_EDGES = [
  'taxonomy-editor/src/renderer/index.tsx',
  'taxonomy-editor/src/server/server.ts',
  'taxonomy-editor/src/renderer/topic/testing.tsx',
  'summary-viewer/src/main/main.ts',
  'summary-viewer/src/renderer/index.tsx',
];

/** The source roots the import scan reads, per area. */
const SCAN_ROOTS = [
  { name: 'lib', dir: 'lib' },
  { name: 'taxonomy-editor', dir: 'taxonomy-editor/src' },
  { name: 'summary-viewer', dir: 'summary-viewer/src' },
];

const NAMES = '(?:BUILTIN_AI_CONTEXT|BUILTIN_AI_MANIFEST)';
// A named import, or a named re-export (`export { BUILTIN_AI_CONTEXT as X } from`), of either constant.
const NAMED = new RegExp(String.raw`(?:import|export)\s+(?:type\s+)?\{[^}]*\b${NAMES}\b[^}]*\}\s*from\s*['"]`);
// The modules that can hand out the constants. A namespace import or "export *" of one, or a dynamic import() of one, can reach them
// without naming them, so those forms are counted too (conservatively: one that never touches the constants still counts).
const TOPIC_MODULE = String.raw`['"][^'"]*/topic/(?:browser|index|builtinContext|builtinAi)(?:\.js)?['"]`;
const NAMESPACE = new RegExp(String.raw`(?:import|export)\s+(?:type\s+)?\*\s+(?:as\s+[\w$]+\s+)?from\s*${TOPIC_MODULE}`);
const DYNAMIC = new RegExp(String.raw`\bimport\s*\(\s*${TOPIC_MODULE}\s*\)`);

/**
 * True when the source reaches BUILTIN_AI_CONTEXT or BUILTIN_AI_MANIFEST by a named import, a named re-export, a namespace import or
 * `export *` of a topic module, or a dynamic import() of one (a mention in a comment does not count).
 */
export function importsBuiltinContext(text) {
  return NAMED.test(text) || NAMESPACE.test(text) || DYNAMIC.test(text);
}

/** Files (repo-relative) that import BUILTIN_AI_CONTEXT, outside lib/topic and the named edges, per area. Production source only. */
export function countBuiltinImports(roots = SCAN_ROOTS, edges = BUILTIN_EDGES, repoRoot = REPO_ROOT) {
  const byArea = {};
  const perFile = {};
  const filesByArea = {};
  for (const { name, dir } of roots) {
    filesByArea[name] = [];
    const abs = join(repoRoot, dir);
    byArea[name] = 0;
    if (!existsSync(abs)) continue;
    for (const f of walk(abs)) {
      const file = relative(repoRoot, f).replace(/\\/g, '/');
      if (file.startsWith('lib/topic/') || edges.includes(file)) continue;
      if (importsBuiltinContext(readFileSync(f, 'utf8'))) { byArea[name]++; perFile[file] = 1; filesByArea[name].push(file); }
    }
  }
  return { total: Object.values(byArea).reduce((a, b) => a + b, 0), byArea, files: filesByArea, edges, perFile: Object.fromEntries(Object.entries(perFile).sort(([a], [b]) => a.localeCompare(b))) };
}

/** area -> its tsconfig root, or null when the area has no type-aware lint setup yet. */
export const AREAS = [
  { name: 'lib', root: 'lib', glob: '**/*.ts' },
  { name: 'taxonomy-editor', root: 'taxonomy-editor', glob: 'src/**/*.{ts,tsx}' },
  { name: 'summary-viewer', root: 'summary-viewer', glob: 'src/**/*.{ts,tsx}' }, // type-aware since t/2068 (#6882)
];

const IGNORES = ['**/*.test.ts', '**/*.test.tsx', '**/*.spec.ts', '**/*.d.ts', '**/__tests__/**', '**/__fixtures__/**', '**/node_modules/**', 'lib/topic/**'];

/** Keep only the no-deprecated messages that name a wrapper. */
export function wrapperMessages(messages) {
  return messages.filter((m) => m.ruleId === '@typescript-eslint/no-deprecated' && m.message.includes(WRAPPER_TAG));
}

/** Every .ts/.tsx source file under a directory, skipping dependencies, build output and the ignored kinds (a plain walk, no type info). */
function* walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) { if (!['node_modules', 'dist', 'build', 'out', 'coverage', '__tests__', '__fixtures__', '.git'].includes(e.name)) yield* walk(full); }
    else if (/\.(ts|tsx)$/.test(e.name) && !/\.(d|test|spec)\.(ts|tsx)$/.test(e.name)) yield full;
  }
}

const NAME_AFTER_TAG = String.raw`/\*\*(?:(?!\*/)[\s\S])*?@deprecated\s+\[topic-wrapper\](?:(?!\*/)[\s\S])*?\*/\s*export\s+(?:async\s+)?(?:function|const|let|class|type|interface)\s+([A-Za-z_$][\w$]*)`;

/** The names of the exports tagged `@deprecated [topic-wrapper]`: the identifier on the declaration that follows the doc comment. */
export function wrapperNames(sources) {
  const names = new Set();
  for (const text of sources) for (const m of text.matchAll(new RegExp(NAME_AFTER_TAG, 'g'))) names.add(m[1]);
  return [...names];
}

/** Files under the area that mention a wrapper by name: the only ones the type-aware pass has to read (a full pass takes minutes). */
export function candidateFiles(areaRoot, names) {
  if (names.length === 0) return [];
  const re = new RegExp(String.raw`(?<![\w$])(?:${names.map((n) => n.replace(/\$/g, String.raw`\$`)).join('|')})(?![\w$])`);
  return [...walk(areaRoot)].filter((f) => re.test(readFileSync(f, 'utf8')));
}

async function scanArea(area, names) {
  const cwd = join(REPO_ROOT, area.root);
  const eslint = new ESLint({
    cwd,
    overrideConfigFile: true,
    ignore: false,
    overrideConfig: [
      { ignores: IGNORES.map((g) => (g.startsWith('lib/topic') ? `../${g}` : g)) },
      {
        files: [area.glob],
        languageOptions: { parser: tseslint.parser, parserOptions: { projectService: true, tsconfigRootDir: cwd } },
        plugins: { '@typescript-eslint': tseslint.plugin },
        rules: { '@typescript-eslint/no-deprecated': 'warn' },
      },
    ],
  });
  const files = candidateFiles(join(cwd, area.glob.startsWith('src') ? 'src' : '.'), names).filter((f) => !relative(REPO_ROOT, f).replace(/\\/g, '/').startsWith('lib/topic/'));
  if (files.length === 0) return [];
  const results = await eslint.lintFiles(files);
  const sites = [];
  for (const r of results) {
    const file = relative(REPO_ROOT, r.filePath).replace(/\\/g, '/');
    if (file.startsWith('lib/topic/')) continue;
    for (const m of wrapperMessages(r.messages)) sites.push({ file, line: m.line, message: m.message.slice(0, 160) });
  }
  return sites;
}

export async function countTopicWrappers(areas = AREAS) {
  const libFiles = [...walk(join(REPO_ROOT, 'lib'))];
  const defining = new Set();
  const names = [];
  for (const f of libFiles) {
    const found = wrapperNames([readFileSync(f, 'utf8')]);
    if (found.length > 0) { defining.add(relative(REPO_ROOT, f).replace(/\\/g, '/')); names.push(...found); }
  }
  const sitesByArea = {};
  const skipped = [];
  for (const area of areas) {
    if (area.root === null || !existsSync(join(REPO_ROOT, area.root))) { skipped.push(area.name); continue; }
    sitesByArea[area.name] = (await scanArea(area, [...new Set(names)])).filter((x) => !defining.has(x.file)); // a wrapper calling another in its own file is part of the wrapper
  }
  const perFile = {};
  for (const sites of Object.values(sitesByArea)) for (const s of sites) perFile[s.file] = (perFile[s.file] ?? 0) + 1;
  const byArea = Object.fromEntries(Object.entries(sitesByArea).map(([k, v]) => [k, v.length]));
  const total = Object.values(byArea).reduce((a, b) => a + b, 0);
  return { total, names, byArea, skipped, perFile: Object.fromEntries(Object.entries(perFile).sort(([a], [b]) => a.localeCompare(b))), sites: Object.values(sitesByArea).flat() };
}

if (process.argv[1] && process.argv[1].endsWith('count-topic-wrappers.mjs')) {
  try {
    const out = await countTopicWrappers();
    if (process.argv.includes('--sites')) for (const s of out.sites) console.log(JSON.stringify(s));
    else console.log(JSON.stringify({ tag: WRAPPER_TAG, total: out.total, wrappers: out.names, byArea: out.byArea, skipped: out.skipped, perFile: out.perFile, builtinContextImports: countBuiltinImports() }, null, 2));
  } catch (err) {
    console.error(`ERROR: the topic-wrapper count could not run: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
