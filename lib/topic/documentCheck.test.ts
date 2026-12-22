// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node
// t/1968 schema slice: the manifest checks. This file needs no ajv, because the mutation gate installs only taxonomy-editor's packages
// and runs this file as the packet's test; the strictness oracle against the old schemas (ajv) is documentCheck.oracle.test.ts.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, parseTopicManifest } from './browser.js';
import { checkConflictDocument, checkPovTaxonomyDocument, checkSituationsDocument, type TopicDocProblem } from './documentCheck.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CAMPS = BUILTIN_AI_CONTEXT.campKeys;
const paths = (problems: TopicDocProblem[]): string[] => problems.map((x) => x.path);

describe('the checks follow the topic, not the AI camps', () => {
  const [acc, saf] = BUILTIN_AI_MANIFEST.camps;
  const twoCamp = createTopicContext(parseTopicManifest({
    ...BUILTIN_AI_MANIFEST,
    compat: undefined, // the AI compat entry names the AI camp keys
    camps: [
      { ...acc, key: 'pro', prefix: 'pro', label: 'Pro', shortLabel: 'Pro', taxonomyFile: 'pro.json', persona: 'personas/pro.soul.json', variants: undefined },
      { ...saf, key: 'opp', prefix: 'opp', label: 'Opp', shortLabel: 'Opp', taxonomyFile: 'opp.json', persona: 'personas/opp.soul.json', variants: undefined },
    ],
  }), { packRoot: '<test>' });
  it('a two-camp topic accepts its own camps and rejects the AI ones', () => {
    expect(checkPovTaxonomyDocument(twoCamp, { pov: 'pro', nodes: [{ id: 'opp-beliefs-004' }] })).toEqual([]);
    expect(paths(checkPovTaxonomyDocument(twoCamp, { pov: 'skeptic', nodes: [{ id: 'skp-beliefs-004' }] }))).toEqual(['/pov', '/nodes/0/id']);
    expect(checkSituationsDocument(twoCamp, { nodes: [{ interpretations: { pro: 'x', opp: 'y' } }] })).toEqual([]);
    expect(paths(checkSituationsDocument(twoCamp, { nodes: [{ interpretations: { pro: 'x', skeptic: 'y' } }] })).sort()).toEqual(['/nodes/0/interpretations', '/nodes/0/interpretations/skeptic']);
    expect(checkConflictDocument(twoCamp, { qbaf: { graph: { nodes: [{ source_pov: 'opp' }, { source_pov: 'situations' }] } } })).toEqual([]);
    expect(paths(checkConflictDocument(twoCamp, { qbaf: { graph: { nodes: [{ source_pov: 'skeptic' }] } } }))).toEqual(['/qbaf/graph/nodes/0/source_pov']);
  });
});

describe('the real AI data passes the manifest checks (skipped when the data repository is not checked out)', () => {
  const root = process.env.AI_TRIAD_DATA_ROOT ?? path.join(HERE, '..', '..', '..', 'ai-triad-data');
  const dir = path.join(root, 'taxonomy', 'Origin');
  const read = (rel: string): unknown => JSON.parse(fs.readFileSync(path.join(dir, rel), 'utf8'));
  it.skipIf(!fs.existsSync(dir))('the three camp files and situations.json have no problems', () => {
    for (const camp of CAMPS) expect(checkPovTaxonomyDocument(BUILTIN_AI_CONTEXT, read(`${camp}.json`)), `${camp}.json`).toEqual([]);
    expect(checkSituationsDocument(BUILTIN_AI_CONTEXT, read('situations.json'))).toEqual([]);
  });
});

describe('scripts/validate-schemas.mjs without the topic checks (gate-signal integrity, t/1968)', () => {
  it('under plain node it reports "could not run" and exits 2, never a quieter pass', () => {
    const root = path.join(HERE, '..', '..');
    const r = spawnSync(process.execPath, [path.join(root, 'scripts', 'validate-schemas.mjs')], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 60_000,
      env: { ...process.env, NODE_PATH: path.join(root, 'taxonomy-editor', 'node_modules') },
    });
    expect(r.stderr).toContain('could not run');
    expect(r.status).toBe(2);
    expect(r.stdout).not.toContain('All files pass');
  });
});

