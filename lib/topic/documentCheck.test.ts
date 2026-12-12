// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node
// t/1968 schema slice: the manifest checks are at least as strict as the camp enums, patterns and required lists they replace.
// The old schemas (taxonomy/schemas, at the commit before the schema edit) are the oracle: for each probe document, every camp-related
// error ajv reports must also be a problem the manifest check reports at the same path, for the AI pack.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, parseTopicManifest } from './browser.js';
import { checkConflictDocument, checkPovTaxonomyDocument, checkSituationsDocument, type TopicDocProblem } from './documentCheck.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCHEMAS = path.join(HERE, '..', '..', 'taxonomy', 'schemas');
const OLD = path.join(HERE, '__fixtures__', 'schemas-before-t1968');

/** The schema as it stood with the hard-coded camps: the fixture copy when the schema file has already been edited, else the file. */
function loadOldSchema(name: string): Record<string, unknown> {
  const fixture = path.join(OLD, name);
  return JSON.parse(fs.readFileSync(fs.existsSync(fixture) ? fixture : path.join(SCHEMAS, name), 'utf8')) as Record<string, unknown>;
}

const CAMPS = BUILTIN_AI_CONTEXT.campKeys;

interface AjvError { keyword: string; instancePath: string; params: Record<string, unknown> }

/** The paths of the ajv errors that are about a camp: an enum or pattern on the camp-bearing fields, or the interpretations keys. */
function campErrorPaths(schemaName: string, doc: unknown): string[] {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  const validate = ajv.compile(loadOldSchema(schemaName));
  validate(doc);
  const out: string[] = [];
  for (const e of (validate.errors ?? []) as AjvError[]) {
    const p = e.instancePath;
    if (e.keyword === 'enum' && (p === '/pov' || /\/source_pov$/.test(p))) out.push(p);
    else if (e.keyword === 'pattern' && /^\/nodes\/\d+\/id$/.test(p)) out.push(p);
    else if (/^\/nodes\/\d+\/interpretations$/.test(p) && e.keyword === 'required' && CAMPS.includes(String(e.params.missingProperty))) out.push(p);
    else if (/^\/nodes\/\d+\/interpretations$/.test(p) && e.keyword === 'additionalProperties') out.push(`${p}/${String(e.params.additionalProperty)}`);
  }
  return [...new Set(out)];
}

const paths = (problems: TopicDocProblem[]): string[] => problems.map((x) => x.path);

function expectAtLeastAsStrict(schemaName: string, check: (doc: unknown) => TopicDocProblem[], doc: unknown, expectOldRejects: boolean): void {
  const old = campErrorPaths(schemaName, doc);
  if (expectOldRejects) expect(old, 'the probe must be something the old schema rejects, or it proves nothing').not.toEqual([]);
  for (const p of old) expect(paths(check(doc)), `the old schema rejects ${p}; the manifest check must too`).toContain(p);
}

describe('checkPovTaxonomyDocument (pov-taxonomy.schema.json: pov enum, node id pattern)', () => {
  const check = (doc: unknown) => checkPovTaxonomyDocument(BUILTIN_AI_CONTEXT, doc);
  it.each(['accelerationist', 'safetyist', 'skeptic'])('accepts the AI camp %s, as the schema does', (pov) => {
    expect(check({ pov })).toEqual([]);
    expect(campErrorPaths('pov-taxonomy.schema.json', { pov })).toEqual([]);
  });
  it.each(['cc', 'Accelerationist', 'situations', '', 'skeptic '])('rejects the pov %j, at least where the schema does', (pov) => {
    expectAtLeastAsStrict('pov-taxonomy.schema.json', check, { pov }, true);
  });
  const ids = ['acc-desires-001', 'saf-beliefs-12', 'skp-intentions-001', 'xyz-desires-001', 'acc-wishes-001', 'acc-desires-0012', 'cc-beliefs-001', 'sit-001', 'ACC-desires-001', ''];
  it('rejects every node id the schema pattern rejects, and accepts every id it accepts', () => {
    const doc = { nodes: ids.map((id) => ({ id })) };
    const old = campErrorPaths('pov-taxonomy.schema.json', doc);
    expect(old.length).toBeGreaterThan(0);
    expect(paths(check(doc)).sort()).toEqual(old.sort()); // for ids alone the two agree exactly
  });
  it('leaves a document of the wrong shape to the schema, without throwing', () => {
    for (const doc of [null, 7, 'x', [], { nodes: 'x' }, { nodes: [null, 3, {}] }]) expect(() => check(doc)).not.toThrow();
    expect(check({ nodes: [null, 3, {}] })).toEqual([]);
  });
});

