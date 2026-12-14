// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node
// t/1968 schema slice: the manifest checks are at least as strict as the camp enums, patterns and required lists they replace.
// The old schemas (taxonomy/schemas, at the commit before the schema edit) are the oracle: for each probe document, every camp-related
// error ajv reports must also be a problem the manifest check reports at the same path, for the AI pack.

import { Ajv2020 } from 'ajv/dist/2020.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BUILTIN_AI_CONTEXT } from './browser.js';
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

describe('the edited schemas plus the manifest checks keep what the old schemas enforced (t/1968 part 2)', () => {
  const NAMES = ['pov-taxonomy.schema.json', 'situations-taxonomy.schema.json', 'conflict.schema.json'];
  const load = (dir: string, name: string): Record<string, unknown> => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as Record<string, unknown>;
  const enums = (node: unknown, out: string[] = []): string[] => {
    if (Array.isArray(node)) node.forEach((n) => enums(n, out));
    else if (node !== null && typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) {
        if (k === 'enum' && Array.isArray(v)) out.push(JSON.stringify(v));
        else enums(v, out);
      }
    }
    return out;
  };

  it.each(NAMES)('%s keeps `version` and `$schema` (the SBOM reads them)', (name) => {
    const before = load(OLD, name);
    const after = load(SCHEMAS, name);
    expect(after.$schema).toBe(before.$schema);
    expect(after.version).toBe(before.version);
  });
  it.each(NAMES)('%s drops only the camp enums: every other enum, the BDI categories included, is unchanged', (name) => {
    const isCamp = (e: string) => e.includes('"accelerationist"');
    // #7010 (t/2133) added two enums the old schemas did not have or had narrower: node_scope (widened to the seven values the data carries; the only
    // enum containing "claim") and plain_description_provenance (new). Each is pinned on its own below, and left out of the comparison here.
    const isScope = (e: string) => e.includes('"claim"');
    const isProvenance = (e: string) => e.includes('"agent-corrected"');
    const before = enums(load(OLD, name)).filter((e) => !isCamp(e) && !isScope(e));
    const afterAll = enums(load(SCHEMAS, name));
    const after = afterAll.filter((e) => !isScope(e) && !isProvenance(e));
    expect(afterAll.some(isCamp), 'a camp enum is still in the schema').toBe(false);
    expect(after).toEqual(before);
    for (const prov of afterAll.filter(isProvenance)) expect(prov).toBe(JSON.stringify(['agent-corrected', 'human-edited', 'ai-generated', null]));
    for (const scope of afterAll.filter(isScope)) {
      expect(scope).toBe(JSON.stringify(['claim', 'scheme', 'bridging', 'narrow_technical', 'domain_specific', 'cross_domain', 'systemic']));
    }
    if (name === 'pov-taxonomy.schema.json') expect(after).toContain(JSON.stringify(['Desires', 'Beliefs', 'Intentions']));
  });

  /** Camp-related ajv error paths of any schema object, same notion as campErrorPaths. */
  const campPaths = (schema: Record<string, unknown>, doc: unknown): string[] => {
    const validate = new Ajv2020({ allErrors: true, strict: false }).compile(schema);
    validate(doc);
    const out: string[] = [];
    for (const e of (validate.errors ?? []) as AjvError[]) {
      const p = e.instancePath;
      if (e.keyword === 'enum' && (p === '/pov' || /\/source_pov$/.test(p))) out.push(p);
      else if (e.keyword === 'pattern' && (p === '/pov' || /^\/nodes\/\d+\/id$/.test(p) || /\/source_pov$/.test(p))) out.push(p);
      else if (/^\/nodes\/\d+\/interpretations$/.test(p) && e.keyword === 'required' && CAMPS.includes(String(e.params.missingProperty))) out.push(p);
      else if (/^\/nodes\/\d+\/interpretations$/.test(p) && e.keyword === 'additionalProperties') out.push(`${p}/${String(e.params.additionalProperty)}`);
      else if (/^\/nodes\/\d+\/interpretations$/.test(p) && e.keyword === 'propertyNames') out.push(`${p}/${String(e.params.propertyName)}`);
    }
    return out;
  };
  const probes: [string, (d: unknown) => TopicDocProblem[], unknown][] = [
    ['pov-taxonomy.schema.json', (d) => checkPovTaxonomyDocument(BUILTIN_AI_CONTEXT, d), { pov: 'cc', nodes: [{ id: 'cc-beliefs-001' }, { id: 'acc-desires-001' }, { id: 'xyz-wishes-001' }, { id: 'ACC-desires-001' }] }],
    ['pov-taxonomy.schema.json', (d) => checkPovTaxonomyDocument(BUILTIN_AI_CONTEXT, d), { pov: 'Skeptic', nodes: [{ id: 'sit-001' }, { id: 'acc-desires-0012' }] }],
    ['situations-taxonomy.schema.json', (d) => checkSituationsDocument(BUILTIN_AI_CONTEXT, d), { nodes: [{ interpretations: { accelerationist: 'x', safetyist: 'y' } }, { interpretations: { accelerationist: 'x', safetyist: 'y', skeptic: 'z', cc: 'w' } }, { interpretations: { Skeptic: 'x' } }] }],
    ['conflict.schema.json', (d) => checkConflictDocument(BUILTIN_AI_CONTEXT, d), { qbaf: { graph: { nodes: [{ source_pov: 'cc' }, { source_pov: 'Skeptic' }, { source_pov: 'skeptic' }, { source_pov: 'situations' }] } } }],
  ];
  it.each(probes)('%s: whatever the old schema rejected about camps, the new schema or the manifest check still rejects', (name, check, doc) => {
    const old = campPaths(load(OLD, name), doc);
    expect(old.length, 'the probe must be rejected by the old schema').toBeGreaterThan(0);
    const now = new Set([...campPaths(load(SCHEMAS, name), doc), ...paths(check(doc))]);
    for (const p of old) expect(now, `the old schema rejected ${p}`).toContain(p);
  });
  it('the new schemas themselves accept a foreign camp name (the manifest check is what refuses it)', () => {
    expect(campPaths(load(SCHEMAS, 'pov-taxonomy.schema.json'), { pov: 'pro', nodes: [{ id: 'pro-beliefs-001' }] })).toEqual([]);
    expect(campPaths(load(SCHEMAS, 'situations-taxonomy.schema.json'), { nodes: [{ interpretations: { pro: 'x', con: 'y' } }] })).toEqual([]);
    expect(campPaths(load(SCHEMAS, 'conflict.schema.json'), { qbaf: { graph: { nodes: [{ source_pov: 'con' }] } } })).toEqual([]);
  });
});

