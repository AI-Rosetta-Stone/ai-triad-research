// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node
// t/3258: neither summary prompt asks for each camp's side on a policy; the answers were wrong too often to keep.

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

describe('policy_implications in the summary prompts', () => {
  const source = fs.readFileSync(fileURLToPath(new URL('./prompts/synthesis.ts', import.meta.url)), 'utf8');
  const examples = source.split('"policy_implications": [').slice(1).map(after => after.split('\n')[1]);

  it('asks for the disagreement, the policies and the implication, and no positions', () => {
    expect(examples).toHaveLength(2);
    for (const example of examples) {
      expect(example).toContain('"disagreement"');
      expect(example).toContain('policy_refs');
      expect(example).toContain('"implication"');
      expect(example).not.toContain('positions');
    }
  });
});
