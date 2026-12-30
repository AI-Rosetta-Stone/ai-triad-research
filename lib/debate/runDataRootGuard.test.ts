// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// aipack-exempt: reads engine source files and matches the lookup names as text; it reads no AI data

// @vitest-environment node
// t/3136 point 4: a debate gets its data root from its topic (runDataRoot.ts). A new direct resolveDataRoot or resolveRepoRoot call would read or
// write the AI topic's folder for every topic, so each file's calls are counted here and a new one fails until someone says why.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Calls allowed per file. The run itself goes through runDataRoot.ts; the rest are one-off tools that work on the AI topic's data. */
const ALLOWED: Record<string, number> = {
  'runDataRoot.ts': 2,
  'taxonomyLoader.ts': 4,       // the loaders the AI branch of runDataRoot.ts calls
  'evidenceIndexLoader.ts': 3,  // the AI branch of each loader
  'claimExtractionPipeline/gapAndDrift.ts': 1,   // passed to runSourcesDir
  'cli.ts': 2,                  // the repo root, for .aitriad.json and the golden fixtures
  'mcp-server.ts': 2,           // the server's own AI-topic folders; a pack run goes through runDataRoot.ts
  'harvestOnSave.ts': 1,
  // Command-line tools on the AI topic's corpus.
  'assignWeights.ts': 2,
  'backfill-evidence-qbaf.ts': 2,
  'backfillDebateTested.ts': 1,
  'claimMapping/claimMappingCli.ts': 2,
  'computeInterpretationDivergence.ts': 2,
  'draftTest/run.ts': 1,         // t/3806 command: works only on the built-in AI topic (BUILTIN_AI_CONTEXT), needs the repo root to load that taxonomy
  'glossaryBackfillCli.ts': 1,
  'reflectionReviewCli.ts': 1,   // t/3563; refuses any topic but the built-in AI one (requireBuiltinAiTopic)
  'modulateEdgeWeights.ts': 2,
  'relinkVocabulary.ts': 2,
  'tools/resynthesizeSaved.ts': 1,
};

/** Calls in a source text: the two names followed by "(", outside comment lines and not their declarations. */
function dataRootCalls(source: string): number {
  return source.split('\n')
    .filter(line => !/^\s*(\/\/|\/?\*)/.test(line))
    .reduce((n, line) => n + [...line.matchAll(/(?<!function )\b(resolveDataRoot|resolveRepoRoot)\(/g)].length, 0);
}

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return ['node_modules', '__tests__', 'scripts'].includes(e.name) ? [] : sources(full);
    return e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') ? [full] : [];
  });
}

/** Files with more calls than allowed. */
function unexplained(files: Record<string, string>): string[] {
  return Object.entries(files).flatMap(([file, text]) => {
    const n = dataRootCalls(text);
    return n > (ALLOWED[file] ?? 0) ? [`${file}: ${n} call(s), ${ALLOWED[file] ?? 0} allowed. Get the root from runDataRoot.ts, or add the file here with the reason.`] : [];
  });
}

describe('no new data-root call bypasses runDataRoot.ts (t/3136)', () => {
  const files = Object.fromEntries(sources(HERE).map(f => [path.relative(HERE, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf-8')]));

  it('holds for the engine as it is', () => {
    expect(unexplained(files)).toEqual([]);
  });

  it('fails on a planted call, in a new file and in an allowed one', () => {
    const planted = 'const root = resolveDataRoot(repoRoot);\n';
    expect(unexplained({ 'debateEngine/phases/newPhase.ts': planted })).toHaveLength(1);
    expect(unexplained({ 'cli.ts': files['cli.ts'] + planted })).toHaveLength(1);
  });
});