describe('checkSituationsDocument (situations-taxonomy.schema.json: interpretations keys)', () => {
  const check = (doc: unknown) => checkSituationsDocument(BUILTIN_AI_CONTEXT, doc);
  const interp = (...keys: string[]) => Object.fromEntries(keys.map((k) => [k, 'x']));
  it('accepts a situation interpreted by all three camps', () => {
    expect(check({ nodes: [{ interpretations: interp(...CAMPS) }] })).toEqual([]);
  });
  it.each([
    ['one camp missing', interp('accelerationist', 'safetyist')],
    ['only one camp', interp('skeptic')],
    ['no camp', {}],
    ['an extra camp', interp(...CAMPS, 'cc')],
    ['a foreign key instead of a camp', interp('accelerationist', 'safetyist', 'cc')],
  ])('rejects %s, at least where the schema does', (_name, interpretations) => {
    expectAtLeastAsStrict('situations-taxonomy.schema.json', check, { nodes: [{ interpretations }, { interpretations: interp(...CAMPS) }] }, true);
  });
  it('names the situation index in the path', () => {
    expect(paths(check({ nodes: [{ interpretations: interp(...CAMPS) }, { interpretations: interp('skeptic') }] }))).toEqual(['/nodes/1/interpretations', '/nodes/1/interpretations']);
  });
});

describe('checkConflictDocument (conflict.schema.json: qbaf graph source_pov)', () => {
  const check = (doc: unknown) => checkConflictDocument(BUILTIN_AI_CONTEXT, doc);
  const withPov = (...povs: string[]) => ({ qbaf: { graph: { nodes: povs.map((source_pov) => ({ source_pov })) } } });
  it.each(['accelerationist', 'safetyist', 'skeptic', 'situations'])('accepts source_pov %s, as the schema does', (pov) => {
    expect(check(withPov(pov))).toEqual([]);
    expect(campErrorPaths('conflict.schema.json', withPov(pov))).toEqual([]);
  });
  it.each(['cc', 'Skeptic', '', 'acc'])('rejects source_pov %j, at least where the schema does', (pov) => {
    expectAtLeastAsStrict('conflict.schema.json', check, withPov('skeptic', pov), true);
  });
  it('skips a conflict without a QBAF graph (it is optional in the schema)', () => {
    expect(check({})).toEqual([]);
    expect(check({ qbaf: {} })).toEqual([]);
  });
});

describe('the checks follow the topic, not the AI camps', () => {
  const [acc, saf] = BUILTIN_AI_MANIFEST.camps;
  const twoCamp = createTopicContext(parseTopicManifest({
    ...BUILTIN_AI_MANIFEST,
    camps: [
      { ...acc, key: 'pro', prefix: 'pro', label: 'Pro', shortLabel: 'Pro', taxonomyFile: 'pro.json', persona: 'personas/pro.soul.json', variants: undefined },
      { ...saf, key: 'con', prefix: 'con', label: 'Con', shortLabel: 'Con', taxonomyFile: 'con.json', persona: 'personas/con.soul.json', variants: undefined },
    ],
  }), { packRoot: '<test>' });
  it('a two-camp topic accepts its own camps and rejects the AI ones', () => {
    expect(checkPovTaxonomyDocument(twoCamp, { pov: 'pro', nodes: [{ id: 'con-beliefs-004' }] })).toEqual([]);
    expect(paths(checkPovTaxonomyDocument(twoCamp, { pov: 'skeptic', nodes: [{ id: 'skp-beliefs-004' }] }))).toEqual(['/pov', '/nodes/0/id']);
    expect(checkSituationsDocument(twoCamp, { nodes: [{ interpretations: { pro: 'x', con: 'y' } }] })).toEqual([]);
    expect(paths(checkSituationsDocument(twoCamp, { nodes: [{ interpretations: { pro: 'x', skeptic: 'y' } }] })).sort()).toEqual(['/nodes/0/interpretations', '/nodes/0/interpretations/skeptic']);
    expect(checkConflictDocument(twoCamp, { qbaf: { graph: { nodes: [{ source_pov: 'con' }, { source_pov: 'situations' }] } } })).toEqual([]);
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
