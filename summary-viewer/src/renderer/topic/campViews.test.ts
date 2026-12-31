// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1972: what the panes derive from the topic, pinned for the built-in context (same values the panes had hard-coded)
// and for a swapped context (the proof the read is real).
import { describe, expect, it } from 'vitest';
import { BUILTIN_AI_CONTEXT, createTopicContext, type TopicContext } from '@lib/topic/browser';
import { emptyPovGroups, initialExpandedPovs, normalizeSuggestedPov, povLabel, unmappedPovOrder, povView, povColorVar, skepticRolePov } from './campViews';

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

describe('povView: the view a pane renders for a POV tag', () => {
  it('a camp takes its label and its colour tokens', () => {
    expect(povView(BUILTIN_AI_CONTEXT, 'accelerationist')).toEqual({
      label: 'Accelerationist', colorVar: 'var(--color-acc)', bgVar: 'var(--bg-acc)',
    });
  });

  it('situations keep the app look', () => {
    expect(povView(BUILTIN_AI_CONTEXT, 'situations')).toEqual({
      label: 'Situations', colorVar: 'var(--text-secondary)', bgVar: 'var(--bg-secondary)',
    });
  });

  it('a tag that is neither a camp nor situations renders a muted fallback label', () => {
    expect(povView(BUILTIN_AI_CONTEXT, 'unknownpov')).toEqual({
      label: 'unknownpov', colorVar: 'var(--text-secondary)', bgVar: '',
    });
  });
});

describe('povColorVar', () => {
  it('gives a camp its colour token, and everything else the muted fallback', () => {
    expect(povColorVar(BUILTIN_AI_CONTEXT, 'skeptic')).toBe('var(--color-skp)');
    expect(povColorVar(BUILTIN_AI_CONTEXT, 'situations')).toBe('var(--text-muted)');
    expect(povColorVar(BUILTIN_AI_CONTEXT, 'unknownpov')).toBe('var(--text-muted)');
  });
});

describe('skepticRolePov', () => {
  it('finds the camp whose role is skeptic', () => {
    expect(skepticRolePov(BUILTIN_AI_CONTEXT)).toBe('skeptic');
  });

  it('is undefined when no camp of the topic has the skeptic role', () => {
    const m = BUILTIN_AI_CONTEXT.manifest;
    const camps = m.camps.map((c) => ({ ...c, role: 'for' as const }));
    const topic = createTopicContext({ ...m, camps } as typeof m, { packRoot: '<test>' });
    expect(skepticRolePov(topic)).toBeUndefined();
  });
});

describe('normalizeSuggestedPov (t/3942)', () => {
  it('reads the pipeline sentinel "none" as no camp chosen and passes anything else through', () => {
    expect(normalizeSuggestedPov('none')).toBe('');
    expect(normalizeSuggestedPov('')).toBe('');
    expect(normalizeSuggestedPov('skeptic')).toBe('skeptic');
    expect(normalizeSuggestedPov('situations')).toBe('situations');
  });
});
