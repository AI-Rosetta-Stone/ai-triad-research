// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1605 (Quality survivors on #6357): See other perspectives shows the Vocabulary view and bumps the focus nonce on every request;
// the mark gets the speaker POV only when the speaker is a camp.

import { describe, it, expect, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { ReactElement } from 'react';
import { BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '@lib/topic/browser';
import { topicWrapper } from '../../topic/testing';

vi.mock('./VocabMark', () => ({ VocabMark: () => null }));

import { useVocabMarks } from './useVocabMarks';

const info = { key: 'k1', text: 'safety', colloquial: 'safety', canonical: 'safety (existential)', confidence: 'high' };

describe('useVocabMarks', () => {
  it('starts with no focus request', () => {
    const { result } = renderHook(() => useVocabMarks('safetyist', vi.fn()), { wrapper: topicWrapper() });
    expect(result.current.vocabFocus).toBeNull();
  });

  it('See other perspectives shows the Vocabulary view and focuses the term; each request bumps the nonce', () => {
    const showVocabulary = vi.fn();
    const { result } = renderHook(() => useVocabMarks('safetyist', showVocabulary), { wrapper: topicWrapper() });
    const el = result.current.renderVocabMark(info) as ReactElement<{ onSeeOthers: (t: string) => void }>;
    act(() => { el.props.onSeeOthers('safety'); });
    expect(showVocabulary).toHaveBeenCalledTimes(1);
    expect(result.current.vocabFocus).toEqual({ term: 'safety', nonce: 1 });
    const el2 = result.current.renderVocabMark(info) as ReactElement<{ onSeeOthers: (t: string) => void }>;
    act(() => { el2.props.onSeeOthers('safety'); });
    expect(showVocabulary).toHaveBeenCalledTimes(2);
    expect(result.current.vocabFocus).toEqual({ term: 'safety', nonce: 2 });
  });

  it('renders the mark keyed by the mark key, with the speaker POV when the speaker is a camp', () => {
    const { result } = renderHook(() => useVocabMarks('safetyist', vi.fn()), { wrapper: topicWrapper() });
    const el = result.current.renderVocabMark(info) as ReactElement<{ info: unknown; speakerPov?: string }>;
    expect(el.key).toBe('k1');
    expect(el.props.info).toBe(info);
    expect(el.props.speakerPov).toBe('safetyist');
  });

  it('passes no speaker POV for a speaker that is not a camp', () => {
    const { result } = renderHook(() => useVocabMarks('moderator', vi.fn()), { wrapper: topicWrapper() });
    const el = result.current.renderVocabMark(info) as ReactElement<{ speakerPov?: string }>;
    expect(el.props.speakerPov).toBeUndefined();
  });

  it('passes no speaker POV for a camp the topic on screen does not have (t/3097)', () => {
    const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
    manifest.topic = { ...manifest.topic, id: 'one-camp' };
    manifest.camps = [manifest.camps.find(c => c.key === 'skeptic')!];
    const topic = createTopicContext(manifest, { packRoot: '<test>' });
    const { result } = renderHook(() => useVocabMarks('safetyist', vi.fn()), { wrapper: topicWrapper(topic) });
    const el = result.current.renderVocabMark(info) as ReactElement<{ speakerPov?: string }>;
    expect(el.props.speakerPov).toBeUndefined();
  });
});
