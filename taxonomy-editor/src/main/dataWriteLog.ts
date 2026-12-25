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
import { assertNotLink } from './packDataFiles.js';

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

const DEFAULT_CALLER = 'ElectronMain:saveDebateGlossary registryAdd';

function appendLine(dataRoot: string, record: Record<string, unknown>): void {
  const file = path.join(dataRoot, DATA_WRITES_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  assertNotLink(file);
  fs.appendFileSync(file, JSON.stringify(record) + '\n', 'utf-8');
}

/**
 * The registry-create audit callback: appends one JSONL line and THROWS if it cannot (t/1646). Shared Lib's
 * addToRegistry rolls the registry write back when its audit callback throws, so no live entry exists without
 * its line (the reverse script needs the line's contentHash).
 */
export function appendDataWriteStrict(dataRoot: string, event: AuditEvent, caller = DEFAULT_CALLER): void {
  appendLine(dataRoot, dataWriteRecord(event, caller));
}

/** The line for a registry entry that was created but whose glossary file write then failed (t/1646 item 4). Carries contentHash so an operator can run the reverse script from it. */
export function orphanRecord(event: AuditEvent, caller: string, now: Date = new Date()): Record<string, unknown> {
  return {
    timestamp: now.toISOString(), path: event.file, allowed: true,
    reason: `glossary save failed after registry create: ${event.kind} ${event.id} is orphaned`,
    caller, full_stack: [], process_id: process.pid,
    event: 'orphan', kind: event.kind, id: event.id, glossary_entry_id: event.glossary_entry_id,
    debate_ref: event.debate_ref, actor: event.actor, contentHash: event.contentHash,
  };
}

/** Appends one JSONL line under `dataRoot`. Never throws (for callers where the log is not a precondition of the write). */
export function appendDataWrite(dataRoot: string, event: AuditEvent, caller = DEFAULT_CALLER): void {
  try {
    appendLine(dataRoot, dataWriteRecord(event, caller));
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'dataWriteLog', level: 'warn',
      message: `could not append the ${event.op} of ${event.kind} ${event.id} to ${DATA_WRITES_FILE}; the registry write itself succeeded`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  }
}

/** Appends the orphan line. Never throws: it runs while another failure is already being reported, and says so in a WARN. */
export function appendOrphan(dataRoot: string, event: AuditEvent, caller = DEFAULT_CALLER): void {
  try {
    appendLine(dataRoot, orphanRecord(event, caller));
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'dataWriteLog', level: 'warn',
      message: `could not append the orphan line for ${event.kind} ${event.id} to ${DATA_WRITES_FILE}`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  }
}
