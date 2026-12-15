// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2061 to t/2064 review (TL, #6894): lookups keyed by user- or model-typed text take own keys only, and a camp prefix is escaped before it goes into a regex.
import { describe, it, expect } from 'vitest';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';
import { parseAtMentionIn, parseAtMention } from './helpers.js';
import { normalizeSteelmanTargetIn } from './steelman.js';
import { migrateSpeakerId, normalizeActivePovers } from './types/phase.js';
import { fuzzyCorrectNodeIdIn } from './nodeIdUtils.js';

const INHERITED = ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf'];

describe('parseAtMentionIn takes only the topic\'s own camp names', () => {
  it.each(INHERITED)('@%s is not a target and stays in the input', name => {
    const input = `@${name} hi`;
    expect(parseAtMentionIn(BUILTIN_AI_CONTEXT, input)).toEqual({ targets: [], cleanedInput: input });
    expect(parseAtMention(input)).toEqual({ targets: [], cleanedInput: input });
  });
  it('a real mention before an inherited name is taken, the inherited name stays', () => {
    expect(parseAtMentionIn(BUILTIN_AI_CONTEXT, '@skeptic @constructor hi')).toEqual({ targets: ['skeptic'], cleanedInput: '@constructor hi' });
  });
  it('the camp keys and the legacy character names still resolve', () => {
    expect(parseAtMentionIn(BUILTIN_AI_CONTEXT, '@safetyist @prometheus go').targets).toEqual(['safetyist', 'accelerationist']);
  });
});

describe('legacy speaker names are looked up by own key', () => {
  it.each(INHERITED)('migrateSpeakerId(%s) returns it unchanged', name => {
    expect(migrateSpeakerId(name)).toBe(name);
  });
  it('a legacy name migrates, a current id does not change', () => {
    expect(migrateSpeakerId('cassandra')).toBe('skeptic');
    expect(migrateSpeakerId('skeptic')).toBe('skeptic');
    expect(normalizeActivePovers(['prometheus', 'constructor'])).toEqual(['accelerationist', 'constructor']);
  });
  it.each(INHERITED)('a model-supplied steelman target %s is rejected as not a camp', name => {
    expect(normalizeSteelmanTargetIn(BUILTIN_AI_CONTEXT, name, 'skeptic')).toEqual({ target: null, rejected: 'not_a_camp' });
  });
  it('a persona name still normalizes to its camp', () => {
    expect(normalizeSteelmanTargetIn(BUILTIN_AI_CONTEXT, 'the Sentinel', 'skeptic')).toEqual({ target: 'safetyist' });
  });
});

describe('fuzzyCorrectNodeIdIn escapes the camp prefixes', () => {
  it('a prefix with a regex metacharacter does not match as a pattern', () => {
    // A context that did not pass the manifest parser: prefix 'a.c' would match 'abc' if it went into the pattern unescaped.
    const ctx = { camps: [{ prefix: 'a.c' }] } as unknown as typeof BUILTIN_AI_CONTEXT;
    expect(fuzzyCorrectNodeIdIn(ctx, 'sit-abc-040', new Set(['abc-040', 'xyz-040']))).toBeNull(); // two ids end in -040, so the suffix fallback cannot answer; only the prefix strip could
    expect(fuzzyCorrectNodeIdIn(ctx, 'sit-a.c-040', new Set(['a.c-040', 'xyz-040']))).toBe('a.c-040');
  });
  it('the built-in prefixes still strip', () => {
    expect(fuzzyCorrectNodeIdIn(BUILTIN_AI_CONTEXT, 'sit-acc-040', new Set(['acc-040']))).toBe('acc-040');
  });
});

// Quality #6894 (p/132#342): the POV id shape is ANCHORED. An id with anything before the camp prefix is no POV id, so the engine cannot backtrack to the inner 'acc-beliefs-001'.
import { validateNodeId, validateNodeIdIn, extractPovFromId, extractPovFromIdIn, extractCategoryFromId } from './validateNodeId.js';

describe('the POV node id shape is anchored at the start', () => {
  it.each(['x-acc-beliefs-001', 'foo-acc-beliefs-001', 'acc-acc-beliefs-001', 'sit-acc-beliefs-001', '-acc-beliefs-001'])('%s is not a valid node id and names no POV or category', id => {
    expect(validateNodeId(id).valid).toBe(false);
    expect(validateNodeIdIn(BUILTIN_AI_CONTEXT, id).valid).toBe(false);
    expect(extractPovFromId(id)).toBeUndefined();
    expect(extractPovFromIdIn(BUILTIN_AI_CONTEXT, id)).toBeUndefined();
    expect(extractCategoryFromId(id)).toBeUndefined();
  });
  it('trailing text is refused too, and the plain id still validates', () => {
    expect(validateNodeId('acc-beliefs-001x').valid).toBe(false);
    expect(validateNodeId('acc-beliefs-001')).toMatchObject({ valid: true, pov: 'acc', idCategory: 'Beliefs' });
  });
});
