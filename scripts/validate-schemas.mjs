#!/usr/bin/env node
// Schema validation script for CI (report-only mode).
// Validates taxonomy data files against their JSON Schemas.
// Exit 0 always — flip to exit 1 in B-404.
//
// Camp-dependent facts (which camps exist, the node id prefixes, the interpretations keys, source_pov) are NOT in the schemas any more
// (t/1968): they are checked here against the topic, by lib/topic/documentCheck.ts, and the camp file list comes from the topic.
// The checks are TypeScript, so run this through tsx (`pnpm exec tsx scripts/validate-schemas.mjs`). Under plain node the import
// fails, a WARN says so, and only the schema (ajv) half runs.

import { readFileSync, readdirSync, existsSync } from 'node:fs';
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

const ajv = new Ajv({ allErrors: true, strict: false });

/** The topic and its document checks, or null (with a WARN) when the TypeScript cannot be imported (plain node). */
async function loadTopic() {
  try {
    return await import('../lib/topic/browser.js');
  } catch (err) {
    const why = (err instanceof Error ? err.message : String(err)).slice(0, 120);
    console.warn(`WARN validate-schemas: the topic checks could not be loaded (${why}); only the schema half runs and the camp list falls back to the AI Triad file names. Run through tsx: pnpm exec tsx scripts/validate-schemas.mjs`);
    return null;
  }
}
const topic = await loadTopic();
const ctx = topic?.BUILTIN_AI_CONTEXT ?? null;
const FALLBACK_CAMP_FILES = ['accelerationist.json', 'safetyist.json', 'skeptic.json'];

const VALIDATIONS = [
  {
    name: 'POV taxonomy',
    schema: 'pov-taxonomy.schema.json',
    files: () => (ctx ? ctx.camps.map(c => c.taxonomyFile) : FALLBACK_CAMP_FILES).map(f => join(taxonomyDir, f)),
    topicCheck: topic?.checkPovTaxonomyDocument,
  },
  {
    name: 'Situations',
    schema: 'situations-taxonomy.schema.json',
    files: () => [join(taxonomyDir, ctx ? ctx.manifest.situations.file : 'situations.json')],
    topicCheck: topic?.checkSituationsDocument,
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
    topicCheck: topic?.checkConflictDocument,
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
      continue;
    }

    const valid = validate(data);
    const campProblems = ctx && v.topicCheck ? v.topicCheck(ctx, data) : [];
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
  console.log(`⚠ ${totalViolations} file(s) have schema violations (report-only — not failing CI).`);
  console.log('Known expected: 10 skp-intentions-* nodes with operationality=6 (t/1320).');
} else {
  console.log('✓ All files pass schema validation.');
}

// Report-only: always exit 0. B-404 will flip to exit(totalViolations > 0 ? 1 : 0).
process.exit(0);
