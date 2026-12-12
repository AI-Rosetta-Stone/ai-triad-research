#!/usr/bin/env node
// Schema validation script for CI.
// Validates taxonomy data files against their JSON Schemas, then holds each file's violation count to a committed baseline (a ratchet,
// TL ruling on t/2132). Exit codes: 0 = no count above its baseline (violations may still exist); 1 = a count ROSE above its baseline;
// 2 = could not run (no topic checks, no or unreadable baseline). The CI step stays continue-on-error: making it blocking is a later T2.
// Lower the baseline, or accept a named rise, with `--update-baseline` in a reviewed change. The counts depend on the data ref: the
// baseline records the ai-triad-data commit it was taken from, and CI checks out the data repository's HEAD at run time.
//
// Camp-dependent facts (which camps exist, the node id prefixes, the interpretations keys, source_pov) are NOT in the schemas any more
// (t/1968): they are checked here against the topic, by lib/topic/documentCheck.ts, and the camp file list comes from the topic.
// The checks are TypeScript, so run this through tsx (`pnpm exec tsx scripts/validate-schemas.mjs`). Under plain node the import
// fails and the script reports "could not run" and exits 2: without the checks it would validate LESS than before the enums moved,
// and a quieter pass is never reported as a pass (gate-signal integrity, TL on t/1968).

import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve, join, basename } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Ajv = require('ajv/dist/2020');

const ROOT = resolve(import.meta.dirname, '..');
const configPath = join(ROOT, '.aitriad.json');
const config = JSON.parse(readFileSync(configPath, 'utf8'));
const dataRoot = process.env.AI_TRIAD_DATA_ROOT ? resolve(process.env.AI_TRIAD_DATA_ROOT) : resolve(ROOT, config.data_root);
const taxonomyDir = join(dataRoot, config.taxonomy_dir);
const conflictsDir = join(dataRoot, config.conflicts_dir);
const schemasDir = join(ROOT, 'taxonomy', 'schemas');
const BASELINE_PATH = process.env.AI_TRIAD_VALIDATE_BASELINE ? resolve(process.env.AI_TRIAD_VALIDATE_BASELINE) : join(ROOT, 'scripts', 'validate-schemas-baseline.json');

const ajv = new Ajv({ allErrors: true, strict: false });

/** The topic and its document checks. When the TypeScript cannot be imported (plain node), say so and exit 2: "could not run", not a pass. */
async function loadTopic() {
  try {
    return await import('../lib/topic/browser.js');
  } catch (err) {
    const why = (err instanceof Error ? err.message : String(err)).slice(0, 160);
    console.error(`ERROR validate-schemas: could not run. The topic checks (lib/topic/documentCheck.ts) could not be loaded (${why}). The schemas no longer hold the camp enums, so running without the checks would validate less than before. Run through tsx: pnpm exec tsx scripts/validate-schemas.mjs`);
    console.log('RATCHET: could not run (the topic checks could not be loaded)');
    process.exit(2);
  }
}
const topic = await loadTopic();
const ctx = topic.BUILTIN_AI_CONTEXT;

const VALIDATIONS = [
  {
    name: 'POV taxonomy',
    schema: 'pov-taxonomy.schema.json',
    files: () => ctx.camps.map(c => join(taxonomyDir, c.taxonomyFile)),
    topicCheck: topic.checkPovTaxonomyDocument,
  },
  {
    name: 'Situations',
    schema: 'situations-taxonomy.schema.json',
    files: () => [join(taxonomyDir, ctx.manifest.situations.file)],
    topicCheck: topic.checkSituationsDocument,
  },
  {
    name: 'Conflicts',
    schema: 'conflict.schema.json',
    files: () => {
      if (!existsSync(conflictsDir)) return [];
      return readdirSync(conflictsDir)
        .filter(f => f.startsWith('conflict-') && f.endsWith('.json'))
        .map(f => join(conflictsDir, f));
    },
    topicCheck: topic.checkConflictDocument,
  },
  {
    name: 'Edges',
    schema: 'edges.schema.json',
    files: () => {
      const p = join(taxonomyDir, 'edges.json');
      return existsSync(p) ? [p] : [];
    },
  },
];

