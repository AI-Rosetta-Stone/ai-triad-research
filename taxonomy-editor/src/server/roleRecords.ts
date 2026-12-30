// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2174 Phase 6 R1: role records name their topic. A role is a (person, topic, role) record in a state-root file, so that
// per-topic enforcement (R2, t/2175) needs no rework. R1 only LOADS and VALIDATES the records and compares them with today's
// env lists at boot; nothing here decides access yet (isAdmin, the read-only guard and the tiers still read their own sources).
//
// Security's conditions (t/2174#3), all pinned by roleRecords.test.ts:
//  - read-only at runtime: no route and no server path writes the file; it changes through the deployment mount only;
//  - strict schema: an unknown key drops the record; keyed lookups are Maps, never plain objects;
//  - size and record caps are checked BEFORE the parse; over a cap means zero records and an ERROR;
//  - the person is matched exactly (case-sensitive, no trimming); the topic is one of the registry's ids, taken from server
//    code, never from a request; a record with a missing, empty, unknown or `*` topic is dropped and grants nothing;
//  - the role is a closed list; `tier:<name>` must name an assignable tier (ai/proxyTiers.ts);
//  - log lines carry counts by reason only, never a person or a topic from the file;
//  - loaded once at boot; a reload path is an R2 design item.

import fs from 'fs';
import path from 'path';
import { z } from 'zod';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { log } from './logger.js';
import { OperatorList } from './storage/operatorListState.js';
import { ASSIGNABLE_TIER_NAMES } from './ai/proxyTiers.js';

export const ROLE_RECORDS_FILE = 'role-records.json';
export const ROLE_RECORDS_MAX_BYTES = 256 * 1024;
export const ROLE_RECORDS_MAX_RECORDS = 5000;
export const ROLE_RECORDS_VERSION = 1;

/** Role kinds that need no argument. `site-admin` is RESERVED for R2 (t/2175: which surfaces are site-wide is not settled);
 *  nothing reads it yet. It is a role kind on a topic record, never a wildcard topic. */
export const BASE_ROLE_KINDS = ['admin', 'read-only', 'site-admin'] as const;

export type RoleRecordDropReason = 'shape' | 'person' | 'topic' | 'role' | 'tier';

export interface RoleRecord { person: string; topic: string; role: string }

export interface RoleRecordsLoad {
  /** True when the file was found (even if unusable). */
  present: boolean;
  /** Records that passed every check. */
  records: readonly RoleRecord[];
  dropped: Readonly<Record<RoleRecordDropReason, number>>;
  duplicates: number;
  /** True when the whole file was refused (over a cap, unreadable, malformed, wrong version): zero records. */
  refused: boolean;
}

export interface RoleRecordSet extends RoleRecordsLoad {
  /** The roles this exact person holds on this exact topic. The topic comes from server code (the registry), never a request. */
  rolesFor(person: string, topic: string): readonly string[];
}

export interface LoadRoleRecordsOptions {
  /** The state-root directory holding the file. */
  stateRoot: string;
  /** The registry's ids() at load. */
  topicIds: readonly string[];
  /** Assignable tier names; defaults to proxyTiers' list. */
  tierNames?: readonly string[];
}

const PERSON_PATTERN = /^[a-z][a-z0-9]{0,31}:[^\s,\u0000-\u001f]{1,200}$/;

const recordSchema = z.strictObject({ person: z.string(), topic: z.string(), role: z.string() });

function emptyDropped(): Record<RoleRecordDropReason, number> {
  return { shape: 0, person: 0, topic: 0, role: 0, tier: 0 };
}

function makeSet(load: RoleRecordsLoad): RoleRecordSet {
  // person -> topic -> roles. Maps, so a person or topic of `__proto__` or `constructor` is just a key.
  const byPerson = new Map<string, Map<string, string[]>>();
  for (const r of load.records) {
    let topics = byPerson.get(r.person);
    if (!topics) { topics = new Map(); byPerson.set(r.person, topics); }
    const roles = topics.get(r.topic);
    if (roles) roles.push(r.role); else topics.set(r.topic, [r.role]);
  }
  return {
    ...load,
    rolesFor(person: string, topic: string): readonly string[] {
      return byPerson.get(person)?.get(topic) ?? [];
    },
  };
}

function recordError(message: string, err?: unknown): void {
  getGlobalRecorder()?.record({
    type: 'system.error',
    component: 'role-records',
    level: 'error',
    message,
    ...(err ? { error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } } : {}),
  });
}

