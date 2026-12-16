// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2174 R1: role records name their topic. Every failure shape must grant nothing (Security, t/2174#3).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  loadRoleRecords, loadRoleRecordsAtBoot, compareRolesToEnv, ROLE_RECORDS_FILE,
  ROLE_RECORDS_MAX_BYTES, ROLE_RECORDS_MAX_RECORDS,
} from '../roleRecords.js';
import { log } from '../logger.js';

const TOPICS = ['ai', 'energy'];
const A = 'github:1111';
const B = 'github:2222';
let dir: string;

function write(body: unknown): void {
  fs.writeFileSync(path.join(dir, ROLE_RECORDS_FILE), typeof body === 'string' ? body : JSON.stringify(body));
}
function load() { return loadRoleRecords({ stateRoot: dir, topicIds: TOPICS }); }
function file(records: unknown[]) { return { version: 1, records }; }

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); vi.restoreAllMocks(); });

describe('loadRoleRecords: valid records', () => {
  it('keeps a valid record and answers only for that exact person and topic', () => {
    write(file([{ person: A, topic: 'ai', role: 'admin' }]));
    const s = load();
    expect(s.rolesFor(A, 'ai')).toEqual(['admin']);
    expect(s.rolesFor(A, 'energy')).toEqual([]);
    expect(s.rolesFor(B, 'ai')).toEqual([]);
  });

  it('accepts the reserved site-admin kind and a known tier, and counts duplicates', () => {
    write(file([
      { person: A, topic: 'ai', role: 'site-admin' },
      { person: A, topic: 'ai', role: 'tier:byok' },
      { person: A, topic: 'ai', role: 'tier:byok' },
    ]));
    const s = load();
    expect(s.rolesFor(A, 'ai')).toEqual(['site-admin', 'tier:byok']);
    expect(s.duplicates).toBe(1);
  });

  it('matches the person exactly: case, trimming, prefix and suffix do not match', () => {
    write(file([{ person: A, topic: 'ai', role: 'admin' }]));
    const s = load();
    for (const p of ['GitHub:1111', ' github:1111', 'github:1111 ', 'github:111', 'github:11111', 'github']) {
      expect(s.rolesFor(p, 'ai')).toEqual([]);
    }
  });
});

describe('loadRoleRecords: each failure shape grants nothing', () => {
  const bad: [string, unknown][] = [
    ['missing topic', { person: A, role: 'admin' }],
    ['empty topic', { person: A, topic: '', role: 'admin' }],
    ['unknown topic', { person: A, topic: 'nope', role: 'admin' }],
    ['wildcard topic', { person: A, topic: '*', role: 'admin' }],
    ['__proto__ topic', { person: A, topic: '__proto__', role: 'admin' }],
    ['constructor topic', { person: A, topic: 'constructor', role: 'admin' }],
    ['bare person', { person: 'someone', topic: 'ai', role: 'admin' }],
    ['person with a comma', { person: 'github:1,github:2', topic: 'ai', role: 'admin' }],
    ['unknown role', { person: A, topic: 'ai', role: 'root' }],
    ['unknown tier', { person: A, topic: 'ai', role: 'tier:gold' }],
    ['extra key', { person: A, topic: 'ai', role: 'admin', extra: true }],
    ['non-string topic', { person: A, topic: 7, role: 'admin' }],
    ['not an object', 'github:1111'],
  ];
  for (const [name, rec] of bad) {
    it(`${name}`, () => {
      write(file([rec]));
      const s = load();
      expect(s.records).toEqual([]);
      expect(s.refused).toBe(false);
      expect(s.rolesFor(A, 'ai')).toEqual([]);
      expect(s.rolesFor(A, 'energy')).toEqual([]);
    });
  }

  it('a person of __proto__ or constructor cannot reach Object.prototype', () => {
    write(file([{ person: A, topic: 'ai', role: 'admin' }]));
    const s = load();
    expect(s.rolesFor('__proto__', 'ai')).toEqual([]);
    expect(s.rolesFor('constructor', 'toString')).toEqual([]);
    expect(s.rolesFor(A, '__proto__')).toEqual([]);
  });

  it('one bad record does not drop the good ones, and the drop counts say why', () => {
    write(file([{ person: A, topic: 'ai', role: 'admin' }, { person: B, topic: 'nope', role: 'admin' }, { person: B, topic: 'ai', role: 'x' }]));
    const s = load();
    expect(s.records).toHaveLength(1);
    expect(s.dropped).toMatchObject({ topic: 1, role: 1 });
  });
});

