// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The address the desktop clones its data repository from (t/1971, phase 2 of the platform separation). One setting,
// `data_repo_url` in .aitriad.json, whose default is today's AI data repository, so nothing changes for a current user.
// The value goes to `git clone`, so only an https address is accepted (git also runs `ext::` and `file:` transports, and an
// address starting with "-" would be read as an option); anything else is refused with a WARN and the default is used.
//
// TRUST (Security, t/1971): whatever is cloned becomes the data root the app trusts. Its JSON is read as data and no code runs,
// but its content reaches prompts, so overriding the address is a trust decision for the user, not a safe setting. The key is an
// interim until phase 5's pack switcher, and it must never be set in the TRACKED .aitriad.json (a PR could redirect every clone;
// dataRepoUrl.test.ts pins that). The value handed to git is the PARSED href, so git sees exactly what was validated.

import { ActionableError } from '../../../lib/debate/errors.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';

export const DEFAULT_DATA_REPO_URL = 'https://github.com/AI-Rosetta-Stone/ai-triad-data.git';

function warn(message: string): void {
  getGlobalRecorder()?.record({ type: 'system.error', component: 'dataRepoUrl', level: 'warn', message, error: { name: 'Fallback', message } });
}

/** The configured address when it is a plain https URL without credentials, else the default (WARN when a value was given and refused). */
export function resolveDataRepoUrl(configured: unknown): string {
  if (configured === undefined || configured === null || configured === '') return DEFAULT_DATA_REPO_URL;
  const refuse = (why: string): string => {
    warn(`data_repo_url in .aitriad.json was not used (${why}); cloning from the default ${DEFAULT_DATA_REPO_URL}`);
    return DEFAULT_DATA_REPO_URL;
  };
  if (typeof configured !== 'string') return refuse('it is not text');
  const text = configured.trim();
  if (!/^https:\/\//i.test(text)) return refuse('it must start with https://');
  let u: URL;
  try { u = new URL(text); } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'dataRepoUrl', level: 'warn',
      message: `data_repo_url in .aitriad.json was not used (it is not a web address); cloning from the default ${DEFAULT_DATA_REPO_URL}`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return DEFAULT_DATA_REPO_URL;
  }
  if (u.username !== '' || u.password !== '') return refuse('it must not contain a user name or password');
  if (u.hostname === '') return refuse('it has no host');
  const href = u.href;
  if (href !== DEFAULT_DATA_REPO_URL) {
    // The host only, never the full address (it may carry a private path): an override is visible in the logs.
    warn(`cloning the data repository from a configured address (data_repo_url) on host ${u.host}, not the default`);
  }
  return href;
}

/** The git arguments for the clone: only https is allowed for the clone and anything it follows, and option parsing ends before the address. */
export function gitCloneArgs(url: string, targetDir: string): string[] {
  return ['-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', 'clone', '--', url, targetDir];
}

/** The child environment: no terminal prompt, so a private or wrong address fails at once instead of waiting out the timeout. */
export function gitCloneEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...base, GIT_TERMINAL_PROMPT: '0' };
}

/**
 * The failure of a clone as an ActionableError (ADR-001): git's own reason is kept, and a refused credential prompt
 * (GIT_TERMINAL_PROMPT=0) says what to do instead of leaving the admin to read git's wording.
 */
export function cloneFailure(stderr: string, cause: string): ActionableError {
  const reason = stderr.trim() || cause.trim();
  const prompted = /terminal prompts disabled|could not read (Username|Password)|Authentication failed/i.test(reason);
  return new ActionableError({
    goal: 'Clone the data repository',
    problem: prompted ? `the repository asked for a login, which the app cannot answer: ${reason}` : reason,
    location: 'ipc/dataRepoHandlers.ts → clone-data-repo',
    nextSteps: prompted
      ? ['Check the address (data_repo_url in .aitriad.json, or the default) and that the repository is public', 'For a private repository, clone it yourself with git and pick the folder as the data root']
      : ['Check the network connection and the target folder, then retry'],
  });
}
