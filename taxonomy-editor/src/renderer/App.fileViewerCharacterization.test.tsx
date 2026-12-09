// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';

const { api, recordError, diagnosticsCalled, harvestCalled, lazy } = vi.hoisted(() => ({
  lazy: { delayMs: 0 }, // how long every lazy chunk takes to resolve: 0 normally, slow in the harvest test (what a loaded hook run looks like)
  api: { getCliFileArg: vi.fn() },
  recordError: vi.fn(),
  diagnosticsCalled: vi.fn(),
  harvestCalled: vi.fn(),
}));

vi.mock('@bridge', () => ({
  api,
  isElectronMode: () => false,
  emitBriefTimeout: vi.fn(),
  emitBriefRetriesExhausted: vi.fn(),
  setActiveDebateId: vi.fn(),
}));
vi.mock('@lib/flight-recorder/index', () => ({
  getGlobalRecorder: () => ({ record: recordError }),
}));
vi.mock('./lib/clientConfig', () => ({ initClientConfig: vi.fn() }));
vi.mock('./lib/flightRecorderInit', () => ({ initFlightRecorder: vi.fn() }));
vi.mock('./lib/swEventListener', () => ({ initSwEventListener: vi.fn() }));
vi.mock('./lib/initAnalyticsSession', () => ({ initAnalyticsSession: vi.fn() }));
vi.mock('./hooks/useFeatureFlags', () => ({
  useFeatureFlagStore: { getState: () => ({ refresh: vi.fn() }) },
  useFlag: () => false,
}));
vi.mock('./hooks/useTheoryLinkHotkey', () => ({ useTheoryLinkHotkey: vi.fn() }));
vi.mock('./utils/recordingLazy', async () => {
  const React = await import('react');
  type Loader = Parameters<typeof React.lazy>[0];
  const slowLazy = (load: Loader) => React.lazy(() => load().then(async (m) => { if (lazy.delayMs > 0) await new Promise((r) => setTimeout(r, lazy.delayMs)); return m; }));
  return { recordingLazy: slowLazy };
});
vi.mock('./components/debate-diagnostics', () => ({
  DiagnosticsWindow: () => { diagnosticsCalled(); return 'diagnostics-view'; },
}));
vi.mock('./components/shared/HarvestDialog', () => ({
  HarvestDialog: () => { harvestCalled(); return null; },
}));

const { App } = await import('./App.js');

