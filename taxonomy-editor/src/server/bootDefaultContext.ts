// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2875 (Platform Architect, t/2875#10): at boot the default topic's context must be READ before the data-root check, because the legacy check reads `getTaxonomyDir()` through the layout
// slot (storage/defaultTopicLayout.ts). The check itself waits for a slow mount (DATA_ROOT_MOUNT_WAIT_MS, DATA_ROOT_MOUNT_RETRY_DELAY_MS); a default topic with no built-in fallback (any
// pack but the AI one) fails its FIRST read while the mount is not there, so a single read would leave the slot unset for the whole wait and the site would never become ready. This reads
// again, with the same budget and delay as the check, until it succeeds. (PA t/2875#13: the loop that needs this is the legacy check, which only a default that names a `repo` reaches; an explicit directory default is checked by validateTopicDataRoot, which does not read the slot. The loader also keeps a cold failure for its 60 s ttl, so within the budget the context is really re-read about once a minute.) The AI topic's fallback makes the first read succeed, so it never waits. Resolves when a read succeeds; rejects with
// the last error when the budget is spent, and the boot chain lets that rejection through to the readiness failure handler at once (DeployAzure p/258#174: the deploy warm gate is 300 s, so a default that never loads must not spend a second 180 s wait in the data-root check). The worst case is this one budget.

import { log } from './logger.js';

const DEFAULT_BUDGET_MS = 180_000;
const DEFAULT_DELAY_MS = 10_000;

function envMs(name: string, fallback: number): number {
  const v = parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}

export interface ReadDefaultContextOptions {
  budgetMs?: number;
  delayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export async function readDefaultContextWithin(read: () => Promise<unknown>, opts: ReadDefaultContextOptions = {}): Promise<void> {
  const budgetMs = opts.budgetMs ?? envMs('DATA_ROOT_MOUNT_WAIT_MS', DEFAULT_BUDGET_MS);
  const delayMs = opts.delayMs ?? envMs('DATA_ROOT_MOUNT_RETRY_DELAY_MS', DEFAULT_DELAY_MS);
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); }));
  const now = opts.now ?? Date.now;
  const start = now();
  for (;;) {
    try { await read(); return; } catch (err) {
      log.server.warn({ component: 'boot', event: 'default-topic-context-unread' }, 'the default topic context could not be read yet (the mount may be slow); the resolver logged why (t/2875)');
      if (now() - start + delayMs > budgetMs) throw err;
    }
    await sleep(delayMs);
  }
}