let totalFiles = 0;
let totalViolations = 0;
const report = [];
/** basename -> violation count (ajv errors plus topic-check problems; a parse error counts 1). Files with none are left out. */
const counts = {};

for (const v of VALIDATIONS) {
  const schemaPath = join(schemasDir, v.schema);
  if (!existsSync(schemaPath)) {
    report.push(`⚠ Schema not found: ${v.schema} — skipping ${v.name}`);
    continue;
  }

  let validate;
  try {
    const schema = JSON.parse(readFileSync(schemaPath, 'utf8'));
    validate = ajv.compile(schema);
  } catch (err) {
    report.push(`⚠ Schema compile error for ${v.schema}: ${err.message}`);
    continue;
  }

  const files = v.files().filter(f => existsSync(f));
  for (const filePath of files) {
    totalFiles++;
    let data;
    try {
      data = JSON.parse(readFileSync(filePath, 'utf8'));
    } catch (err) {
      report.push(`✗ ${basename(filePath)}: JSON parse error — ${err.message}`);
      totalViolations++;
      counts[basename(filePath)] = 1;
      continue;
    }

    const valid = validate(data);
    const campProblems = ctx && v.topicCheck ? v.topicCheck(ctx, data) : [];
    const fileCount = (valid ? 0 : validate.errors.length) + campProblems.length;
    if (fileCount > 0) counts[basename(filePath)] = fileCount;
    if (campProblems.length > 0) {
      totalViolations++;
      report.push(`✗ ${basename(filePath)}: ${campProblems.length} topic-check problem(s) (lib/topic/documentCheck.ts)`);
      for (const p of campProblems.slice(0, 10)) report.push(`    ${p.path} — ${p.message}`);
      if (campProblems.length > 10) report.push(`    ... and ${campProblems.length - 10} more topic-check problems`);
    }
    if (valid && campProblems.length === 0) {
      report.push(`✓ ${basename(filePath)}`);
    } else if (!valid) {
      if (campProblems.length === 0) totalViolations++;
      const additionalProps = new Map();
      const otherErrors = [];
      for (const err of validate.errors) {
        if (err.keyword === 'additionalProperties' && err.params?.additionalProperty) {
          const prop = err.params.additionalProperty;
          additionalProps.set(prop, (additionalProps.get(prop) || 0) + 1);
        } else {
          otherErrors.push(err);
        }
      }
      report.push(`✗ ${basename(filePath)}: ${validate.errors.length} violation(s)`);
      if (additionalProps.size > 0) {
        const sorted = [...additionalProps.entries()].sort((a, b) => b[1] - a[1]);
        report.push(`    additionalProperties (${sorted.reduce((s, [, c]) => s + c, 0)} hits): ${sorted.map(([p, c]) => `${p}(${c})`).join(', ')}`);
      }
      for (const err of otherErrors.slice(0, 10)) {
        report.push(`    ${err.instancePath || '/'} — ${err.message}`);
      }
      if (otherErrors.length > 10) {
        report.push(`    ... and ${otherErrors.length - 10} more non-additionalProperties errors`);
      }
    }
  }
}

console.log('=== Schema Validation Report ===');
console.log(`Files checked: ${totalFiles}`);
console.log(`Violations: ${totalViolations}`);
console.log('');
for (const line of report) {
  console.log(line);
}
console.log('');

if (totalViolations > 0) {
  console.log(`⚠ ${totalViolations} file(s) have schema violations (they are held by the ratchet, not zero; see below).`);
  console.log('Known expected: 10 skp-intentions-* nodes with operationality=6 (t/1320).');
} else {
  console.log('✓ All files pass schema validation.');
}

process.exit(ratchet(counts, currentDataRef(), process.argv.includes('--update-baseline')));