describe('App CLI file viewer characterization', () => {
  beforeEach(() => {
    api.getCliFileArg.mockReset();
    recordError.mockReset();
    diagnosticsCalled.mockReset();
    harvestCalled.mockReset();
    lazy.delayMs = 0;
    api.getCliFileArg.mockResolvedValue({ type: 'unknown', path: 'input.txt' });
    (window as unknown as { electronAPI?: unknown }).electronAPI = {};
    window.location.hash = '';
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as Record<string, unknown>).electronAPI;
    window.location.hash = '';
  });

  it('shows loading until the CLI file argument resolves, then prints the unrecognized payload', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    let resolveArg!: (value: { type: string; path: string; data: unknown }) => void;
    api.getCliFileArg.mockResolvedValueOnce({ type: 'unknown', path: 'input.txt', data: null });
    api.getCliFileArg.mockImplementationOnce(() => new Promise(resolve => { resolveArg = resolve; }));

    const { container } = render(<App />);
    expect(await screen.findByText('Loading file...')).toBeTruthy();
    expect(log).toHaveBeenCalledWith('[FileViewer] Requesting CLI file arg...');
    await act(async () => { resolveArg({ type: 'unknown', path: 'input.txt', data: { title: 'sample' } }); });
    expect(await screen.findByText('No file data found.')).toBeTruthy();
    expect(screen.getByText(/sample/)).toBeTruthy();
    expect(container.querySelector('.app-viewer-padding')).toBeTruthy();
    expect(container.querySelector('.app-viewer-pre')?.textContent).toContain('sample');
    expect(log).toHaveBeenCalledWith('[FileViewer] Got CLI arg:', {
      type: 'unknown', path: 'input.txt', hasData: true, dataKeys: ['title'],
    });
    expect(log).toHaveBeenCalledWith('[FileViewer] Render — loading:', false, 'fileArg:', 'unknown', 'hasData:', true);
  });

  it('renders the CLI argument error and source path', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    api.getCliFileArg.mockResolvedValue({ type: 'text', path: 'C:/docs/missing.txt', error: 'Access denied' });
    const { container } = render(<App />);
    expect(await screen.findByText(/Error loading file: Access denied/)).toBeTruthy();
    expect(screen.getByText(/Path: C:\/docs\/missing.txt/)).toBeTruthy();
    expect(container.querySelector('.app-viewer-error')).toBeTruthy();
    expect(log).toHaveBeenCalledWith('[FileViewer] Got CLI arg:', {
      type: 'text', path: 'C:/docs/missing.txt', hasData: false, dataKeys: [],
    });
  });

  it('renders diagnostics data through the file-viewer route', async () => {
    api.getCliFileArg.mockResolvedValue({ type: 'diagnostics', path: 'dump.json', data: { dumpId: 'd-17' } });
    render(<App />);
    expect(await screen.findByText('diagnostics-view')).toBeTruthy();
    expect(diagnosticsCalled).toHaveBeenCalledTimes(1);
    expect(api.getCliFileArg).toHaveBeenCalledTimes(2);
  });

  it('renders harvest counts and opens the harvest dialog', async () => {
    lazy.delayMs = 150; // t/1760: a slow chunk, as under the pre-push hook's parallel run; the title must not be taken for the dialog
    api.getCliFileArg.mockResolvedValue({
      type: 'harvest', path: 'harvest.json',
      data: { conflicts: [{}, {}], steelmans: [], verdicts: [{}], concepts: [{}, {}, {}] },
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { container } = render(<App />);
    expect(await screen.findByText('Harvest Review')).toBeTruthy();
    expect(screen.getByText(/2 conflicts/)).toBeTruthy();
    expect(screen.getByText(/0 steelmans/)).toBeTruthy();
    expect(screen.getByText(/1 verdicts/)).toBeTruthy();
    expect(screen.getByText(/3 concepts/)).toBeTruthy();
    expect(container.querySelector('.app-harvest-wrap')).toBeTruthy();
    expect(container.querySelector('.app-harvest-title')).toBeTruthy();
    expect(container.querySelector('.app-harvest-path')?.textContent).toBe('File: harvest.json');
    // The title renders outside Suspense; the dialog is a lazy chunk (recordingLazy), so it mounts when its import resolves, not when the title appears (t/1760).
    await waitFor(() => expect(harvestCalled).toHaveBeenCalledTimes(1));
    expect(log).toHaveBeenCalledWith('[FileViewer] Got CLI arg:', {
      type: 'harvest', path: 'harvest.json', hasData: true,
      dataKeys: ['conflicts', 'steelmans', 'verdicts', 'concepts'],
    });
    expect(log).toHaveBeenCalledWith('[FileViewer] Rendering harvest with data:', {
      conflicts: 2, steelmans: 0, verdicts: 1, concepts: 3,
    });
  });

  it('records the bridge error and falls back to serializing a null argument', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    api.getCliFileArg.mockResolvedValueOnce({ type: 'unknown', path: 'input.txt' });
    api.getCliFileArg.mockRejectedValueOnce(new TypeError('bridge failed'));
    const { container } = render(<App />);
    expect(await screen.findByText('No file data found.')).toBeTruthy();
    expect(screen.getByText('null')).toBeTruthy();
    expect(container.querySelector('.app-viewer-padding')).toBeTruthy();
    expect(container.querySelector('.app-viewer-pre')?.textContent).toBe('null');
    expect(log).toHaveBeenCalledWith('[FileViewer] Render — loading:', false, 'fileArg:', undefined, 'hasData:', false);
    expect(recordError).toHaveBeenCalledWith({
      type: 'system.error', component: 'FileViewer', level: 'error',
      message: 'getCliFileArg failed',
      error: { name: 'TypeError', message: 'TypeError: bridge failed' },
    });
  });
});
