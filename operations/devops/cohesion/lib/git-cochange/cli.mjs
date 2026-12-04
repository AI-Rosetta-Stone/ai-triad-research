// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1131: CLI for git-cochange. node cli.mjs --repo <path> [--until <iso>] --window-days N --train-days N [--config <file.mjs>] [--out <file>]
// The config module's default export may set ticketRegex, ticketId, maxFiles, isDocsFile, isRefactorerCommit, includeFile, extractors.
// Result is JSON on stdout (or --out). WARN lines go to stderr. Failures print the ActionableError and exit 1.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { actionableError, analyze } from './index.mjs';

const KNOWN = ['repo', 'until', 'window-days', 'train-days', 'config', 'out'];

export function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw actionableError({ goal: 'Parse arguments', problem: `unexpected argument ${a}`, location: 'cli.mjs', nextSteps: ['Use --repo, --until, --window-days, --train-days, --config, --out'] });
    const key = a.slice(2);
    // t/1141: an unknown flag (a typo like --windows-days) used to be accepted and ignored, silently running with defaults.
    if (!KNOWN.includes(key)) throw actionableError({ goal: 'Parse arguments', problem: `unknown argument ${a}`, location: 'cli.mjs', nextSteps: [`Use ${KNOWN.map((k) => `--${k}`).join(', ')}`] });
    const val = argv[++i];
    if (val === undefined) throw actionableError({ goal: 'Parse arguments', problem: `${a} needs a value`, location: 'cli.mjs', nextSteps: [`Pass a value after ${a}`] });
    o[key] = val;
  }
  return o;
}

export async function main(argv) {
  const args = parseArgs(argv);
  const config = args.config ? (await import(pathToFileURL(path.resolve(args.config)).href)).default ?? {} : {};
  if (args.until) config.until = args.until;
  if (args['window-days']) config.windowDays = Number(args['window-days']);
  if (args['train-days']) config.trainDays = Number(args['train-days']);
  const result = await analyze(path.resolve(args.repo ?? '.'), config);
  const text = `${JSON.stringify(result, null, 2)}\n`;
  if (args.out) fs.writeFileSync(args.out, text); else process.stdout.write(text);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).catch((err) => { process.stderr.write(`${err.message}\n`); process.exit(1); });
}