/** Read the file under its caps and check the top-level shape. Returns the records array, or null (already logged) for a whole-file refusal. */
function readRecordsArray(file: string): { present: boolean; records: unknown[] | null } {
  // One open file descriptor, read at most cap+1 bytes: a file that grows after a size check cannot be read past the cap.
  let text: string;
  let over = false;
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(ROLE_RECORDS_MAX_BYTES + 1);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    over = n > ROLE_RECORDS_MAX_BYTES;
    text = over ? '' : buf.toString('utf-8', 0, n);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { present: false, records: null };
    log.auth.error({ component: 'role-records', code: (err as NodeJS.ErrnoException).code }, 'Role records file unreadable; zero records');
    recordError('Role records file unreadable', err);
    return { present: true, records: null };
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
  if (over) {
    log.auth.error({ component: 'role-records', maxBytes: ROLE_RECORDS_MAX_BYTES }, 'Role records file is over the size cap; zero records');
    recordError('Role records file over the size cap');
    return { present: true, records: null };
  }
  const checked = checkRecordsText(text);
  if (!checked.ok) {
    if (checked.code === 'not-json') {
      log.auth.error({ component: 'role-records' }, 'Role records file is not valid JSON; zero records');
      recordError('Role records file is not valid JSON', checked.err);
    } else if (checked.code === 'shape') {
      log.auth.error({ component: 'role-records' }, 'Role records file has the wrong shape or version; zero records');
      recordError('Role records file has the wrong shape or version');
    } else {
      log.auth.error({ component: 'role-records', records: checked.count, maxRecords: ROLE_RECORDS_MAX_RECORDS }, 'Role records file is over the record cap; zero records');
      recordError('Role records file over the record cap');
    }
    return { present: true, records: null };
  }
  return { present: true, records: checked.records };
}

type RecordsTextCheck =
  | { ok: true; records: unknown[] }
  | { ok: false; code: 'not-json'; err: unknown }
  | { ok: false; code: 'shape' }
  | { ok: false; code: 'too-many'; count: number };

/** The whole-file checks after the size cap (t/2457: shared by the loader and parseRoleRecords): valid JSON, the top-level shape and version, the record cap. Pure. */
function checkRecordsText(text: string): RecordsTextCheck {
  let top: unknown;
  try {
    top = JSON.parse(text);
  } catch (err) {
    /* telemetry — silent by design: pure (t/2457); readRecordsArray logs and records this error, parseRoleRecords returns the code */
    return { ok: false, code: 'not-json', err };
  }
  const t = top as { version?: unknown; records?: unknown } | null;
  if (typeof top !== 'object' || top === null || Array.isArray(top) || t?.version !== ROLE_RECORDS_VERSION || !Array.isArray(t.records)) {
    return { ok: false, code: 'shape' };
  }
  if (t.records.length > ROLE_RECORDS_MAX_RECORDS) {
    return { ok: false, code: 'too-many', count: t.records.length };
  }
  return { ok: true, records: t.records as unknown[] };
}

/** The drop reason for one parsed record, or null when it is valid. */
function dropReason(rec: RoleRecord, topics: ReadonlySet<string> | null, tiers: ReadonlySet<string>): RoleRecordDropReason | null {
  if (!PERSON_PATTERN.test(rec.person)) return 'person';
  if (topics !== null && !topics.has(rec.topic)) return 'topic';
  if (rec.role.startsWith('tier:')) return tiers.has(rec.role.slice('tier:'.length)) ? null : 'tier';
  return (BASE_ROLE_KINDS as readonly string[]).includes(rec.role) ? null : 'role';
}

/** The per-record checks (t/2457: shared by the loader and parseRoleRecords). `topics` null skips the topic check. Pure. */
function validateRecords(raws: readonly unknown[], topics: ReadonlySet<string> | null, tiers: ReadonlySet<string>): { records: RoleRecord[]; dropped: Record<RoleRecordDropReason, number>; duplicates: number } {
  const dropped = emptyDropped();
  const seen = new Set<string>();
  const records: RoleRecord[] = [];
  let duplicates = 0;
  for (const raw of raws) {
    const parsed = recordSchema.safeParse(raw);
    if (!parsed.success) { dropped.shape++; continue; }
    const reason = dropReason(parsed.data, topics, tiers);
    if (reason) { dropped[reason]++; continue; }
    const key = JSON.stringify([parsed.data.person, parsed.data.topic, parsed.data.role]);
    if (seen.has(key)) { duplicates++; continue; }
    seen.add(key);
    records.push(parsed.data);
  }
  return { records, dropped, duplicates };
}

export type RoleRecordsCheck =
  | { ok: true; entries: number; topicChecked: boolean; dropped: Readonly<Record<RoleRecordDropReason, number>>; duplicates: number }
  | { ok: false; code: 'too-large' | 'not-json' | 'shape' | 'too-many' };

/**
 * Pure check of a role-records.json text (t/2456: the operator validator runs the server's own parser). The same whole-file and
 * per-record checks loadRoleRecords applies, so a text the loader would refuse is refused here with a fixed `code` (`too-large`,
 * `not-json`, `shape`, `too-many`), and `entries` is the number of records the loader would KEEP.
 *
 * `topicIds` are the registry's ids. Without them the topic check is skipped and `topicChecked` is false: `entries` is then an
 * UPPER BOUND on what the server keeps (a record with an unknown topic is counted), and must not be reported as the kept count.
 *
 * `dropped` (counts by reason) and `duplicates` are the loader's own counts for the same text (Security p/382#13, t/2456): a
 * record the loader drops grants nothing and only shows in a count-only log line, so a validator refuses a file with any.
 *
 * The size cap is checked on the text's UTF-8 byte length. The loader checks the raw file bytes; a decoded text never re-encodes
 * to fewer bytes than the file it came from, so any file the loader refuses for size is refused here too. No fs, no logging.
 */
