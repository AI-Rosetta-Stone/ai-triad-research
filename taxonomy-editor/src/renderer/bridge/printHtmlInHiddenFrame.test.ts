// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2487: the web chat PDF prints from a hidden iframe (no blank "about:blank" window), the page title is the chat's title while the dialog is up,
// and the page is put back and the frame removed afterwards.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
import { printHtmlInHiddenFrame } from './printHtmlInHiddenFrame';

beforeEach(() => { vi.useFakeTimers(); document.title = 'AI Rosetta Stone'; document.body.innerHTML = ''; });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('printHtmlInHiddenFrame', () => {
  it('writes the document into a hidden iframe, titles the page, prints, then restores and removes the frame', () => {
    const print = vi.fn();
    const spy = vi.spyOn(HTMLIFrameElement.prototype, 'contentWindow', 'get');
    printHtmlInHiddenFrame('<!doctype html><html><head><title>My chat</title></head><body><p>hello</p></body></html>', 'My chat');
    const frame = document.querySelector('iframe')!;
    expect(frame.getAttribute('aria-hidden')).toBe('true');
    expect(frame.contentDocument?.body.textContent).toContain('hello');
    expect(document.title).toBe('My chat');
    // jsdom has no print(): give the frame's window one, then let the timer fire
    const win = frame.contentWindow as Window & { print: () => void };
    win.print = print; spy.mockRestore();
    vi.advanceTimersByTime(60);
    expect(print).toHaveBeenCalledTimes(1);
    win.dispatchEvent(new Event('afterprint'));
    expect(document.title).toBe('AI Rosetta Stone');
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('puts the page back after a minute even when afterprint never fires', () => {
    printHtmlInHiddenFrame('<html><body>x</body></html>', 'T');
    (document.querySelector('iframe')!.contentWindow as Window & { print: () => void }).print = vi.fn();
    vi.advanceTimersByTime(60_001);
    expect(document.title).toBe('AI Rosetta Stone');
    expect(document.querySelector('iframe')).toBeNull();
  });
});
