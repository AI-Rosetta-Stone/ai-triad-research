// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ActionableError } from '../errors.js';
import { checkFamilyFromRecords, readExtractorModels, selectNodes, selectionKey, relationNodesOf } from './inputs.js';

describe('readExtractorModels', () => {
  let root: string;
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-in-')); });
  afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });
  const doc = (id: string, runId: string | null, lines: string[]) => {
    const dir = path.join(root, 'claims', 'v2', id);
    fs.mkdirSync(path.join(dir, 'runs', 'r1'), { recursive: true });
    if (runId !== null) fs.writeFileSync(path.join(dir, 'current.json'), JSON.stringify({ run_id: runId }));
    fs.writeFileSync(path.join(dir, 'runs', 'r1', 'claims.jsonl'), lines.join('\n'));
  };
  const claim = (p: object) => JSON.stringify({ claim_id: 'c', provenance: p });

  it('reads the models the claims of each document\'s current run record: resolved first, else requested, distinct and sorted', () => {
    doc('a', 'r1', [claim({ model_requested: 'gemini-3.5-flash-lite', model_resolved: 'gemini-3.5-flash-lite' }), claim({ model_requested: 'm-req' }), claim({ model_requested: 'x', model_resolved: 'm-res' }), claim({ model_resolved: 'm-res' })]);
    doc('b', 'r1', [claim({ model_resolved: 'gemini-3.5-flash-lite' })]);
    expect(readExtractorModels(root, ['a', 'b'])).toEqual(['gemini-3.5-flash-lite', 'm-req', 'm-res']);
  });
  it('an EMPTY model_resolved falls back to model_requested, and the ids come back sorted whatever order the claims list them in', () => {
    doc('a', 'r1', [claim({ model_resolved: '', model_requested: 'z-requested' }), claim({ model_resolved: 'm-middle' }), claim({ model_resolved: 'a-first' })]);
    expect(readExtractorModels(root, ['a'])).toEqual(['a-first', 'm-middle', 'z-requested']);
  });
  it('skips a document with no current run, a missing claims file, blank and unreadable lines, and claims without provenance', () => {
    doc('nocurrent', null, [claim({ model_resolved: 'ghost' })]);
    doc('ok', 'r1', ['', 'not json', JSON.stringify({ claim_id: 'no provenance' }), claim({ model_resolved: '' }), claim({ model_resolved: 'm-1' })]);
    expect(readExtractorModels(root, ['nocurrent', 'ok', 'missing-doc'])).toEqual(['m-1']);
    fs.rmSync(path.join(root, 'claims', 'v2', 'ok', 'runs', 'r1', 'claims.jsonl'));
    expect(readExtractorModels(root, ['ok'])).toEqual([]);
  });
  it('reads the run current.json names, not another run in the folder', () => {
    doc('a', 'r2', [claim({ model_resolved: 'old-run-model' })]); // lines are in runs/r1 but current.json says r2
    expect(readExtractorModels(root, ['a'])).toEqual([]);
  });
});

describe('checkFamilyFromRecords (the family rule on the run records, before anything else, TL p/32#497)', () => {
  let root: string;
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-fam-')); });
  afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });
  const doc = (model: string) => {
    const dir = path.join(root, 'claims', 'v2', 'd1');
    fs.mkdirSync(path.join(dir, 'runs', 'r1'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'current.json'), JSON.stringify({ run_id: 'r1' }));
    fs.writeFileSync(path.join(dir, 'runs', 'r1', 'claims.jsonl'), JSON.stringify({ claim_id: 'c', provenance: { model_resolved: model } }));
  };
  it('returns the extractor ids when the families differ', () => {
    doc('gemini-3.5-flash-lite');
    expect(checkFamilyFromRecords(root, 'gemini-3.1-pro-preview')).toEqual(['gemini-3.5-flash-lite']);
  });
  it('throws for a same-family pair', () => {
    doc('gemini-3.5-pro');
    expect(() => checkFamilyFromRecords(root, 'gemini-3.1-pro-preview')).toThrow(ActionableError);
  });
  it('throws when no extractor id is recorded', () => {
    fs.mkdirSync(path.join(root, 'claims', 'v2', 'empty'), { recursive: true });
    expect(() => checkFamilyFromRecords(root, 'gemini-3.1-pro-preview')).toThrow(ActionableError);
  });
});

describe('selectNodes (CL\'s first-20 rule, p/183#182)', () => {
  const ids = Array.from({ length: 30 }, (_, i) => `n${i}`);
  const nodes = ids.map(id => ({ id }));
  it('orders by sha256("t1272:" + id) ascending', () => {
    expect(selectionKey('n1')).toBe(createHash('sha256').update('t1272:n1').digest('hex'));
    const picked = selectNodes(nodes, () => 20, 30).map(n => n.id);
    const expected = [...ids].sort((a, b) => (selectionKey(a) < selectionKey(b) ? -1 : 1));
    expect(picked).toEqual(expected);
  });
  it('keeps only nodes with at least 5 candidates, then takes the first N', () => {
    const counts: Record<string, number> = Object.fromEntries(ids.map((id, i) => [id, i % 2 === 0 ? 4 : 5]));
    const picked = selectNodes(nodes, n => counts[n.id], 10);
    expect(picked).toHaveLength(10);
    expect(picked.every(n => counts[n.id] >= 5)).toBe(true);
    expect(selectNodes(nodes, n => counts[n.id], 100)).toHaveLength(15); // exactly the odd ones; 4 is out, 5 is in
  });
  it('the minimum can be changed and fewer qualifying nodes than N gives fewer', () => {
    expect(selectNodes(nodes, () => 3, 5, 4)).toEqual([]);
    expect(selectNodes(nodes, () => 3, 5, 3)).toHaveLength(5);
  });
});

describe('relationNodesOf', () => {
  it('takes label and description of every camp and situation node, and leaves out a node with no label or no description', () => {
    const t = {
      accelerationist: { nodes: [{ id: 'acc-1', label: 'A', description: 'a def' }] },
      safetyist: { nodes: [{ id: 'saf-1', label: 'S', description: 's def' }, { id: 'saf-2', label: 'no description' }] },
      skeptic: { nodes: [{ id: 'skp-1', description: 'no label' }] },
      situations: { nodes: [{ id: 'sit-1', label: 'Sit', description: 'sit def' }] },
    };
    expect(relationNodesOf(t)).toEqual([
      { id: 'acc-1', label: 'A', definition: 'a def' }, { id: 'saf-1', label: 'S', definition: 's def' }, { id: 'sit-1', label: 'Sit', definition: 'sit def' },
    ]);
  });
});
