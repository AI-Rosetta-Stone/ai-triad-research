#!/usr/bin/env node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3677: GitHub release assets are named by file name alone, and softprops/action-gh-release from 3.1.0 refuses two files that
// share one. release.yml runs this before the release step, on the same `files:` patterns that step attaches, so a collision stops
// the job with both paths named. Usage: node operations/devops/release-assets.mjs <workflow.yml>   (run from the artifacts' parent)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The patterns under the release step's `files: |` block. */
export function filePatterns(workflowText) {
  const lines = workflowText.replace(/\r\n/g, '\n').split('\n');
  const at = lines.findIndex((l) => /^\s+files: \|\s*$/.test(l));
  if (at < 0) return [];
  const indent = lines[at].search(/\S/);
  const out = [];
  for (const line of lines.slice(at + 1)) {
    if (line.trim() && line.search(/\S/) <= indent) break;
    if (line.trim()) out.push(line.trim());
  }
  return out;
}

const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));

/** The files one pattern matches. Only `dir/**` and `dir/<name with *>` are understood; anything else is refused, not guessed. */
export function expand(pattern, root) {
  const slash = pattern.lastIndexOf('/');
  const dir = pattern.slice(0, slash);
  const leaf = pattern.slice(slash + 1);
  if (slash < 0 || /[*?[{]/.test(dir) || /[?[{]/.test(leaf)) throw new Error(`release-assets: unsupported pattern '${pattern}'; use dir/** or dir/name-with-*`);
  const abs = path.join(root, dir);
  if (!fs.existsSync(abs)) return [];
  if (leaf === '**') return walk(abs);
  const re = new RegExp(`^${leaf.split('*').map((s) => s.replace(/[.+^$()|\\]/g, '\\$&')).join('.*')}$`);
  return fs.readdirSync(abs, { withFileTypes: true }).filter((e) => e.isFile() && re.test(e.name)).map((e) => path.join(abs, e.name));
}

/** Problems with what would be attached: a pattern matching nothing, or two files with one name (ignoring case). Empty = fine. */
export function assetProblems(patterns, root) {
  if (!patterns.length) return ['no `files:` patterns found'];
  const problems = [];
  const byName = new Map();
  for (const pattern of patterns) {
    const files = expand(pattern, root);
    if (!files.length) problems.push(`'${pattern}' matches no file`);
    for (const f of files) {
      const key = path.basename(f).toLowerCase();
      byName.set(key, [...(byName.get(key) ?? []), path.relative(root, f).split(path.sep).join('/')]);
    }
  }
  for (const paths of byName.values()) if (paths.length > 1) problems.push(`same asset name: ${paths.join(' and ')}`);
  return problems;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const problems = assetProblems(filePatterns(fs.readFileSync(process.argv[2], 'utf8')), process.cwd());
  for (const p of problems) console.log(`::error::release-assets: ${p}`);
  if (problems.length) process.exit(1);
  console.log('release-assets: every asset name is unique.');
}
