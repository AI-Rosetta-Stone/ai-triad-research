// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1133: which files are in scope, which are tests, paired tests and module resolution. Pure functions over the config.

import path from 'node:path';

const posix = path.posix;
export const extOf = (p) => { const m = /\.[^./]+$/.exec(p); return m ? m[0].toLowerCase() : ''; };
export const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
export const langOf = (p) => ({ '.ts': 'ts', '.tsx': 'ts', '.ps1': 'ps', '.psm1': 'ps', '.py': 'py' })[extOf(p)] ?? null;

export function makeScope(config) {
  const exts = new Set(config.sourceExtensions);
  const excluded = config.excludePaths.map((r) => new RegExp(r, 'i'));
  const tests = config.testPatterns.map((r) => new RegExp(r, 'i'));
  const inScope = (p) => exts.has(extOf(p)) && !excluded.some((r) => r.test(p));
  const isTest = (p) => inScope(p) && tests.some((r) => r.test(p));
  const isSource = (p) => inScope(p) && !isTest(p);
  const aliases = config.aliases ?? [];

  /** Paired test files of a source file that exist in `fileSet`. */
  const pairedTests = (file, fileSet) => {
    const dir = dirOf(file); const base = posix.basename(file, extOf(file));
    const d = dir ? `${dir}/` : '';
    const out = [];
    for (const t of config.pairedTests[extOf(file)] ?? []) {
      const p = t.replace('{dir}', d).replace('{name}', base);
      if (fileSet.has(p) && !out.includes(p)) out.push(p);
    }
    return out.sort();
  };

  /**
   * Resolves an import specifier from `fromFile` to a repo path in `fileSet`, or null for an external package. Relative specifiers and
   * configured aliases that match no file return { unresolved: spec } so the caller can WARN.
   */
  const resolveModule = (fromFile, spec, fileSet) => {
    let base = null;
    if (spec.startsWith('.')) base = posix.normalize(posix.join(dirOf(fromFile), spec));
    else {
      for (const a of aliases) {
        if (a.scope && !fromFile.startsWith(a.scope)) continue;
        if (a.exact !== undefined && spec === a.exact) { base = a.to; break; }
        if (a.prefix !== undefined && spec.startsWith(a.prefix)) { base = a.to + spec.slice(a.prefix.length); break; }
      }
      if (base === null) return null;
    }
    const stripped = base.replace(/\.(?:js|jsx|mjs|cjs)$/, '');
    const tries = [base, `${base}.ts`, `${base}.tsx`, `${stripped}.ts`, `${stripped}.tsx`, `${base}/index.ts`, `${base}/index.tsx`];
    const hit = tries.find((t) => fileSet.has(t));
    return hit ?? { unresolved: spec };
  };

  return { inScope, isTest, isSource, pairedTests, resolveModule };
}
