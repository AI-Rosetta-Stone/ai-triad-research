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
import { TopicManifestStructureSchema } from './schema.js';

export function generateTopicJsonSchema(): Record<string, unknown> {
  const schema = z.toJSONSchema(TopicManifestStructureSchema, { io: 'input', reused: 'inline' }) as Record<string, unknown>;
  return { ...schema, $id: 'https://rosetta-stone.invalid/schemas/topic.schema.json', title: 'Topic manifest (topic.json)' };
}
