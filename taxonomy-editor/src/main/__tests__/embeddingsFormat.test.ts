// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1686: embeddings.json is written with the bytes embed_taxonomy.py writes (json.dumps indent=2,
// ensure_ascii=False, newline; floats as Python prints them), and an entry that is the same to 1e-6 is kept.
// The expected strings below were produced by Python 3 repr()/json.dumps, not by this code.

import { describe, expect, it } from 'vitest';

import type { EmbeddingsFile } from '../../../../lib/electron-shared/embeddingIO.js';
import { pyFloat, sameEntry, serializeEmbeddingsFile } from '../embeddingsFormat.js';

const REPRS = ["1.0", "0.0", "-0.0", "1e-05", "0.0001", "0.00012345", "1e-07", "-3.5e-06", "123456789012345.0", "1e+16", "1.5e+16", "0.1", "0.30000000000000004", "-0.0432176", "5e-324", "1e+22", "12345.678", "9.999999999999999e-05", "2.5e-05", "0.004735401914365212", "0.06250121905417752", "-0.04656891838603536", "0.04961886402596201", "-0.012957726884671703", "-2.6151098398117397e-05", "0.00018997252784647573", "1.575370716337192e-05", "-4.292425379224432e-06", "7.294984864356091e-05"];

describe('pyFloat matches Python repr (t/1686)', () => {
  it.each(REPRS)('%s', (text) => {
    expect(pyFloat(Number(text))).toBe(text);
  });
  it('refuses NaN and Infinity', () => {
    expect(() => pyFloat(NaN)).toThrow();
    expect(() => pyFloat(Infinity)).toThrow();
  });
});

const SAMPLE = "{\n  \"model\": \"m\",\n  \"dimension\": 3,\n  \"field_weights\": {\n    \"description\": 1.0,\n    \"assumes\": 0.0\n  },\n  \"node_count\": 2,\n  \"nodes\": {\n    \"a-1\": {\n      \"pov\": \"acc\",\n      \"vector\": [\n        0.5,\n        0.0,\n        -1e-05\n      ],\n      \"exclusion_vector\": null\n    },\n    \"b-\u00e9\\\"\": {\n      \"pov\": \"saf\",\n      \"vector\": [],\n      \"exclusion_vector\": [\n        1.0,\n        2.5e-05\n      ]\n    }\n  }\n}\n";

describe('serializeEmbeddingsFile matches json.dumps(indent=2, ensure_ascii=False) + newline (t/1686)', () => {
  it('writes the exact bytes Python wrote for 1.0/0.0 weights, tiny floats, null, empty and non-ASCII keys', () => {
    const data = {
      model: 'm', dimension: 3, field_weights: { description: 1, assumes: 0 }, node_count: 2,
      nodes: {
        'a-1': { pov: 'acc', vector: [0.5, 0, -1e-5], exclusion_vector: null },
        'b-é"': { pov: 'saf', vector: [], exclusion_vector: [1, 2.5e-5] },
      },
    } as unknown as EmbeddingsFile;
    expect(serializeEmbeddingsFile(data)).toBe(SAMPLE);
  });
  it('ends with a newline', () => {
    expect(serializeEmbeddingsFile({ model: 'm', dimension: 1, node_count: 0, nodes: {} }).endsWith('}\n')).toBe(true);
  });
});

describe('sameEntry mirrors embed_taxonomy.py _same_entry (t/1686)', () => {
  const base = { pov: 'acc', vector: [0.1, 0.2], exclusion_vector: null as number[] | null };
  it('keeps an entry whose vector differs by float noise', () => {
    expect(sameEntry(base, { ...base, vector: [0.1 + 1.6e-7, 0.2 - 1.6e-7] })).toBe(true);
  });
  it('replaces an entry that differs by more than 1e-6', () => {
    expect(sameEntry(base, { ...base, vector: [0.1 + 2e-6, 0.2] })).toBe(false);
  });
  it('replaces on a different pov, length, or exclusion presence', () => {
    expect(sameEntry(base, { ...base, pov: 'saf' })).toBe(false);
    expect(sameEntry(base, { ...base, vector: [0.1] })).toBe(false);
    expect(sameEntry(base, { ...base, exclusion_vector: [0.3] })).toBe(false);
  });
  it('replaces an entry whose degenerate flag differs, and treats a missing flag as false', () => {
    expect(sameEntry({ ...base, degenerate: true }, base)).toBe(false);
    expect(sameEntry(base, { ...base, degenerate: true })).toBe(false);
    expect(sameEntry({ ...base, degenerate: false }, base)).toBe(true);
  });
  it('treats a missing exclusion_vector and null as the same', () => {
    expect(sameEntry({ pov: 'acc', vector: [0.1] }, { pov: 'acc', vector: [0.1], exclusion_vector: null })).toBe(true);
  });
});

describe('serializeEmbeddingsFile edge cases (t/1686)', () => {
  it('writes an empty object as {} and drops an undefined field, like json.dumps of a dict without the key', () => {
    const data = { model: 'm', dimension: 1, node_count: 1, nodes: { n: { pov: 'acc', vector: [1], exclusion_vector: undefined } }, field_weights: {} } as unknown as EmbeddingsFile;
    expect(serializeEmbeddingsFile(data)).toBe([
      '{', '  "model": "m",', '  "dimension": 1,', '  "node_count": 1,', '  "nodes": {', '    "n": {', '      "pov": "acc",',
      '      "vector": [', '        1.0', '      ]', '    }', '  },', '  "field_weights": {}', '}', '',
    ].join(String.fromCharCode(10)));
  });
});
