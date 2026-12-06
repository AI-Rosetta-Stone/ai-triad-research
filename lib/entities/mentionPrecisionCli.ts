// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * CLI for the t/1411 precision measurement. $0, read-only on the data repo: it reads a containers JSON (the exact
 * analyzed text of each container, one string per container id) and entities.json, and writes only where told.
 *
 *   rescan --containers c.json --entities entities.json --policy none|shipped --out mentions.json
 *   sample --mentions mentions.json --containers c.json --n 200 --seed 1411 --out sample.json
 *   score  --sample sample.json --labels labels.json
 *
 * `sample.json` lists each sampled mention with its quote, surface, entity name and a context window, for a human to
 * label; `labels.json` maps a mention key (container@offset#entity) to true when the quote refers to that entity.
 * Exit codes: 0 done, 2 refused (bad input), 1 unexpected error.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ActionableError } from '../debate/errors.js';
import { ALIAS_POLICY } from './aliasPolicy.js';
import { NO_POLICY, mentionKey, precisionOf, rescan, sample, type MentionRow } from './mentionPrecision.js';

const argOf = (argv: readonly string[], name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};

const need = (argv: readonly string[], name: string): string => {
  const v = argOf(argv, name);
  if (!v) {
    throw new ActionableError({ goal: 'Run the mention precision tool', problem: `--${name} is required`, location: 'mentionPrecisionCli', nextSteps: ['See the usage in the file header'] });
  }
  return v;
};

const readJson = <T>(p: string): T => JSON.parse(fs.readFileSync(p, 'utf8')) as T;
const writeJson = (p: string, v: unknown): void => {
  fs.mkdirSync(path.dirname(path.resolve(p)), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(v, null, 1));
};

interface EntityFile { entities: { id: string; name: string; aliases?: string[] | null; status?: string }[] }

async function execute(argv: readonly string[], log: (l: string) => void): Promise<number> {
  const cmd = argv[0];
  if (cmd === 'rescan') {
    const containers = readJson<Record<string, string>>(need(argv, 'containers'));
    const entities = readJson<EntityFile>(need(argv, 'entities')).entities;
    const policy = need(argv, 'policy') === 'none' ? NO_POLICY : ALIAS_POLICY;
    const rows = rescan(containers, entities, policy);
    writeJson(need(argv, 'out'), rows);
    log(`rescan: ${rows.length} mentions in ${Object.keys(containers).length} containers (policy ${argOf(argv, 'policy')})`);
    return 0;
  }
  if (cmd === 'sample') {
    const rows = readJson<MentionRow[]>(need(argv, 'mentions'));
    const containers = readJson<Record<string, string>>(need(argv, 'containers'));
    const names = new Map(readJson<EntityFile>(need(argv, 'entities')).entities.map((e) => [e.id, e.name]));
    const picked = sample(rows, Number(need(argv, 'n')), Number(need(argv, 'seed')));
    const out = picked.map((m) => {
      const t = containers[m.cid];
      return { key: mentionKey(m), entity: `${m.ref} ${names.get(m.ref) ?? ''}`.trim(), surface: m.surface, quote: m.quote, context: `${t.slice(Math.max(0, m.offset - 90), m.offset)}[[${m.quote}]]${t.slice(m.offset + m.length, m.offset + m.length + 70)}`.replace(/\n/g, ' ') };
    });
    writeJson(need(argv, 'out'), out);
    log(`sample: ${out.length} of ${rows.length} mentions (seed ${argOf(argv, 'seed')})`);
    return 0;
  }
  if (cmd === 'score') {
    const s = readJson<{ key: string }[]>(need(argv, 'sample'));
    const r = precisionOf(s.map((x) => x.key), readJson<Record<string, boolean>>(need(argv, 'labels')));
    log(`n=${r.n} correct=${r.correct} precision=${(r.precision * 100).toFixed(1)}% wilson95lower=${(r.wilsonLower * 100).toFixed(1)}% target=${r.target} meets=${r.meetsTarget}`);
    return 0;
  }
  throw new ActionableError({ goal: 'Run the mention precision tool', problem: `unknown command "${cmd ?? ''}"`, location: 'mentionPrecisionCli', nextSteps: ['Use rescan, sample or score'] });
}

/** Run the CLI; returns the exit code (never calls process.exit). */
export async function runCli(argv: readonly string[], log: (l: string) => void = (l) => console.log(l)): Promise<number> {
  try {
    return await execute(argv, log);
  } catch (e) {
    if (e instanceof ActionableError) {
      console.error(`mentionPrecisionCli: ${e.problem}. Next: ${e.nextSteps.join('; ')}`);
      return 2;
    }
    console.error(`mentionPrecisionCli: ${(e as Error).stack ?? String(e)}`);
    return 1;
  }
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  void runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
