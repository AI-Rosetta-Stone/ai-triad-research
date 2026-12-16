// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2174 R1: the one-time converter. Fixtures use obviously fake ids.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { convertRoleLists } from '../roleRecordsConvert.js';
import { run, isInsideRepo } from '../roleRecordsConvertCli.js';
import { loadRoleRecords, ROLE_RECORDS_FILE } from '../roleRecords.js';

describe('convertRoleLists', () => {
  it('puts every entry on the default topic, lowercased, sorted and deduplicated', () => {
    const r = convertRoleLists({ adminUsers: 'github:9, GitHub:1 ,github:9', readOnlyPrincipals: 'github:fake-bot', defaultTopic: 'ai' });
    expect(r.file).toEqual({ version: 1, records: [
      { person: 'github:1', topic: 'ai', role: 'admin' },
      { person: 'github:9', topic: 'ai', role: 'admin' },
      { person: 'github:fake-bot', topic: 'ai', role: 'read-only' },
    ] });
    expect(r.counts).toMatchObject({ admin: 2, readOnly: 1, duplicates: 1 });
  });
  it('is deterministic whatever the input order', () => {
    const a = convertRoleLists({ adminUsers: 'github:1,github:2', readOnlyPrincipals: 'github:x', defaultTopic: 'ai' });
    const b = convertRoleLists({ adminUsers: 'github:2,github:1', readOnlyPrincipals: 'github:x', defaultTopic: 'ai' });
    expect(a).toEqual(b);
  });
  it('skips bare and empty entries (a bare entry never matched) and counts them', () => {
    const r = convertRoleLists({ adminUsers: 'someone,,github:1', readOnlyPrincipals: undefined, defaultTopic: 'ai' });
    expect(r.file.records).toHaveLength(1);
    expect(r.counts).toMatchObject({ skippedBare: 1, skippedEmpty: 1 });
  });
  it('carries qualified tiers and skips unqualified ones', () => {
    const r = convertRoleLists({ adminUsers: '', readOnlyPrincipals: '', defaultTopic: 'ai', tiers: [{ person: 'github:5', tier: 'byok' }, { person: 'a@example.test', tier: 'platform' }] });
    expect(r.file.records).toEqual([{ person: 'github:5', topic: 'ai', role: 'tier:byok' }]);
    expect(r.counts.skippedBare).toBe(1);
  });
  it('its output loads back with every record kept', () => {
    const r = convertRoleLists({ adminUsers: 'github:1', readOnlyPrincipals: 'github:fake-bot', defaultTopic: 'ai' });
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rrc-'));
    try {
      fs.writeFileSync(path.join(d, ROLE_RECORDS_FILE), JSON.stringify(r.file));
      const s = loadRoleRecords({ stateRoot: d, topicIds: ['ai'] });
      expect(s.records).toHaveLength(2);
      expect(s.rolesFor('github:1', 'ai')).toEqual(['admin']);
    } finally { fs.rmSync(d, { recursive: true, force: true }); }
  });
});

describe('the CLI', () => {
  let out: string;
  const lines: string[] = [];
  const say = (l: string): void => { lines.push(l); };
  beforeEach(() => { out = fs.mkdtempSync(path.join(os.tmpdir(), 'rrcli-')); lines.length = 0; });
  afterEach(() => { fs.rmSync(out, { recursive: true, force: true }); });

  it('writes the file and prints counts, not ids', () => {
    expect(run(['--topic', 'ai', '--out', out], { ADMIN_USERS: 'github:424242', READ_ONLY_PRINCIPALS: '' }, say)).toBe(0);
    expect(fs.existsSync(path.join(out, ROLE_RECORDS_FILE))).toBe(true);
    expect(lines.join('\n')).not.toContain('424242');
  });
  it('prints ids only with --verbose', () => {
    run(['--topic', 'ai', '--out', out, '--verbose'], { ADMIN_USERS: 'github:424242' }, say);
    expect(lines.join('\n')).toContain('424242');
  });
  it('refuses to overwrite without --force', () => {
    run(['--topic', 'ai', '--out', out], { ADMIN_USERS: 'github:1' }, say);
    expect(run(['--topic', 'ai', '--out', out], { ADMIN_USERS: 'github:2' }, say)).toBe(2);
    expect(fs.readFileSync(path.join(out, ROLE_RECORDS_FILE), 'utf-8')).toContain('github:1');
    expect(run(['--topic', 'ai', '--out', out, '--force'], { ADMIN_USERS: 'github:2' }, say)).toBe(0);
  });
  it('refuses an output directory inside the repository, and a missing topic or out', () => {
    expect(run(['--topic', 'ai', '--out', path.resolve(__dirname)], {}, say)).toBe(2);
    expect(run(['--out', out], {}, say)).toBe(2);
    expect(isInsideRepo(path.resolve(__dirname))).toBe(true);
    expect(isInsideRepo(os.tmpdir())).toBe(false);
  });
});
