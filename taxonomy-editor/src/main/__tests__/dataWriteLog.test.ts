// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1622: the desktop's data-writes.jsonl line for a registry create: the PowerShell guard's record shape plus the
// audit fields, no text, no raw debate id, and a log failure never blocks the write.

import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearGlobalRecorder, setGlobalRecorder, type FlightRecorder } from '../../../../lib/flight-recorder/index.js';
import type { AuditEvent } from '../../../../lib/linkTargets/index.js';
import { appendDataWrite, appendDataWriteStrict, appendOrphan, dataWriteRecord, orphanRecord, DATA_WRITES_FILE } from '../dataWriteLog.js';

const event: AuditEvent = {
  file: '/data/taxonomy/Origin/entities.json', op: 'create', kind: 'entity', id: 'ent-468', glossary_entry_id: 'g-x',
  debate_ref: '0123456789abcdef', actor: 'desktop-admin', contentHash: 'h'.repeat(64), versionBefore: 'a', versionAfter: 'b',
};
let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'datawrites-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); clearGlobalRecorder(); });

describe('data-writes.jsonl record (t/1622)', () => {
  it('keeps the PowerShell guard shape and adds the audit fields', () => {
    const r = dataWriteRecord(event, 'ElectronMain:test', new Date('2026-12-08T12:00:00.000Z'));
    expect(r).toMatchObject({
      timestamp: '2026-12-08T12:00:00.000Z', path: event.file, allowed: true, caller: 'ElectronMain:test', full_stack: [], process_id: process.pid,
      op: 'create', kind: 'entity', id: 'ent-468', glossary_entry_id: 'g-x', debate_ref: '0123456789abcdef', actor: 'desktop-admin',
    });
    expect(r.reason).toBe('glossary registry create: entity ent-468');
  });

  it('appends one JSON line per call, creating the file, and stays valid JSONL', () => {
    appendDataWrite(dir, event);
    appendDataWrite(dir, { ...event, op: 'delete' });
    const lines = fs.readFileSync(path.join(dir, DATA_WRITES_FILE), 'utf-8').trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines.map((l) => JSON.parse(l).op)).toEqual(['create', 'delete']);
  });

  it('writes no text field: only ids, counts and hashes', () => {
    const keys = Object.keys(dataWriteRecord(event, 'c'));
    for (const forbidden of ['definition', 'term', 'aliases', 'description', 'debate_id']) expect(keys).not.toContain(forbidden);
  });

  it('never throws when the log cannot be written; it WARNs instead', () => {
    const record = vi.fn();
    setGlobalRecorder({ record } as unknown as FlightRecorder);
    const blocker = path.join(dir, 'file-not-dir');
    fs.writeFileSync(blocker, 'x');
    expect(() => appendDataWrite(blocker, event)).not.toThrow();
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', message: expect.stringContaining('ent-468') }));
  });
});

describe('strict and orphan writers (t/1646)', () => {
  it('appendDataWriteStrict throws when the line cannot be written, while appendDataWrite still does not', () => {
    fs.mkdirSync(path.join(dir, DATA_WRITES_FILE));
    expect(() => appendDataWriteStrict(dir, event)).toThrow();
    expect(() => appendDataWrite(dir, event)).not.toThrow();
  });

  it('appendDataWriteStrict writes the same line appendDataWrite does', () => {
    appendDataWriteStrict(dir, event);
    expect(JSON.parse(fs.readFileSync(path.join(dir, DATA_WRITES_FILE), 'utf-8'))).toMatchObject({ op: 'create', id: 'ent-468', contentHash: event.contentHash });
  });

  it('the orphan record names kind, id, entry, debate_ref and contentHash and no text', () => {
    const r = orphanRecord(event, 'c', new Date('2026-12-08T12:00:00.000Z'));
    expect(r).toMatchObject({ event: 'orphan', kind: 'entity', id: 'ent-468', glossary_entry_id: 'g-x', debate_ref: '0123456789abcdef', contentHash: event.contentHash });
  });

  it('appendOrphan never throws', () => {
    fs.mkdirSync(path.join(dir, DATA_WRITES_FILE));
    expect(() => appendOrphan(dir, event)).not.toThrow();
  });
});
