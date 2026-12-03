// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1002: the argument, secret and record handling of communityCleanupCli.ts, with argv and env passed in so a test
 * can drive it. The CLI itself runs `main()` on import, so it cannot be imported by a test.
 */

import fs from 'fs';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { loadAnonSessionSecret } from '../security/anonSessionSecret.js';
import type { CleanupRecord } from './communityCleanup.js';

export interface CliArgs {
  arg(name: string): string | undefined;
  flag(name: string): boolean;
  need(name: string): string;
}

export function makeArgs(argv: string[]): CliArgs {
  const arg = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const flag = (name: string): boolean => argv.includes(`--${name}`);
  const need = (name: string): string => {
    const v = arg(name);
    if (v) return v;
    throw new ActionableError({ goal: 'Run the t/940 community cleanup', problem: `Missing --${name}`, location: 'communityCleanupCli', nextSteps: [`Pass --${name}`] });
  };
  return { arg, flag, need };
}

/** The frozen record: from `--record FILE`, or from the environment variable named by `--record-env` (a headless job). */
export function loadRecord(a: CliArgs, env: NodeJS.ProcessEnv, readFile: (p: string) => string = (p) => fs.readFileSync(p, 'utf8')): CleanupRecord {
  const envName = a.arg('record-env');
  const text = envName ? env[envName] : readFile(a.need('record'));
  if (!text) {
    throw new ActionableError({ goal: 'Load the frozen record', problem: `--record-env ${envName} is not set or empty`, location: 'communityCleanupCli', nextSteps: ['Pass the record JSON in that variable, or use --record FILE'] });
  }
  return JSON.parse(text) as CleanupRecord;
}

/**
 * The t693-owner plan and apply compute the pseudonym, which needs the same anon-session-hmac the server uses.
 * Headless job: `--secret-env NAME` reads the secret from that environment variable (Container Apps injects the
 * version-pinned Key Vault reference there), decoded exactly as the server decodes it. Otherwise `--vault-url`.
 */
export async function installPseudonymKey(a: CliArgs, env: NodeJS.ProcessEnv): Promise<void> {
  const secretEnv = a.arg('secret-env');
  const readVault = secretEnv ? async () => env[secretEnv] ?? null : undefined;
  const vaultUrl = secretEnv ? 'env' : a.need('vault-url');
  const ok = await loadAnonSessionSecret({ CONTAINER_APP_NAME: 'communityCleanupCli', AZURE_KEYVAULT_URL: vaultUrl } as NodeJS.ProcessEnv, readVault);
  if (!ok) {
    throw new ActionableError({ goal: 'Install the pseudonym key', problem: 'anon-session-hmac could not be read', location: 'communityCleanupCli', nextSteps: ['Check --secret-env (the variable is set and non-empty) or --vault-url and read access'] });
  }
}

/** The one log line `plan --print-record` writes: `RECORD ` and the record as single-line JSON. */
export function recordLine(record: CleanupRecord): string {
  return `RECORD ${JSON.stringify(record)}`;
}
