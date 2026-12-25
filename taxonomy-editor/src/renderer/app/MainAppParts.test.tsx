// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { renderWithTopic } from '../topic/testing';

vi.mock('../components/settings/FirstRunDialog', () => ({ FirstRunDialog: ({ dataRoot }: { dataRoot: string }) => <div>first-run-dialog:{dataRoot}</div> }));
vi.mock('../components/shared/DeploymentErrorScreen', () => ({ DeploymentErrorScreen: ({ dataRoot }: { dataRoot: string }) => <div>deployment-error:{dataRoot}</div> }));
vi.mock('../components/shared/StartupProgressScreen', () => ({ StartupProgressScreen: ({ status }: { status: { state: string } }) => <div>startup-progress:{status.state}</div> }));

import { FirstRunGate, LoadingScreen, BackgroundLoadingBanner, DataUpdateBanner } from './MainAppParts';
import type { DataUpdates } from './useDataUpdates';
import type { FirstRun } from './useFirstRun';

afterEach(() => { cleanup(); vi.unstubAllEnvs(); });

const firstRun = (over: Partial<FirstRun> = {}): FirstRun => ({
  showFirstRun: true, dataRoot: '', copyStatus: null, handleFirstRunComplete: vi.fn(), handleFirstRunSkip: vi.fn(), ...over,
});

describe('FirstRunGate', () => {
  it('desktop (not web): the first-run dialog, even with a data root', () => {
    vi.stubEnv('VITE_TARGET', 'electron');
    renderWithTopic(<FirstRunGate firstRun={firstRun({ dataRoot: '/data' })} />);
    expect(screen.getByText('first-run-dialog:/data')).toBeTruthy();
  });
  it('web without a data root: the first-run dialog', () => {
    vi.stubEnv('VITE_TARGET', 'web');
    renderWithTopic(<FirstRunGate firstRun={firstRun()} />);
    expect(screen.getByText('first-run-dialog:')).toBeTruthy();
  });
  it('web with a data root and no copy status: the deployment error', () => {
    vi.stubEnv('VITE_TARGET', 'web');
    renderWithTopic(<FirstRunGate firstRun={firstRun({ dataRoot: '/data' })} />);
    expect(screen.getByText('deployment-error:/data')).toBeTruthy();
  });
  it('web with a copy running: the progress screen; complete or unknown: the deployment error', () => {
    vi.stubEnv('VITE_TARGET', 'web');
    const { unmount } = renderWithTopic(<FirstRunGate firstRun={firstRun({ dataRoot: '/d', copyStatus: { state: 'copying' } })} />);
    expect(screen.getByText('startup-progress:copying')).toBeTruthy();
    unmount();
    for (const state of ['complete', 'unknown']) {
      const r = renderWithTopic(<FirstRunGate firstRun={firstRun({ dataRoot: '/d', copyStatus: { state } })} />);
      expect(screen.getByText('deployment-error:/d')).toBeTruthy();
      r.unmount();
    }
  });
});

describe('LoadingScreen / BackgroundLoadingBanner', () => {
  it('shows the bar and Loading... until the first perspective has loaded, then Initializing...', () => {
    const { container, rerender } = renderWithTopic(<LoadingScreen progress={{ completed: [], total: 3 }} />);
    expect(screen.getByText('Loading Accelerationist Perspective...')).toBeTruthy();
    expect(screen.getByText('Loading...')).toBeTruthy();
    expect((container.querySelector('.loading-bar-fill') as HTMLElement).style.width).toBe('0%');
    rerender(<LoadingScreen progress={{ completed: ['a'], total: 3 }} />);
    expect(screen.getByText('Initializing...')).toBeTruthy();
    expect((container.querySelector('.loading-bar-fill') as HTMLElement).style.width).toBe('33%');
  });
  it('no bar when nothing is expected', () => {
    const { container } = renderWithTopic(<LoadingScreen progress={{ completed: [], total: 0 }} />);
    expect(container.querySelector('.loading-bar-track')).toBeNull();
  });
  it('the background banner counts completed of total', () => {
    render(<BackgroundLoadingBanner progress={{ completed: ['a', 'b'], total: 3 }} />);
    expect(screen.getByText('Loading remaining Perspectives... (2 of 3)')).toBeTruthy();
  });
});

