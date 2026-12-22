// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// aipack-exempt: reads only the folder names in .aitriad.json and writes synthetic documents to a temp root; it reads no real AI data (t/2803)

// @vitest-environment node
// t/1968 schema slice part 2 (Quality's pins on #7003): (A) scripts/validate-schemas.mjs end to end under tsx, on a temporary data root;
// (B) what the three schemas still enforce on their own (ajv, no manifest) once the camp enums became patterns.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { afterEach, describe, expect, it } from 'vitest';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'validate-schemas.mjs');
const SCHEMAS = path.join(ROOT, 'taxonomy', 'schemas');
const CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, '.aitriad.json'), 'utf8')) as { taxonomy_dir: string; conflicts_dir: string };

// ── minimal documents that pass the schemas ───────────────────────────────────────────────────────────────────────────────────────

const povNode = (id: string) => ({ id, category: 'Desires', label: 'l', description: 'd', parent_id: null, children: [], situation_refs: [] });
const povDoc = (pov: string, ids: string[]): Record<string, unknown> => ({
  _schema_version: '1.0.0', _doc: 'x', pov, color_hex: '#112233', last_modified: '2026-01-01', nodes: ids.map(povNode),
});
const situationsDoc = (interpretations: Record<string, unknown>): Record<string, unknown> => ({
  _schema_version: '1.0.0', _doc: 'x', last_modified: '2026-01-01',
  nodes: [{ id: 'sit-001', label: 'l', description: 'd', interpretations, linked_nodes: [], conflict_ids: [] }],
});
const ALL_CAMPS = { accelerationist: 'a', safetyist: 'b', skeptic: 'c' };
const conflictDoc = (...povs: string[]): Record<string, unknown> => ({
  claim_id: 'conflict-x', claim_label: 'l', description: 'd', status: 'open', linked_taxonomy_nodes: [], instances: [], human_notes: [],
  qbaf: {
    computed_at: '2026-01-01T00:00:00Z', algorithm: 'df-quad',
    graph: { nodes: povs.map((source_pov, i) => ({ id: `n${i}`, text: 't', source_pov, base_strength: 0.5, computed_strength: 0.5 })), edges: [] },
  },
});

// ── (A) the script, end to end ────────────────────────────────────────────────────────────────────────────────────────────────

const tmpRoots: string[] = [];
afterEach(() => { while (tmpRoots.length > 0) fs.rmSync(tmpRoots.pop() as string, { recursive: true, force: true }); });

/** A data root holding the given taxonomy files (and conflicts), then the report the script prints for it. */
interface RunOptions {
  taxonomy?: Record<string, unknown>;
  conflicts?: Record<string, unknown>;
  /** The ratchet baseline's per-file counts (default: far above anything, so a test about something else never trips it); 'missing' or 'broken' for those cases. */
  baseline?: Record<string, number> | 'missing' | 'broken';
  /** The baseline file's exact text (overrides `baseline`): a document of the wrong shape. */
  baselineRaw?: string;
  /** Files written as exact text (a file that is not JSON). */
  raw?: Record<string, string>;
  /** Run under plain node (no tsx), where the topic checks cannot load. */
  plain?: boolean;
  /** Make the data root a git repository with one empty commit, and return its HEAD as `dataHead`. */
  gitRoot?: boolean;
  args?: string[];
}
interface RunResult { status: number | null; out: string; lines: string[]; lastStdout: string; baselinePath: string; dataHead?: string }
const HUGE = Object.fromEntries(['accelerationist.json', 'safetyist.json', 'skeptic.json', 'situations.json', 'conflict-a.json', 'edges.json'].map((f) => [f, 1_000_000]));

