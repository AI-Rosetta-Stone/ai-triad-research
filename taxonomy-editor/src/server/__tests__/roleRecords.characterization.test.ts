// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2457 (characterization before the extraction): loadRoleRecords' log lines and flight-recorder events for every whole-file
// refusal and every drop, which roleRecords.test.ts does not read. The extraction moves the JSON, shape and record-cap checks
// into a pure function the loader and parseRoleRecords share; these pins keep the loader's lines byte for byte.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const h = vi.hoisted(() => {
  const calls: Array<{ level: string; fields: Record<string, unknown>; msg: string }> = [];
  const mk = () => Object.fromEntries(['info', 'warn', 'error', 'debug'].map((level) => [
    level, (fields: Record<string, unknown>, msg: string) => { calls.push({ level, fields, msg }); },
  ]));
  return { calls, records: [] as Array<Record<string, unknown>>, mk };
});
vi.mock('../logger.js', () => ({ log: { server: h.mk(), api: h.mk(), ai: h.mk(), auth: h.mk(), security: h.mk() } }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: (r: Record<string, unknown>) => { h.records.push(r); } }) }));

import { loadRoleRecords, ROLE_RECORDS_FILE, ROLE_RECORDS_MAX_BYTES, ROLE_RECORDS_MAX_RECORDS } from '../roleRecords.js';

const TOPICS = ['ai-policy'];
let stateRoot: string;
const file = () => path.join(stateRoot, ROLE_RECORDS_FILE);
const load = () => loadRoleRecords({ stateRoot, topicIds: TOPICS });
const rec = (person: string, topic: string, role: string) => ({ person, topic, role });
const withRecords = (records: unknown[]) => JSON.stringify({ version: 1, records });
const refusal = (msg: string, record: string, extra: Record<string, unknown> = {}) => ({
  calls: [{ level: 'error', fields: { component: 'role-records', ...extra }, msg }],
  records: [{ type: 'system.error', component: 'role-records', level: 'error', message: record }],
});
const ZERO = { shape: 0, person: 0, topic: 0, role: 0, tier: 0 };

beforeEach(() => {
  stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 't2457-roles-'));
  h.calls.length = 0;
  h.records.length = 0;
});
afterEach(() => { fs.rmSync(stateRoot, { recursive: true, force: true }); });

describe('loadRoleRecords: whole-file refusals log one ERROR and record one event, and give zero records', () => {
  it('unreadable (a directory where the file should be): the error code is logged, the native error recorded', () => {
    fs.mkdirSync(file());
    const set = load();
    expect(set).toMatchObject({ present: true, records: [], refused: true, duplicates: 0, dropped: ZERO });
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]).toMatchObject({ level: 'error', msg: 'Role records file unreadable; zero records', fields: { component: 'role-records' } });
    expect(typeof h.calls[0].fields.code).toBe('string');
    expect(h.records).toEqual([{ type: 'system.error', component: 'role-records', level: 'error', message: 'Role records file unreadable', error: expect.objectContaining({ message: expect.any(String) }) }]);
  });

  it('over the size cap by one byte; exactly at the cap is read', () => {
    fs.writeFileSync(file(), withRecords([]).padEnd(ROLE_RECORDS_MAX_BYTES + 1, ' '));
    expect(load()).toMatchObject({ present: true, records: [], refused: true });
    expect({ calls: h.calls, records: h.records }).toEqual(refusal('Role records file is over the size cap; zero records', 'Role records file over the size cap', { maxBytes: ROLE_RECORDS_MAX_BYTES }));
    h.calls.length = 0; h.records.length = 0;
    fs.writeFileSync(file(), withRecords([]).padEnd(ROLE_RECORDS_MAX_BYTES, ' '));
    expect(load()).toMatchObject({ present: true, refused: false });
    expect(h.records).toEqual([]);
  });

  it('not JSON: the native SyntaxError is recorded', () => {
    fs.writeFileSync(file(), '{"version":1,"records":[');
    expect(load()).toMatchObject({ present: true, records: [], refused: true });
    expect(h.calls).toEqual([{ level: 'error', fields: { component: 'role-records' }, msg: 'Role records file is not valid JSON; zero records' }]);
    expect(h.records).toEqual([{ type: 'system.error', component: 'role-records', level: 'error', message: 'Role records file is not valid JSON', error: expect.objectContaining({ name: 'SyntaxError' }) }]);
  });

  for (const [what, text] of [
    ['top level null', 'null'],
    ['top level a number', '3'],
    ['top level an array', '[]'],
    ['wrong version', JSON.stringify({ version: 2, records: [] })],
    ['no version', JSON.stringify({ records: [] })],
    ['records not an array', JSON.stringify({ version: 1, records: {} })],
    ['no records', JSON.stringify({ version: 1 })],
  ] as const) {
    it(`wrong shape or version: ${what}`, () => {
      fs.writeFileSync(file(), text);
      expect(load()).toMatchObject({ present: true, records: [], refused: true });
      expect({ calls: h.calls, records: h.records }).toEqual(refusal('Role records file has the wrong shape or version; zero records', 'Role records file has the wrong shape or version'));
    });
  }

  it('over the record cap by one record logs the count; exactly at the cap is read', () => {
    fs.writeFileSync(file(), withRecords(Array.from({ length: ROLE_RECORDS_MAX_RECORDS + 1 }, () => ({}))));
    expect(load()).toMatchObject({ present: true, records: [], refused: true });
    expect({ calls: h.calls, records: h.records }).toEqual(refusal('Role records file is over the record cap; zero records', 'Role records file over the record cap', { records: ROLE_RECORDS_MAX_RECORDS + 1, maxRecords: ROLE_RECORDS_MAX_RECORDS }));
    h.calls.length = 0; h.records.length = 0;
    fs.writeFileSync(file(), withRecords(Array.from({ length: ROLE_RECORDS_MAX_RECORDS }, () => ({}))));
    expect(load()).toMatchObject({ refused: false, dropped: { ...ZERO, shape: ROLE_RECORDS_MAX_RECORDS } });
  });

  it('no file: not present, not refused, and nothing logged or recorded', () => {
    expect(load()).toMatchObject({ present: false, records: [], refused: false });
    expect(h.calls).toEqual([]);
    expect(h.records).toEqual([]);
  });
});