/**
 * The per-file violation ratchet (TL ruling on t/2132). A violation count is the ajv errors plus the topic-check problems of one file.
 * The committed baseline holds the count per file at the data ref it names (a file absent from it has a baseline of 0). The script
 * exits 1 ONLY when a file's count rises above its baseline; a lower count passes and says the baseline can be lowered. Lowering,
 * or accepting a rise the PR body names, is a reviewed change: `--update-baseline` writes the current counts, then commit the file.
 * No baseline file, or an unreadable one, is "could not run" (exit 2), never a pass.
 */
function ratchet(current, dataRef, update) {
  if (update) {
    const before = readBaseline({ quiet: true })?.violations ?? {};
    const doc = {
      _doc: 'Per-file schema violation counts (ajv errors plus topic-check problems) that scripts/validate-schemas.mjs must not exceed. A file not listed has a baseline of 0. Regenerate: pnpm exec tsx scripts/validate-schemas.mjs --update-baseline, then review the diff; a rise needs the PR body to name it (t/2132).',
      dataRef,
      violations: Object.fromEntries(Object.entries(current).sort(([a], [b]) => a.localeCompare(b))),
    };
    writeFileSync(BASELINE_PATH, `${JSON.stringify(doc, null, 2)}\n`);
    for (const f of new Set([...Object.keys(before), ...Object.keys(current)])) {
      const was = before[f] ?? 0;
      const now = current[f] ?? 0;
      if (was !== now) console.log(`BASELINE ${now > was ? 'RISE' : 'FALL'} ${f}: ${was} -> ${now}`);
    }
    console.log(`Baseline written to ${BASELINE_PATH} (data ref ${dataRef ?? 'unknown'}).`);
    return 0;
  }
  const baseline = readBaseline({ quiet: false });
  if (baseline === null) {
    console.log('RATCHET: could not run (no readable baseline)');
    return 2;
  }
  const rises = [];
  for (const [f, now] of Object.entries(current)) {
    const was = baseline.violations[f] ?? 0;
    if (now > was) rises.push(`${f} ${was} -> ${now}`);
    else if (now < was) console.log(`ratchet: ${f} is below its baseline (${now} < ${was}); lower the baseline with --update-baseline in a reviewed change.`);
  }
  for (const [f, was] of Object.entries(baseline.violations)) {
    if (!(f in current) && was > 0) console.log(`ratchet: ${f} has no violations now (baseline ${was}); lower the baseline with --update-baseline in a reviewed change.`);
  }
  console.log(`ratchet: baseline taken at data ref ${baseline.dataRef ?? 'unknown'}, this run at ${dataRef ?? 'unknown'}.`);
  if (rises.length > 0) {
    console.log('ratchet: FAILED, a count rose above its baseline. Fix the data or the schema; if the rise is accepted, run --update-baseline and name it in the PR body.');
    console.log(`RATCHET: ${rises.length} file(s) rose above the baseline: ${rises.join('; ')}`); // the LAST stdout line (the CI step reads it)
    return 1;
  }
  console.log('RATCHET: ok, no count above its baseline'); // the LAST stdout line
  return 0;
}

/** The baseline document, or null (after an ERROR line, unless quiet) when it is missing or unreadable. */
function readBaseline({ quiet }) {
  try {
    const doc = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
    if (doc === null || typeof doc !== 'object' || doc.violations === null || typeof doc.violations !== 'object') throw new Error('no "violations" object');
    return doc;
  } catch (err) {
    if (!quiet) console.error(`ERROR validate-schemas: could not run. The ratchet baseline ${BASELINE_PATH} is missing or unreadable (${err instanceof Error ? err.message : String(err)}). Create it with --update-baseline.`);
    return null;
  }
}

/** The HEAD of the data repository the counts were taken from, or null (with a WARN) when git cannot say. */
function currentDataRef() {
  const r = spawnSync('git', ['-C', dataRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true });
  if (r.status === 0) return r.stdout.trim();
  console.warn(`WARN validate-schemas: the data ref of ${dataRoot} is unknown (git rev-parse failed); the baseline cannot say which data its counts match.`);
  return null;
}
