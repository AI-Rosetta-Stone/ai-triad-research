// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// t/2770: count manifest-derived camp literals in shipped content files, counting mode.
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { extname, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export const CONTENT_EXCLUSIONS = [
  { prefix: 'tests/', reason: 'tests are verification code and fixtures, not shipped content' },
  { segment: 'tests', reason: 'nested test directories are verification code, not shipped content' },
  { prefix: 'docs/', reason: 'documentation is not shipped product content inventory' },
  { segment: 'docs', reason: 'nested documentation directories are not shipped product content inventory' },
  { prefix: 'lib/debate/promptParity/', reason: 'prompt parity fixtures are comparison data, not shipped content' },
  { prefix: 'lib/debate/exp-1438-results/', reason: 'saved experiment output is research evidence, not shipped content' },
  { prefix: 'lib/debate/calibration/', reason: 'calibration run logs and per-user records are runtime evidence, not shipped content' },
  { prefix: 'lib/entities/aliasPolicyFixtures.json', reason: 'entity alias fixture data is test evidence, not shipped content' },
  { prefix: 'scripts/archive/', reason: 'archived run/lineage reports are runtime evidence, not shipped content' },
  { segment: '__tests__', reason: 'test directories are verification code and fixtures, not shipped content' },
  { segment: '__fixtures__', reason: 'fixture directories are test data, not shipped content' },
  { segment: 'fixtures', reason: 'fixture directories are test data, not shipped content' },
  { segment: '__snapshots__', reason: 'snapshot directories are test artifacts, not shipped content' },
  { segment: 'snapshots', reason: 'snapshot directories are test artifacts, not shipped content' },
  { prefix: 'scripts/data-mutations/', reason: 'frozen records of past data changes are audit artifacts, not shipped content' },
  { exact: 'scripts/fol-eval-fn-fixture.json', reason: 'FOL evaluation fixture data is test evidence, not shipped content' },
  { exact: 'scripts/TalmudicDebate/Log-From-Run-TalmudicDebate.txt', reason: 'the Talmudic debate run log is runtime evidence, not shipped content' },
  { prefix: 'lib/topic/builtin-ai-manifest.json', reason: 'the manifest is the vocabulary source itself' },
];

const EXTENSIONS = new Set([
  '.prompt',
  '.json',
  '.jsonl',
  '.yaml',
  '.yml',
  '.css',
  '.md',
  '.markdown',
  '.txt',
  '.psm1',
]);

const ROOTS = [
  'lib',
  'scripts',
  'taxonomy-editor/src',
  'summary-viewer/src',
  'workflow-app',
  'taxonomy/schemas',
];

const ROOT_REGISTRIES = [
  'package.json',
  'pnpm-workspace.yaml',
  'ai-models.json',
  'ai-usages.json',
];

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '.worktrees',
  'dist',
  'build',
  'coverage',
]);

function normalizedPath(root, file) {
  return relative(root, file).split(sep).join('/');
}

