// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2174 R1: the thin CLI over convertRoleLists. Run once per deployment, by an operator:
//   npx tsx src/server/roleRecordsConvertCli.ts --topic <default topic id> --out <state root dir> [--force] [--verbose]
// The lists come from ADMIN_USERS and READ_ONLY_PRINCIPALS in the environment (or --admin-users / --read-only-principals), never from
// a file in the repo. The output goes to the state root and NEVER into this repository. Counts are printed, not ids, unless --verbose.

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { convertRoleLists } from './roleRecordsConvert.js';
import { log } from './logger.js';
import { ROLE_RECORDS_FILE } from './roleRecords.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export function isInsideRepo(target: string, repoRoot: string = REPO_ROOT): boolean {
  const rel = path.relative(repoRoot, path.resolve(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

export function run(args: string[], env: NodeJS.ProcessEnv, out: (line: string) => void): number {
  const topic = flag(args, '--topic');
  const dir = flag(args, '--out');
  if (!topic || !dir) { out('usage: roleRecordsConvertCli --topic <default topic id> --out <state root dir> [--force] [--verbose]'); return 2; }
  if (isInsideRepo(dir)) { out('refused: the output directory is inside the repository; give the deployment state root'); return 2; }
  const target = path.join(path.resolve(dir), ROLE_RECORDS_FILE);
  const force = args.includes('--force');
  const result = convertRoleLists({
    adminUsers: flag(args, '--admin-users') ?? env.ADMIN_USERS,
    readOnlyPrincipals: flag(args, '--read-only-principals') ?? env.READ_ONLY_PRINCIPALS,
    defaultTopic: topic,
  });
  fs.mkdirSync(path.dirname(target), { recursive: true });
  try {
    // 'wx' creates the file only if it is absent, atomically: no check-then-write race.
    fs.writeFileSync(target, JSON.stringify(result.file, null, 2) + '\n', { encoding: 'utf-8', flag: force ? 'w' : 'wx' });
  } catch (err) {
    log.auth.warn({ component: 'role-records', code: (err as NodeJS.ErrnoException).code }, 'Role records converter could not write the file');
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') { out('refused: the file exists; pass --force to overwrite'); return 2; }
    throw err;
  }
  out(`wrote ${result.file.records.length} records ${JSON.stringify(result.counts)} (tiers are named in R2, t/2175)`);
  if (args.includes('--verbose')) for (const r of result.file.records) out(`${r.role} ${r.person} ${r.topic}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(run(process.argv.slice(2), process.env, line => console.log(line)));
}
