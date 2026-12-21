// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import { ActionableError } from '@lib/debate/errors';
import { BUILTIN_AI_CONTEXT, toPublicTopic } from '@lib/topic/browser';
import { resolveEntryTopic } from './entryTopic';

const answer = () => {
  const form = toPublicTopic(BUILTIN_AI_CONTEXT);
  return {
    id: 'energy-policy', isDefault: false, tools: ['taxonomy'],
    manifest: { ...form, camps: form.camps.slice(0, 2).map((c, i) => ({ ...c, key: i === 0 ? 'utilities' : 'regulators', prefix: i === 0 ? 'utl' : 'reg' })) },
  };
};

describe('resolveEntryTopic (t/2604)', () => {
  it('the default topic returns the built-in context without any request', async () => {
    const load = vi.fn();
    const out = await resolveEntryTopic(null, load);
    expect(out).toEqual({ kind: 'ready', context: BUILTIN_AI_CONTEXT });
    expect(load).not.toHaveBeenCalled();
  });

  it('another topic builds a page context with its own camps and no pack layout', async () => {
    const out = await resolveEntryTopic('energy-policy', async () => answer());
    expect(out.kind).toBe('ready');
    if (out.kind !== 'ready') return;
    expect(out.context.id).toBe('energy-policy');
    expect(out.context.campKeys).toEqual(['utilities', 'regulators']);
    expect(out.context.hasPackLayout).toBe(false);
    expect(out.context.name).toBe(BUILTIN_AI_CONTEXT.name);
  });

  it('maps unknown and unavailable outcomes without an AI fallback', async () => {
    const error = (code: string) => new ActionableError({ goal: 'x', problem: 'x', location: 'x', nextSteps: [], code });
    expect(await resolveEntryTopic('energy-policy', async () => { throw error('topic_unknown'); })).toEqual({ kind: 'error', error: 'unknown' });
    expect(await resolveEntryTopic('energy-policy', async () => { throw error('topic_unavailable'); })).toEqual({ kind: 'error', error: 'unavailable' });
  });

  it('a malformed answer is a load failure, not a partial context', async () => {
    const bad = { ...answer(), manifest: { ...answer().manifest, unexpected: true } };
    expect(await resolveEntryTopic('energy-policy', async () => bad)).toEqual({ kind: 'error', error: 'load' });
  });
});
