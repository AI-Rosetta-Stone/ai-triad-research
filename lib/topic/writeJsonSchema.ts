// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Writes taxonomy/schemas/topic.schema.json from the Zod schema and lib/topic/builtin-ai-manifest.json from BUILTIN_AI_MANIFEST.
// Run from lib/: npx tsx topic/writeJsonSchema.ts
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BUILTIN_AI_MANIFEST } from './builtinAi.js';
import { generateIntroJsonSchema, generateSetupJsonSchemas, generateTopicJsonSchema, generateWordingJsonSchema } from './jsonSchema.js';
import { wordingSlotsJson } from './wording.js';

/** The built-in AI manifest as JSON, for readers that are not TypeScript (the PowerShell module loads this instead of keeping its own copy). */
export const BUILTIN_AI_MANIFEST_PATH = fileURLToPath(new URL('./builtin-ai-manifest.json', import.meta.url));
export const WORDING_JSON_SCHEMA_PATH = fileURLToPath(new URL('../../taxonomy/schemas/wording.schema.json', import.meta.url));
export const INTRO_JSON_SCHEMA_PATH = fileURLToPath(new URL('../../taxonomy/schemas/intro.schema.json', import.meta.url));
/** The wording slot registry as JSON, so PowerShell reads slot kinds and keys from it instead of keeping a copy (t/2740#4). */
export const WORDING_SLOTS_PATH = fileURLToPath(new URL('../../taxonomy/schemas/wording.slots.json', import.meta.url));
export const TOPIC_JSON_SCHEMA_PATH = fileURLToPath(new URL('../../taxonomy/schemas/topic.schema.json', import.meta.url));

export const setupJsonSchemaPath = (name: string): string => fileURLToPath(new URL(`../../taxonomy/schemas/${name}`, import.meta.url));

if (process.argv[1] && process.argv[1].endsWith('writeJsonSchema.ts')) {
  writeFileSync(TOPIC_JSON_SCHEMA_PATH, `${JSON.stringify(generateTopicJsonSchema(), null, 2)}\n`);
  writeFileSync(WORDING_JSON_SCHEMA_PATH, `${JSON.stringify(generateWordingJsonSchema(), null, 2)}
`);
  writeFileSync(INTRO_JSON_SCHEMA_PATH, `${JSON.stringify(generateIntroJsonSchema(), null, 2)}
`);
  writeFileSync(WORDING_SLOTS_PATH, `${JSON.stringify(wordingSlotsJson(), null, 2)}
`);
  writeFileSync(BUILTIN_AI_MANIFEST_PATH, `${JSON.stringify(BUILTIN_AI_MANIFEST, null, 2)}
`);
  for (const [name, schema] of Object.entries(generateSetupJsonSchemas())) {
    writeFileSync(setupJsonSchemaPath(name), `${JSON.stringify(schema, null, 2)}\n`);
  }
  console.log(`wrote ${TOPIC_JSON_SCHEMA_PATH} and ${BUILTIN_AI_MANIFEST_PATH}`);
}
