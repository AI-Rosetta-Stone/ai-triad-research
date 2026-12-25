// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1581 (RefactorerComplex mutation gate on MainAppParts.tsx): the class names, titles and tooltip text the stylesheet and the
// screen readers depend on. The behaviour tests in MainAppParts.test.tsx assert text and clicks; these pin the markup.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { renderWithTopic } from '../topic/testing';

vi.mock('../components/settings/FirstRunDialog', () => ({ FirstRunDialog: () => null }));
vi.mock('../components/shared/DeploymentErrorScreen', () => ({ DeploymentErrorScreen: () => null }));
vi.mock('../components/shared/StartupProgressScreen', () => ({ StartupProgressScreen: () => null }));

import { LoadingScreen, BackgroundLoadingBanner, DataUpdateBanner } from './MainAppParts';
import type { DataUpdates } from './useDataUpdates';

afterEach(cleanup);

const updates = (over: Partial<DataUpdates> = {}): DataUpdates => ({
  dataUpdate: { available: true, behindCount: 2, aheadCount: 0, diverged: false },
  pulling: false, pullResult: null, changedFiles: null, showFiles: false, loadingFiles: false,
  handlePullUpdates: vi.fn(), handleShowFiles: vi.fn(), handleViewDiff: vi.fn(), dismissUpdate: vi.fn(), ...over,
});

describe('MainAppParts markup (t/1581)', () => {
  it('the loading screen detail line carries the loading-detail class', () => {
    const { container } = renderWithTopic(<LoadingScreen progress={{ completed: [], total: 3 }} />);
    expect(screen.getByText('Loading...').className).toBe('loading-detail');
    expect(container.querySelector('.loading-bar-track .loading-bar-fill')).not.toBeNull();
  });

  it('the background banner: banner, bar and text classes', () => {
    const { container } = render(<BackgroundLoadingBanner progress={{ completed: ['a'], total: 4 }} />);
    expect(container.querySelector('div.background-loading-banner')).not.toBeNull();
    expect(container.querySelector('.background-loading-banner > .background-loading-bar')).not.toBeNull();
    const text = container.querySelector('.background-loading-banner > span.background-loading-text');
    expect(text?.textContent).toBe('Loading remaining Perspectives... (1 of 4)');
  });

  it('the data-update banner: root class, the public-repository tooltip, the summary class, three button classes', () => {
    const { container } = render(<DataUpdateBanner updates={updates()} />);
    const root = container.querySelector('div.data-update-banner') as HTMLElement;
    expect(root).not.toBeNull();
    expect(root.getAttribute('title')).toBe(
      "The taxonomy data is hosted in a public GitHub repository. This banner appears when new commits are available that your local copy doesn't have yet.",
    );
    expect(container.querySelector('.data-update-banner > span.data-update-text')?.textContent).toBe('2 data updates available');
    const buttons = container.querySelectorAll('button.btn.btn-sm.data-update-btn');
    expect(buttons).toHaveLength(2);
    expect(buttons[0].className).toBe('btn btn-sm data-update-btn');
    expect(buttons[1].className).toBe('btn btn-sm data-update-btn');
    expect(container.querySelector('button.data-update-dismiss')?.getAttribute('title')).toContain('Dismiss this notification');
  });

  it('the changed-files list: wrapper, row, status badge classes and the per-file View Diff title', () => {
    const { container } = render(<DataUpdateBanner updates={updates({ showFiles: true, changedFiles: [{ path: 'a.json', status: 'M' }] })} />);
    expect(container.querySelector('.data-update-banner > div.data-update-files')).not.toBeNull();
    const row = container.querySelector('.data-update-files .data-update-file-row');
    expect(row).not.toBeNull();
    expect(row!.querySelector('.data-update-file-status-M')).not.toBeNull();
    expect(row!.querySelector('.data-update-file-path')?.textContent).toBe('a.json');
    expect(screen.getByText('View Diff').getAttribute('title')).toBe('View changes in a.json');
  });

  it('the pull result line has the data-update-result class plus its outcome class', () => {
    const { container, rerender } = render(<DataUpdateBanner updates={updates({ pullResult: 'Updated successfully. Reloading...' })} />);
    expect(container.querySelector('span.data-update-result.success')).not.toBeNull();
    rerender(<DataUpdateBanner updates={updates({ pullResult: 'Update failed: x' })} />);
    expect(container.querySelector('span.data-update-result.error')).not.toBeNull();
    expect(container.querySelector('span.data-update-result.success')).toBeNull();
  });
});