describe('loadRoleRecords: drops are counted by reason and logged as one WARN; a clean file logs one INFO', () => {
  for (const [reason, bad] of [
    ['shape', { person: 'github:a', topic: 'ai-policy', role: 'admin', extra: 1 }],
    ['person', rec('no-colon', 'ai-policy', 'admin')],
    ['topic', rec('github:a', 'other-topic', 'admin')],
    ['role', rec('github:a', 'ai-policy', 'emperor')],
    ['tier', rec('github:a', 'ai-policy', 'tier:gold')],
  ] as const) {
    it(`a single ${reason} drop`, () => {
      fs.writeFileSync(file(), withRecords([rec('github:ok', 'ai-policy', 'admin'), bad]));
      const set = load();
      const dropped = { ...ZERO, [reason]: 1 };
      expect(set).toMatchObject({ present: true, refused: false, duplicates: 0, dropped });
      expect(set.records).toEqual([rec('github:ok', 'ai-policy', 'admin')]);
      expect(h.calls).toEqual([{ level: 'warn', fields: { component: 'role-records', kept: 1, dropped, duplicates: 0 }, msg: 'Role records: some records were dropped and grant nothing' }]);
      expect(h.records).toEqual([]);
    });
  }

  it('a duplicate alone is a WARN with duplicates 1', () => {
    fs.writeFileSync(file(), withRecords([rec('github:ok', 'ai-policy', 'admin'), rec('github:ok', 'ai-policy', 'admin')]));
    expect(load()).toMatchObject({ duplicates: 1, dropped: ZERO });
    expect(h.calls).toEqual([{ level: 'warn', fields: { component: 'role-records', kept: 1, dropped: ZERO, duplicates: 1 }, msg: 'Role records: some records were dropped and grant nothing' }]);
  });

  it('a clean file is one INFO with the kept count', () => {
    fs.writeFileSync(file(), withRecords([rec('github:ok', 'ai-policy', 'admin'), rec('github:ro', 'ai-policy', 'read-only'), rec('github:t', 'ai-policy', 'tier:byok')]));
    expect(load()).toMatchObject({ present: true, refused: false, duplicates: 0, dropped: ZERO });
    expect(h.calls).toEqual([{ level: 'info', fields: { component: 'role-records', kept: 3 }, msg: 'Loaded role records' }]);
    expect(h.records).toEqual([]);
  });
});
