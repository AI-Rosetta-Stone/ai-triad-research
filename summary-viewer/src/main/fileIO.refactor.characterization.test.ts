// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2200: characterization of addTaxonomyNode, updateNodeFields and discoverSources as they are on main, written BEFORE their
// refactor so the refactor can be shown behaviour-preserving. It pins what the mutation gate found unpinned by
// fileIOCamps.characterization.test.ts: the docId guard, the duplicate-label log line, the next-number scan, the summary write-back,
// both catch paths (return value and recorded event), and every field and fallback of discoverSources. Real fileIO, real files in a
// temp data root (AI_TRIAD_DATA_ROOT and AI_TRIAD_SOURCES_ROOT both point into it); electron and the recorder are stubbed.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILTIN_AI_CONTEXT as topic } from '../../../lib/topic/index.js';
import { assertUnderTempRoot, guardedFs } from '../../../lib/electron-shared/__tests__/tempRootGuard';

const { record } = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record }) }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => os.tmpdir(), getAppPath: () => process.cwd() },
}));

type FileIO = typeof import('./fileIO.js');

let root: string;
let tax: string;
let sums: string;
let srcs: string;
let io: FileIO;
let tfs: ReturnType<typeof guardedFs>;
let log: ReturnType<typeof vi.spyOn>;
const saved = { data: process.env.AI_TRIAD_DATA_ROOT, sources: process.env.AI_TRIAD_SOURCES_ROOT };

const writeJson = (file: string, value: unknown): void => tfs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
const readJson = (file: string): Record<string, unknown> => JSON.parse(fs.readFileSync(file, 'utf8'));
const taxFile = (name: string): string => path.join(tax, name);
const req = (pov: string, category: string, label = 'New label', extra: Record<string, unknown> = {}) =>
  ({ pov, category, label, description: `${label} description`, ...extra });

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-t2200-'));
  tfs = guardedFs(root);
  tax = path.join(root, 'taxonomy', 'Origin');
  sums = path.join(root, 'summaries');
  srcs = path.join(root, 'sources');
  tfs.mkdirSync(tax, { recursive: true });
  tfs.mkdirSync(sums, { recursive: true });
  process.env.AI_TRIAD_DATA_ROOT = root;
  process.env.AI_TRIAD_SOURCES_ROOT = srcs;
  vi.resetModules();
  record.mockReset();
  log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  io = await import('./fileIO.js');
  // t/2240: the app must resolve into this temp root before any test lets it write.
  assertUnderTempRoot(io.resolveDataPath('taxonomy/Origin'), root);
  expect(path.resolve(io.resolveDataPath('taxonomy/Origin'))).toBe(path.resolve(tax));
  expect(path.resolve(io.resolveDataPath('summaries'))).toBe(path.resolve(sums));
}, 60_000);

afterEach(() => {
  vi.restoreAllMocks();
  for (const [k, v] of [['AI_TRIAD_DATA_ROOT', saved.data], ['AI_TRIAD_SOURCES_ROOT', saved.sources]] as const) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  tfs.rmSync(root, { recursive: true, force: true });
});

describe('addTaxonomyNode: guards and logging', () => {
  it('refuses an unsafe docId by name before reading anything', () => {
    expect(() => io.addTaxonomyNode(topic, req('safetyist', 'Beliefs', 'x', { docId: '../escape' }))).toThrow(/Invalid docId: must be alphanumeric/);
    expect(fs.readdirSync(tax)).toEqual([]);
  });

  it('logs the duplicate label with the request label and the existing id', () => {
    writeJson(taxFile('skeptic.json'), { nodes: [{ id: 'skp-beliefs-002', label: 'Existing One' }] });
    io.addTaxonomyNode(topic, req('skeptic', 'Beliefs', ' existing ONE'));
    expect(log).toHaveBeenCalledWith('[addTaxonomyNode] Duplicate label detected: " existing ONE" matches existing node skp-beliefs-002 — returning existing node');
  });
});

describe('addTaxonomyNode: the next number is one past the highest, whatever the order', () => {
  it('for situations, a lower number after a higher one does not lower the maximum, and a non-number suffix is skipped', () => {
    writeJson(taxFile('situations.json'), { nodes: [{ id: 'sit-007' }, { id: 'sit-002' }, { id: 'sit-abc' }, { id: 42 }] });
    expect(io.addTaxonomyNode(topic, req('situations', 'x')).nodeId).toBe('sit-008');
  });

  it('for a camp category, the same', () => {
    writeJson(taxFile('safetyist.json'), { nodes: [{ id: 'saf-beliefs-011' }, { id: 'saf-beliefs-004' }, { id: 'saf-beliefs-zz' }, { id: 'saf-desires-050' }] });
    expect(io.addTaxonomyNode(topic, req('safetyist', 'Beliefs')).nodeId).toBe('saf-beliefs-012');
  });
});

