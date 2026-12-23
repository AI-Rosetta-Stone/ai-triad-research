// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3009 (observability for t/2970): every delete of a file under `users/` writes one log line saying what the code MEANT by it, which the alert reads.
 * The intent is declared at the call site and defaults to `unknown`, which alerts: there is no per-request context to inherit it from, so a listing inside a
 * user's request cannot look like that user deleting something. The line carries no path, id or content.
 */

import { log } from '../logger.js';

/** The fixed list (TL t/3009#6). A new name needs a review of what it deletes; none may cover user content, except the expiry of anonymous data. */
export type MaintenanceIntent = 'maintenance:anon-expiry' | 'maintenance:job-records' | 'maintenance:index-cleanup';
export type DeleteIntent = 'user-delete' | MaintenanceIntent | 'unknown';
export interface DeleteOptions {
  intent?: DeleteIntent;
  /** The calling function's name. */
  source?: string;
}

const FOLDER_KINDS: Record<string, string> = {
  'brief-export-jobs': 'job-record', 'inquiry-jobs': 'job-record', 'oped-runs': 'run-record', 'slots': 'job-slot',
  'brief-exports': 'brief-export', 'brief-templates': 'brief-template', 'inquiry-results': 'inquiry-result',
};

/** What kind of file this is, from its name and then its folders. Never the name itself. */
function fileKind(storedPath: string): string {
  const parts = storedPath.split('/');
  const name = parts.pop() ?? '';
  if (name === '_index.json') return 'index';
  const folder = [...parts].reverse().find((p) => p in FOLDER_KINDS);
  if (folder) return FOLDER_KINDS[folder]!;
  if (name.endsWith('-comments.json')) return 'comments';
  if (name.endsWith('-glossary.json')) return 'glossary';
  if (name.includes('.lead.')) return 'lead-image';
  if (name.startsWith('debate-') || name.startsWith('inquiry-debate-') || name.endsWith('-debate.json')) return 'debate';
  if (name.startsWith('chat-')) return 'chat';
  if (name.startsWith('oped-set-')) return 'oped';
  return 'other';
}

/** Called by a backend AFTER it removed a file. `storedPath` is relative to the store, '/'-joined; only files under a `users/` folder are logged. */
export function logUserFileDelete(storedPath: string, opts?: DeleteOptions): void {
  if (!/(^|\/)users\//.test(storedPath)) return;
  log.storage.info(
    { component: 'user-file-delete', intent: opts?.intent ?? 'unknown', source: opts?.source ?? 'unknown', kind: fileKind(storedPath), count: 1 },
    'user file delete',
  );
}
