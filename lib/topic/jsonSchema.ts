// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The JSON Schema of the topic manifest, generated from the Zod schema (Zod 4 emits draft 2020-12). It describes the STRUCTURE:
 * the cross-field rules and the plain-text refinement do not appear in it and travel as the shared vectors
 * (__fixtures__/topic-manifest-cases.json). PowerShell's Test-Json needs inline $defs and no external $ref (t/1943#5).
 *
 * The committed copy is taxonomy/schemas/topic.schema.json; a test fails when it drifts. Regenerate with
 *   cd lib && npx tsx topic/writeJsonSchema.ts
 */

import { z } from 'zod';
import { IntroFileSchema } from './intro.js';
import { TopicManifestStructureSchema } from './schema.js';
import { CampProfileSchema, SetupFlowStructureSchema, SetupScopeSchema, SetupSubtopicsStructureSchema, SetupThresholdsSchema } from './setupSchema.js';
import { WordingFileSchema } from './wording.js';

/**
 * What a pattern ends with instead of a bare dollar anchor. In JavaScript the dollar already refuses a value with a trailing newline; in
 * .NET (Test-Json) it also matches before a final LF, so the manifest value 'taxonomy' plus LF passed PowerShell and failed node (t/2144).
 * This lookahead means "nothing follows" in both runtimes.
 */
export const NO_TRAILING_ANCHOR = String.raw`(?![\s\S])`;

/** Rewrites, in place and recursively, every `pattern` string that ends in an unescaped dollar anchor. Returns how many it rewrote. */
export function anchorPatterns(node: unknown): number {
  let n = 0;
  if (Array.isArray(node)) {
    for (const x of node) n += anchorPatterns(x);
    return n;
  }
  if (node === null || typeof node !== 'object') return 0;
  const obj = node as Record<string, unknown>;
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'pattern' && typeof v === 'string' && v.endsWith('$') && !v.endsWith('\\$')) {
      obj[k] = v.slice(0, -1) + NO_TRAILING_ANCHOR;
      n++;
    } else n += anchorPatterns(v);
  }
  return n;
}

export function generateTopicJsonSchema(): Record<string, unknown> {
  const schema = z.toJSONSchema(TopicManifestStructureSchema, { io: 'input', reused: 'inline' }) as Record<string, unknown>;
  anchorPatterns(schema);
  return { ...schema, $id: 'https://rosetta-stone.invalid/schemas/topic.schema.json', title: 'Topic manifest (topic.json)' };
}

function generate(schema: z.ZodType, id: string, title: string): Record<string, unknown> {
  const out = z.toJSONSchema(schema, { io: 'input', reused: 'inline' }) as Record<string, unknown>;
  anchorPatterns(out);
  return { ...out, $id: `https://rosetta-stone.invalid/schemas/${id}`, title };
}

/** The wording file's JSON Schema (structure only: the manifest cross-checks are not in it, see wording.ts). Committed as taxonomy/schemas/wording.schema.json. */
export const generateWordingJsonSchema = (): Record<string, unknown> => generate(WordingFileSchema, 'wording.schema.json', 'Topic wording file');
/** The intro file's JSON Schema. Committed as taxonomy/schemas/intro.schema.json. */
export const generateIntroJsonSchema = (): Record<string, unknown> => generate(IntroFileSchema, 'intro.schema.json', 'Topic intro copy file');

/**
 * The setup files' JSON Schemas (t/3148), by the name of the file each is committed as under taxonomy/schemas/. Structure only:
 * an approved stage naming its approver and sub-topic labels being unique are checked by the TypeScript schemas.
 */
export const generateSetupJsonSchemas = (): Record<string, Record<string, unknown>> => ({
  'setup-flow.schema.json': generate(SetupFlowStructureSchema, 'setup-flow.schema.json', 'Topic setup progress (setup/flow.json)'),
  'setup-scope.schema.json': generate(SetupScopeSchema, 'setup-scope.schema.json', 'Topic scope (setup/scope.json)'),
  'setup-subtopics.schema.json': generate(SetupSubtopicsStructureSchema, 'setup-subtopics.schema.json', 'Topic sub-topics (setup/subtopics.json)'),
  'setup-thresholds.schema.json': generate(SetupThresholdsSchema, 'setup-thresholds.schema.json', 'Topic setup thresholds (setup/thresholds.json)'),
  'camp-profile.schema.json': generate(CampProfileSchema, 'camp-profile.schema.json', 'Camp profile (camps/<key>.profile.json)'),
});
