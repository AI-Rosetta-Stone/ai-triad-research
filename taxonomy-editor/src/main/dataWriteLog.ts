// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The desktop's one writer of data-writes.jsonl for registry creates (t/1622, HLD t1616 §12.3). The record keeps
// the shape of the PowerShell guard's line (Write-DataWriteLogEntry in Assert-DataWriteAllowed.ps1: timestamp,
// path, allowed, reason, caller, full_stack, process_id) and adds the audit fields. The file lives in the PUBLIC
// data repo, so it carries ids, counts and hashes only: the debate appears as debate_ref (never the raw id) and
// no definition text is written. Fail-safe like the PS writer: a log failure is a WARN and never blocks the write.

import fs from 'fs';
import path from 'path';

import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import type { AuditEvent } from '../../../lib/linkTargets/index.js';

export const DATA_WRITES_FILE = 'data-writes.jsonl';

export function dataWriteRecord(event: AuditEvent, caller: string, now: Date = new Date()): Record<string, unknown> {
  return {
    timestamp: now.toISOString(),
    path: event.file,
    allowed: true,
    reason: `glossary registry ${event.op}: ${event.kind} ${event.id}`,
    caller,
    full_stack: [],
    process_id: process.pid,
    op: event.op,
    kind: event.kind,
    id: event.id,
    glossary_entry_id: event.glossary_entry_id,
    debate_ref: event.debate_ref,
    actor: event.actor,
    contentHash: event.contentHash,
    versionBefore: event.versionBefore,
    versionAfter: event.versionAfter,
  };
}

/** Appends one JSONL line under `dataRoot`. Never throws. */
export function appendDataWrite(dataRoot: string, event: AuditEvent, caller = 'ElectronMain:saveDebateGlossary registryAdd'): void {
  try {
    const file = path.join(dataRoot, DATA_WRITES_FILE);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(dataWriteRecord(event, caller)) + '\n', 'utf-8');
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'dataWriteLog', level: 'warn',
      message: `could not append the ${event.op} of ${event.kind} ${event.id} to ${DATA_WRITES_FILE}; the registry write itself succeeded`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  }
}
