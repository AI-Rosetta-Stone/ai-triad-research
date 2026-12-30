// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3721: the one-click debate on a situation is a Quick take where only that runs, and says why when it can't start.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';

const h = vi.hoisted(() => ({
  anonymous: false,
  tier: null as unknown,
  create: vi.fn<(nodeId: string, config?: unknown) => Promise<string>>(),
}));

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('@bridge', () => ({ api: { openDebateWindow: vi.fn(async () => undefined) }, isElectronMode: () => false }));
vi.mock('../../hooks/useDebateStore', () => ({
  useDebateStore: Object.assign((selector: (s: unknown) => unknown) => selector({ createSituationDebate: h.create }), { subscribe: () => () => {} }),
}));
vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: Object.assign(() => ({}), { getState: () => ({ setActiveTab: vi.fn() }) }),
  MODELS_BY_BACKEND: {},
}));
vi.mock('../../hooks/useTierInfo', () => ({ useTierInfo: () => ({ tier: h.tier, loading: false, refresh: vi.fn() }) }));
vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => ({ anonymous: h.anonymous }) }));
vi.mock('../../hooks/useAnonDebatesOff', () => ({ useAnonDebatesOff: () => false }));
vi.mock('./NewDebateDialog', () => ({ PRESET_DEFAULTS: { quick: { protocolId: 'quick-take' } } }));
vi.mock('./SituationDebatePanel', () => ({ phaseBoundsForPacing: () => ({ maxArgumentationRounds: 1 }) }));
vi.mock('./NewDebateAnon', () => ({ AnonStartRefusal: ({ refusal }: { refusal: { kind: string; code?: string } }) => <p role="alert">{refusal.code ?? refusal.kind}</p> }));

import { useQuickSituationDebate } from './useQuickSituationDebate';

function Button({ node }: { node: string }) {
  const { start, notice } = useQuickSituationDebate(node);
  return <>{notice}<button onClick={start}>Debate</button></>;
}
const press = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Debate' })); });
const quickTake = { protocolId: 'quick-take', pacing: 'tight', useAdaptiveStaging: true, phaseBoundsOverride: { maxArgumentationRounds: 1 } };
const freeTier = (freeDebate: object) => ({ level: 'free', serverProvidedKey: true, freeDebate: { model: 'm', ...freeDebate } });

beforeEach(() => { h.anonymous = false; h.tier = null; h.create.mockReset().mockResolvedValue('d1'); });
afterEach(cleanup);

describe('the one-click situation debate', () => {
  it('starts a Quick take for a visitor', async () => {
    h.anonymous = true;
    render(<Button node="sit-1" />);
    await press();
    expect(h.create).toHaveBeenCalledWith('sit-1', quickTake);
  });

  it('starts a Quick take for a free-key user whose debates are Quick take only', async () => {
    h.tier = freeTier({ available: true, quickTakeOnly: true });
    render(<Button node="sit-1" />);
    await press();
    expect(h.create).toHaveBeenCalledWith('sit-1', quickTake);
  });

  it('leaves a user with their own key as before', async () => {
    h.tier = { level: 'byok' };
    render(<Button node="sit-1" />);
    await press();
    expect(h.create).toHaveBeenCalledWith('sit-1', undefined);
  });

  it("says why when today's free debates are used up, without spending a call", async () => {
    h.tier = freeTier({ available: false, reason: 'daily_limit', quickTakeOnly: true });
    render(<Button node="sit-1" />);
    await press();
    expect(h.create).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).not.toBe('');
  });

  it("shows the server's refusal, and drops it on another situation", async () => {
    h.anonymous = true;
    h.create.mockRejectedValue(Object.assign(new Error('refused'), { httpStatus: 403, problem: 'Server returned 403: {"reason":"anon_limit","code":"anon_debate_kind"}' }));
    const view = render(<Button node="sit-1" />);
    await press();
    expect(screen.getByRole('alert').textContent).toBe('anon_debate_kind');
    view.rerender(<Button node="sit-2" />);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
