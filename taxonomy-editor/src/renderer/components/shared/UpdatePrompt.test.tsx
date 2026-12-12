// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4387: open tabs re-check for a new build, and a reload never runs over unsaved edits.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

const h = vi.hoisted(() => ({
  needRefresh: false,
  dirtySize: 0,
  updateServiceWorker: vi.fn().mockResolvedValue(undefined),
  onRegisteredSW: undefined as undefined | ((url: string, r: ServiceWorkerRegistration | undefined) => void),
  record: vi.fn(),
  saveScroll: vi.fn(() => true),
  restoreScroll: vi.fn(() => () => undefined),
}));

vi.mock('virtual:pwa-register/react', () => ({
  useRegisterSW: (opts: { onRegisteredSW?: (url: string, r: ServiceWorkerRegistration | undefined) => void } = {}) => {
    h.onRegisteredSW = opts.onRegisteredSW;
    return { needRefresh: [h.needRefresh, vi.fn()], offlineReady: [false, vi.fn()], updateServiceWorker: h.updateServiceWorker };
  },
}));
vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: (sel: (s: { dirty: Set<string> }) => unknown) => sel({ dirty: new Set(Array.from({ length: h.dirtySize }, (_, i) => `f${i}`)) }),
}));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: h.record }) }));
vi.mock('../../lib/reloadScroll', () => ({ saveScrollForReload: h.saveScroll, restoreScrollAfterReload: h.restoreScroll }));

const { UpdatePrompt, startUpdateChecks, UPDATE_CHECK_MS, VISIBLE_RECHECK_MIN_MS } = await import('./UpdatePrompt');
const { __resetPollGateForTests } = await import('../../lib/pollGate');

const setVisibility = (state: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
};
const fakeRegistration = (update = vi.fn().mockResolvedValue(undefined)) => ({ update }) as unknown as ServiceWorkerRegistration;

beforeEach(() => {
  vi.useFakeTimers();
  h.needRefresh = false; h.dirtySize = 0; h.onRegisteredSW = undefined;
  h.updateServiceWorker.mockClear(); h.record.mockClear(); h.saveScroll.mockClear(); h.restoreScroll.mockClear();
  setVisibility('visible');
  __resetPollGateForTests(Date.now());
});
afterEach(() => { vi.useRealTimers(); });