const updates = (over: Partial<DataUpdates> = {}): DataUpdates => ({
  dataUpdate: { available: true, behindCount: 2, aheadCount: 0, diverged: false },
  pulling: false, pullResult: null, changedFiles: null, showFiles: false, loadingFiles: false,
  handlePullUpdates: vi.fn(), handleShowFiles: vi.fn(), handleViewDiff: vi.fn(), dismissUpdate: vi.fn(), ...over,
});

describe('DataUpdateBanner', () => {
  it('renders nothing without an update', () => {
    const { container } = render(<DataUpdateBanner updates={updates({ dataUpdate: null })} />);
    expect(container.firstChild).toBeNull();
  });
  it('summary, button labels and the three actions', () => {
    const u = updates();
    render(<DataUpdateBanner updates={u} />);
    expect(screen.getByText('2 data updates available')).toBeTruthy();
    fireEvent.click(screen.getByText('Show Files'));
    fireEvent.click(screen.getByText('Download'));
    fireEvent.click(screen.getByText('×'));
    expect(u.handleShowFiles).toHaveBeenCalledTimes(1);
    expect(u.handlePullUpdates).toHaveBeenCalledTimes(1);
    expect(u.dismissUpdate).toHaveBeenCalledTimes(1);
  });
  it('button states: Loading..., Hide Files, Updating... (Download disabled)', () => {
    const { rerender } = render(<DataUpdateBanner updates={updates({ loadingFiles: true })} />);
    expect((screen.getByText('Loading...') as HTMLButtonElement).disabled).toBe(true);
    rerender(<DataUpdateBanner updates={updates({ showFiles: true })} />);
    expect(screen.getByText('Hide Files')).toBeTruthy();
    rerender(<DataUpdateBanner updates={updates({ pulling: true })} />);
    expect((screen.getByText('Updating...') as HTMLButtonElement).disabled).toBe(true);
  });
  it('the pull result line is success- or error-classed', () => {
    const { rerender } = render(<DataUpdateBanner updates={updates({ pullResult: 'Updated successfully. Reloading...' })} />);
    expect(screen.getByText('Updated successfully. Reloading...').className).toContain('success');
    rerender(<DataUpdateBanner updates={updates({ pullResult: 'Update failed: x' })} />);
    expect(screen.getByText('Update failed: x').className).toContain('error');
  });
  it('the changed-files list shows badges and paths, and View Diff passes the path (only when shown and loaded)', () => {
    const u = updates({ showFiles: true, changedFiles: [{ path: 'a.json', status: 'M' }, { path: 'b.json', status: 'A' }, { path: 'c.json', status: 'D' }] });
    const { rerender } = render(<DataUpdateBanner updates={u} />);
    expect(screen.getByText('3 files changed:')).toBeTruthy();
    expect(screen.getByText('MOD')).toBeTruthy();
    expect(screen.getByText('ADD')).toBeTruthy();
    expect(screen.getByText('DEL')).toBeTruthy();
    fireEvent.click(screen.getAllByText('View Diff')[1]);
    expect(u.handleViewDiff).toHaveBeenCalledWith('b.json');
    rerender(<DataUpdateBanner updates={updates({ showFiles: false, changedFiles: u.changedFiles })} />);
    expect(screen.queryByText('3 files changed:')).toBeNull();
    rerender(<DataUpdateBanner updates={updates({ showFiles: true, changedFiles: null })} />);
    expect(screen.queryByText(/files? changed:/)).toBeNull();
  });
  it('one file reads "1 file changed:"', () => {
    render(<DataUpdateBanner updates={updates({ showFiles: true, changedFiles: [{ path: 'a.json', status: 'M' }] })} />);
    expect(screen.getByText('1 file changed:')).toBeTruthy();
  });
});
