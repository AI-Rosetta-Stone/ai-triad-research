// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1131: ready-made extractors for index.mjs. Repo glue, not part of the general core: the TS/PS extractor delegates to a measure module
// passed in by the caller (operations/devops/refactorer/measure.mjs), so this file imports nothing from the repo itself.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { actionableError } from './index.mjs';

const HELPER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'py-extents.py');

/** Python extractor: `python -I py-extents.py`, source on stdin. Throws (so the caller WARNs and skips) on a syntax error or missing python. */
export function pythonExtractor({ python = process.env.AITRIAD_PYTHON || 'python' } = {}) {
  return (file, text) => {
    const r = spawnSync(python, ['-I', HELPER], { input: text, encoding: 'utf8', maxBuffer: 1 << 28 });
    if (r.error) throw actionableError({ goal: `Extract Python function extents from ${file}`, problem: `could not run ${python}: ${r.error.message}`, location: HELPER, nextSteps: ['Put python on PATH or set AITRIAD_PYTHON'] });
    if (r.status !== 0) throw new Error(String(r.stderr).trim() || `python exited ${r.status}`);
    return JSON.parse(r.stdout);
  };
}

/**
 * TS/TSX/PS extractor over a measure module's `measureFile(repoRoot, file, { toolsRoot })` -> [{ function, startLine, endLine }].
 * measureFile reads from disk, so the historical text is written to a scratch folder under the same relative path.
 */
export function measureExtractor({ measureFile, toolsRoot }) {
  return async (file, text) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cochange-'));
    try {
      const abs = path.join(dir, file);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, text);
      const rows = await measureFile(dir, file, { toolsRoot });
      return rows.map((r) => ({ name: r.function, startLine: r.startLine, endLine: r.endLine }));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
}

/** The standard extractor table for this repo's languages. */
export function defaultExtractors({ measureFile, toolsRoot, python }) {
  const m = measureExtractor({ measureFile, toolsRoot });
  const py = pythonExtractor({ python });
  return { '.ts': m, '.tsx': m, '.ps1': m, '.psm1': m, '.py': py };
}
