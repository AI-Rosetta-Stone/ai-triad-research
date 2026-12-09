// t/1708: the Featured debates picker dialog (Design docs/ux/home-featured-debates-editor.md §2-§6).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

const listCommunityDebates = vi.fn();
vi.mock('@bridge', () => ({ api: { listCommunityDebates: () => listCommunityDebates() } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
const readFeaturedConfig = vi.fn();
const saveFeaturedIds = vi.fn();
vi.mock('./featuredConfigApi', async (orig) => ({ ...(await orig<typeof import('./featuredConfigApi')>()), readFeaturedConfig: () => readFeaturedConfig(), saveFeaturedIds: (...a: unknown[]) => saveFeaturedIds(...a) }));

import { FeaturedEditor } from './FeaturedEditor';

const rows = [
  { id: 'a', title: 'Alpha', created_at: '2026-06-22T00:00:00Z', turn_count: 13 },
  { id: 'b', title: 'Bravo', created_at: '2026-12-06T00:00:00Z', turn_count: 12 },
  { id: 'c', title: 'Charlie', created_at: '2026-09-22T00:00:00Z', turn_count: 11 },
  { id: 'd', title: 'Delta', created_at: '2026-01-01T00:00:00Z', turn_count: 10 },
];
const snap = (ids: string[]) => ({ featuredDebateIds: ids, lastModified: 'T1', fileExists: true });
const box = (name: RegExp | string) => screen.getByRole('checkbox', { name }) as HTMLInputElement;
const open = async (ids: string[], onClose = vi.fn(), onSaved = vi.fn()) => {
  listCommunityDebates.mockResolvedValue(rows);
  readFeaturedConfig.mockResolvedValue(snap(ids));
  render(<FeaturedEditor onClose={onClose} onSaved={onSaved} />);
  await screen.findByRole('checkbox', { name: /Alpha/ });
  return { onClose, onSaved };
};

beforeEach(() => { vi.clearAllMocks(); saveFeaturedIds.mockResolvedValue({ ok: true }); });

describe('FeaturedEditor', () => {
  it('is a modal dialog named Featured debates, with the focus in the search field', async () => {
    await open([]);
    const d = screen.getByRole('dialog', { name: 'Featured debates' });
    expect(d.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Search debates' }));
  });

  it('shows Loading debates first, with Save disabled', () => {
    listCommunityDebates.mockReturnValue(new Promise(() => undefined));
    readFeaturedConfig.mockReturnValue(new Promise(() => undefined));
    render(<FeaturedEditor onClose={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.getByText('Loading debates…')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('on a failed load says so and offers Retry, which loads again', async () => {
    listCommunityDebates.mockRejectedValueOnce(new Error('boom')).mockResolvedValue(rows);
    readFeaturedConfig.mockResolvedValue(snap([]));
    render(<FeaturedEditor onClose={vi.fn()} onSaved={vi.fn()} />);
    await screen.findByText(/Couldn.t load the debates\./);
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByRole('checkbox', { name: /Alpha/ });
  });

  it('says so when there are no community debates, and Save stays disabled', async () => {
    listCommunityDebates.mockResolvedValue([]);
    readFeaturedConfig.mockResolvedValue(snap([]));
    render(<FeaturedEditor onClose={vi.fn()} onSaved={vi.fn()} />);
    await screen.findByText('There are no community debates yet.');
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('ticks the featured debates on open, lists them first, and shows the meta line', async () => {
    await open(['d', 'a']);
    expect(box(/Delta/).checked).toBe(true);
    expect(box(/Alpha/).checked).toBe(true);
    expect(box(/Bravo/).checked).toBe(false);
    const labels = screen.getAllByRole('checkbox').map((c) => c.closest('label')?.textContent ?? '');
    expect(labels[0]).toContain('Delta');
    expect(labels[1]).toContain('Alpha');
    expect(labels[2]).toContain('Bravo');
    expect(labels[1]).toContain('3 camps · 13 turns · Jun 22, 2026');
    expect(screen.getByRole('status', { name: '' })).toBeTruthy();
    expect(screen.getByText(/2 of 3 selected\. Home shows just these\./)).toBeTruthy();
  });

  it('at three ticked disables every unticked row (and describes them), never the ticked ones; unticking re-enables all', async () => {
    await open(['a', 'b']);
    fireEvent.click(box(/Charlie/));
    expect(screen.getByText(/3 of 3 selected\. Untick one to choose another\./)).toBeTruthy();
    expect(box(/Delta/).disabled).toBe(true);
    expect(box(/Delta/).getAttribute('aria-describedby')).toBeTruthy();
    expect(document.getElementById(box(/Delta/).getAttribute('aria-describedby') as string)?.textContent).toBe('You can feature up to 3. Untick one to choose another.');
    expect(box(/Alpha/).disabled).toBe(false);
    expect(box(/Alpha/).hasAttribute('aria-describedby')).toBe(false);
    fireEvent.click(box(/Alpha/));
    expect(box(/Delta/).disabled).toBe(false);
  });

  it('filters by title as you type, keeps ticks on hidden rows, and reports N of M', async () => {
    await open(['a']);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ravo' } });
    expect(screen.queryByRole('checkbox', { name: /Alpha/ })).toBeNull();
    expect(screen.getByRole('checkbox', { name: /Bravo/ })).toBeTruthy();
    expect(screen.getByText(/1 of 4 debates\./)).toBeTruthy();
    expect(screen.getByText(/1 of 3 selected/)).toBeTruthy(); // Alpha is hidden but still ticked
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzz' } });
    expect(screen.getByText(/No debates match “zzz”\./)).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
    expect(box(/Alpha/).checked).toBe(true);
  });

  it('Save is disabled until the selection changes, then saves exactly the ticked ids and calls onSaved', async () => {
    const { onSaved } = await open(['a']);
    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(box(/Bravo/));
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(saveFeaturedIds).toHaveBeenCalledWith(['a', 'b'], snap(['a']));
  });

  it('while saving the button reads Saving…, the list is disabled, and Cancel stays active', async () => {
    let finish!: (v: unknown) => void;
    saveFeaturedIds.mockReturnValue(new Promise((r) => { finish = r; }));
    const { onClose } = await open(['a']);
    fireEvent.click(box(/Bravo/));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const saving = await screen.findByRole('button', { name: 'Saving…' }) as HTMLButtonElement;
    expect(saving.disabled).toBe(true);
    expect(box(/Charlie/).disabled).toBe(true);
    const cancel = screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement;
    expect(cancel.disabled).toBe(false);
    fireEvent.click(cancel);
    expect(onClose).toHaveBeenCalled();
    finish({ ok: true });
  });

  it('on a refused or failed save keeps the dialog open with the selection and shows the message in an alert; editing clears it', async () => {
    saveFeaturedIds.mockResolvedValue({ ok: false, kind: 'conflict', message: 'Settings changed since you opened this; reopen and try again.' });
    const { onSaved } = await open(['a']);
    fireEvent.click(box(/Bravo/));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Settings changed since you opened this; reopen and try again.');
    expect(onSaved).not.toHaveBeenCalled();
    expect(box(/Bravo/).checked).toBe(true);
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(box(/Charlie/));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('Cancel, Close and Escape close without saving; a click on the backdrop does not close it', async () => {
    const { onClose } = await open(['a']);
    fireEvent.click(document.querySelector('.dialog-overlay') as HTMLElement);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(3);
    expect(saveFeaturedIds).not.toHaveBeenCalled();
  });

  it('shows a configured id that is no longer a community debate as a ticked row with the unavailable text, and the removal note', async () => {
    await open(['gone', 'a']);
    const missing = screen.getByRole('checkbox', { name: /gone/ }) as HTMLInputElement;
    expect(missing.checked).toBe(true);
    expect(within(missing.closest('label') as HTMLElement).getByText('This debate is no longer available')).toBeTruthy();
    expect(screen.getByText('Debates marked as no longer available are removed from Home when you untick them.')).toBeTruthy();
  });

  it('with a pool of more than three: nothing ticked, the rotation note, and Save disabled until one to three are ticked', async () => {
    await open(['a', 'b', 'c', 'd']);
    expect(screen.getAllByRole('checkbox').every((c) => !(c as HTMLInputElement).checked)).toBe(true);
    expect(screen.getByRole('note').textContent).toBe('Home currently rotates through 4 debates. Choose up to 3 to replace the rotation.');
    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(box(/Alpha/));
    expect(save.disabled).toBe(false);
    fireEvent.click(box(/Alpha/));
    expect(save.disabled).toBe(true);
  });

  it('with none ticked (from a pool of one) Save is enabled and says Home picks automatically', async () => {
    await open(['a']);
    fireEvent.click(box(/Alpha/));
    expect(screen.getByText(/None selected\. Home picks 3 debates automatically\./)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false);
  });
});