// t/2133 (#7010): the schemas follow the committed data. Each case validates a minimal document with the current schema and checks one ruling.
describe('schema catch-up (t/2133): rulings from Comp-Linguist p/174#18', () => {
  const validator = (name: string) => new Ajv2020({ allErrors: true, strict: false, validateFormats: false }).compile(JSON.parse(fs.readFileSync(path.join(SCHEMAS, name), 'utf8')));
  const povDoc = (node: Record<string, unknown>) => ({ _schema_version: '1', _doc: 'd', color_hex: '#112233', last_modified: '2026-01-01', pov: 'accelerationist', nodes: [{ id: 'acc-beliefs-001', category: 'Beliefs', label: 'x', description: 'y', parent_id: null, children: [], situation_refs: [], ...node }] });
  const sitDoc = (description: string, interpretations: unknown, extra: Record<string, unknown> = {}) => ({
    _schema_version: '1', _doc: 'd', last_modified: '2026-01-01', nodes: [{ id: 'sit-001', label: 'x', description, interpretations, linked_nodes: [], ...extra }],
  });
  const EMPTY = { accelerationist: '', safetyist: '', skeptic: '' };

  it('confidence and a confidence_history value may be null (unscored); a string is still refused', () => {
    const v = validator('pov-taxonomy.schema.json');
    const hist = (value: unknown) => [{ date: '2026-01-01', value, delta: 0, reason: 'r' }];
    expect(v(povDoc({ confidence: null, confidence_history: hist(null) })), JSON.stringify(v.errors)).toBe(true);
    expect(v(povDoc({ confidence: 0.4, confidence_history: hist(0.4) }))).toBe(true);
    expect(v(povDoc({ confidence: 'high' }))).toBe(false);
  });
  it('conflict_ids is optional on a situation, and still checked when present', () => {
    const v = validator('situations-taxonomy.schema.json');
    expect(v(sitDoc('live', { accelerationist: 'a', safetyist: 'b', skeptic: 'c' })), JSON.stringify(v.errors)).toBe(true);
    expect(v(sitDoc('live', { accelerationist: 'a' }, { conflict_ids: 'not-a-list' }))).toBe(false);
  });
  it('a situation described as [DEPRECATED] may keep empty interpretations; a live one may not', () => {
    const v = validator('situations-taxonomy.schema.json');
    expect(v(sitDoc('"[DEPRECATED] retired', EMPTY)), JSON.stringify(v.errors)).toBe(true);
    expect(v(sitDoc('[DEPRECATED] retired', EMPTY))).toBe(true);
    expect(v(sitDoc('A live situation', EMPTY))).toBe(false);
    expect(v(sitDoc('Not [DEPRECATED] at the start', EMPTY))).toBe(false);
  });
});
