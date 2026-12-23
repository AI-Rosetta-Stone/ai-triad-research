// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2762: the summary record's per-camp values reach the UI in two stored forms (ADR-0005 section 7: a
// pack whose data predates the amendment lists the names it stores in its manifest; everything else uses the
// camp map). The reader is Shared Lib's (t/2771); these tests pin that the shape Summary Viewer consumes is
// the same for both forms, on the AI context and on a fixture pack whose camps are not the AI camps at all.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUILTIN_AI_CONTEXT, createTopicContext, parseTopicManifest, readCampRecord, type TopicContext } from '@lib/topic/browser';

const FIXTURE_PACK = path.resolve(__dirname, '../../../../lib/topic/__fixtures__/two-pack/pack-a');

/** The pack-a fixture topic: camps builder/steward/witness, no compat entry — the camp-map form only. */
function packACtx(): TopicContext {
  const raw = JSON.parse(readFileSync(path.join(FIXTURE_PACK, 'topic.json'), 'utf8'));
  return createTopicContext(parseTopicManifest(raw, 'two-pack/pack-a'), { packRoot: FIXTURE_PACK });
}

describe('the AI topic reads both stored forms of the same values', () => {
  it('the listed names (the form its stored data uses) read to the camp keys', () => {
    const read = readCampRecord(BUILTIN_AI_CONTEXT, 'summary.unmapped_concept', {
      'Accelerationist Interpretation': 'a',
      'Safetyist Interpretation': 's',
      'Skeptic Interpretation': 'k',
    });
    expect(read.form).toBe('listed');
    expect(read.values).toEqual({ accelerationist: 'a', safetyist: 's', skeptic: 'k' });
  });

  it('the camp map (the form new data uses) reads to the same values', () => {
    const read = readCampRecord(BUILTIN_AI_CONTEXT, 'summary.unmapped_concept', {
      interpretations: { accelerationist: 'a', safetyist: 's', skeptic: 'k' },
    });
    expect(read.form).toBe('camp-map');
    expect(read.values).toEqual({ accelerationist: 'a', safetyist: 's', skeptic: 'k' });
  });

  it('a record carrying both forms is read from the listed names and reported', () => {
    const read = readCampRecord(BUILTIN_AI_CONTEXT, 'summary.unmapped_concept', {
      'Accelerationist Interpretation': 'listed',
      interpretations: { accelerationist: 'map' },
    });
    expect(read.form).toBe('listed');
    expect(read.bothForms).toBe(true);
    expect(read.values.accelerationist).toBe('listed');
  });

  it('an entry with no per-camp values in either form reads as none', () => {
    const read = readCampRecord(BUILTIN_AI_CONTEXT, 'summary.unmapped_concept', { label: 'x' });
    expect(read.form).toBe('none');
    expect(read.values).toEqual({});
  });
});

describe('a fixture topic whose camps are not the AI camps', () => {
  it("the camp-map form reads to that topic's own camp keys", () => {
    const read = readCampRecord(packACtx(), 'summary.unmapped_concept', {
      interpretations: { builder: 'b', steward: 's', witness: 'w' },
    });
    expect(read.form).toBe('camp-map');
    expect(read.values).toEqual({ builder: 'b', steward: 's', witness: 'w' });
  });

  it('a camp-map key the manifest does not declare is ignored and reported', () => {
    const read = readCampRecord(packACtx(), 'summary.unmapped_concept', {
      interpretations: { builder: 'b', gamma: 'g' },
    });
    expect(read.values).toEqual({ builder: 'b' });
    expect(read.ignoredKeys).toEqual(['gamma']);
  });

  it("the AI topic's stored field names are not camp values for a topic that declares none", () => {
    const read = readCampRecord(packACtx(), 'summary.unmapped_concept', {
      'Accelerationist Interpretation': 'a',
      'Safetyist Interpretation': 's',
      'Skeptic Interpretation': 'k',
    });
    expect(read.form).toBe('none');
    expect(read.values).toEqual({});
  });
});