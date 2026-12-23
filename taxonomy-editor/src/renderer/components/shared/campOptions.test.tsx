// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '@lib/topic/browser';
import { renderWithTopic } from '../../topic/testing';
import { renderHook } from '@testing-library/react';
import { topicWrapper } from '../../topic/testing';
import { CampOptions, campColorVar, useCampColor, useCampKeyOfNodeId } from './campOptions';

const twoCamps = () => {
  const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
  manifest.topic = { ...manifest.topic, id: 'two-camp' };
  manifest.camps = ['skeptic', 'safetyist'].map(k => manifest.camps.find(c => c.key === k)!);
  return createTopicContext(manifest, { packRoot: '<test>' });
};

const optionsOf = (container: HTMLElement) => [...container.querySelectorAll('option')].map(o => [o.getAttribute('value'), o.textContent]);

describe('CampOptions (t/1970 S2b-1)', () => {
  it('the built-in topic: the three camps in order, as the hard-coded lists had them', () => {
    const { container } = renderWithTopic(<select><CampOptions /></select>);
    expect(optionsOf(container)).toEqual([['accelerationist', 'Accelerationist'], ['safetyist', 'Safetyist'], ['skeptic', 'Skeptic']]);
  });

  it('withSituations adds the Situations option last', () => {
    const { container } = renderWithTopic(<select><CampOptions withSituations /></select>);
    expect(optionsOf(container).at(-1)).toEqual(['situations', 'Situations']);
  });

  it('another topic: its camps in its order, nothing of the AI topic', () => {
    const { container } = renderWithTopic(<select><CampOptions /></select>, twoCamps());
    expect(optionsOf(container)).toEqual([['skeptic', 'Skeptic'], ['safetyist', 'Safetyist']]);
  });
});

describe('campColorVar (t/1970 S2b-1)', () => {
  it('the built-in camps and situations map to their CSS variables, as the three literal tables did', () => {
    expect(campColorVar(BUILTIN_AI_CONTEXT, 'accelerationist')).toBe('var(--color-acc)');
    expect(campColorVar(BUILTIN_AI_CONTEXT, 'safetyist')).toBe('var(--color-saf)');
    expect(campColorVar(BUILTIN_AI_CONTEXT, 'skeptic')).toBe('var(--color-skp)');
    expect(campColorVar(BUILTIN_AI_CONTEXT, 'situations')).toBe('var(--color-sit)');
  });

  it('a key that is no camp of the topic has no colour', () => {
    expect(campColorVar(twoCamps(), 'accelerationist')).toBeUndefined();
    expect(campColorVar(BUILTIN_AI_CONTEXT, 'nope')).toBeUndefined();
  });
});

describe('useCampKeyOfNodeId (t/1970 S2b-1)', () => {
  it('the built-in topic: a node id maps to its camp key; situations and unknown prefixes to undefined', () => {
    const { result } = renderHook(() => useCampKeyOfNodeId(), { wrapper: topicWrapper() });
    expect(result.current('acc-beliefs-001')).toBe('accelerationist');
    expect(result.current('saf-desires-004')).toBe('safetyist');
    expect(result.current('skp-intentions-002')).toBe('skeptic');
    expect(result.current('sit-001')).toBeUndefined();
    expect(result.current('zzz-beliefs-001')).toBeUndefined();
  });

  it('another topic: only its own camps resolve', () => {
    const { result } = renderHook(() => useCampKeyOfNodeId(), { wrapper: topicWrapper(twoCamps()) });
    expect(result.current('skp-beliefs-001')).toBe('skeptic');
    expect(result.current('acc-beliefs-001')).toBeUndefined();
  });
});

describe('useCampColor (t/2757)', () => {
  const colorIn = (topic = BUILTIN_AI_CONTEXT) => renderHook(() => useCampColor(), { wrapper: topicWrapper(topic) }).result.current;

  it('resolves a camp key, a node-id prefix, sit and situations; an unknown key has none', () => {
    const color = colorIn();
    expect(color('skeptic')).toBe('var(--color-skp)');
    expect(color('skp')).toBe('var(--color-skp)');
    expect(color('sit')).toBe('var(--color-sit)');
    expect(color('situations')).toBe('var(--color-sit)');
    expect(color('nope')).toBeUndefined();
  });

  it('another topic: its own camp resolves, a camp it does not have does not', () => {
    const color = colorIn(twoCamps());
    expect(color('skeptic')).toBe('var(--color-skp)');
    expect(color('accelerationist')).toBeUndefined();
    expect(color('acc')).toBeUndefined();
  });

});
