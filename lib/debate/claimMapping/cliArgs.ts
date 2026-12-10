// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** Arguments of the claim-mapping CLI (t/1272, part 3b). Strict: an unknown flag, a repeated flag or a bad number is refused, never ignored. */

import { ActionableError } from '../errors.js';

export interface CliArgs {
  nodes: string[];
  nodesFile?: string;
  select?: number;
  out?: string;
  index?: string;
  maxUsd?: number;
  firstNodeMaxUsd?: number;
  ledgerRef?: string;
  confirmSpend: boolean;
}

const VALUE_FLAGS = new Set(['node', 'nodes-file', 'select', 'out', 'index', 'max-usd', 'first-node-max-usd', 'ledger-ref']);
const BOOL_FLAGS = new Set(['confirm-spend']);

function refuse(problem: string): never {
  throw new ActionableError({
    goal: 'Read the claim-mapping arguments',
    problem,
    location: 'claimMapping/cliArgs.parseArgs',
    nextSteps: ['Usage: claimMappingCli.ts (--node <id> ... | --nodes-file <json> | --select <n>) [--out <dir>] [--index <dir>] [--max-usd <n> --ledger-ref t/1050#N --confirm-spend] [--first-node-max-usd <n>]'],
  });
}

const positive = (name: string, raw: string): number => {
  const n = Number(raw);
  if (!(n > 0) || !Number.isFinite(n)) refuse(`--${name} must be a positive number, got ${JSON.stringify(raw)}`);
  return n;
};

/** What each value flag does with its value. */
const SETTERS: Record<string, (out: CliArgs, value: string) => void> = {
  'node': (o, v) => { o.nodes.push(v); },
  'nodes-file': (o, v) => { o.nodesFile = v; },
  'select': (o, v) => { o.select = Math.floor(positive('select', v)); },
  'out': (o, v) => { o.out = v; },
  'index': (o, v) => { o.index = v; },
  'max-usd': (o, v) => { o.maxUsd = positive('max-usd', v); },
  'first-node-max-usd': (o, v) => { o.firstNodeMaxUsd = positive('first-node-max-usd', v); },
  'ledger-ref': (o, v) => { o.ledgerRef = v; },
};

export function parseArgs(argv: readonly string[]): CliArgs {
  const out: CliArgs = { nodes: [], confirmSpend: false };
  const seen = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) refuse(`unexpected argument ${JSON.stringify(a)}`);
    const name = a.slice(2);
    const isBool = BOOL_FLAGS.has(name);
    if (!isBool && !VALUE_FLAGS.has(name)) refuse(`unknown flag ${a}`);
    if (name !== 'node' && seen.has(name)) refuse(`${a} is given twice`);
    seen.add(name);
    if (isBool) { out.confirmSpend = true; continue; }
    const value = argv[++i];
    if (value === undefined || value.startsWith('--')) refuse(`${a} needs a value`);
    SETTERS[name](out, value);
  }
  const sources = [out.nodes.length > 0, out.nodesFile !== undefined, out.select !== undefined].filter(Boolean).length;
  if (sources !== 1) refuse('give exactly one of --node, --nodes-file, --select');
  return out;
}
