// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2728: a camp's colour tokens point at its palette slot (Design, t/2740#2). The AI topic draws what it drew before; a topic with other camps gets its own.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '@lib/topic/browser';

const record = vi.fn();
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));

const { campSlotsOf, campColorCss, __resetCampColorWarningsForTests } = await import('./campColors');

function withCamps(id: string, edit: (camps: TopicManifest['camps']) => void) {
  const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
  manifest.topic = { ...manifest.topic, id };
  // The built-in manifest declares palette slots and a compat entry (Shared Lib t/2741): this test is about a camp WITHOUT a slot, so strip both first.
  for (const c of manifest.camps) delete (c as { slot?: string }).slot;
  delete (manifest as { compat?: unknown }).compat;
  edit(manifest.camps);
  return createTopicContext(manifest, { packRoot: '<test>' });
}

describe('campSlotsOf / campColorCss (t/2728)', () => {
  beforeEach(() => { record.mockClear(); __resetCampColorWarningsForTests(); });

  it('the AI topic takes orange, blue and purple by position: the values it draws today', () => {
    expect(campSlotsOf(BUILTIN_AI_CONTEXT)).toEqual([{ prefix: 'acc', slot: 'orange' }, { prefix: 'saf', slot: 'blue' }, { prefix: 'skp', slot: 'purple' }]);
    expect(campColorCss(BUILTIN_AI_CONTEXT)).toBe(':root,[data-theme]{--color-acc:var(--camp-orange);--color-acc-bg:var(--camp-orange-bg);--color-saf:var(--camp-blue);--color-saf-bg:var(--camp-blue-bg);--color-skp:var(--camp-purple);--color-skp-bg:var(--camp-purple-bg);}' +
      '[data-camp="acc"],[data-camp="accelerationist"]{--camp-color:var(--color-acc);--camp-tint:var(--color-acc-bg);}[data-camp="saf"],[data-camp="safetyist"]{--camp-color:var(--color-saf);--camp-tint:var(--color-saf-bg);}[data-camp="skp"],[data-camp="skeptic"]{--camp-color:var(--color-skp);--camp-tint:var(--color-skp-bg);}' +
      '[data-camp="cc"],[data-camp="sit"],[data-camp="situations"]{--camp-color:var(--color-sit);--camp-tint:var(--color-sit-bg);}');
  });

  it('a camp with no slot warns once per topic, naming the topic', () => {
    const topic = withCamps('orchard-trade', () => {});
    campSlotsOf(topic); campSlotsOf(topic);
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0][0]).toMatchObject({ type: 'system.error', component: 'topic', level: 'warn' });
    expect(record.mock.calls[0][0].message).toContain('orchard-trade');
  });

  it('a camp that declares a valid slot takes it, and then no warning is made', () => {
    const topic = withCamps('slotted', (camps) => {
      (camps[0] as { slot?: string }).slot = 'olive'; (camps[1] as { slot?: string }).slot = 'rose'; (camps[2] as { slot?: string }).slot = 'orange';
    });
    expect(campSlotsOf(topic).map((s) => s.slot)).toEqual(['olive', 'rose', 'orange']);
    expect(record).not.toHaveBeenCalled();
  });

  it('an unknown slot name is not a slot: the camp falls to its position, with the warning', () => {
    const topic = withCamps('bad-slot', (camps) => { (camps[0] as { slot?: string }).slot = 'teal'; });
    expect(campSlotsOf(topic)[0].slot).toBe('orange');
    expect(record).toHaveBeenCalledTimes(1);
  });
});
