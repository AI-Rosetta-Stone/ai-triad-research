// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2762: which palette slot a camp's on-screen colour is comes from the manifest, never from the colour
// itself (Design's I6 colour rule, t/2740#2). These tests pin that reading, and that a topic whose camps
// declare no slots falls back to position with one WARN per topic — the rule Rosetta Stone pins for itself
// (t/2728). The palette values themselves are pinned by campPalette.css.test.ts.
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

import { BUILTIN_AI_CONTEXT, createTopicContext, type TopicContext } from '@lib/topic/browser';
import { campColorCss, campColorRef, campSlotsOf, __resetCampColorWarningsForTests } from './campColors';

let warns: string[];

beforeEach(() => {
  warns = [];
  vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => { warns.push(String(args[0])); });
  __resetCampColorWarningsForTests();
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** A context whose camps declare no palette slots: the positional fallback path. */
function withoutSlots(): TopicContext {
  const m = BUILTIN_AI_CONTEXT.manifest;
  const camps = m.camps.map((c) => ({ ...c, slot: undefined }));
  return createTopicContext({ ...m, camps } as typeof m, { packRoot: '<test>' });
}

/** A context with six camps: the sixth is past the end of the palette. */
function sixCamps(): TopicContext {
  const m = BUILTIN_AI_CONTEXT.manifest;
  const base = m.camps[0];
  const camps = Array.from({ length: 6 }, (_, i) => ({
    ...base,
    key: `camp${i}`,
    prefix: `cm${i}`,
    slot: (['orange', 'blue', 'purple', 'rose', 'olive'] as const)[i],
  }));
  return createTopicContext({ ...m, camps } as typeof m, { packRoot: '<test>' });
}

describe('campSlotsOf', () => {
  it('the AI topic camps take the slots their manifests declare, without a warning', () => {
    expect(campSlotsOf(BUILTIN_AI_CONTEXT)).toEqual([
      { prefix: 'acc', slot: 'orange' },
      { prefix: 'saf', slot: 'blue' },
      { prefix: 'skp', slot: 'purple' },
    ]);
    expect(warns).toHaveLength(0);
  });

  it('a topic whose camps declare no slots falls back to position, with one WARN per topic', () => {
    const topic = withoutSlots();
    expect(campSlotsOf(topic)).toEqual([
      { prefix: 'acc', slot: 'orange' },
      { prefix: 'saf', slot: 'blue' },
      { prefix: 'skp', slot: 'purple' },
    ]);
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain('no palette slot');
    campSlotsOf(topic);
    expect(warns).toHaveLength(1);
  });

  it('a camp past the end of the palette is left out', () => {
    expect(campSlotsOf(sixCamps())).toHaveLength(5);
  });
});

describe('the colour references', () => {
  it('campColorRef names the colour token a camp reads through', () => {
    expect(campColorRef('acc')).toBe('var(--color-acc)');
    expect(campColorRef('wit')).toBe('var(--color-wit)');
  });

  it('campColorCss binds each camp colour and tint token at its slot', () => {
    expect(campColorCss(BUILTIN_AI_CONTEXT)).toBe(
      ':root,[data-theme]{' +
      '--color-acc:var(--camp-orange);--bg-acc:var(--camp-orange-bg);' +
      '--color-saf:var(--camp-blue);--bg-saf:var(--camp-blue-bg);' +
      '--color-skp:var(--camp-purple);--bg-skp:var(--camp-purple-bg);' +
      '}',
    );
  });
});