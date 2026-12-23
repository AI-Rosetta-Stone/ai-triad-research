// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { api } from '@bridge';
import registry from '../../../../../ai-models.json';
import { initAIModels } from '../../hooks/useTaxonomyStore';
import { useDebateStore } from '../../hooks/useDebateStore';
import { RetiredDebateModelNotice } from './RetiredDebateModelNotice';
import { findRetiredDebateModels, replaceRetiredDebateModels } from './retiredDebateModels';

const REGISTERED = new Set(['good-a', 'good-b']);

describe('findRetiredDebateModels', () => {
  it('finds a removed debate, speaker and stage model once each', () => {
    const found = findRetiredDebateModels(
      { debate_model: 'gone-1', speaker_models: { a: 'gone-2', b: 'good-a', c: 'gone-2' }, stage_models: { s: 'gone-3' } },
      REGISTERED,
    );
    expect(found).toEqual(['gone-1', 'gone-2', 'gone-3']);
  });
  it('finds nothing for registered or ollama models', () => {
    expect(findRetiredDebateModels({ debate_model: 'good-a', speaker_models: { a: 'ollama:h:m' } }, REGISTERED)).toEqual([]);
  });
});

describe('replaceRetiredDebateModels', () => {
  it('rewrites every field and keeps the original speaker assignment', () => {
    const next = replaceRetiredDebateModels(
      { debate_model: 'gone', speaker_models: { a: 'gone', b: 'good-a' }, stage_models: { s: 'gone' } },
      ['gone'],
      'good-b',
    );
    expect(next.debate_model).toBe('good-b');
    expect(next.speaker_models).toEqual({ a: 'good-b', b: 'good-a' });
    expect(next.stage_models).toEqual({ s: 'good-b' });
    expect(next.initial_speaker_models).toEqual({ a: 'gone', b: 'good-a' });
  });
  it('never overwrites an existing initial_speaker_models', () => {
    const next = replaceRetiredDebateModels({ speaker_models: { a: 'gone' }, initial_speaker_models: { a: 'first' } }, ['gone'], 'good-b');
    expect(next.initial_speaker_models).toEqual({ a: 'first' });
  });
});

describe('RetiredDebateModelNotice', () => {
  const saveDebate = vi.fn().mockResolvedValue(undefined);
  const setDebate = (over: Record<string, unknown>) =>
    useDebateStore.setState({
      activeDebate: { id: 'd1', phase: 'debate', transcript: [], ...over } as never,
      communityReadOnly: false,
      saveDebate,
    } as never);

  beforeEach(() => saveDebate.mockClear());

  it('names a removed debate model', () => {
    setDebate({ debate_model: 'retired-model-x' });
    render(<RetiredDebateModelNotice />);
    expect(screen.getByRole('region', { name: 'Retired model' }).textContent).toContain('retired-model-x');
  });
  it('names a removed speaker model', () => {
    setDebate({ speaker_models: { a: 'retired-speaker' } });
    render(<RetiredDebateModelNotice />);
    expect(screen.getByRole('region', { name: 'Retired model' }).textContent).toContain('retired-speaker');
  });
  it('names a removed stage model', () => {
    setDebate({ stage_models: { s: 'retired-stage' } });
    render(<RetiredDebateModelNotice />);
    expect(screen.getByRole('region', { name: 'Retired model' }).textContent).toContain('retired-stage');
  });
  it('shows nothing for a registered model that has no picker entry', () => {
    const noPicker = (registry.models as { id: string; picker?: unknown }[]).find((m) => !m.picker)!.id;
    setDebate({ debate_model: noPicker, speaker_models: { a: noPicker }, stage_models: { s: noPicker } });
    const { container } = render(<RetiredDebateModelNotice />);
    expect(container.firstChild).toBeNull();
  });
  it('sees a registry refresh that removes or adds a model without remounting', async () => {
    const live = JSON.parse(JSON.stringify(registry));
    const gone = live.models[0].id;
    live.models = live.models.slice(1).concat([{ ...registry.models[0], id: 'brand-new-model' }]);
    vi.spyOn(api, 'loadAIModels').mockResolvedValueOnce(live);
    setDebate({ debate_model: gone, speaker_models: { a: 'brand-new-model' } });
    render(<RetiredDebateModelNotice />);
    expect(screen.getByRole('region', { name: 'Retired model' }).textContent).toContain('brand-new-model');
    expect(screen.getByRole('region', { name: 'Retired model' }).textContent).not.toContain(gone);
    await act(async () => { await initAIModels(); });
    act(() => { useDebateStore.setState({ activeDebate: { ...useDebateStore.getState().activeDebate! } } as never); });
    expect(screen.getByRole('region', { name: 'Retired model' }).textContent).toContain(gone);
    expect(screen.getByRole('region', { name: 'Retired model' }).textContent).not.toContain('brand-new-model');
  });
  it('shows nothing for a debate with no models, an ollama model, a closed debate or a read-only view', () => {
    setDebate({});
    const a = render(<RetiredDebateModelNotice />);
    expect(a.container.firstChild).toBeNull();
    a.unmount();
    setDebate({ debate_model: 'ollama:h:m' });
    const b = render(<RetiredDebateModelNotice />);
    expect(b.container.firstChild).toBeNull();
    b.unmount();
    setDebate({ debate_model: 'retired-model-x', phase: 'closed' });
    const c = render(<RetiredDebateModelNotice />);
    expect(c.container.firstChild).toBeNull();
    c.unmount();
    setDebate({ debate_model: 'retired-model-x' });
    useDebateStore.setState({ communityReadOnly: true } as never);
    const d = render(<RetiredDebateModelNotice />);
    expect(d.container.firstChild).toBeNull();
  });
  it('changes nothing until accepted, then rewrites and saves', () => {
    setDebate({ debate_model: 'retired-model-x', speaker_models: { a: 'retired-model-x' } });
    render(<RetiredDebateModelNotice />);
    expect(useDebateStore.getState().activeDebate?.debate_model).toBe('retired-model-x');
    fireEvent.click(screen.getByRole('button', { name: 'Switch to this model' }));
    const d = useDebateStore.getState().activeDebate;
    expect(d?.debate_model).not.toBe('retired-model-x');
    expect(d?.initial_speaker_models).toEqual({ a: 'retired-model-x' });
    expect(saveDebate).toHaveBeenCalled();
  });
  it('dismiss hides it without changing the debate', () => {
    setDebate({ debate_model: 'retired-model-x' });
    const { container } = render(<RetiredDebateModelNotice />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss retired-model notice' }));
    expect(container.firstChild).toBeNull();
    expect(useDebateStore.getState().activeDebate?.debate_model).toBe('retired-model-x');
  });
});
