// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// t/2770: count manifest-derived camp literals in content files, counting mode.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export const CONTENT_EXCLUSIONS = [
  { prefix: 'tests/', reason: 'test code and fixtures must not create product-content evidence' },
  { prefix: 'docs/', reason: 'documentation is reviewed separately from shipped content' },
  { prefix: 'lib/debate/promptParity/', reason: 'prompt parity fixtures are comparison data, not shipped content' },
  { prefix: 'lib/topic/builtin-ai-manifest.json', reason: 'the manifest is the vocabulary source itself' },
  { contains: '/__tests__/', reason: 'test suites and test snapshots are not shipped content' },
  { contains: '/fixtures/', reason: 'fixtures are test data, not shipped content' },
  { contains: '/snapshots/', reason: 'snapshots are test artifacts, not shipped content' },
];

const EXTENSIONS = new Set(['.prompt', '.json', '.jsonl', '.css', '.md', '.markdown', '.txt', '.psm1']);
const ROOTS = ['lib', 'scripts', 'taxonomy-editor/src', 'summary-viewer/src', 'workflow-app', 'taxonomy/schemas'];
const SKIP_DIRS = new Set(['.git', 'node_modules', '.worktrees', 'dist', 'build', 'coverage']);

function normalizedPath(root, file) {
  return relative(root, file).split(sep).join('/');
}

function excludedPath(path) {
  for (const rule of CONTENT_EXCLUSIONS) {
    if (rule.prefix && path.startsWith(rule.prefix)) return rule.reason;
    if (rule.prefix && path === rule.prefix.slice(0, -1)) return rule.reason;
    if (rule.contains && `/${path}`.includes(rule.contains)) return rule.reason;
  }
  return null;
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function wholePhraseCount(text, phrase) {
  const escaped = escapeRegex(phrase);
  const re = new RegExp(`\\b${escaped}\\b`, 'giu');
  let count = 0;
  while (re.exec(text)) count += 1;
  return count;
}

function countIdPrefixes(text, prefixes) {
  if (!prefixes.length) return 0;
  const re = new RegExp(`\\b(?:${prefixes.map(escapeRegex).join('|')})-[A-Za-z0-9][A-Za-z0-9_.-]*`, 'gi');
  let count = 0;
  while (re.exec(text)) count += 1;
  return count;
}

export function countContentCampLiterals(root) {
  const manifestPath = join(root, 'lib/topic/builtin-ai-manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const camps = Array.isArray(manifest.camps) ? manifest.camps : null;
  if (!camps || !camps.length) throw new Error('built-in manifest has no camps array');
  const domainPhrase = manifest?.topic?.framing?.domainPhrase;
  if (typeof domainPhrase !== 'string' || !domainPhrase.trim()) throw new Error('built-in manifest has no topic.framing.domainPhrase');

  const phrases = new Set([domainPhrase]);
  const prefixes = new Set();
  for (const camp of camps) {
    for (const field of ['key', 'label', 'shortLabel']) {
      if (typeof camp[field] === 'string' && camp[field].trim()) phrases.add(camp[field]);
    }
    if (typeof camp.prefix === 'string' && camp.prefix.trim()) prefixes.add(camp.prefix);
  }

  const files = [];
  function visit(abs) {
    let entries;
    try { entries = readdirSync(abs, { withFileTypes: true }); } catch (err) { if (err.code === 'ENOENT') return; throw new Error(`could not read ${abs}: ${err.message}`); }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) visit(join(abs, entry.name));
      } else if (entry.isFile() && EXTENSIONS.has(extname(entry.name).toLowerCase())) {
        files.push(join(abs, entry.name));
      }
    }
  }

  for (const rootPath of ROOTS) visit(join(root, rootPath));
  const rootRegistries = ['package.json', 'pnpm-workspace.yaml', 'ai-models.json', 'taxonomy', 'policy_actions.json'];
  for (const registry of rootRegistries) {
    const abs = join(root, registry);
    try {
      if (statSync(abs).isDirectory()) visit(abs);
      else files.push(abs);
    } catch {}
  }

  const perFile = {};
  let total = 0;
  for (const file of [...new Set(files)]) {
    const rel = normalizedPath(root, file);
    const reason = excludedPath(rel);
    if (reason) continue;
    let text;
    try { text = readFileSync(file, 'utf8'); } catch (err) { throw new Error(`could not read ${rel}: ${err.message}`); }
    let count = 0;
    for (const phrase of phrases) count += wholePhraseCount(text, phrase);
    count += countIdPrefixes(text, [...prefixes]);
    if (count > 0) perFile[rel] = count;
    total += count;
  }
  return { total, perFile, phrases: [...phrases].sort(), prefixes: [...prefixes].sort(), exclusions: CONTENT_EXCLUSIONS };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const result = countContentCampLiterals(process.cwd());
    console.log(JSON.stringify(result));
  } catch (err) {
    console.error(String(err.message || err));
    process.exit(2);
  }
}
