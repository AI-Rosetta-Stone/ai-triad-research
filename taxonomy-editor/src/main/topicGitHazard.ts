// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3344 (Security, t/3344#3): the terminal, PowerShell and other child processes run plain git in the open topic, so a folder
// opened through the switcher may hold nothing that plain git would run. Only fs and path: chosenTopic.ts loads this first.

import fs from 'fs';
import path from 'path';

/** More folders than this cannot be checked, so the folder is not opened. */
const MAX_FOLDERS = 50_000;

/** The folders of the topic that may be git repositories, relative to it. */
const REPOSITORIES = ['', 'sources'];

function hooksProblem(repository: string): string | null {
  const hooks = path.join(repository, '.git', 'hooks');
  if (!fs.existsSync(hooks)) return null;
  const hook = fs.readdirSync(hooks).find((name) => !name.toLowerCase().endsWith('.sample'));
  return hook === undefined ? null : `'${path.join(hooks, hook)}' is a git hook, which git would run. Remove it, then open the topic again.`;
}

/** git takes a folder for a repository on HEAD with objects and refs, or HEAD with a commondir file pointing at them. */
const isBareRepository = (names: string[]): boolean =>
  names.includes('head') && (names.includes('commondir') || (names.includes('objects') && names.includes('refs')));

/** Why plain git anywhere in the folder could run the folder author's code, or null. Links are not followed. Throws when unreadable. */
export function plainGitHazard(folder: string): string | null {
  const root = path.resolve(folder);
  const allowed = REPOSITORIES.map((r) => path.join(root, r));
  const waiting = [root];
  for (let seen = 0; waiting.length > 0; seen += 1) {
    if (seen >= MAX_FOLDERS) return 'That folder holds too many folders to check, so it is not opened.';
    const dir = waiting.pop() as string;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    if (isBareRepository(entries.map((e) => e.name.toLowerCase()))) return `'${dir}' is a git repository where none belongs. Remove it, then open the topic again.`;
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.name.toLowerCase() === '.git') {
        if (!allowed.some((a) => path.relative(a, dir) === '')) return `'${full}' is a git repository where none belongs. Remove it, then open the topic again.`;
      } else if (entry.isDirectory()) {
        waiting.push(full);
      }
    }
  }
  for (const repository of allowed) {
    const problem = hooksProblem(repository);
    if (problem) return problem;
  }
  return null;
}
