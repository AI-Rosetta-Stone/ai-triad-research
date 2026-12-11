// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Writes taxonomy/schemas/topic.schema.json from the Zod schema. Run from lib/: npx tsx topic/writeJsonSchema.ts
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { generateTopicJsonSchema } from './jsonSchema.js';

export const TOPIC_JSON_SCHEMA_PATH = fileURLToPath(new URL('../../taxonomy/schemas/topic.schema.json', import.meta.url));

if (process.argv[1] && process.argv[1].endsWith('writeJsonSchema.ts')) {
  writeFileSync(TOPIC_JSON_SCHEMA_PATH, `${JSON.stringify(generateTopicJsonSchema(), null, 2)}\n`);
  console.log(`wrote ${TOPIC_JSON_SCHEMA_PATH}`);
}