function runScript(files: RunOptions): RunResult {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-'));
  tmpRoots.push(root);
  const baselinePath = path.join(root, 'baseline.json');
  if (files.baselineRaw !== undefined) fs.writeFileSync(baselinePath, files.baselineRaw);
  else if (files.baseline === 'broken') fs.writeFileSync(baselinePath, '{ not json');
  else if (files.baseline !== 'missing') fs.writeFileSync(baselinePath, JSON.stringify({ dataRef: 'testref', violations: files.baseline ?? HUGE }));
  for (const [dir, docs] of [[CONFIG.taxonomy_dir, files.taxonomy ?? {}], [CONFIG.conflicts_dir, files.conflicts ?? {}]] as const) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
    for (const [name, doc] of Object.entries(docs)) fs.writeFileSync(path.join(root, dir, name), JSON.stringify(doc));
  }
  for (const [name, text] of Object.entries(files.raw ?? {})) fs.writeFileSync(path.join(root, CONFIG.taxonomy_dir, name), text);
  let dataHead: string | undefined;
  if (files.gitRoot) {
    const git = (...a: string[]) => spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8', windowsHide: true });
    git('init', '-q'); git('commit', '-q', '--allow-empty', '-m', 'x');
    dataHead = git('rev-parse', 'HEAD').stdout.trim();
  }
  const r = spawnSync(process.execPath, [...(files.plain ? [] : ['--import', 'tsx']), SCRIPT, ...(files.args ?? [])], {
    cwd: ROOT, encoding: 'utf8', windowsHide: true, timeout: 120_000,
    env: { ...process.env, AI_TRIAD_DATA_ROOT: root, AI_TRIAD_VALIDATE_BASELINE: baselinePath, NODE_PATH: path.join(ROOT, 'taxonomy-editor', 'node_modules') },
  });
  const out = `${r.stdout}${r.stderr}`.split('\n').filter((l) => !l.startsWith('unknown format')).join('\n');
  const stdoutLines = r.stdout.split('\n').filter((l) => l.trim() !== '');
  return { status: r.status, out, lines: out.split('\n'), lastStdout: stdoutLines[stdoutLines.length - 1] ?? '', baselinePath, dataHead };
}

const goodCamps = (): Record<string, unknown> => ({
  'accelerationist.json': povDoc('accelerationist', ['acc-desires-001']),
  'safetyist.json': povDoc('safetyist', ['saf-beliefs-001']),
  'skeptic.json': povDoc('skeptic', ['skp-intentions-001']),
  'situations.json': situationsDoc(ALL_CAMPS),
});