describe('update checks (t/4387)', () => {
  it('checks for a new service worker hourly while the tab is active', () => {
    const reg = fakeRegistration();
    const stop = startUpdateChecks(reg);
    vi.advanceTimersByTime(UPDATE_CHECK_MS);
    expect(reg.update).toHaveBeenCalledTimes(1);
    stop();
  });

  it('checks when the tab becomes visible again, throttled', () => {
    const reg = fakeRegistration();
    const stop = startUpdateChecks(reg);
    setVisibility('hidden');
    vi.advanceTimersByTime(VISIBLE_RECHECK_MIN_MS);
    setVisibility('visible');
    expect(reg.update).toHaveBeenCalledTimes(1);
    setVisibility('hidden'); setVisibility('visible'); // flapping straight back doesn't re-check
    expect(reg.update).toHaveBeenCalledTimes(1);
    stop();
  });

  it('a failed check is recorded as a WARN and retried at the next interval, never thrown', async () => {
    const reg = fakeRegistration(vi.fn().mockRejectedValue(new Error('offline')));
    const stop = startUpdateChecks(reg);
    await vi.advanceTimersByTimeAsync(UPDATE_CHECK_MS);
    expect(h.record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', component: 'service-worker' }));
    await vi.advanceTimersByTimeAsync(UPDATE_CHECK_MS);
    expect(reg.update).toHaveBeenCalledTimes(2);
    stop();
  });

  describe('dead registration (t/4767)', () => {
    const invalidState = () => Object.assign(new Error("Failed to update a ServiceWorker ... with script ('Unknown'): The object is in an invalid state."), { name: 'InvalidStateError' });
    let register: ReturnType<typeof vi.fn>;
    beforeEach(() => {
      register = vi.fn();
      Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { register } });
    });
    afterEach(() => { Reflect.deleteProperty(navigator, 'serviceWorker'); });

    it('re-registers swUrl on InvalidStateError and checks the fresh registration from then on', async () => {
      const dead = Object.assign(fakeRegistration(vi.fn().mockRejectedValue(invalidState())), { scope: 'https://app/' });
      const fresh = Object.assign(fakeRegistration(), { scope: 'https://app/' });
      register.mockResolvedValue(fresh);
      const stop = startUpdateChecks(dead, '/sw.js');

      await vi.advanceTimersByTimeAsync(UPDATE_CHECK_MS);
      expect(register).toHaveBeenCalledWith('/sw.js', { scope: 'https://app/' });
      expect(h.record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', message: 'service worker registration has no worker; re-registering it' }));

      await vi.advanceTimersByTimeAsync(UPDATE_CHECK_MS);
      expect(dead.update).toHaveBeenCalledTimes(1);
      expect(fresh.update).toHaveBeenCalledTimes(1);
      stop();
    });

    it('a failed re-register is recorded and retried at the next check', async () => {
      const dead = Object.assign(fakeRegistration(vi.fn().mockRejectedValue(invalidState())), { scope: 'https://app/' });
      register.mockRejectedValue(new Error('offline'));
      const stop = startUpdateChecks(dead, '/sw.js');
      await vi.advanceTimersByTimeAsync(UPDATE_CHECK_MS);
      expect(h.record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', message: 'service worker re-register failed; retrying at the next check' }));
      await vi.advanceTimersByTimeAsync(UPDATE_CHECK_MS);
      expect(register).toHaveBeenCalledTimes(2);
      stop();
    });

    it('other errors do not re-register', async () => {
      const reg = fakeRegistration(vi.fn().mockRejectedValue(new Error('offline')));
      const stop = startUpdateChecks(reg, '/sw.js');
      await vi.advanceTimersByTimeAsync(UPDATE_CHECK_MS);
      expect(register).not.toHaveBeenCalled();
      stop();
    });

    it('UpdatePrompt passes swUrl through, so the recovery is wired in the app', async () => {
      render(<UpdatePrompt />);
      const dead = Object.assign(fakeRegistration(vi.fn().mockRejectedValue(invalidState())), { scope: 'https://app/' });
      register.mockResolvedValue(fakeRegistration());
      act(() => { h.onRegisteredSW?.('/sw.js', dead); });
      await vi.advanceTimersByTimeAsync(UPDATE_CHECK_MS);
      expect(register).toHaveBeenCalledWith('/sw.js', { scope: 'https://app/' });
    });
  });

  it('stop() ends all checks', () => {
    const reg = fakeRegistration();
    startUpdateChecks(reg)();
    vi.advanceTimersByTime(UPDATE_CHECK_MS * 3);
    setVisibility('hidden'); vi.advanceTimersByTime(VISIBLE_RECHECK_MIN_MS); setVisibility('visible');
    expect(reg.update).not.toHaveBeenCalled();
  });
});

describe('UpdatePrompt (t/4387)', () => {
  it('starts the checks once the service worker registers', () => {
    render(<UpdatePrompt />);
    const reg = fakeRegistration();
    act(() => { h.onRegisteredSW?.('/sw.js', reg); });
    vi.advanceTimersByTime(UPDATE_CHECK_MS);
    expect(reg.update).toHaveBeenCalledTimes(1);
  });

  it('renders nothing until a new version is waiting', () => {
    const { container } = render(<UpdatePrompt />);
    expect(container.firstChild).toBeNull();
  });

  it('a waiting version shows Reload, which activates it, and records it', () => {
    h.needRefresh = true;
    render(<UpdatePrompt />);
    expect(screen.getByText('A new version is available.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(h.updateServiceWorker).toHaveBeenCalledWith(true);
    expect(h.record.mock.calls.map(c => c[0].message)).toEqual(
      expect.arrayContaining([expect.stringContaining('new app version waiting'), expect.stringContaining('user reloading')]),
    );
  });

  it('never reloads over unsaved edits: Reload is disabled with a hint while edits are dirty', () => {
    h.needRefresh = true; h.dirtySize = 2;
    render(<UpdatePrompt />);
    const btn = screen.getByRole('button', { name: 'Reload' });
    expect(btn).toBeDisabled();
    expect(screen.getByText('Save your changes first, then reload.')).toBeInTheDocument();
    fireEvent.click(btn);
    expect(h.updateServiceWorker).not.toHaveBeenCalled();
  });
});

// t/1491 (t/1487): on Home the prompt is a compact chip portaled into the status strip's slot.
describe('UpdatePrompt chip in the Home strip (t/1491)', () => {
  const addSlot = () => { const el = document.createElement('span'); el.id = 'home-update-slot'; document.body.appendChild(el); return el; };
  afterEach(() => { document.getElementById('home-update-slot')?.remove(); });

  it('with the slot present and a version waiting, it renders the chip inside the slot and no toast', () => {
    const slot = addSlot();
    h.needRefresh = true;
    render(<UpdatePrompt />);
    expect(slot.textContent).toContain('New version');
    expect(slot.querySelector('button')).toHaveTextContent('Reload');
    expect(screen.queryByText('A new version is available.')).toBeNull();
  });

  it('the chip Reload activates the new version and records it', () => {
    addSlot();
    h.needRefresh = true;
    render(<UpdatePrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(h.updateServiceWorker).toHaveBeenCalledWith(true);
  });

  it('the chip never reloads over unsaved edits: Reload is disabled', () => {
    addSlot();
    h.needRefresh = true; h.dirtySize = 1;
    render(<UpdatePrompt />);
    const btn = screen.getByRole('button', { name: 'Reload' });
    expect(btn).toBeDisabled();
    fireEvent.click(btn);
    expect(h.updateServiceWorker).not.toHaveBeenCalled();
  });

  it('with no slot (any other page) it is the floating toast as before', () => {
    h.needRefresh = true;
    render(<UpdatePrompt />);
    expect(screen.getByText('A new version is available.')).toBeInTheDocument();
  });

  it('with the slot present and nothing waiting, nothing is rendered', () => {
    const slot = addSlot();
    render(<UpdatePrompt />);
    expect(slot.textContent).toBe('');
  });
});

// t/1988 (TL ruling): silent update for ANONYMOUS hidden or idle tabs only; signed-in keeps the prompt.
describe('silent update for anonymous viewers (t/1988)', () => {
  const idle = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(10 * 60_000 + 2_000); }); };

  it('an anonymous viewer on a hidden tab with a waiting version updates and reloads at once', async () => {
    const { setViewerAnonymous } = await import('../../lib/pollGate');
    h.needRefresh = true; setVisibility('hidden');
    setViewerAnonymous(true);
    render(<UpdatePrompt />);
    expect(h.updateServiceWorker).toHaveBeenCalledWith(true);
    expect(h.updateServiceWorker).toHaveBeenCalledTimes(1);
  });

  it('a visible anonymous tab in active use is not reloaded; it updates when the tab is hidden', async () => {
    const { setViewerAnonymous } = await import('../../lib/pollGate');
    h.needRefresh = true; setVisibility('visible');
    setViewerAnonymous(true);
    render(<UpdatePrompt />);
    expect(h.updateServiceWorker).not.toHaveBeenCalled();
    act(() => { setVisibility('hidden'); });
    expect(h.updateServiceWorker).toHaveBeenCalledTimes(1);
  });

  it('a visible anonymous tab with no input for 10 minutes updates once', async () => {
    const { setViewerAnonymous } = await import('../../lib/pollGate');
    h.needRefresh = true; setVisibility('visible');
    setViewerAnonymous(true);
    render(<UpdatePrompt />);
    expect(h.updateServiceWorker).not.toHaveBeenCalled();
    await idle();
    expect(h.updateServiceWorker).toHaveBeenCalledTimes(1);
  });

  it('a signed-in viewer (anonymity not set) on a hidden tab gets the prompt only, no reload', async () => {
    h.needRefresh = true; setVisibility('hidden');
    render(<UpdatePrompt />);
    await idle();
    expect(h.updateServiceWorker).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
  });

  it('never silently reloads over unsaved edits', async () => {
    const { setViewerAnonymous } = await import('../../lib/pollGate');
    h.needRefresh = true; h.dirtySize = 2; setVisibility('hidden');
    setViewerAnonymous(true);
    render(<UpdatePrompt />);
    await idle();
    expect(h.updateServiceWorker).not.toHaveBeenCalled();
  });

  it('nothing waiting means no silent update', async () => {
    const { setViewerAnonymous } = await import('../../lib/pollGate');
    h.needRefresh = false; setVisibility('hidden');
    setViewerAnonymous(true);
    render(<UpdatePrompt />);
    await idle();
    expect(h.updateServiceWorker).not.toHaveBeenCalled();
  });
});

// t/1994 (Design): the silent reload keeps the reader's place.
describe('scroll position across the silent reload (t/1994)', () => {
  it('restore is started once when the prompt mounts', () => {
    render(<UpdatePrompt />);
    expect(h.restoreScroll).toHaveBeenCalledTimes(1);
  });

  it('the scroll position is saved once, BEFORE the silent update', async () => {
    const { setViewerAnonymous } = await import('../../lib/pollGate');
    h.needRefresh = true; setVisibility('hidden');
    setViewerAnonymous(true);
    render(<UpdatePrompt />);
    expect(h.saveScroll).toHaveBeenCalledTimes(1);
    expect(h.updateServiceWorker).toHaveBeenCalledTimes(1);
    expect(h.saveScroll.mock.invocationCallOrder[0]).toBeLessThan(h.updateServiceWorker.mock.invocationCallOrder[0]);
  });

  it('nothing is saved when anonymity is unknown (the prompt only)', () => {
    h.needRefresh = true; setVisibility('hidden');
    render(<UpdatePrompt />);
    expect(h.saveScroll).not.toHaveBeenCalled();
    expect(h.updateServiceWorker).not.toHaveBeenCalled();
  });

  it('nothing is saved over unsaved edits, even for an anonymous hidden tab', async () => {
    const { setViewerAnonymous } = await import('../../lib/pollGate');
    h.needRefresh = true; h.dirtySize = 1; setVisibility('hidden');
    setViewerAnonymous(true);
    render(<UpdatePrompt />);
    expect(h.saveScroll).not.toHaveBeenCalled();
    expect(h.updateServiceWorker).not.toHaveBeenCalled();
  });
});