describe('documentCheck: exact messages and malformed documents (mutation-gate pins)', () => {
  const camps = 'accelerationist|safetyist|skeptic';
  it('says exactly what is wrong, with the path', () => {
    expect(checkPovTaxonomyDocument(BUILTIN_AI_CONTEXT, { pov: 'cc', nodes: [{ id: 'cc-beliefs-001' }] })).toEqual([
      { path: '/pov', message: `"cc" is not a camp of this topic (${camps})` },
      { path: '/nodes/0/id', message: `"cc-beliefs-001" is not a node id of this topic (${BUILTIN_AI_CONTEXT.nodeIdPattern.source})` },
    ]);
    expect(checkSituationsDocument(BUILTIN_AI_CONTEXT, { nodes: [{ interpretations: { accelerationist: 'a', safetyist: 'b', cc: 'c' } }] })).toEqual([
      { path: '/nodes/0/interpretations', message: 'has no interpretation for camp "skeptic"' },
      { path: '/nodes/0/interpretations/cc', message: `"cc" is not a camp of this topic (${camps})` },
    ]);
    expect(checkConflictDocument(BUILTIN_AI_CONTEXT, { qbaf: { graph: { nodes: [{ source_pov: 'cc' }] } } })).toEqual([
      { path: '/qbaf/graph/nodes/0/source_pov', message: `"cc" is not a camp of this topic or 'situations' (${camps}|situations)` },
    ]);
  });
  it('a document that is not an object has no problems from these checks (the schema reports it), and nothing throws', () => {
    for (const doc of [null, undefined, 7, 'x', true, []]) {
      expect(checkPovTaxonomyDocument(BUILTIN_AI_CONTEXT, doc)).toEqual([]);
      expect(checkSituationsDocument(BUILTIN_AI_CONTEXT, doc)).toEqual([]);
      expect(checkConflictDocument(BUILTIN_AI_CONTEXT, doc)).toEqual([]);
    }
  });
  it('malformed nodes and interpretations are skipped without throwing', () => {
    expect(checkSituationsDocument(BUILTIN_AI_CONTEXT, { nodes: [null, 3, 'x', [], {}, { interpretations: 'x' }, { interpretations: null }, { interpretations: [] }] })).toEqual([]);
    expect(checkConflictDocument(BUILTIN_AI_CONTEXT, { qbaf: { graph: { nodes: [null, 3, 'x', [], {}, { source_pov: 5 }] } } })).toEqual([]);
    expect(checkConflictDocument(BUILTIN_AI_CONTEXT, { qbaf: { graph: 'x' } })).toEqual([]);
    expect(checkConflictDocument(BUILTIN_AI_CONTEXT, { qbaf: 'x' })).toEqual([]);
    expect(checkPovTaxonomyDocument(BUILTIN_AI_CONTEXT, { pov: 5, nodes: [null, { id: 5 }] })).toEqual([]);
  });
});

describe('documentCheck: containers that are not arrays or objects (mutation-gate pins)', () => {
  it('a nodes field that is not an array is skipped, not iterated', () => {
    for (const nodes of ['x', 5, {}, null, true]) {
      expect(checkPovTaxonomyDocument(BUILTIN_AI_CONTEXT, { pov: 'skeptic', nodes })).toEqual([]);
      expect(checkSituationsDocument(BUILTIN_AI_CONTEXT, { nodes })).toEqual([]);
      expect(checkConflictDocument(BUILTIN_AI_CONTEXT, { qbaf: { graph: { nodes } } })).toEqual([]);
    }
  });
  it('a null qbaf or graph is skipped without throwing', () => {
    expect(checkConflictDocument(BUILTIN_AI_CONTEXT, { qbaf: null })).toEqual([]);
    expect(checkConflictDocument(BUILTIN_AI_CONTEXT, { qbaf: { graph: null } })).toEqual([]);
  });
});
