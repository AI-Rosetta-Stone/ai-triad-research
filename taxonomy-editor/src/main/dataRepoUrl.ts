// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The address the desktop clones its data repository from (t/1971, phase 2 of the platform separation). One setting,
// `data_repo_url` in .aitriad.json, whose default is today's AI data repository, so nothing changes for a current user.
// The value goes to `git clone`, so only an https address is accepted (git also runs `ext::` and `file:` transports, and an
// address starting with "-" would be read as an option); anything else is refused with a WARN and the default is used.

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
  return text;
}