describe('addTaxonomyNode: marking the unmapped concept as resolved in the summary', () => {
  const concepts = () => [{ concept: 'a' }, { concept: 'b' }];

  it('with docId and conceptIndex, writes resolved_node_id on that concept only, in summaries/<docId>.json', () => {
    writeJson(taxFile('safetyist.json'), { nodes: [] });
    writeJson(path.join(sums, 'doc-1.json'), { doc_id: 'doc-1', unmapped_concepts: concepts() });
    expect(io.addTaxonomyNode(topic, req('safetyist', 'Beliefs', 'x', { docId: 'doc-1', conceptIndex: 1 }))).toEqual({ success: true, nodeId: 'saf-beliefs-001' });
    expect(readJson(path.join(sums, 'doc-1.json'))).toEqual({ doc_id: 'doc-1', unmapped_concepts: [{ concept: 'a' }, { concept: 'b', resolved_node_id: 'saf-beliefs-001' }] });
  });

  it('with docId but no conceptIndex, or conceptIndex but no docId, leaves the summary untouched', () => {
    writeJson(taxFile('safetyist.json'), { nodes: [] });
    const p = path.join(sums, 'doc-1.json');
    writeJson(p, { unmapped_concepts: concepts() });
    const before = fs.readFileSync(p, 'utf8');
    io.addTaxonomyNode(topic, req('safetyist', 'Beliefs', 'x', { docId: 'doc-1' }));
    io.addTaxonomyNode(topic, req('safetyist', 'Beliefs', 'y', { conceptIndex: 0 }));
    expect(fs.readFileSync(p, 'utf8')).toBe(before);
  });

  it('an index past the end, or a summary with no unmapped_concepts array, changes nothing and still succeeds', () => {
    writeJson(taxFile('safetyist.json'), { nodes: [] });
    const p = path.join(sums, 'doc-1.json');
    writeJson(p, { unmapped_concepts: concepts() });
    const q = path.join(sums, 'doc-2.json');
    writeJson(q, { unmapped_concepts: 'none' });
    const [bp, bq] = [fs.readFileSync(p, 'utf8'), fs.readFileSync(q, 'utf8')];
    expect(io.addTaxonomyNode(topic, req('safetyist', 'Beliefs', 'x', { docId: 'doc-1', conceptIndex: 5 })).success).toBe(true);
    expect(io.addTaxonomyNode(topic, req('safetyist', 'Beliefs', 'y', { docId: 'doc-2', conceptIndex: 0 })).success).toBe(true);
    expect([fs.readFileSync(p, 'utf8'), fs.readFileSync(q, 'utf8')]).toEqual([bp, bq]);
  });

  it('a missing summary is not created, and a broken one does not fail the add', () => {
    writeJson(taxFile('safetyist.json'), { nodes: [] });
    tfs.writeFileSync(path.join(sums, 'broken.json'), '{ not json', 'utf8');
    expect(io.addTaxonomyNode(topic, req('safetyist', 'Beliefs', 'x', { docId: 'gone', conceptIndex: 0 }))).toEqual({ success: true, nodeId: 'saf-beliefs-001' });
    expect(io.addTaxonomyNode(topic, req('safetyist', 'Beliefs', 'y', { docId: 'broken', conceptIndex: 0 }))).toEqual({ success: true, nodeId: 'saf-beliefs-002' });
    expect(fs.existsSync(path.join(sums, 'gone.json'))).toBe(false);
    expect(fs.readFileSync(path.join(sums, 'broken.json'), 'utf8')).toBe('{ not json');
  });
});

describe('addTaxonomyNode: a taxonomy file that does not parse', () => {
  it('returns the parse error as text and records it, without throwing', () => {
    const text = '{ "nodes": [ broken';
    tfs.writeFileSync(taxFile('safetyist.json'), text, 'utf8');
    let parseErr: unknown;
    try { JSON.parse(text); } catch (e) { /* telemetry — silent by design */ parseErr = e; } // the expected error, captured to compare
    expect(io.addTaxonomyNode(topic, req('safetyist', 'Beliefs'))).toEqual({ success: false, nodeId: '', error: String(parseErr) });
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith({
      type: 'system.error',
      component: 'fileIO',
      level: 'error',
      message: 'addTaxonomyNode failed',
      error: { name: 'SyntaxError', message: String(parseErr) },
    });
  });
});