describe('loadRoleRecords: whole-file refusals give zero records', () => {
  it('absent file: no records, present false, not refused', () => {
    const s = load();
    expect(s).toMatchObject({ present: false, refused: false, records: [] });
  });
  it('malformed JSON', () => { write('{ not json'); expect(load()).toMatchObject({ present: true, refused: true, records: [] }); });
  it('wrong version', () => { write({ version: 2, records: [{ person: A, topic: 'ai', role: 'admin' }] }); expect(load()).toMatchObject({ refused: true, records: [] }); });
  it('records not an array', () => { write({ version: 1, records: {} }); expect(load().refused).toBe(true); });
  it('a top-level array', () => { write([]); expect(load().refused).toBe(true); });
  it('over the byte cap is refused before the parse', () => {
    const spy = vi.spyOn(JSON, 'parse');
    write('x'.repeat(ROLE_RECORDS_MAX_BYTES + 1));
    expect(load()).toMatchObject({ refused: true, records: [] });
    expect(spy).not.toHaveBeenCalled();
  });
  it('over the record cap (small records, so the byte cap is not what refuses)', () => {
    write(file(Array.from({ length: ROLE_RECORDS_MAX_RECORDS + 1 }, () => ({}))));
    expect(load()).toMatchObject({ refused: true, records: [] });
  });
});

describe('log lines carry counts, never a person or topic from the file', () => {
  it('the drop warning names no value', () => {
    const warn = vi.spyOn(log.auth, 'warn');
    write(file([{ person: 'github:SECRETPERSON', topic: 'secrettopic', role: 'admin' }]));
    load();
    const text = JSON.stringify(warn.mock.calls);
    expect(text).not.toMatch(/SECRETPERSON|secrettopic/i);
    expect(warn).toHaveBeenCalled();
  });
});

describe('parity with the env lists (default topic)', () => {
  const set = { records: [
    { person: A, topic: 'ai', role: 'admin' },
    { person: B, topic: 'energy', role: 'admin' },
    { person: 'github:ro', topic: 'ai', role: 'read-only' },
  ] };
  it('counts people missing from and extra in the records, per role', () => {
    expect(compareRolesToEnv(set, 'ai', [A, 'github:3333', 'bare'], ['github:ro', 'github:other']))
      .toEqual({ adminMissing: 1, adminExtra: 0, readOnlyMissing: 1, readOnlyExtra: 0 });
  });
  it('another topic does not count toward the default topic', () => {
    expect(compareRolesToEnv(set, 'ai', [], [])).toEqual({ adminMissing: 0, adminExtra: 1, readOnlyMissing: 0, readOnlyExtra: 1 });
  });
  it('boot: one counts-only warning on drift, and nothing is read from the records for a decision', () => {
    const warn = vi.spyOn(log.auth, 'warn');
    write(file([{ person: A, topic: 'ai', role: 'admin' }]));
    loadRoleRecordsAtBoot({ stateRoot: dir, topicIds: TOPICS, defaultTopic: 'ai', adminEntries: [A, B], readOnlyEntries: [] });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('1111');
  });
  it('boot with no file logs no warning', () => {
    const warn = vi.spyOn(log.auth, 'warn');
    loadRoleRecordsAtBoot({ stateRoot: dir, topicIds: TOPICS, defaultTopic: 'ai', adminEntries: [A], readOnlyEntries: [] });
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('the file is read-only at runtime', () => {
  it('no server source other than the converter CLI writes role-records.json', () => {
    const root = path.resolve(__dirname, '..');
    const hits: string[] = [];
    const walk = (d: string): void => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.name === '__tests__' || e.name === 'node_modules') continue;
        const p = path.join(d, e.name);
        if (e.isDirectory()) { walk(p); continue; }
        if (!p.endsWith('.ts')) continue;
        const src = fs.readFileSync(p, 'utf-8');
        if (/ROLE_RECORDS_FILE/.test(src) && /(writeFile|appendFile|rename|createWriteStream|copyFile)/.test(src)) hits.push(path.basename(p));
      }
    };
    walk(root);
    expect(hits).toEqual(['roleRecordsConvertCli.ts']);
  });
});
