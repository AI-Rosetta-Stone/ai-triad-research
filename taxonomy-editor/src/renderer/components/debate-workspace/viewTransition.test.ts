// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2522 (Design t/2522): when a view switch animates, and when it is an instant swap.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
const { record } = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));

import { runViewTransition, viewDirection, afterViewTransition } from './viewTransition';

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

  it('a skipped transition rejects ready; that rejection is handled (no unhandled AbortError)', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      let rejectReady: (e: unknown) => void = () => {};
      let endFirst: () => void = () => {};
      doc.startViewTransition = vi.fn(() => ({
        finished: new Promise<void>(r => { endFirst = r; }),
        ready: new Promise<void>((_, rej) => { rejectReady = rej; }),
        skipTransition: () => rejectReady(new DOMException('Transition was skipped', 'AbortError')),
      }) as { finished: Promise<unknown> });
      runViewTransition('report', 'brief', vi.fn());
      runViewTransition('brief', 'transcript', vi.fn()); // ends the running one: its ready rejects
      await new Promise(r => setTimeout(r, 20));
      expect(unhandled).not.toHaveBeenCalled();
      endFirst(); // let the module's running flag clear for the next test
      await new Promise(r => setTimeout(r, 0));
    } finally { process.off('unhandledRejection', unhandled); }
  });

  it('a transition aborted because the document went hidden rejects ready and updateCallbackDone with InvalidStateError: no unhandled rejection, and the view still changes (t/2606)', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const err = () => new DOMException('Transition was aborted because of invalid state. Document hidden', 'InvalidStateError');
      let endIt: () => void = () => {};
      doc.startViewTransition = vi.fn((cb: () => void) => {
        cb();
        return { finished: new Promise<void>(r => { endIt = r; }), ready: Promise.reject(err()), updateCallbackDone: Promise.reject(err()) } as { finished: Promise<unknown> };
      });
      const apply = vi.fn();
      record.mockClear();
      runViewTransition('report', 'brief', apply);
      await new Promise(r => setTimeout(r, 20));
      expect(apply).toHaveBeenCalledTimes(1);
      expect(unhandled).not.toHaveBeenCalled();
      expect(record).not.toHaveBeenCalled(); // an expected abort is not logged (t/2608)
      endIt();
      await new Promise(r => setTimeout(r, 0));
    } finally { process.off('unhandledRejection', unhandled); }
  });

  it('t/2608: any other rejection of updateCallbackDone means the view update failed: a WARN naming the error is recorded, and it is not an unhandled rejection', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      record.mockClear();
      doc.startViewTransition = vi.fn((cb: () => void) => {
        cb();
        return { finished: new Promise<void>(r => r()), ready: Promise.resolve(), updateCallbackDone: Promise.reject(new TypeError('apply blew up')) } as { finished: Promise<unknown> };
      });
      runViewTransition('report', 'brief', vi.fn());
      await new Promise(r => setTimeout(r, 20));
      expect(record).toHaveBeenCalledWith(expect.objectContaining({ type: 'system.error', level: 'warn', component: 'debate-view-transition', error: expect.objectContaining({ name: 'TypeError', message: expect.stringContaining('apply blew up') }) }));
      expect(unhandled).not.toHaveBeenCalled();
    } finally { process.off('unhandledRejection', unhandled); }
  });

  it.each(['InvalidStateError', 'AbortError'])('t/2628: a %s rejection of updateCallbackDone alone is an expected abort: silent, no WARN, no unhandled rejection', async (name) => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      record.mockClear();
      doc.startViewTransition = vi.fn((cb: () => void) => {
        cb();
        return { finished: new Promise<void>(r => r()), ready: Promise.resolve(), updateCallbackDone: Promise.reject(new DOMException('aborted', name)) } as { finished: Promise<unknown> };
      });
      runViewTransition('report', 'brief', vi.fn());
      await new Promise(r => setTimeout(r, 20));
      expect(record).not.toHaveBeenCalled();
      expect(unhandled).not.toHaveBeenCalled();
    } finally { process.off('unhandledRejection', unhandled); }
  });

  it('a hidden document gets the switch without a transition at all (t/2606)', () => {
    installApi();
    const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const apply = vi.fn();
    runViewTransition('report', 'brief', apply);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(doc.startViewTransition).not.toHaveBeenCalled();
    expect(document.documentElement.hasAttribute('data-debate-vt')).toBe(false);
    vis.mockRestore();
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

// t/2582 (PI): the L1 view switch is the statement panel's flip (StatementCard.css card-flip-h, 350 ms), not the old 24px slide.
import { readFileSync } from 'fs';
import { join } from 'path';
// The CSS text is read from disk: a `?raw` import of a .css file is processed (and empty) under vitest.
const css = readFileSync(join(__dirname, 'viewTransition.css'), 'utf-8');
const statementCss = readFileSync(join(__dirname, 'StatementCard.css'), 'utf-8');

describe('the flip keyframes and the reduced-motion path (t/2582)', () => {
  it('the old view turns out over the first half and the new one turns in over the second, 350 ms in all, like card-flip-h', () => {
    expect(css).toMatch(/::view-transition-old\(debate-main\) \{ animation: debate-vt-flip-out 175ms ease-in-out both; \}/);
    expect(css).toMatch(/::view-transition-new\(debate-main\) \{ animation: debate-vt-flip-in 175ms ease-in-out 175ms both; \}/);
    expect(css).toMatch(/@keyframes debate-vt-flip-out \{ from \{ transform: rotateY\(0deg\); opacity: 1; \} to \{ transform: rotateY\(90deg\); opacity: 0; \} \}/);
    expect(css).toMatch(/@keyframes debate-vt-flip-in \{ from \{ transform: rotateY\(-90deg\); opacity: 0; \} to \{ transform: rotateY\(0deg\); opacity: 1; \} \}/);
    // the statement panel's own flip is 350 ms ease-in-out rotating 0 -> 90 -> -90 -> 0, so the two match
    expect(statementCss).toMatch(/animation: card-flip-h 350ms ease-in-out/);
    expect(statementCss).toMatch(/49%\s*\{ transform: rotateY\(90deg\)/);
  });
  it('the old slide is gone', () => {
    expect(css).not.toMatch(/translateX|debate-vt-slide-out|debate-vt-in\b/);
  });
  it('reduced motion removes both animations', () => {
    const block = /@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
    expect(block).toMatch(/view-transition-old\(debate-main\)/);
    expect(block).toMatch(/view-transition-new\(debate-main\)/);
    expect(block).toMatch(/animation: none/);
  });
});

describe('afterViewTransition (t/2609)', () => {
  it('runs now when no transition is running, and after the running one has finished otherwise', async () => {
    const now = vi.fn();
    afterViewTransition(now);
    expect(now).toHaveBeenCalledTimes(1);
    installApi();
    runViewTransition('report', 'transcript', () => undefined);
    const later = vi.fn();
    afterViewTransition(later);
    expect(later).not.toHaveBeenCalled();
    finish();
    await new Promise(r => setTimeout(r, 0));
    expect(later).toHaveBeenCalledTimes(1);
  });
  it('t/2648: runs even when the transition\'s finished promise rejects (a skip or an abort)', async () => {
    let reject: (e: unknown) => void = () => undefined;
    doc.startViewTransition = vi.fn((cb: () => void) => { cb(); return { finished: new Promise<void>((_, rej) => { reject = rej; }) }; });
    runViewTransition('report', 'transcript', () => undefined);
    const later = vi.fn();
    afterViewTransition(later);
    expect(later).not.toHaveBeenCalled();
    reject(Object.assign(new Error('skipped'), { name: 'AbortError' }));
    await new Promise(r => setTimeout(r, 0));
    expect(later).toHaveBeenCalledTimes(1);
  });
});
