// @vitest-environment jsdom
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const bridge = vi.hoisted(() => ({
  topicList: vi.fn(), topicPickFolder: vi.fn(), topicSwitch: vi.fn(), topicForget: vi.fn(), topicShowFolder: vi.fn(),
  topicNewPlace: vi.fn(async () => ({ folder: '', problem: null })), isPowerShellAvailable: vi.fn(async () => true),
}));
vi.mock('@bridge', () => ({ api: bridge, isElectronMode: () => true }));

import { TopicChip } from './TopicChip';
import { TopicList } from './TopicList';
import { TopicLoadError } from '../../topic/TopicLoadError';

const HERE = { path: 'C:\\topics\\zoning', id: 'zoning', name: 'Zoning', open: true, missing: false, state: 'builtin', step: null, description: 'Planning the harbour.', documentsMissing: false };
const OTHER = { path: 'C:\\topics\\water', id: 'water', name: 'Water', open: false, missing: false, state: 'setup', step: 3, description: null, documentsMissing: false };
const GONE = { path: 'C:\\topics\\gone', id: 'gone', name: 'Gone', open: false, missing: true, state: null, step: null, description: null, documentsMissing: false };

beforeEach(() => {
  vi.resetAllMocks();
  bridge.topicList.mockResolvedValue({ disabled: null, topics: [HERE, OTHER, GONE] });
  bridge.topicSwitch.mockResolvedValue({ ok: true });
});
afterEach(cleanup);

const row = (name: string) => screen.findByRole('menuitemradio', { name: new RegExp(name) });

describe('TopicList', () => {
  it('says on the row that a topic\'s documents are not on this computer (t/3462)', async () => {
    bridge.topicList.mockResolvedValue({ disabled: null, topics: [{ ...HERE, documentsMissing: true }, OTHER] });
    render(<TopicList />);
    expect((await row('Zoning')).textContent).toContain('Its documents aren\'t on this computer.');
    expect((await row('Water')).textContent).not.toContain('documents');
  });

  it('offers a new topic (t/3190)', async () => {
    render(<TopicList />);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'New topic…' }));
    expect(screen.getByRole('dialog', { name: 'New topic' })).toBeTruthy();
  });

  it('lists the topics with the open one checked, and switches to another', async () => {
    render(<TopicList />);
    expect((await row('Zoning')).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(await row('Water'));
    await waitFor(() => expect(bridge.topicSwitch).toHaveBeenCalledWith(OTHER.path));
    expect(screen.getByRole('status').textContent).toBe('Opening Water…');
  });

  it('takes no second choice while one topic is opening', async () => {
    bridge.topicSwitch.mockReturnValue(new Promise(() => {}));
    render(<TopicList />);
    fireEvent.click(await row('Water'));
    fireEvent.click(await row('Water'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open a topic folder…' }));
    expect(bridge.topicSwitch).toHaveBeenCalledTimes(1);
    expect(bridge.topicPickFolder).not.toHaveBeenCalled();
  });

  it('does not switch to a folder that has gone, but lets it be removed', async () => {
    render(<TopicList />);
    fireEvent.click(await row('Gone'));
    expect(bridge.topicSwitch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('menuitem', { name: 'More actions for Gone' }));
    expect(screen.queryByRole('menuitem', { name: 'Show in folder' })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove from the list' }));
    await waitFor(() => expect(bridge.topicForget).toHaveBeenCalledWith(GONE.path));
  });

  it('says what state each topic is in, and shows a folder', async () => {
    render(<TopicList />);
    expect((await row('Water')).textContent).toContain('Setting up: step 3 of 5');
    expect((await row('Zoning')).textContent).toContain('Planning the harbour.');
    fireEvent.click(screen.getByRole('menuitem', { name: 'More actions for Zoning' }));
    expect(screen.queryByRole('menuitem', { name: 'Remove from the list' })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Show in folder' }));
    expect(bridge.topicShowFolder).toHaveBeenCalledWith(HERE.path);
  });

  it('shows why a picked folder is not opened', async () => {
    bridge.topicPickFolder.mockResolvedValue({ cancelled: false, path: 'C:\\x', ok: false, reason: 'That folder is not a topic.' });
    render(<TopicList />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open a topic folder…' }));
    expect((await screen.findByRole('alert')).textContent).toBe('That folder is not a topic.');
    expect(bridge.topicSwitch).not.toHaveBeenCalled();
  });

  it('says nothing when the person chooses to stay', async () => {
    bridge.topicSwitch.mockResolvedValue({ ok: false, reason: 'You stayed on this topic.', cancelled: true });
    render(<TopicList />);
    fireEvent.click(await row('Water'));
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('gives the reason and switches nothing when the data folder is fixed', async () => {
    bridge.topicList.mockResolvedValue({ disabled: 'Fixed by the environment.', topics: [HERE, OTHER] });
    render(<TopicList />);
    fireEvent.click(await row('Water'));
    expect(screen.getByText('Fixed by the environment.')).toBeTruthy();
    expect(bridge.topicSwitch).not.toHaveBeenCalled();
  });
});

describe('TopicChip', () => {
  it('names the open folder, opens the list and closes it with Escape', async () => {
    render(<TopicChip fallbackName="AI policy" />);
    const chip = await screen.findByRole('button', { name: 'Topic: Zoning. Switch topic' });
    expect(chip.getAttribute('title')).toBe(`Zoning\n${HERE.path}`);
    fireEvent.click(chip);
    fireEvent.keyDown(await row('Water'), { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(chip);
  });

  it('puts the keyboard on the open topic, so the arrows move', async () => {
    render(<TopicChip fallbackName="AI policy" />);
    fireEvent.click(await screen.findByRole('button', { name: /Switch topic/ }));
    await waitFor(async () => expect(document.activeElement).toBe(await row('Zoning')));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement?.getAttribute('aria-label')).toBe('More actions for Zoning');
  });

  it('marks a topic that is still being set up', async () => {
    bridge.topicList.mockResolvedValue({ disabled: null, topics: [{ ...HERE, state: 'setup', step: 2 }] });
    render(<TopicChip fallbackName="AI policy" />);
    expect(await screen.findByText('Setting up')).toBeTruthy();
  });
});

describe('a topic that cannot be loaded', () => {
  it('still offers the other topics (Quality, p/57#1364)', async () => {
    render(<TopicLoadError error="load" detail="topic.json is not valid." restart />);
    const water = await row('Water');
    expect(document.activeElement?.getAttribute('role')).not.toBe('menuitemradio');
    fireEvent.click(water);
    await waitFor(() => expect(bridge.topicSwitch).toHaveBeenCalledWith(OTHER.path));
  });
});