describe('scripts/validate-schemas.mjs under tsx, on a temporary data root', () => {
  it('(a) valid files print a check mark each, no violation, and the data root is the override (not the repo config)', () => {
    const r = runScript({ taxonomy: goodCamps() });
    expect(r.status).toBe(0);
    expect(r.out).toContain('Files checked: 4');
    expect(r.out).toContain('Violations: 0');
    for (const f of ['accelerationist.json', 'safetyist.json', 'skeptic.json', 'situations.json']) expect(r.lines).toContain(`✓ ${f}`);
    expect(r.lines.filter((l) => l.startsWith('✗'))).toEqual([]);
    expect(r.out).toContain('All files pass schema validation');
  });

  it('(b) a node id that is not the topic\'s prints the topic-check line and counts ONE violation', () => {
    const r = runScript({ taxonomy: { ...goodCamps(), 'safetyist.json': povDoc('safetyist', ['saf-beliefs-001', 'cc-beliefs-002']) } });
    expect(r.status).toBe(0);
    expect(r.lines).toContain('✗ safetyist.json: 1 topic-check problem(s) (lib/topic/documentCheck.ts)');
    expect(r.out).toMatch(/\/nodes\/1\/id — .*cc-beliefs-002/);
    expect(r.out).toContain('Violations: 1');
    expect(r.out).not.toContain('All files pass');
    expect(r.lines.filter((l) => l.startsWith('✗'))).toHaveLength(1);
    // A file the schema accepts but the topic check refuses is not also reported as passing (Quality, #7003).
    expect(r.lines).not.toContain('✓ safetyist.json');
  });

  it('(b) a pov that is not a camp of the topic is a topic-check problem too', () => {
    const r = runScript({ taxonomy: { ...goodCamps(), 'skeptic.json': povDoc('nosuchcamp', ['skp-intentions-001']) } });
    expect(r.lines).toContain('✗ skeptic.json: 1 topic-check problem(s) (lib/topic/documentCheck.ts)');
    expect(r.out).toMatch(/\/pov — .*nosuchcamp/);
    expect(r.out).toContain('Violations: 1');
  });

  it('(c) more than 10 topic-check problems print exactly 10 and "... and N more"', () => {
    const bad = Array.from({ length: 13 }, (_, i) => `cc-beliefs-${String(i).padStart(3, '0')}`);
    const r = runScript({ taxonomy: { ...goodCamps(), 'accelerationist.json': povDoc('accelerationist', bad) } });
    expect(r.lines).toContain('✗ accelerationist.json: 13 topic-check problem(s) (lib/topic/documentCheck.ts)');
    expect(r.lines.filter((l) => /^ {4}\/nodes\/\d+\/id — /.test(l))).toHaveLength(10);
    expect(r.lines).toContain('    ... and 3 more topic-check problems');
    expect(r.out).toContain('Violations: 1');
  });

  it('(d) a schema-only violation is counted once, and a file with both kinds is still counted once', () => {
    const noColour = (doc: Record<string, unknown>) => { const { color_hex: _omit, ...rest } = doc; return rest; };
    const schemaOnly = runScript({ taxonomy: { ...goodCamps(), 'skeptic.json': noColour(povDoc('skeptic', ['skp-intentions-001'])) } });
    expect(schemaOnly.lines.some((l) => /^✗ skeptic\.json: \d+ violation\(s\)$/.test(l))).toBe(true);
    expect(schemaOnly.out).not.toContain('topic-check');
    expect(schemaOnly.out).toContain('Violations: 1');

    const both = runScript({ taxonomy: { ...goodCamps(), 'skeptic.json': noColour(povDoc('skeptic', ['cc-beliefs-001'])) } });
    expect(both.lines).toContain('✗ skeptic.json: 1 topic-check problem(s) (lib/topic/documentCheck.ts)');
    expect(both.lines.some((l) => /^✗ skeptic\.json: \d+ violation\(s\)$/.test(l))).toBe(true);
    expect(both.out).toContain('Violations: 1');
  });

  it('(e) the files read are the topic\'s camp files and its situations file, and no others', () => {
    const r = runScript({ taxonomy: { ...goodCamps(), 'cc.json': povDoc('skeptic', ['cc-beliefs-001']), 'edges.json': { not: 'read as a camp' } } });
    expect(r.out).toContain('Files checked: 5'); // 4 from the topic plus edges.json; cc.json is not a camp file and is not read
    expect(r.out).not.toContain('cc.json');
  });

  it('(f) the situations check and the conflicts check are wired, not only the POV one', () => {
    const r = runScript({
      taxonomy: { ...goodCamps(), 'situations.json': situationsDoc({ accelerationist: 'a', safetyist: 'b' }) },
      conflicts: { 'conflict-a.json': conflictDoc('skeptic', 'cc') },
    });
    expect(r.lines).toContain('✗ situations.json: 1 topic-check problem(s) (lib/topic/documentCheck.ts)');
    expect(r.out).toMatch(/\/nodes\/0\/interpretations — .*skeptic/);
    expect(r.lines).toContain('✗ conflict-a.json: 1 topic-check problem(s) (lib/topic/documentCheck.ts)');
    expect(r.out).toMatch(/\/qbaf\/graph\/nodes\/1\/source_pov — .*cc/);
    expect(r.out).toContain('Violations: 2');
    const ok = runScript({ taxonomy: goodCamps(), conflicts: { 'conflict-a.json': conflictDoc('skeptic', 'situations') } });
    expect(ok.lines).toContain('✓ conflict-a.json');
    expect(ok.out).toContain('Violations: 0');
  });
}, 120_000);