describe('updateNodeFields: the catch path and an existing children list', () => {
  it('returns the parse error as text and records it last, without throwing', () => {
    tfs.writeFileSync(taxFile('safetyist.json'), '{ broken', 'utf8');
    const res = io.updateNodeFields(topic, 'saf-beliefs-001', { source_refs: ['a'] });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/^ActionableError: \n {2}Goal: {5}Parse JSON file safetyist\.json/);
    expect(record).toHaveBeenLastCalledWith({
      type: 'system.error',
      component: 'fileIO',
      level: 'error',
      message: 'updateNodeFields failed',
      error: { name: 'ActionableError', message: res.error },
    });
  });

  // Quality p/375#131: an empty field name is not allowed either, and is named in the refusal.
  it('refuses an empty field name, writing nothing', () => {
    writeJson(taxFile('safetyist.json'), { nodes: [{ id: 'saf-beliefs-001' }] });
    const before = fs.readFileSync(taxFile('safetyist.json'), 'utf8');
    expect(io.updateNodeFields(topic, 'saf-beliefs-001', { '': 1 })).toEqual({ success: false, error: 'Field "" is not in the allowed update set' });
    expect(fs.readFileSync(taxFile('safetyist.json'), 'utf8')).toBe(before);
  });

  it('appends the child to a same-file parent that already has children', () => {
    writeJson(taxFile('skeptic.json'), { nodes: [{ id: 'skp-beliefs-001', children: ['skp-beliefs-009'] }, { id: 'skp-beliefs-002' }] });
    expect(io.updateNodeFields(topic, 'skp-beliefs-002', { parent_id: 'skp-beliefs-001' })).toEqual({ success: true });
    expect((readJson(taxFile('skeptic.json')).nodes as Array<Record<string, unknown>>)[0].children).toEqual(['skp-beliefs-009', 'skp-beliefs-002']);
  });
});

describe('discoverSources', () => {
  const addSource = (name: string, meta: unknown, opts: { summary?: boolean; bom?: boolean } = {}): void => {
    tfs.mkdirSync(path.join(srcs, name), { recursive: true });
    const text = typeof meta === 'string' ? meta : JSON.stringify(meta);
    tfs.writeFileSync(path.join(srcs, name, 'metadata.json'), (opts.bom ? '﻿' : '') + text, 'utf8');
    if (opts.summary !== false) writeJson(path.join(sums, `${name}.json`), { doc_id: name });
  };
  const byId = <T extends { id: string }>(list: T[]): T[] => [...list].sort((a, b) => a.id.localeCompare(b.id));

  it('returns [] when the sources folder does not exist', () => {
    expect(io.discoverSources()).toEqual([]);
  });

  it('maps every metadata field', () => {
    addSource('full', {
      id: 'full-id', title: 'T', source_type: 'pdf', url: 'https://x', authors: ['A'], date_ingested: '2026-01-01',
      import_time: '2026-01-02', source_time: '2025-12-31', pov_tags: ['safetyist'], topic_tags: ['t'], one_liner: 'one',
    });
    expect(io.discoverSources()).toEqual([{
      id: 'full-id', title: 'T', sourceType: 'pdf', url: 'https://x', authors: ['A'], dateIngested: '2026-01-01',
      importTime: '2026-01-02', sourceTime: '2025-12-31', povTags: ['safetyist'], topicTags: ['t'], oneLiner: 'one', hasSummary: true,
    }]);
  });

  it('fills every default from an empty metadata object (with a BOM)', () => {
    addSource('bare', {}, { bom: true });
    expect(io.discoverSources()).toEqual([{
      id: 'bare', title: 'bare', sourceType: 'unknown', url: null, authors: [], dateIngested: '',
      importTime: '', sourceTime: '', povTags: [], topicTags: [], oneLiner: '', hasSummary: true,
    }]);
  });

  it('falls back: import_time to date_ingested, source_time to date_published', () => {
    addSource('fb', { date_ingested: '2026-02-02', date_published: '2020-05-05' });
    const [s] = io.discoverSources();
    expect([s.dateIngested, s.importTime, s.sourceTime]).toEqual(['2026-02-02', '2026-02-02', '2020-05-05']);
  });

  it('skips a folder with no metadata.json, one with no summary, one with bad metadata, and plain files', () => {
    addSource('ok', { title: 'ok' });
    tfs.mkdirSync(path.join(srcs, 'no-meta'), { recursive: true });
    addSource('no-summary', { title: 'x' }, { summary: false });
    addSource('bad-meta', '{ nope');
    tfs.writeFileSync(path.join(srcs, 'loose.json'), '{}', 'utf8');
    writeJson(path.join(sums, 'loose.json'), {});
    expect(byId(io.discoverSources()).map((s) => s.id)).toEqual(['ok']);
  });

  it('returns one entry per qualifying folder', () => {
    addSource('b', { title: 'B' });
    addSource('a', { title: 'A' });
    expect(byId(io.discoverSources()).map((s) => [s.id, s.title])).toEqual([['a', 'A'], ['b', 'B']]);
  });
});
