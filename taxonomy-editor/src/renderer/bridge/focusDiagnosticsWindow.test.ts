// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// focusDiagnosticsWindow (t/4642) — brings an already-open diagnostics surface to the front.
// Covers the three bridge-contract arms (focused / not-open / inline) in both builds, plus the
// closed-reference arm that motivated the ticket (a stale Window reference whose tab was closed).
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => undefined }));

describe('web-bridge focusDiagnosticsWindow', () => {
  let openSpy: ReturnType<typeof vi.spyOn>;
  let innerWidthSpy: ReturnType<typeof vi.spyOn>;

  // t/1546: the first `await import('./web-bridge')` pays the cold transform of the whole bridge graph. Inside the first test that cost counted
  // against its 5 s timeout, and under a loaded pre-push run (many workers, vitest-lock waits) it overran: that test, and only that one, failed
  // (reproduced with --testTimeout=400). Paying it once in a hook with its own budget leaves each test only the warm re-evaluation.
  beforeAll(async () => { await import('./web-bridge'); }, 120_000);

  beforeEach(() => {
    vi.resetModules();
    window.location.hash = '';
    innerWidthSpy = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1920);
  });

  afterEach(() => {
    openSpy?.mockRestore();
    innerWidthSpy.mockRestore();
    window.location.hash = '';
  });

  it('returns not-open when the window was never opened', async () => {
    const { api } = await import('./web-bridge');
    expect(await api.focusDiagnosticsWindow()).toBe('not-open');
  });

  it('returns focused and calls .focus() on the kept reference after opening', async () => {
    const focusFn = vi.fn();
    openSpy = vi.spyOn(window, 'open').mockImplementation(() => ({ closed: false, focus: focusFn }) as unknown as Window);
    const { api } = await import('./web-bridge');
    expect(await api.openDiagnosticsWindow()).toBe('popout'); // t/4648
    expect(await api.focusDiagnosticsWindow()).toBe('focused');
    expect(focusFn).toHaveBeenCalledTimes(1);
  });

  // t/4648: diagPopoutOpen conflated a real popout with the narrow-window drawer, since
  // openDiagnosticsWindow resolved void either way. It now reports which path it took.
  it('t/4648: openDiagnosticsWindow resolves inline on a narrow window, without opening anything', async () => {
    innerWidthSpy.mockReturnValue(800);
    openSpy = vi.spyOn(window, 'open');
    const { api } = await import('./web-bridge');
    expect(await api.openDiagnosticsWindow()).toBe('inline');
    expect(openSpy).not.toHaveBeenCalled();
  });

  it('returns not-open when the kept reference points at a closed window (t/4642 motivating case)', async () => {
    openSpy = vi.spyOn(window, 'open').mockImplementation(() => ({ closed: true, focus: vi.fn() }) as unknown as Window);
    const { api } = await import('./web-bridge');
    await api.openDiagnosticsWindow();
    expect(await api.focusDiagnosticsWindow()).toBe('not-open');
  });

  it('returns inline on a narrow main window without opening anything', async () => {
    innerWidthSpy.mockReturnValue(800);
    openSpy = vi.spyOn(window, 'open');
    const { api } = await import('./web-bridge');
    expect(await api.focusDiagnosticsWindow()).toBe('inline');
    expect(openSpy).not.toHaveBeenCalled();
  });

  it('is never inline inside a debate popout, even when narrow', async () => {
    innerWidthSpy.mockReturnValue(800);
    window.location.hash = '#debate-window?id=abc';
    const { api } = await import('./web-bridge');
    expect(await api.focusDiagnosticsWindow()).toBe('not-open');
  });
});

describe('electron-bridge focusDiagnosticsWindow', () => {
  let innerWidthSpy: ReturnType<typeof vi.spyOn>;
  const focusDiagnosticsWindowMock = vi.fn();

  beforeEach(() => {
    vi.resetModules();
    window.location.hash = '';
    innerWidthSpy = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1920);
    focusDiagnosticsWindowMock.mockReset().mockResolvedValue('focused');
    (window as unknown as { electronAPI: Record<string, unknown> }).electronAPI = {
      focusDiagnosticsWindow: focusDiagnosticsWindowMock,
    };
  });

  afterEach(() => {
    innerWidthSpy.mockRestore();
    window.location.hash = '';
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  });

  // t/4642/t/4663: delegates to the real 'focus-diagnostics-window' IPC handler now that
  // ElectronMain's handler + preload exposure have landed.
  it('delegates to window.electronAPI.focusDiagnosticsWindow on a wide window, and returns its result', async () => {
    const { api } = await import('./electron-bridge');
    expect(await api.focusDiagnosticsWindow()).toBe('focused');
    expect(focusDiagnosticsWindowMock).toHaveBeenCalledTimes(1);
  });

  it('propagates not-open from the IPC call unchanged', async () => {
    focusDiagnosticsWindowMock.mockResolvedValue('not-open');
    const { api } = await import('./electron-bridge');
    expect(await api.focusDiagnosticsWindow()).toBe('not-open');
  });

  it('returns inline on a narrow main window without calling the IPC handler', async () => {
    innerWidthSpy.mockReturnValue(800);
    const { api } = await import('./electron-bridge');
    expect(await api.focusDiagnosticsWindow()).toBe('inline');
    expect(focusDiagnosticsWindowMock).not.toHaveBeenCalled();
  });

  // t/4648: same report-which-path-was-taken fix as the web bridge.
  it('t/4648: openDiagnosticsWindow resolves inline on a narrow window, without an IPC call', async () => {
    innerWidthSpy.mockReturnValue(800);
    const { api } = await import('./electron-bridge');
    expect(await api.openDiagnosticsWindow()).toBe('inline');
  });
});
