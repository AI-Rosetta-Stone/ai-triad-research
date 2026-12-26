// @vitest-environment jsdom
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const bridge = vi.hoisted(() => ({
  topicNewPlace: vi.fn(), topicNewChangePlace: vi.fn(), topicNewCreate: vi.fn(), isPowerShellAvailable: vi.fn(), openExternal: vi.fn(),
  isTopicSetupSourceOnly: vi.fn(),
}));
vi.mock('@bridge', () => ({ api: bridge }));

import { NewTopicDialog } from './NewTopicDialog';

const TAKEN = 'There is already a topic folder with that name.';
let parent = 'C:\\Topics';

beforeEach(() => {
  vi.resetAllMocks();
  parent = 'C:\\Topics';
  bridge.isPowerShellAvailable.mockResolvedValue(true);
  bridge.isTopicSetupSourceOnly.mockResolvedValue(false);
  bridge.topicNewPlace.mockImplementation(async (name: string) => ({
    folder: name ? `${parent}\\${name}` : parent,
    problem: !name ? 'Give the topic a name.' : name === 'Water' ? TAKEN : null,
  }));
});
afterEach(cleanup);

const type = (value: string) => fireEvent.change(screen.getByRole('textbox'), { target: { value } });
const create = () => screen.getByRole('button', { name: 'Create and restart' });
const ready = () => waitFor(() => expect(create().getAttribute('aria-disabled')).toBe('false'));

describe('NewTopicDialog (t/3190)', () => {
  it('shows where the topic goes and creates it', async () => {
    bridge.topicNewCreate.mockReturnValue(new Promise(() => {}));
    render(<NewTopicDialog onClose={() => {}} />);
    expect(create().getAttribute('aria-disabled')).toBe('true');
    expect(screen.queryByRole('alert')).toBeNull();
    type('Energy');
    await screen.findByText('C:\\Topics\\Energy');
    await ready();
    fireEvent.click(create());
    expect(bridge.topicNewCreate).toHaveBeenCalledWith('Energy');
    expect(screen.getByRole('status').textContent).toBe('Creating Energy…');
  });

  it('keeps Esc to itself while creating, and closes on it otherwise', async () => {
    bridge.topicNewCreate.mockReturnValue(new Promise(() => {}));
    const onClose = vi.fn();
    const outer = vi.fn();
    render(<div onKeyDown={outer}><NewTopicDialog onClose={onClose} /></div>);
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    type('Energy');
    await ready();
    fireEvent.click(create());
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
  });

  it('refuses a taken name inline and does not create it', async () => {
    render(<NewTopicDialog onClose={() => {}} />);
    type('Water');
    expect((await screen.findByRole('alert')).textContent).toBe(TAKEN);
    fireEvent.click(create());
    expect(bridge.topicNewCreate).not.toHaveBeenCalled();
  });

  it('says a folder problem under the folder, on Change…, and leaves the name alone', async () => {
    const refused = "That folder is in OneDrive, and a topic can't be kept there. Choose another folder.";
    bridge.topicNewPlace.mockResolvedValue({ folder: 'C:\\OneDrive\\Topics', problem: refused, about: 'place' });
    render(<NewTopicDialog onClose={() => {}} />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(refused);
    expect(screen.getByRole('button', { name: 'Change…' }).getAttribute('aria-describedby')).toBe(alert.id);
    type('Energy');
    await screen.findByRole('alert');
    expect(screen.getByRole('textbox').getAttribute('aria-invalid')).toBe('false');
    expect(create().getAttribute('aria-disabled')).toBe('true');
  });

  it('asks again where the topic goes after the folder is changed', async () => {
    bridge.topicNewChangePlace.mockImplementation(async () => { parent = 'D:\\Work'; return { cancelled: false }; });
    render(<NewTopicDialog onClose={() => {}} />);
    type('Energy');
    fireEvent.click(screen.getByRole('button', { name: 'Change…' }));
    await screen.findByText('D:\\Work\\Energy');
  });

  it('stays quiet when the person chooses to stay, and shows any other refusal', async () => {
    bridge.topicNewCreate.mockResolvedValueOnce({ ok: false, reason: 'You stayed on this topic.', cancelled: true }).mockResolvedValueOnce({ ok: false, reason: 'The topic could not be created.' });
    render(<NewTopicDialog onClose={() => {}} />);
    type('Energy');
    await ready();
    fireEvent.click(create());
    await ready();
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(create());
    expect((await screen.findByRole('alert')).textContent).toBe('The topic could not be created.');
  });

  it('says an installed copy cannot create a topic, with only Close (t/3469)', async () => {
    bridge.isTopicSetupSourceOnly.mockResolvedValue(true);
    bridge.isPowerShellAvailable.mockResolvedValue(false);
    render(<NewTopicDialog onClose={() => {}} />);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Show-TaxonomyEditor -Dev'));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getAllByRole('button').map(b => b.textContent)).toEqual(['Close']);
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Close'));
  });

  it('says what to install instead of the form when PowerShell 7 is missing', async () => {
    bridge.isPowerShellAvailable.mockResolvedValue(false);
    const onClose = vi.fn();
    render(<NewTopicDialog onClose={onClose} />);
    expect((await screen.findByRole('alert')).textContent).toContain('PowerShell 7');
    expect(screen.queryByRole('textbox')).toBeNull();
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Open the download page'));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalled();
  });
});
