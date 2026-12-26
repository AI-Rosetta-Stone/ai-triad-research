// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3341: Home offers the setup flow while a topic is in setup, and opens it.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';

const h = vi.hoisted(() => ({ flow: vi.fn(), pwsh: vi.fn(), open: vi.fn(), sourceOnly: vi.fn() }));
vi.mock('@bridge', () => ({
  api: {
    readTopicSetupFlow: h.flow,
    isPowerShellAvailable: h.pwsh,
    isTopicSetupSourceOnly: h.sourceOnly,
    openExternal: h.open,
    readTopicSetupScope: () => Promise.resolve({ state: 'absent' }),
    readTopicSetupSubtopics: () => Promise.resolve({ state: 'absent' }),
    runTopicCommand: vi.fn(), cancelTopicCommand: vi.fn(), onTopicCommandProgress: () => () => {},
  },
}));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

import { resetSetupRun, TopicSetupHome } from './TopicSetupHome';

const flow = (stages: Record<string, { state: string }>) => ({ state: 'ok', flow: { schemaVersion: 1, revision: 1, budgetUsd: 5, stages, flagged: [] } });
const show = () => render(<TopicSetupHome><p>the usual home</p></TopicSetupHome>);

describe('TopicSetupHome', () => {
  beforeEach(() => { h.flow.mockReset(); h.pwsh.mockReset().mockResolvedValue(true); h.open.mockReset(); h.sourceOnly.mockReset().mockResolvedValue(false); resetSetupRun(); });

  it('leaves Home alone for a topic with no setup progress', async () => {
    h.flow.mockResolvedValue({ state: 'absent' });
    show();
    await vi.waitFor(() => expect(h.flow).toHaveBeenCalled());
    expect(screen.getByText('the usual home')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Continue setup' })).toBeNull();
  });

  it('opens the first step not approved, and comes back on Leave', async () => {
    h.flow.mockResolvedValue(flow({ '1': { state: 'approved' } }));
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Continue setup' }));
    expect(await screen.findByRole('heading', { name: 'Step 2 of 5: Sub-topics' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Leave and continue later' }));
    expect(await screen.findByRole('button', { name: 'Continue setup' })).toBeTruthy();
  });

  it('does not offer the flow without PowerShell 7, and opens the download page (t/3193)', async () => {
    h.pwsh.mockResolvedValue(false);
    h.flow.mockResolvedValue(flow({ '1': { state: 'approved' } }));
    show();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Continue setup' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open the download page' }));
    expect(h.open).toHaveBeenCalledWith(expect.stringContaining('powershell'));
  });

  it('does not offer the flow in an installed copy, and says how to start from source (t/3469)', async () => {
    h.sourceOnly.mockResolvedValue(true);
    h.flow.mockResolvedValue(flow({ '1': { state: 'approved' } }));
    show();
    expect((await screen.findByRole('alert')).textContent).toContain('Show-TaxonomyEditor -Dev');
    expect(screen.queryByRole('button', { name: 'Continue setup' })).toBeNull();
  });

  it('shows only the card while the topic is in setup', async () => {
    h.flow.mockResolvedValue(flow({ '1': { state: 'approved' } }));
    show();
    expect(await screen.findByRole('heading', { name: 'Set up your topic' })).toBeTruthy();
    expect(screen.queryByText('the usual home')).toBeNull();
  });

  it('asks for a restart when step 3 is approved during this run', async () => {
    h.flow.mockResolvedValueOnce(flow({ '1': { state: 'approved' }, '2': { state: 'approved' } }));
    h.flow.mockResolvedValue(flow({ '1': { state: 'approved' }, '2': { state: 'approved' }, '3': { state: 'approved' } }));
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Continue setup' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Leave and continue later' }));
    expect(await screen.findByText('Perspectives saved. Restart the app to open your topic.')).toBeTruthy();
    expect(screen.queryByText('the usual home')).toBeNull();
  });

  it('offers nothing once the steps this screen has are approved', async () => {
    h.flow.mockResolvedValue(flow({ '1': { state: 'approved' }, '2': { state: 'approved' }, '3': { state: 'approved' } }));
    show();
    await vi.waitFor(() => expect(h.flow).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Continue setup' })).toBeNull();
  });
});
