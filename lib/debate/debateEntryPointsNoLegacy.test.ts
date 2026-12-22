// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2764 (PA ruling t/2764#10, item 2): no debate entry point reaches the legacy converter. The four entry points load the AI topic's taxonomy in the
// topic shape with loadTaxonomyIn(BUILTIN_AI_CONTEXT, root). A runtime spy cannot see this: loadTaxonomy calls legacyTaxonomy inside its own module,
// where a mock of the module's export does not reach, and mcp-server starts its server on import. So the guard reads the four files' code (comments
// stripped) and fails on any call of the deprecated loaders or the converter.

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ENTRY_POINTS = [
  'lib/debate/cli.ts',
  'lib/debate/mcp-server.ts',
  'taxonomy-editor/src/server/inquiryPipelineDeps.ts',
  'taxonomy-editor/src/main/ipc/inquiryHandlers.ts',
];

/** The file's code without // and block comments (a comment may name the old loader). */
function code(rel: string): string {
  return fs.readFileSync(path.join(repo, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

describe('the debate entry points do not reach the legacy taxonomy converter (t/2764)', () => {
  it.each(ENTRY_POINTS)('%s calls neither loadTaxonomy, loadTaxonomyAt nor legacyTaxonomy', (rel) => {
    const src = code(rel);
    expect(src).not.toMatch(/\bloadTaxonomy\s*\(/);
    expect(src).not.toMatch(/\bloadTaxonomyAt\s*\(/);
    expect(src).not.toMatch(/\blegacyTaxonomy\s*\(/);
  });

  it.each(ENTRY_POINTS)('%s loads the AI topic in the topic shape', (rel) => {
    expect(code(rel)).toMatch(/\bloadTaxonomyIn\(BUILTIN_AI_CONTEXT,/);
  });
});
