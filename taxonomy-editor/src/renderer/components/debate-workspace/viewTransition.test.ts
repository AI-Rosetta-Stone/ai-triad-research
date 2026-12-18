// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2522 (Design t/2522): when a view switch animates, and when it is an instant swap.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
const { record } = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));

import { runViewTransition, viewDirection } from './viewTransition';

type Doc = { startViewTransition?: (cb: () => void) => { finished: Promise<unknown> } };
const doc = document as unknown as Doc;
const mockMotion = (reduce: boolean) => vi.spyOn(window, 'matchMedia').mockImplementation(() => ({ matches: reduce }) as MediaQueryList);

let finish: () => void;
beforeEach(() => { mockMotion(false); });
afterEach(() => { delete doc.startViewTransition; vi.restoreAllMocks(); });

function installApi() {
  const calls: string[] = [];
  doc.startViewTransition = vi.fn((cb: () => void) => {
    calls.push('start');
    cb();
    return { finished: new Promise<void>(r => { finish = r; }) };
  });
  return calls;
}

describe('viewDirection', () => {
  it('forward in DEBATE_VIEWS order is +1, backward is -1', () => {
    expect(viewDirection('report', 'transcript')).toBe(1);
    expect(viewDirection('how', 'brief')).toBe(-1);
  });
});

describe('runViewTransition', () => {
  it('when startViewTransition throws, the switch still happens, once, the state is cleared and a WARN is recorded', () => {
    record.mockClear();
    doc.startViewTransition = vi.fn(() => { throw new Error('InvalidStateError'); });
    const apply = vi.fn();
    expect(() => runViewTransition('report', 'brief', apply)).not.toThrow();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(document.documentElement.hasAttribute('data-debate-vt')).toBe(false);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ type: 'system.error', level: 'warn', component: 'debate-view-transition' }));
    // and the next switch is not stuck behind a transition that never ran
    const apply2 = vi.fn();
    installApi();
    runViewTransition('brief', 'transcript', apply2);
    expect(apply2).toHaveBeenCalledTimes(1);
    expect(doc.startViewTransition).toHaveBeenCalledTimes(1);
    finish();
  });
  it('without the API the swap is instant', () => {
    const apply = vi.fn();
    runViewTransition('report', 'brief', apply);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(document.documentElement.hasAttribute('data-debate-vt')).toBe(false);
  });
  it('with reduced motion the swap is instant and no transition starts', () => {
    installApi();
    mockMotion(true);
    const apply = vi.fn();
    runViewTransition('report', 'brief', apply);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(doc.startViewTransition).not.toHaveBeenCalled();
  });
  it('the same view never animates', () => {
    installApi();
    const apply = vi.fn();
    runViewTransition('brief', 'brief', apply);
    expect(doc.startViewTransition).not.toHaveBeenCalled();
  });
  it('animates a switch: the apply runs inside the transition, the direction is set, and both clear when it finishes', async () => {
    installApi();
    const apply = vi.fn();
    runViewTransition('brief', 'report', apply);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(document.documentElement.getAttribute('data-debate-vt')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--debate-vt-dir')).toBe('-1');
    finish();
    await Promise.resolve(); await Promise.resolve();
    expect(document.documentElement.hasAttribute('data-debate-vt')).toBe(false);
    expect(document.documentElement.style.getPropertyValue('--debate-vt-dir')).toBe('');
  });
  it('a switch while a transition is running swaps instantly', async () => {
    installApi();
    runViewTransition('brief', 'transcript', vi.fn());
    const apply2 = vi.fn();
    runViewTransition('transcript', 'terms', apply2);
    expect(doc.startViewTransition).toHaveBeenCalledTimes(1);
    expect(apply2).toHaveBeenCalledTimes(1);
    finish();
    await Promise.resolve(); await Promise.resolve();
  });
});

describe('a second switch during a running transition (TL review of #7837)', () => {
  it('switch A, then switch B before A\'s deferred callback runs: B wins, A\'s late callback does not put the older view back', () => {
    let aCallback: () => void = () => {};
    let resolveFinished: () => void = () => {};
    const skip = vi.fn();
    doc.startViewTransition = vi.fn((cb: () => void) => {
      aCallback = cb; // the browser runs this later, after it has captured the old view
      return { finished: new Promise<void>(r => { resolveFinished = r; }), skipTransition: skip } as { finished: Promise<unknown> };
    });
    let shown = 'report';
    runViewTransition('report', 'brief', () => { shown = 'brief'; });
    expect(shown).toBe('report'); // A has not applied yet
    runViewTransition('brief', 'transcript', () => { shown = 'transcript'; });
    expect(shown).toBe('transcript'); // B applies at once, no animation
    expect(skip).toHaveBeenCalledTimes(1); // and the running transition is ended
    aCallback(); // A's callback finally runs
    expect(shown).toBe('transcript'); // it must not undo B
    resolveFinished();
  });

  it('the next switch after that one animates again (the state was cleared)', async () => {
    let finishedResolve: () => void = () => {};
    doc.startViewTransition = vi.fn((cb: () => void) => { cb(); return { finished: new Promise<void>(r => { finishedResolve = r; }) }; });
    const apply = vi.fn();
    runViewTransition('report', 'brief', apply);
    finishedResolve();
    await Promise.resolve();
    await Promise.resolve();
    const apply2 = vi.fn();
    runViewTransition('brief', 'how', apply2);
    expect(doc.startViewTransition).toHaveBeenCalledTimes(2);
    finishedResolve();
  });
});
