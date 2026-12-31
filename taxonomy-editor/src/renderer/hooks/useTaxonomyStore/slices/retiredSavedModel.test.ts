// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import registry from '../../../../../../ai-models.json';
import { getStoredModel, liveModelId } from './settingsSlice';
import { loadedSessionState } from '../../useDebateStore/shared/loadDebateSteps';
import { useRetiredModelNotice, __resetRetiredModelNoticeForTests } from '../../../utils/retiredModelNotice';
import type { DebateSession } from '../../../types/debate';

vi.mock('@bridge', () => ({ api: {} }));

const retired = Object.entries((registry as { retiredModels?: Record<string, string> }).retiredModels ?? {});
const backendOf = (id: string) => registry.models.find(m => m.id === id)?.backend;

beforeEach(() => {
  localStorage.clear();
  __resetRetiredModelNoticeForTests();
});

describe('a saved model that has been retired (t/3872)', () => {
  it('has retired models to check', () => {
    expect(retired.length).toBeGreaterThan(0);
  });

  it.each(retired)('%s resolves to its replacement from the saved choice, on the same company', (old, replacement) => {
    localStorage.setItem('taxonomy-editor-ai-backend', 'openai');
    localStorage.setItem('taxonomy-editor-gemini-model', old);
    expect(getStoredModel()).toBe(replacement);
    expect(backendOf(replacement)).toBe('openai');
    expect(useRetiredModelNotice.getState().notice).toEqual({ stored: old, fallback: replacement });
    // The saved choice is left alone.
    expect(localStorage.getItem('taxonomy-editor-gemini-model')).toBe(old);
  });

  it('a saved debate runs the replacement and says so, without rewriting the debate', () => {
    const [old, replacement] = retired[0];
    const session = { debate_model: old, transcript: [] } as unknown as DebateSession;
    expect(loadedSessionState(session, 'd1').debateModel).toBe(replacement);
    expect(session.debate_model).toBe(old);
    expect(useRetiredModelNotice.getState().notice).toEqual({ stored: old, fallback: replacement });
  });

  it('leaves a live model alone', () => {
    expect(liveModelId('gemini-3.5-flash')).toBe('gemini-3.5-flash');
  });
});
