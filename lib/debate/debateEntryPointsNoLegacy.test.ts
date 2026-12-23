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

  // PA t/2764#12 item 2: any context may come first, so a later slice can hand an entry point a pack's own context without editing this guard.
  // PA t/2764#18 item 3: the server's inquiry deps may not name the built-in context (t/1969#9 point A), so they load through the topic-shaped wrapper.
  // t/2813: the two debate CLIs load through loadSelectedTaxonomy (topicSelect.ts), which calls loadTaxonomyIn or loadTaxonomyFor, never the legacy loader.
  it.each(ENTRY_POINTS)('%s loads its taxonomy in the topic shape (loadTaxonomyIn, loadTopicTaxonomy or loadSelectedTaxonomy)', (rel) => {
    expect(code(rel)).toMatch(/\b(loadTaxonomyIn|loadTopicTaxonomy|loadSelectedTaxonomy)\s*\(/);
  });
});

// PA t/2764#12 item 1: the indirect path. An entry point could reach the converter through a helper in another module, which the four-file guard does
// not read, so EVERY non-test file of lib/ and the apps that still calls a legacy loader is pinned by name. The list may only shrink: a new caller
// fails here, and a caller that moves off removes its line. A file counts only when it imports the loader (summary-viewer has its own, unrelated
// loadTaxonomy()), and the loader itself is not listed.
const STILL_CALLING_LEGACY = [
  'lib/debate/claimMapping/claimMappingCli.ts',
  'lib/oped/generate.ts',
];
const ROOTS = ['lib', 'taxonomy-editor/src', 'summary-viewer/src', 'workflow-app', 'poviewer'];
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'out', '__tests__', 'coverage', 'release']);

function sourceFiles(dir: string): string[] {
  const abs = path.join(repo, dir);
  if (!fs.existsSync(abs)) return [];
  const found: string[] = [];
  for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) found.push(...sourceFiles(rel)); }
    else if (/\.(ts|tsx|mts|cts)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) && !/\.d\.ts$/.test(e.name)) found.push(rel);
  }
  return found;
}

describe('the non-test callers of the legacy taxonomy loaders may only shrink (t/2764)', () => {
  it('is exactly the pinned list', () => {
    const callers = ROOTS.flatMap(sourceFiles)
      .filter(rel => rel !== 'lib/debate/taxonomyLoader.ts')
      .filter(rel => {
        const src = code(rel);
        return /taxonomyLoader(\.js)?['"]/.test(src) && /\b(loadTaxonomy|loadTaxonomyAt|legacyTaxonomy)\s*\(/.test(src);
      })
      .sort();
    expect(callers).toEqual([...STILL_CALLING_LEGACY].sort());
  });

  // PA t/2764#18 item 2: the topic-shaped wrapper of the built-in topic has ONE caller, the server's inquiry deps, so it cannot spread. The CLI, the MCP
  // server and the desktop IPC name BUILTIN_AI_CONTEXT themselves.
  it('loadTopicTaxonomy has exactly one caller, the server\'s inquiry deps', () => {
    const callers = ROOTS.flatMap(sourceFiles)
      .filter(rel => rel !== 'lib/debate/taxonomyLoader.ts')
      .filter(rel => /\bloadTopicTaxonomy\s*\(/.test(code(rel)))
      .sort();
    expect(callers).toEqual(['taxonomy-editor/src/server/inquiryPipelineDeps.ts']);
  });
});