function excludedPath(path) {
  const parts = path.split('/');

  for (const rule of CONTENT_EXCLUSIONS) {
    if (rule.prefix && path.startsWith(rule.prefix)) {
      return rule.reason;
    }
    if (rule.segment && parts.includes(rule.segment)) {
      return rule.reason;
    }
    if (rule.exact && path === rule.exact) {
      return rule.reason;
    }
  }

  return null;
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function validateRequiredInputs(root, manifest) {
  if (!Array.isArray(manifest.camps) || manifest.camps.length === 0) {
    throw new Error('built-in manifest has no camps array');
  }

  const domainPhrase = manifest?.topic?.framing?.domainPhrase;
  if (typeof domainPhrase !== 'string' || !domainPhrase.trim()) {
    throw new Error('built-in manifest has no topic.framing.domainPhrase');
  }

  for (const required of ROOTS) {
    const abs = join(root, required);
    let info;
    try {
      info = statSync(abs);
    } catch (err) {
      throw new Error(`required content root ${required} is missing or unreadable: ${err.message}`);
    }
    if (!info.isDirectory()) {
      throw new Error(`required content root ${required} is not a directory`);
    }
  }

  for (const required of ROOT_REGISTRIES) {
    const abs = join(root, required);
    let info;
    try {
      info = statSync(abs);
    } catch (err) {
      throw new Error(`required content registry ${required} is missing or unreadable: ${err.message}`);
    }
    if (!info.isFile()) {
      throw new Error(`required content registry ${required} is not a file`);
    }
  }

  return domainPhrase;
}

function buildVocabulary(manifest, domainPhrase) {
  const alternatives = new Set([domainPhrase]);
  const prefixes = new Set();

  for (const camp of manifest.camps) {
    for (const field of ['key', 'label', 'shortLabel']) {
      if (typeof camp[field] !== 'string' || !camp[field].trim()) {
        throw new Error(`built-in manifest camp ${camp.key ?? '<unknown>'} has missing ${field}`);
      }
      alternatives.add(camp[field]);
    }

    if (typeof camp.prefix !== 'string' || !camp.prefix.trim()) {
      throw new Error(`built-in manifest camp ${camp.key ?? '<unknown>'} has missing prefix`);
    }
    prefixes.add(camp.prefix);
  }

  return { alternatives, prefixes };
}

function trackedFiles(root) {
  if (!existsSync(join(root, '.git'))) {
    return null;
  }

  const r = spawnSync(
    'git',
    ['-C', root, 'ls-files', '-z', '--', ...ROOTS, ...ROOT_REGISTRIES],
    { encoding: 'utf8' },
  );

  if (r.error) {
    throw new Error(`git ls-files did not run: ${r.error.message}`);
  }
  if (r.status !== 0) {
    throw new Error(`git ls-files failed: ${(r.stderr || '').trim()}`);
  }

  return r.stdout.split('\0').filter(Boolean).map((path) => join(root, path));
}

function folderWalkFiles(root) {
  const files = [];

  function visit(abs) {
    let entries;
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch (err) {
      throw new Error(`could not read required content root ${abs}: ${err.message}`);
    }

    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) {
          visit(join(abs, entry.name));
        }
      } else if (entry.isFile() && EXTENSIONS.has(extname(entry.name).toLowerCase())) {
        files.push(join(abs, entry.name));
      }
    }
  }

  for (const rootPath of ROOTS) {
    visit(join(root, rootPath));
  }
  for (const registry of ROOT_REGISTRIES) {
    files.push(join(root, registry));
  }

  console.warn(
    '[camp-literal-counter] WARN: .git was missing; using the folder walk, which can include untracked files.',
  );
  return files;
}

export function countContentCampLiterals(root) {
  const manifestPath = join(root, 'lib/topic/builtin-ai-manifest.json');
  let manifest;

  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    throw new Error(
      `built-in manifest could not be read at lib/topic/builtin-ai-manifest.json: ${err.message}`,
    );
  }

  const domainPhrase = validateRequiredInputs(root, manifest);
  const { alternatives, prefixes } = buildVocabulary(manifest, domainPhrase);

  let aiUsages;
  try {
    aiUsages = JSON.parse(readFileSync(join(root, 'ai-usages.json'), 'utf8'));
  } catch (err) {
    throw new Error(`ai-usages.json could not be read: ${err.message}`);
  }
  if (!aiUsages || typeof aiUsages !== 'object' || Array.isArray(aiUsages)) {
    throw new Error('ai-usages.json is not a JSON object');
  }

  const parts = [...alternatives]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegex);
  const prefixAlternatives = [...prefixes].map(escapeRegex);
  const matchRe = new RegExp(
    `\\b(?:${parts.join('|')})(?![A-Za-z0-9])|\\b(?:${prefixAlternatives.join('|')})-[A-Za-z0-9][A-Za-z0-9_.-]*`,
    'giu',
  );

  let files = trackedFiles(root);
  if (files === null) {
    files = folderWalkFiles(root);
  }

  const perFile = {};
  let total = 0;

  for (const file of [...new Set(files)]) {
    const rel = normalizedPath(root, file);
    const reason = excludedPath(rel);
    if (reason) {
      continue;
    }
    if (!EXTENSIONS.has(extname(file).toLowerCase())) {
      continue;
    }

    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch (err) {
      throw new Error(`could not read ${rel}: ${err.message}`);
    }

    matchRe.lastIndex = 0;
    let count = 0;
    while (matchRe.exec(text)) {
      count += 1;
    }

    if (count > 0) {
      perFile[rel] = count;
    }
    total += count;
  }

  return {
    total,
    perFile,
    phrases: [...alternatives].sort(),
    prefixes: [...prefixes].sort(),
    exclusions: CONTENT_EXCLUSIONS,
    roots: ROOTS,
    registries: ROOT_REGISTRIES,
    countRule: 'one match per text span; overlapping alternatives/ID-prefix matches are counted once',
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    console.log(JSON.stringify(countContentCampLiterals(process.cwd())));
  } catch (err) {
    console.error(String(err.message || err));
    process.exit(2);
  }
}
