// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXTERNAL_REFS_MAX, moreInfoRef, validateExternalRefs } from './externalRefs.js';

interface ValidateCase { name: string; refs?: unknown; expectedCodes: string[]; expectedIndexes?: number[] }
interface PickCase { name: string; external_refs?: unknown; expected: { label: string; url: string } | null }
const vectors = JSON.parse(
  fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '__fixtures__', 'external-refs-cases.json'), 'utf-8'),
) as { validate: ValidateCase[]; pick: PickCase[] };

// The same file is read by the PowerShell port's Pester tests (t/1696), so the two rule sets cannot drift.
describe('validateExternalRefs: shared vectors', () => {
  it.each(vectors.validate.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    const issues = validateExternalRefs('refs' in c ? c.refs : undefined);
    expect(issues.map((i) => i.code)).toEqual(c.expectedCodes);
    if (c.expectedIndexes) expect(issues.map((i) => i.index)).toEqual(c.expectedIndexes);
    for (const i of issues) expect(i.message.length).toBeGreaterThan(0);
  });

  it('the vectors cover every issue code', () => {
    const codes = new Set(vectors.validate.flatMap((c) => c.expectedCodes));
    for (const code of ['not_array', 'too_many', 'not_object', 'label_missing', 'label_too_long', 'url_missing', 'url_invalid', 'url_scheme', 'url_too_long', 'url_credentials', 'duplicate_url']) {
      expect(codes.has(code)).toBe(true);
    }
  });
});

describe('moreInfoRef: shared vectors', () => {
  it.each(vectors.pick.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    const entity = 'external_refs' in c ? { external_refs: c.external_refs } : {};
    expect(moreInfoRef(entity)).toEqual(c.expected ?? undefined);
  });
});

describe('externalRefs: properties', () => {
  it('never throws on any value, and moreInfoRef never returns a ref the validator refuses', () => {
    const junk: unknown[] = [undefined, null, 0, '', 'x', [], {}, [null], [{}], [[]], [{ label: {}, url: [] }], [{ label: 'x', url: 'https://' }], Symbol.iterator.toString()];
    for (const j of junk) {
      expect(() => validateExternalRefs(j)).not.toThrow();
      expect(() => moreInfoRef({ external_refs: j })).not.toThrow();
      const picked = moreInfoRef({ external_refs: j });
      if (picked) expect(validateExternalRefs([picked])).toEqual([]);
    }
    expect(() => moreInfoRef(undefined as never)).not.toThrow();
  });

  it('every ref moreInfoRef returns for the shared vectors passes the validator alone', () => {
    for (const c of vectors.pick) {
      const picked = moreInfoRef('external_refs' in c ? { external_refs: c.external_refs } : {});
      if (picked) expect(validateExternalRefs([picked])).toEqual([]);
    }
  });

  it('the limit constant matches the vector set (5 pass, 6 fail)', () => {
    expect(EXTERNAL_REFS_MAX).toBe(5);
  });
});