export function parseRoleRecords(text: string, opts: { topicIds?: readonly string[]; tierNames?: readonly string[] } = {}): RoleRecordsCheck {
  if (Buffer.byteLength(text, 'utf-8') > ROLE_RECORDS_MAX_BYTES) return { ok: false, code: 'too-large' };
  const checked = checkRecordsText(text);
  if (!checked.ok) return { ok: false, code: checked.code };
  const topics = opts.topicIds ? new Set(opts.topicIds) : null;
  const { records, dropped, duplicates } = validateRecords(checked.records, topics, new Set(opts.tierNames ?? ASSIGNABLE_TIER_NAMES));
  return { ok: true, entries: records.length, topicChecked: topics !== null, dropped, duplicates };
}

/** t/2431: the same records in blob storage, for the phases that compare them (2) or serve them (3+). Configured by storage/siteStateWiring.ts. */
export const roleRecordsList = new OperatorList<unknown[]>({
  store: 'role-records',
  file: ROLE_RECORDS_FILE,
  decode: (text) => {
    if (Buffer.byteLength(text, 'utf-8') > ROLE_RECORDS_MAX_BYTES) throw new RangeError('role records are over the size cap');
    const checked = checkRecordsText(text);
    if (!checked.ok) throw new TypeError(`role records were refused: ${checked.code}`);
    return checked.records;
  },
});

/** Load and validate the records, once. Never throws; every failure is zero records plus a counts-only log line. */
export function loadRoleRecords(opts: LoadRoleRecordsOptions): RoleRecordSet {
  const { present, records: raws } = roleRecordsList.current(
    () => readRecordsArray(path.join(opts.stateRoot, ROLE_RECORDS_FILE)),
    (records) => ({ present: true, records }),
    () => ({ present: true, records: null }),
  );
  if (raws === null) {
    return makeSet({ present, records: [], dropped: emptyDropped(), duplicates: 0, refused: present });
  }
  const { records, dropped, duplicates } = validateRecords(raws, new Set(opts.topicIds), new Set(opts.tierNames ?? ASSIGNABLE_TIER_NAMES));
  const droppedTotal = dropped.shape + dropped.person + dropped.topic + dropped.role + dropped.tier;
  if (droppedTotal > 0 || duplicates > 0) {
    log.auth.warn({ component: 'role-records', kept: records.length, dropped, duplicates }, 'Role records: some records were dropped and grant nothing');
  } else {
    log.auth.info({ component: 'role-records', kept: records.length }, 'Loaded role records');
  }
  return makeSet({ present: true, records, dropped, duplicates, refused: false });
}

export interface RoleParity { adminMissing: number; adminExtra: number; readOnlyMissing: number; readOnlyExtra: number }

function diffCounts(env: ReadonlySet<string>, recs: ReadonlySet<string>): { missing: number; extra: number } {
  let missing = 0;
  let extra = 0;
  for (const e of env) if (!recs.has(e)) missing++;
  for (const r of recs) if (!env.has(r)) extra++;
  return { missing, extra };
}

/** For the default topic, the records and today's env lists must name the same people per role. Counts only. */
export function compareRolesToEnv(
  set: Pick<RoleRecordsLoad, 'records'>,
  defaultTopic: string,
  adminEntries: readonly string[],
  readOnlyEntries: Iterable<string>,
): RoleParity {
  const recs = (role: string): Set<string> => new Set(set.records.filter(r => r.topic === defaultTopic && r.role === role).map(r => r.person));
  const admin = diffCounts(new Set(adminEntries.filter(e => e.includes(':'))), recs('admin'));
  const ro = diffCounts(new Set(readOnlyEntries), recs('read-only'));
  return { adminMissing: admin.missing, adminExtra: admin.extra, readOnlyMissing: ro.missing, readOnlyExtra: ro.extra };
}

export interface RoleRecordsBootOptions extends LoadRoleRecordsOptions {
  defaultTopic: string;
  adminEntries: readonly string[];
  readOnlyEntries: Iterable<string>;
}

/** Boot: load once and log ONE parity line (counts only; no /readyz detail, t/2174#3). Returns the set for R2. */
export function loadRoleRecordsAtBoot(opts: RoleRecordsBootOptions): RoleRecordSet {
  const set = loadRoleRecords(opts);
  if (!set.present) {
    log.auth.info({ component: 'role-records' }, 'No role records file; nothing reads role records yet (t/2174 R1)');
    return set;
  }
  const parity = compareRolesToEnv(set, opts.defaultTopic, opts.adminEntries, opts.readOnlyEntries);
  const drift = parity.adminMissing + parity.adminExtra + parity.readOnlyMissing + parity.readOnlyExtra;
  if (drift > 0) log.auth.warn({ component: 'role-records', parity }, 'Role records differ from ADMIN_USERS / READ_ONLY_PRINCIPALS for the default topic');
  else log.auth.info({ component: 'role-records', parity }, 'Role records match ADMIN_USERS / READ_ONLY_PRINCIPALS for the default topic');
  return set;
}
