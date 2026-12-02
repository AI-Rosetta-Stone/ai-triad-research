// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/723 (PI report 2026-12-02): runtime-config.schema.json has additionalProperties:false per section, and a key the server
// reads but the schema omits is rejected by editors and invisible to schema-driven tooling (anonDebatesPerDay and
// anonDebateCallCeiling were missing). Every default the server reads must be in the schema, section by section.

import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { getDefaults } from '../runtimeConfig.js';

const schema = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'admin', 'runtime-config.schema.json'), 'utf8')) as {
  properties: Record<string, { properties?: Record<string, unknown> }>;
};

describe('runtime-config.schema.json lists every key the server reads', () => {
  const defaults = getDefaults() as unknown as Record<string, unknown>;
  for (const section of ['sessions', 'quotas', 'community']) {
    it(`${section}: no default key is missing from the schema`, () => {
      const inSchema = Object.keys(schema.properties[section]?.properties ?? {});
      const inCode = Object.keys((defaults[section] ?? {}) as Record<string, unknown>);
      expect(inCode.filter(k => !inSchema.includes(k))).toEqual([]);
    });
  }
});
