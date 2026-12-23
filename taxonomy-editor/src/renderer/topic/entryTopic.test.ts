// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import { ActionableError } from '@lib/debate/errors';
import { BUILTIN_AI_CONTEXT, toPublicTopic } from '@lib/topic/browser';
import { resolveEntryTopic } from './entryTopic';
import { getGlobalRecorder } from '@lib/flight-recorder/index';

vi.mock('@lib/flight-recorder/index', () => { const record = vi.fn(); return { getGlobalRecorder: () => ({ record }) }; });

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

  it('a prefixed default-id address also builds from the server answer', async () => {
    const load = vi.fn().mockResolvedValue({ id: BUILTIN_AI_CONTEXT.id, isDefault: true, tools: 'all', manifest: toPublicTopic(BUILTIN_AI_CONTEXT) });
    const out = await resolveEntryTopic(BUILTIN_AI_CONTEXT.id, load);
    expect(load).toHaveBeenCalledWith(BUILTIN_AI_CONTEXT.id);
    expect(out.kind).toBe('ready');
    if (out.kind === 'ready') expect(out.context.hasPackLayout).toBe(false);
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

  it('a non-default topic asks for its page copy once and puts the slots into its context (t/2930)', async () => {
    const slots = { explainerExamples: { fallacy: 'from the pack' } };
    const loadCopy = vi.fn().mockResolvedValue(slots);
    const out = await resolveEntryTopic('energy-policy', async () => answer(), loadCopy);
    expect(loadCopy.mock.calls).toEqual([['energy-policy']]);
    if (out.kind !== 'ready') throw new Error('not ready');
    expect(out.context.wording('explainerExamples')).toEqual(slots.explainerExamples);
  });

  it('the default topic asks for no page copy (t/2930)', async () => {
    const loadCopy = vi.fn();
    await resolveEntryTopic(null, vi.fn(), loadCopy);
    await resolveEntryTopic(BUILTIN_AI_CONTEXT.id, async () => ({ id: BUILTIN_AI_CONTEXT.id, isDefault: true, tools: 'all', manifest: toPublicTopic(BUILTIN_AI_CONTEXT) }), loadCopy);
    expect(loadCopy).not.toHaveBeenCalled();
  });

  it('maps unknown and unavailable outcomes without an AI fallback', async () => {
    const error = (code: string) => new ActionableError({ goal: 'x', problem: 'x', location: 'x', nextSteps: [], code });
    expect(await resolveEntryTopic('energy-policy', async () => { throw error('topic_unknown'); })).toEqual({ kind: 'error', error: 'unknown' });
    expect(await resolveEntryTopic('energy-policy', async () => { throw error('topic_unavailable'); })).toEqual({ kind: 'error', error: 'unavailable' });
  });

  it('an unknown key in the answer is ignored: the context is built and the warning is recorded (t/2794)', async () => {
    const a = answer();
    const out = await resolveEntryTopic('energy-policy', async () => ({ ...a, manifest: { ...a.manifest, futureField: 1 } }));
    expect(out.kind).toBe('ready');
    expect(getGlobalRecorder()?.record).toHaveBeenCalledWith(expect.objectContaining({ component: 'topic-entry', level: 'warn', message: expect.stringContaining('futureField') }));
  });

  it('a malformed answer (a bad value of a known key) is a load failure, not a partial context', async () => {
    const bad = { ...answer(), manifest: { ...answer().manifest, name: '' } };
    expect(await resolveEntryTopic('energy-policy', async () => bad)).toEqual({ kind: 'error', error: 'load' });
  });
});
