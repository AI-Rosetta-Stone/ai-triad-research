// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1916 (TL p/9#1603, t/1883): who ran enqueue-pr. #6748 was added to the merge queue at 2026-12-11T05:38:25Z by the shared login, and the PR timeline cannot say which
// session did it. Every enqueue-pr RUN now appends ONE JSON line (a successful arm or enqueue, or a refusal) to %LOCALAPPDATA%/aitriad/enqueue-audit.jsonl:
//   { at, repo, pr, head, outcome: 'queued'|'armed_waiting'|'refused'|'error', state|reason, by, collaborator, cwd, ppid, parent }
// `collaborator` is process.env.INTERWEAVE_COLLABORATOR (what the shared-checkout guard hook already reads), `by` is --by, `parent` is the parent process's command line cut to
// 200 characters with anything that looks like a credential masked. The audit NEVER changes the outcome: a failed write is a WARN and the enqueue's own exit code stands.
// Pure: auditRecordOf, maskSecrets. I/O (injectable): appendAudit, parentCommandOf.

import { redactSecrets } from './redact-secrets.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const PARENT_MAX = 200;

/** The audit file: %LOCALAPPDATA%/aitriad/enqueue-audit.jsonl (a per-user folder, never a world-writable scratch dir). */
export function auditFile(env = process.env) {
  if (env.AITRIAD_ENQUEUE_AUDIT) return env.AITRIAD_ENQUEUE_AUDIT;
  const base = env.LOCALAPPDATA || path.join(os.homedir(), '.aitriad');
  return path.join(base, 'aitriad', 'enqueue-audit.jsonl');
}

/** PURE. A command line with credential-looking text masked: the ONE shared redactor (redact-secrets.mjs, t/2115); no pattern lives here. */
export function maskSecrets(text) {
  return redactSecrets(String(text ?? ''));
}

/** PURE. The parent command line, masked, single-lined and cut to PARENT_MAX characters; null when unknown. */
export function parentText(raw) {
  if (raw == null || String(raw).trim() === '') return null;
  return maskSecrets(String(raw).replace(/\s+/g, ' ').trim()).slice(0, PARENT_MAX);
}

/**
 * PURE. One audit record. `result` is enqueuePR's return value (success) or null; `err` is what it threw (refusal or error). A refusal is an error with a `reason` (the
 * ActionableError name); anything thrown without one is 'error'.
 */
export function auditRecordOf({ repo, prNumber, result = null, err = null, opts = {}, env = {}, cwd = '', ppid = null, parent = null, now = new Date() }) {
  const base = {
    at: now.toISOString(), repo, pr: prNumber, head: result?.headSha ?? null, by: opts.by ?? null,
    collaborator: env.INTERWEAVE_COLLABORATOR ?? null, cwd, ppid, parent: parentText(parent),
  };
  if (!err) return { ...base, outcome: result?.state ?? 'unknown', state: result?.state ?? null, reason: null };
  const reason = typeof err.reason === 'string' && err.reason ? err.reason : null;
  return { ...base, outcome: reason ? 'refused' : 'error', state: null, reason: reason ?? String(err?.message ?? err).split(/\r?\n/)[0].slice(0, 120) };
}

/** Best effort: the command line of process `ppid` (PowerShell CIM on Windows, /proc or ps elsewhere). null on any failure; never throws. */
/** The absolute path of Windows PowerShell under the SystemRoot env var (Security p/275#184: a bare 'powershell.exe' can resolve from the current directory first). null for an empty or RELATIVE SystemRoot: the lookup is then skipped, never run by bare name. */
export function windowsPowerShell(env = process.env) {
  const root = env.SystemRoot;
  if (typeof root !== 'string' || !root || !path.win32.isAbsolute(root)) return null;
  return path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

export function parentCommandOf(ppid, exec = execFileSync, platform = process.platform, env = process.env) {
  if (!Number.isInteger(ppid) || ppid <= 0) return null;
  try {
    if (platform === 'win32') {
      const ps = windowsPowerShell(env);
      if (!ps) return null;
      const out = exec(ps, ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${ppid}").CommandLine`], { encoding: 'utf8', timeout: 4000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      return String(out).trim() || null;
    }
    return String(exec('ps', ['-o', 'args=', '-p', String(ppid)], { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] })).trim() || null;
  } catch { return null; }
}

/** Appends one JSON line. Returns { ok: true } or { ok: false, reason }: it never throws. */
export function appendAudit(record, { file = auditFile(), fsx = fs } = {}) {
  try {
    fsx.mkdirSync(path.dirname(file), { recursive: true });
    fsx.appendFileSync(file, `${JSON.stringify(record)}\n`);
    return { ok: true };
  } catch (e) { return { ok: false, reason: String(e?.message ?? e).split(/\r?\n/)[0].slice(0, 160) }; }
}

/** The whole step the CLI runs after an enqueue: build the record, append it, WARN (never throw) when the write fails. */
export function recordEnqueueRun({ repo, prNumber, result, err, opts, warn = console.warn, env = process.env, cwd = process.cwd(), ppid = process.ppid, parentOf = parentCommandOf, append = appendAudit, now = new Date() }) {
  try {
    const record = auditRecordOf({ repo, prNumber, result, err, opts, env, cwd, ppid, parent: parentOf(ppid), now });
    const r = append(record);
    if (!r.ok) warn(`WARN: enqueue-pr could not append its audit line (${r.reason}); the enqueue's own result stands (t/1916).`);
    return record;
  } catch (e) {
    warn(`WARN: enqueue-pr could not build its audit line (${String(e?.message ?? e).split(/\r?\n/)[0]}); the enqueue's own result stands (t/1916).`);
    return null;
  }
}
