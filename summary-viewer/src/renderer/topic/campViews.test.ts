// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1972: what the panes derive from the topic, pinned for the built-in context (same values the panes had hard-coded)
// and for a swapped context (the proof the read is real).
import { describe, expect, it } from 'vitest';
import { BUILTIN_AI_CONTEXT, createTopicContext, type TopicContext } from '@lib/topic/browser';
import { emptyPovGroups, initialExpandedPovs, povLabel, unmappedPovOrder } from './campViews';

// A context with other camps: the built-in manifest with its first camp dropped and the last one given another short label.
function swapped(): TopicContext {
  const m = BUILTIN_AI_CONTEXT.manifest;
  const camps = m.camps.slice(1).map((c, i, all) => (i === all.length - 1 ? { ...c, shortLabel: 'Zed' } : c));
  return createTopicContext({ ...m, camps } as typeof m, { packRoot: '<test>' });
}

describe('campViews with the built-in context', () => {
  it('povLabel gives the three short labels, CC for situations, three letters otherwise', () => {
    expect(povLabel(BUILTIN_AI_CONTEXT, 'accelerationist')).toBe('Acc');
    expect(povLabel(BUILTIN_AI_CONTEXT, 'safetyist')).toBe('Saf');
    expect(povLabel(BUILTIN_AI_CONTEXT, 'skeptic')).toBe('Skp');
    expect(povLabel(BUILTIN_AI_CONTEXT, 'situations')).toBe('CC');
    expect(povLabel(BUILTIN_AI_CONTEXT, 'unknownpov')).toBe('unk');
  });

  it('the three camps start expanded, situations does not', () => {
    expect([...initialExpandedPovs(BUILTIN_AI_CONTEXT)]).toEqual(['accelerationist', 'safetyist', 'skeptic']);
  });

  it('there is one empty bucket per camp, in order, and the buckets are separate arrays', () => {
    const g = emptyPovGroups<number>(BUILTIN_AI_CONTEXT);
    expect(Object.keys(g)).toEqual(['accelerationist', 'safetyist', 'skeptic']);
    g.safetyist.push(1);
    expect(g).toEqual({ accelerationist: [], safetyist: [1], skeptic: [] });
  });

  it('unmapped concepts are grouped camps first, then situations', () => {
    expect(unmappedPovOrder(BUILTIN_AI_CONTEXT)).toEqual(['accelerationist', 'safetyist', 'skeptic', 'situations']);
  });
});

describe('campViews with a swapped context', () => {
  const topic = swapped();

  it('follows the camps it is given', () => {
    expect(topic.campKeys).toEqual(BUILTIN_AI_CONTEXT.campKeys.slice(1));
    expect([...initialExpandedPovs(topic)]).toEqual(['safetyist', 'skeptic']);
    expect(Object.keys(emptyPovGroups(topic))).toEqual(['safetyist', 'skeptic']);
    expect(unmappedPovOrder(topic)).toEqual(['safetyist', 'skeptic', 'situations']);
  });

  it('labels from the context: a dropped camp falls back to three letters, a relabelled one shows its label', () => {
    expect(povLabel(topic, 'accelerationist')).toBe('acc');
    expect(povLabel(topic, 'skeptic')).toBe('Zed');
    expect(povLabel(topic, 'situations')).toBe('CC');
  });
});