describe('the per-file violation ratchet of scripts/validate-schemas.mjs (t/2132)', () => {
  const skp = (ids: string[]) => ({ ...goodCamps(), 'skeptic.json': povDoc('skeptic', ids) }); // each id that is not the topic's is one topic-check problem
  const BAD3 = ['cc-beliefs-001', 'cc-beliefs-002', 'cc-beliefs-003'];

  it('a count equal to its baseline passes (exit 0) and the last stdout line says ok', () => {
    const r = runScript({ taxonomy: skp(BAD3), baseline: { 'skeptic.json': 3 } });
    expect(r.status).toBe(0);
    expect(r.lastStdout).toBe('RATCHET: ok, no count above its baseline');
    expect(r.out).toContain('baseline taken at data ref testref');
  });

  it('a count one above its baseline exits 1 and the LAST stdout line names the file and both counts', () => {
    const r = runScript({ taxonomy: skp(BAD3), baseline: { 'skeptic.json': 2 } });
    expect(r.status).toBe(1);
    expect(r.lastStdout).toBe('RATCHET: 1 file(s) rose above the baseline: skeptic.json 2 -> 3');
    expect(r.out).toContain('ratchet: FAILED');
  });

  it('a file with no baseline entry has a baseline of 0, so its first violation exits 1', () => {
    const r = runScript({ taxonomy: skp(['cc-beliefs-001']), baseline: {} });
    expect(r.status).toBe(1);
    expect(r.lastStdout).toBe('RATCHET: 1 file(s) rose above the baseline: skeptic.json 0 -> 1');
  });

  it('several risen files are all listed in the last line', () => {
    const r = runScript({ taxonomy: { ...skp(['cc-beliefs-001']), 'safetyist.json': povDoc('safetyist', ['cc-beliefs-001', 'cc-beliefs-002']) }, baseline: {} });
    expect(r.status).toBe(1);
    expect(r.lastStdout).toMatch(/^RATCHET: 2 file\(s\) rose above the baseline: /);
    expect(r.lastStdout).toContain('safetyist.json 0 -> 2');
    expect(r.lastStdout).toContain('skeptic.json 0 -> 1');
  });

  it('a count below its baseline passes (exit 0) and says the baseline can be lowered; so does a file that became clean', () => {
    const below = runScript({ taxonomy: skp(['cc-beliefs-001']), baseline: { 'skeptic.json': 3 } });
    expect(below.status).toBe(0);
    expect(below.out).toContain('skeptic.json is below its baseline (1 < 3)');
    const clean = runScript({ taxonomy: goodCamps(), baseline: { 'skeptic.json': 3 } });
    expect(clean.status).toBe(0);
    expect(clean.out).toContain('skeptic.json has no violations now (baseline 3)');
    expect(clean.lastStdout).toBe('RATCHET: ok, no count above its baseline');
  });

  it('the count is the ajv errors plus the topic-check problems of the file', () => {
    const noColour = (doc: Record<string, unknown>) => { const { color_hex: _omit, ...rest } = doc; return rest; };
    const r = runScript({ taxonomy: { ...goodCamps(), 'skeptic.json': noColour(povDoc('skeptic', BAD3)) }, baseline: { 'skeptic.json': 1 } });
    // one ajv error (the missing colour) plus three topic-check problems = 4
    expect(r.lastStdout).toBe('RATCHET: 1 file(s) rose above the baseline: skeptic.json 1 -> 4');
  });

  it('no baseline file, or an unreadable one, is "could not run": exit 2, never a pass', () => {
    for (const baseline of ['missing', 'broken'] as const) {
      const r = runScript({ taxonomy: goodCamps(), baseline });
      expect(r.status).toBe(2);
      expect(r.out).toContain('could not run');
      expect(r.lastStdout).toBe('RATCHET: could not run (no readable baseline)');
    }
  });

  it('a data file that stops parsing counts 1: exit 1 when its baseline is 0, ok when the baseline lists it at 1 (Quality, #7170)', () => {
    const raw = { 'skeptic.json': '{ not json' };
    const taxonomy = { ...goodCamps() }; delete taxonomy['skeptic.json'];
    const r = runScript({ taxonomy, raw, baseline: {} });
    expect(r.status).toBe(1);
    expect(r.lastStdout).toBe('RATCHET: 1 file(s) rose above the baseline: skeptic.json 0 -> 1');
    const held = runScript({ taxonomy, raw, baseline: { 'skeptic.json': 1 } });
    expect(held.status).toBe(0);
    expect(held.lastStdout).toBe('RATCHET: ok, no count above its baseline');
  });

  it('a count is the number of ajv errors, not one per file: three errors against a baseline of 1 exit 1 as 1 -> 3', () => {
    const { _doc: _a, last_modified: _b, color_hex: _c, ...threeMissing } = povDoc('skeptic', ['skp-intentions-001']);
    const r = runScript({ taxonomy: { ...goodCamps(), 'skeptic.json': threeMissing }, baseline: { 'skeptic.json': 1 } });
    expect(r.status).toBe(1);
    expect(r.lastStdout).toBe('RATCHET: 1 file(s) rose above the baseline: skeptic.json 1 -> 3');
  });

  it('a baseline that is not an object holding "violations" is "could not run" (exit 2) with the ERROR line, not a TypeError', () => {
    for (const baselineRaw of ['{}', '{"violations": 3}', 'null', '{"violations": null}']) {
      const r = runScript({ taxonomy: goodCamps(), baselineRaw });
      expect(r.status, baselineRaw).toBe(2);
      expect(r.out, baselineRaw).toContain('ERROR validate-schemas: could not run');
      expect(r.out, baselineRaw).toContain('no "violations" object');
      expect(r.out, baselineRaw).not.toContain('TypeError');
      expect(r.lastStdout, baselineRaw).toBe('RATCHET: could not run (no readable baseline)');
    }
  });

  it('under plain node the topic checks cannot load: exit 2 and the last stdout line says so (the CI step reads it)', () => {
    const r = runScript({ taxonomy: goodCamps(), plain: true });
    expect(r.status).toBe(2);
    expect(r.lastStdout).toBe('RATCHET: could not run (the topic checks could not be loaded)');
  });

  it('--update-baseline writes the files sorted by name and the data ref of the DATA repository, whatever the working directory', () => {
    const badConflict = conflictDoc('not_a_camp');
    const r = runScript({ taxonomy: skp(BAD3), conflicts: { 'conflict-a.json': badConflict }, baseline: {}, args: ['--update-baseline'], gitRoot: true });
    expect(r.status).toBe(0);
    const written = JSON.parse(fs.readFileSync(r.baselinePath, 'utf8')) as { dataRef: string; violations: Record<string, number> };
    // the script visits the camp files, then the situations file, then the conflicts: a sort puts conflict-a.json first
    expect(Object.keys(written.violations)).toEqual(['conflict-a.json', 'skeptic.json']);
    expect(r.dataHead).toMatch(/^[0-9a-f]{40}$/);
    expect(written.dataRef).toBe(r.dataHead);
  });

  it('--update-baseline writes the current counts and the data ref, prints each rise and fall, and exits 0', () => {
    const r = runScript({ taxonomy: skp(BAD3), baseline: { 'skeptic.json': 5, 'safetyist.json': 2 }, args: ['--update-baseline'] });
    expect(r.status).toBe(0);
    expect(r.out).toContain('BASELINE FALL skeptic.json: 5 -> 3');
    expect(r.out).toContain('BASELINE FALL safetyist.json: 2 -> 0');
    const written = JSON.parse(fs.readFileSync(r.baselinePath, 'utf8')) as { dataRef: unknown; violations: Record<string, number> };
    expect(written.violations).toEqual({ 'skeptic.json': 3 });
    expect('dataRef' in written).toBe(true);
    const rise = runScript({ taxonomy: skp(BAD3), baseline: {}, args: ['--update-baseline'] });
    expect(rise.out).toContain('BASELINE RISE skeptic.json: 0 -> 3');
  });
}, 180_000);

// ── (B) what the schemas enforce alone ────────────────────────────────────────────────────────────────────────────────────────────

const compile = (name: string) => new Ajv2020({ allErrors: true, strict: false }).compile(JSON.parse(fs.readFileSync(path.join(SCHEMAS, name), 'utf8')) as object);
const errorsAt = (name: string, doc: unknown): string[] => {
  const validate = compile(name);
  validate(doc);
  return (validate.errors ?? []).map((e) => e.instancePath);
};

describe('what the edited schemas still enforce on their own (no manifest)', () => {
  it('the minimal documents are valid, so every rejection below is caused by its one change', () => {
    expect(errorsAt('pov-taxonomy.schema.json', povDoc('accelerationist', ['acc-desires-001']))).toEqual([]);
    expect(errorsAt('situations-taxonomy.schema.json', situationsDoc(ALL_CAMPS))).toEqual([]);
    expect(errorsAt('conflict.schema.json', conflictDoc('skeptic', 'situations'))).toEqual([]);
  });

  it.each(['Acc', 'a', '1ab', '_ab', 'a'.repeat(31), 'two words', 'with-dash', ''])('pov: %j is not a camp key shape', (pov) => {
    expect(errorsAt('pov-taxonomy.schema.json', povDoc(pov, []))).toContain('/pov');
  });
  it.each(['ab', 'a'.repeat(30), 'a1', 'under_score'])('pov: %j is a camp key shape', (pov) => {
    expect(errorsAt('pov-taxonomy.schema.json', povDoc(pov, []))).not.toContain('/pov');
  });

  it.each(['A-beliefs-001', 'ACC-beliefs-001', 'a-beliefs-001', 'abcdefg-beliefs-001', 'acc-values-001', 'acc-beliefs-01', 'acc-beliefs-0001', 'acc1-beliefs-001'])('node id %j is rejected by the pattern', (id) => {
    expect(errorsAt('pov-taxonomy.schema.json', povDoc('accelerationist', [id]))).toContain('/nodes/0/id');
  });
  it.each(['acc-desires-001', 'saf-beliefs-002', 'skp-intentions-003', 'ab-beliefs-001', 'abcdef-intentions-999'])('node id %j is accepted by the pattern', (id) => {
    expect(errorsAt('pov-taxonomy.schema.json', povDoc('accelerationist', [id]))).not.toContain('/nodes/0/id');
  });

  it('interpretations: a key that is not a camp-key shape is rejected, a value that is not an Interpretation is rejected', () => {
    expect(errorsAt('situations-taxonomy.schema.json', situationsDoc({ ...ALL_CAMPS, 'Bad Key': 'x' }))).toContain('/nodes/0/interpretations');
    expect(errorsAt('situations-taxonomy.schema.json', situationsDoc({ ...ALL_CAMPS, '.*': 'x' }))).toContain('/nodes/0/interpretations');
    expect(errorsAt('situations-taxonomy.schema.json', situationsDoc({ ...ALL_CAMPS, skeptic: 42 }))).toContain('/nodes/0/interpretations/skeptic');
    expect(errorsAt('situations-taxonomy.schema.json', situationsDoc({ ...ALL_CAMPS, skeptic: { belief: 'b', desire: 'd', intention: 'i', summary: 's' } }))).toEqual([]);
  });

  it.each(['BAD KEY', 'Skeptic', 'a', '', '1ab'])('conflict: source_pov %j is rejected', (pov) => {
    expect(errorsAt('conflict.schema.json', conflictDoc(pov))).toContain('/qbaf/graph/nodes/0/source_pov');
  });
  it.each(['skeptic', 'situations', 'pro', 'ab'])('conflict: source_pov %j is accepted', (pov) => {
    expect(errorsAt('conflict.schema.json', conflictDoc(pov))).toEqual([]);
  });
});
