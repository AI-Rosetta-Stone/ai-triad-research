// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { renderWithTopic } from '../../topic/testing';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor, act } from '@testing-library/react';
import { NewOpEdDialog } from './NewOpEdDialog';
import outletsData from '@lib/oped/outlets.json';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';

// ── Bridge / hook mocks ───────────────────────────────────────────────────────

type ProgressEvent = { set_id: string; voice: string; stage: string; error?: string };

const h = vi.hoisted(() => {
  const state: { cb: ((e: ProgressEvent) => void) | null } = { cb: null };
  return {
    state,
    anonymous: false,
    hasApiKey: vi.fn().mockResolvedValue(true),
    createOpEdSet: vi.fn(),
    loadOpEdSet: vi.fn(),
    pickDocumentFile: vi.fn(),
    documentExtractionAvailable: vi.fn().mockResolvedValue(true),
    cancelOpEdSet: vi.fn(),
    refreshAIModels: vi.fn().mockResolvedValue(undefined),
    onOpEdProgress: vi.fn((cb: (e: ProgressEvent) => void) => {
      state.cb = cb;
      return () => { state.cb = null; };
    }),
  };
});

const { hasApiKey, createOpEdSet, cancelOpEdSet, onOpEdProgress, pickDocumentFile } = h;
const fireProgress = (e: ProgressEvent) => h.state.cb?.(e);

vi.mock('@bridge', () => ({
  api: {
    hasApiKey: h.hasApiKey,
    createOpEdSet: h.createOpEdSet,
    loadOpEdSet: h.loadOpEdSet,
    pickDocumentFile: h.pickDocumentFile,
    documentExtractionAvailable: h.documentExtractionAvailable,
    cancelOpEdSet: h.cancelOpEdSet,
    refreshAIModels: h.refreshAIModels,
    onOpEdProgress: h.onOpEdProgress,
  },
  isElectronMode: () => true,
}));

vi.mock('../../hooks/useAuthStatus', () => ({
  useAuthStatus: () => ({ user: 'u', anonymous: h.anonymous, idp: 'github' }),
}));

function open(props: Partial<Parameters<typeof NewOpEdDialog>[0]> = {}) {
  return renderWithTopic(
    <NewOpEdDialog open onClose={vi.fn()} onCreated={vi.fn()} {...props} />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  hasApiKey.mockResolvedValue(true);
  h.documentExtractionAvailable.mockResolvedValue(true);
  h.state.cb = null;
  h.anonymous = false;
});

describe('NewOpEdDialog — visibility', () => {
  it('renders nothing when closed', () => {
    const { container } = renderWithTopic(<NewOpEdDialog open={false} onClose={vi.fn()} onCreated={vi.fn()} />);
    expect(container.firstChild).toBeNull();
  });

  it('renders the create dialog when open', () => {
    open();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText('New op-ed')).toBeTruthy();
  });
});

describe('NewOpEdDialog — refresh models (t/4317)', () => {
  it('asks for a dry run explicitly, so the server never has to coerce it', async () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: /More options/ }));
    fireEvent.click(await screen.findByRole('button', { name: /^Model\b/ })); // the settings dialog's Model section
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh models' }));
    await waitFor(() => expect(h.refreshAIModels).toHaveBeenCalledTimes(1));
    expect(h.refreshAIModels).toHaveBeenCalledWith({ dryRun: true });
  });
});

describe('NewOpEdDialog — outlet dropdown (t/3818)', () => {
  it('includes Tech Policy Press as an option', () => {
    open();
    const select = screen.getByLabelText('Outlet') as HTMLSelectElement;
    const values = Array.from(select.options).map(o => o.value);
    expect(values).toContain('TechPolicyPress');
    expect(screen.getByRole('option', { name: 'Tech Policy Press' })).toBeTruthy();
  });

  it('defaults the selection to TechPolicyPress, matching the backend default', () => {
    open();
    const select = screen.getByLabelText('Outlet') as HTMLSelectElement;
    expect(select.value).toBe('TechPolicyPress');
  });

  // t/3864: the exact failure t/3796 caused — the dropdown rendered fine but offered a
  // DIFFERENT set from the backend. Assert against the real SSOT, not a mirrored literal,
  // so a future outlet added to outlets.json without a presentation-map entry still fails
  // loudly here if the option set ever drifts.
  it('offers exactly the SSOT outlet key set, and defaults to the SSOT default', () => {
    open();
    const select = screen.getByLabelText('Outlet') as HTMLSelectElement;
    const values = Array.from(select.options).map(o => o.value);
    const ssotKeys = Object.keys(outletsData.outlets);
    expect(values.sort()).toEqual(ssotKeys.sort());
    expect(values).toHaveLength(9);
    expect(select.value).toBe(outletsData.defaultOutlet);
  });
});

describe('NewOpEdDialog — voices + live count', () => {
  it('defaults to all three voices and updates the live count on toggle', () => {
    open();
    // t/2849: all three camps selected by default
    expect(screen.getByText(/Will create 3 op-eds on the same topic/)).toBeTruthy();
    // deselect two → the 1-op-ed line
    fireEvent.click(screen.getByRole('button', { name: 'Accelerationist' }));
    fireEvent.click(screen.getByRole('button', { name: 'Skeptic' }));
    expect(screen.getByText('Will create 1 op-ed — Safetyist.')).toBeTruthy();
    // deselect the last → the empty prompt
    fireEvent.click(screen.getByRole('button', { name: 'Safetyist' }));
    expect(screen.getByText('Select at least one voice.')).toBeTruthy();
  });

  it('shows the multi-voice line and relabels the submit button', () => {
    open();
    // default: all three selected
    expect(screen.getByText(/Will create 3 op-eds on the same topic/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Draft 3 op-eds' })).toBeTruthy();
    // deselect one → two
    fireEvent.click(screen.getByRole('button', { name: 'Accelerationist' }));
    expect(screen.getByText(/Will create 2 op-eds on the same topic/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Draft 2 op-eds' })).toBeTruthy();
  });

  it('toggles a chip aria-pressed (selected by default)', () => {
    open();
    const chip = screen.getByRole('button', { name: 'Skeptic' });
    expect(chip.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(chip);
    expect(chip.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(chip);
    expect(chip.getAttribute('aria-pressed')).toBe('true');
  });
});

describe('NewOpEdDialog — Draft enablement', () => {
  it('disables Draft without a topic or voice, enables it with both', () => {
    open();
    const draft = () => screen.getByRole('button', { name: /Draft/ });
    // voices default-selected, but no topic yet → disabled
    // aria-disabled, not disabled: Start stays focusable so its reason line can be reached (Design t/272#7)
    expect(draft().getAttribute('aria-disabled')).toBe('true');
    fireEvent.change(screen.getByLabelText(/Topic/), { target: { value: 'Mandatory audits' } });
    // topic + default voices → enabled
    expect(draft().getAttribute('aria-disabled')).toBe('false');
    // deselect every voice → disabled again (needs a voice)
    ['Accelerationist', 'Safetyist', 'Skeptic'].forEach(name =>
      fireEvent.click(screen.getByRole('button', { name })));
    expect(draft().getAttribute('aria-disabled')).toBe('true');
  });
});

describe('NewOpEdDialog — source selector', () => {
  it('swaps the topic textarea for a URL input and back', () => {
    open();
    expect(screen.getByLabelText(/Topic/)).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Web page' }));
    expect(screen.getByLabelText(/Web page URL/)).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Topic' }));
    expect(screen.getByLabelText(/Topic/)).toBeTruthy();
  });

  it('keeps each mode\'s value when switching away and back', () => {
    open();
    fireEvent.change(screen.getByLabelText(/Topic/), { target: { value: 'Mandatory audits' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Web page' }));
    fireEvent.change(screen.getByLabelText(/Web page URL/), { target: { value: 'https://example.com/post' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Topic' }));
    expect((screen.getByLabelText(/Topic/) as HTMLTextAreaElement).value).toBe('Mandatory audits');
    fireEvent.click(screen.getByRole('radio', { name: 'Web page' }));
    expect((screen.getByLabelText(/Web page URL/) as HTMLInputElement).value).toBe('https://example.com/post');
  });

  it('offers the Document segment on desktop only (web has no create path for it yet)', async () => {
    const { unmount } = open();
    expect(await screen.findByRole('radio', { name: 'Document' })).toBeTruthy();
    unmount();
    open({ allowUrlSource: false });
    expect(screen.queryByRole('radio', { name: 'Document' })).toBeNull();
    expect(screen.queryByRole('radio', { name: 'Web page' })).toBeNull();
  });
});

describe('NewOpEdDialog — URL-in-topic steer (t/2899)', () => {
  const STEER = /This looks like a web page/;

  it('shows the steer hint when the topic box holds a URL (desktop)', () => {
    open();
    expect(screen.queryByText(STEER)).toBeNull();
    fireEvent.change(screen.getByLabelText(/Topic/), { target: { value: 'https://example.com/post' } });
    expect(screen.getByText(STEER)).toBeTruthy();
  });

  it('is absent for a plain-text topic', () => {
    open();
    fireEvent.change(screen.getByLabelText(/Topic/), { target: { value: 'Mandatory pre-deployment audits' } });
    expect(screen.queryByText(STEER)).toBeNull();
  });

  it('migrates the URL into the web-page field and switches modes on click', () => {
    open();
    fireEvent.change(screen.getByLabelText(/Topic/), { target: { value: 'https://example.com/post' } });
    fireEvent.click(screen.getByRole('button', { name: /Use as web page/ }));
    // now in URL mode: the URL input carries the value, the topic box is gone
    const urlInput = screen.getByLabelText(/Web page URL/) as HTMLInputElement;
    expect(urlInput.value).toBe('https://example.com/post');
    expect(screen.queryByLabelText(/^Topic/)).toBeNull();
    // the steer hint no longer applies in URL mode
    expect(screen.queryByText(STEER)).toBeNull();
  });

  it('is absent in URL mode even if the topic previously looked like a URL', () => {
    open();
    fireEvent.click(screen.getByRole('radio', { name: 'Web page' }));
    fireEvent.change(screen.getByLabelText(/Web page URL/), { target: { value: 'https://example.com/post' } });
    expect(screen.queryByText(STEER)).toBeNull();
  });

  it('is absent on web (allowUrlSource=false), where there is no URL path to steer to', () => {
    open({ allowUrlSource: false });
    fireEvent.change(screen.getByLabelText(/Topic/), { target: { value: 'https://example.com/post' } });
    expect(screen.queryByText(STEER)).toBeNull();
  });
});

describe('NewOpEdDialog — Document source (t/276)', () => {
  const chooseFile = () => fireEvent.click(screen.getByRole('button', { name: 'Choose a file…' }));
  // t/634: the Document segment shows once the capability check passes.
  const selectDocument = async () => fireEvent.click(await screen.findByRole('radio', { name: 'Document' }));

  it('extracts the picked document, shows the chip, and submits documentSource only', async () => {
    pickDocumentFile.mockResolvedValue({ cancelled: false, filePath: 'report.pdf', content: 'alpha beta gamma' });
    createOpEdSet.mockResolvedValue({ set_id: 's1' });
    open();
    await selectDocument();
    chooseFile();
    await waitFor(() => expect(screen.getByText('~3 words')).toBeTruthy());
    expect(screen.getByTitle('report.pdf')).toBeTruthy();
    const draft = screen.getByRole('button', { name: /Draft/ });
    await waitFor(() => expect(draft.getAttribute('aria-disabled')).toBe('false'));
    fireEvent.click(draft);
    await waitFor(() => expect(createOpEdSet).toHaveBeenCalledTimes(1));
    const payload = createOpEdSet.mock.calls[0][0];
    expect(payload.documentSource).toEqual({ text: 'alpha beta gamma', name: 'report.pdf' });
    expect(payload).not.toHaveProperty('topic');
    expect(payload).not.toHaveProperty('url');
  });

  it('t/632: a desktop pick with a full path shows and sends only the file name', async () => {
    pickDocumentFile.mockResolvedValue({ cancelled: false, filePath: 'C:\\Users\\someone\\Documents\\report.pdf', content: 'alpha beta gamma' });
    createOpEdSet.mockResolvedValue({ set_id: 's1' });
    open();
    await selectDocument();
    chooseFile();
    await waitFor(() => expect(screen.getByTitle('report.pdf')).toBeTruthy());
    expect(screen.queryByText(/Users/)).toBeNull();
    const draft = screen.getByRole('button', { name: /Draft/ });
    await waitFor(() => expect(draft.getAttribute('aria-disabled')).toBe('false'));
    fireEvent.click(draft);
    await waitFor(() => expect(createOpEdSet).toHaveBeenCalledTimes(1));
    expect(createOpEdSet.mock.calls[0][0].documentSource).toEqual({ text: 'alpha beta gamma', name: 'report.pdf' });
  });

  it('says why Start is off until a document is chosen', async () => {
    open();
    await selectDocument();
    expect(screen.getByText('Choose a document')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Draft/ }).getAttribute('aria-disabled')).toBe('true');
  });

  it('reports an empty extraction and keeps Start off', async () => {
    pickDocumentFile.mockResolvedValue({ cancelled: false, filePath: 'scan.pdf', content: '   ' });
    open();
    await selectDocument();
    chooseFile();
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/no readable text/));
    expect(screen.getByText('Choose a readable document')).toBeTruthy();
  });

  it('t/632#4: an app fault points Start at a topic or web page, not at the file', async () => {
    pickDocumentFile.mockRejectedValue(new Error("Error invoking remote method 'pick-document-file': ActionableError: Goal: read Inner error: Cannot find module 'pdfjs-dist' Resolve: reinstall"));
    open();
    await selectDocument();
    chooseFile();
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/problem in the app, not the file/));
    expect(screen.getByText('Start from a topic or web page')).toBeTruthy();
    expect(screen.queryByText('Choose a readable document')).toBeNull();
  });

  it('shows a picker or extraction error and keeps the zone for another pick', async () => {
    pickDocumentFile.mockRejectedValue(new Error('“big.pdf” is 14.8 MB. The limit is 10 MB. Choose a smaller file.'));
    open();
    await selectDocument();
    chooseFile();
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/limit is 10 MB/));
    expect(screen.getByRole('button', { name: 'Choose a file…' })).toBeTruthy();
  });

  it('a cancelled pick leaves the source empty', async () => {
    pickDocumentFile.mockResolvedValue({ cancelled: true });
    open();
    await selectDocument();
    chooseFile();
    await waitFor(() => expect(pickDocumentFile).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText('Choose a document')).toBeTruthy());
  });

  it('anonymous users see the Document zone disabled with the sign-in note, and no picker runs', async () => {
    h.anonymous = true;
    open();
    await selectDocument();
    expect(screen.getByText('Sign in to upload a document.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Choose a file…' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Choose a document')).toBeTruthy();
    expect(pickDocumentFile).not.toHaveBeenCalled();
  });

  it('t/634: the Document segment stays hidden while the capability check runs (no flash)', () => {
    h.documentExtractionAvailable.mockReturnValue(new Promise(() => {}));
    open();
    expect(screen.queryByRole('radio', { name: 'Document' })).toBeNull();
    expect(screen.getByRole('radio', { name: 'Topic' })).toBeTruthy();
  });

  it('t/634: when extraction is unavailable the segment is hidden (Topic and Web page only)', async () => {
    h.documentExtractionAvailable.mockResolvedValue(false);
    open();
    await waitFor(() => expect(h.documentExtractionAvailable).toHaveBeenCalled());
    await Promise.resolve();
    expect(screen.queryByRole('radio', { name: 'Document' })).toBeNull();
    expect(screen.getAllByRole('radio').map(r => r.textContent)).toEqual(['Topic', 'Web page']);
  });

  it('t/634: the segment comes back when the check passes', async () => {
    h.documentExtractionAvailable.mockResolvedValue(true);
    open();
    expect(await screen.findByRole('radio', { name: 'Document' })).toBeTruthy();
  });

  it('t/467: the retention line shows for anonymous users only', () => {
    h.anonymous = true;
    const { unmount } = open();
    expect(screen.getByText(/each one is removed 24 hours after you last open it/)).toBeTruthy();
    unmount();
    h.anonymous = false;
    open();
    expect(screen.queryByText(/each one is removed 24 hours after you last open it/)).toBeNull();
  });

  it('t/467: anonymous users can enter a web page URL (no sign-in gate on URL sources)', () => {
    h.anonymous = true;
    open();
    fireEvent.click(screen.getByRole('radio', { name: 'Web page' }));
    const urlInput = screen.getByLabelText(/Web page URL/) as HTMLInputElement;
    expect(urlInput.disabled).toBe(false);
    expect(screen.queryByText('Sign in to use URL sources.')).toBeNull();
    fireEvent.change(urlInput, { target: { value: 'https://example.com/post' } });
    expect(urlInput.value).toBe('https://example.com/post');
  });

  it('t/467: an anonymous create from a web page starts, and sends the URL (Quality t/467#84)', async () => {
    h.anonymous = true;
    createOpEdSet.mockResolvedValue({ set_id: 'set-url' });
    const onCreated = vi.fn();
    open({ onCreated });
    fireEvent.click(screen.getByRole('radio', { name: 'Web page' }));
    fireEvent.change(screen.getByLabelText(/Web page URL/), { target: { value: 'https://example.com/post' } });
    // t/725: an anonymous visitor's voices are one single choice with none preselected.
    fireEvent.click(screen.getByRole('radio', { name: 'Safetyist' }));
    fireEvent.click(screen.getByRole('button', { name: /^Draft/ }));
    await waitFor(() => expect(createOpEdSet).toHaveBeenCalledTimes(1));
    const sent = createOpEdSet.mock.calls[0][0] as { url?: string; params: { url?: string } };
    expect(sent.url).toBe('https://example.com/post');
    expect(sent.params.url).toBe('https://example.com/post');
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('set-url'));
  });

  it('t/467: a word count set while signed in is sent inside the cap once the user is anonymous (Quality t/467#84)', async () => {
    createOpEdSet.mockResolvedValue({ set_id: 'set-cap' });
    const view = open();
    fireEvent.click(screen.getByRole('button', { name: /More options/ }));
    const input = screen.getByLabelText('Word count override') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '2000' } });
    fireEvent.blur(input);
    expect(input.value).toBe('2000');
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    // The session turns out to be anonymous (auth resolved late, or the sign-in ended) with 2,000 still in state.
    h.anonymous = true;
    view.rerender(<NewOpEdDialog open onClose={vi.fn()} onCreated={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/Topic/), { target: { value: 'Mandatory audits' } });
    // t/725: an anonymous visitor's voices are one single choice with none preselected.
    fireEvent.click(screen.getByRole('radio', { name: 'Safetyist' }));
    fireEvent.click(screen.getByRole('button', { name: /^Draft/ }));
    await waitFor(() => expect(createOpEdSet).toHaveBeenCalledTimes(1));
    expect((createOpEdSet.mock.calls[0][0] as { params: { wordCount?: number } }).params.wordCount).toBe(1500);
  });

  it('t/467: a signed-in user\'s word count is sent as chosen', async () => {
    createOpEdSet.mockResolvedValue({ set_id: 'set-full' });
    open();
    fireEvent.click(screen.getByRole('button', { name: /More options/ }));
    const input = screen.getByLabelText('Word count override') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '2000' } });
    fireEvent.blur(input);
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    fireEvent.change(screen.getByLabelText(/Topic/), { target: { value: 'Mandatory audits' } });
    fireEvent.click(screen.getByRole('button', { name: /^Draft/ }));
    await waitFor(() => expect(createOpEdSet).toHaveBeenCalledTimes(1));
    expect((createOpEdSet.mock.calls[0][0] as { params: { wordCount?: number } }).params.wordCount).toBe(2000);
  });

  it('Remove moves focus to Choose a file', async () => {
    pickDocumentFile.mockResolvedValue({ cancelled: false, filePath: 'notes.md', content: 'one two' });
    open();
    await selectDocument();
    chooseFile();
    await waitFor(() => expect(screen.getByTitle('notes.md')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Remove notes.md' }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Choose a file…' })));
  });

  it('Remove returns to the empty zone', async () => {
    pickDocumentFile.mockResolvedValue({ cancelled: false, filePath: 'notes.md', content: 'one two' });
    open();
    await selectDocument();
    chooseFile();
    await waitFor(() => expect(screen.getByTitle('notes.md')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Remove notes.md' }));
    expect(screen.getByRole('button', { name: 'Choose a file…' })).toBeTruthy();
    expect(screen.queryByTitle('notes.md')).toBeNull();
  });
});

describe('NewOpEdDialog — settings drawer', () => {
  it('opens the More options drawer and applies changes', () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: /More options/ }));
    expect(screen.getByRole('dialog', { name: 'More options' })).toBeTruthy();
    // Angle section is reachable
    fireEvent.click(screen.getByRole('button', { name: 'Angle' }));
    fireEvent.change(screen.getByLabelText('Thesis'), { target: { value: 'Audits are the floor' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    // Back on Screen A the modified badge reflects one changed section
    expect(screen.getByLabelText(/1 setting changed/)).toBeTruthy();
  });

  it('word count clamps on blur, not on keystroke — intermediate values are typeable (t/2685)', () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: /More options/ }));
    // 'Length & outlet' is the default section, so the override input is visible.
    const input = screen.getByLabelText('Word count override') as HTMLInputElement;

    // Regression: the old clamp ran on every change, so a below-min keystroke was collapsed to
    // 300 immediately — making only 300/2000 reachable. Now typing is preserved; clamp is on blur.
    fireEvent.change(input, { target: { value: '50' } });
    expect(input.value).toBe('50');
    fireEvent.blur(input);
    expect(input.value).toBe('300');

    // Above-max: typeable while editing, clamped to 2000 on blur.
    fireEvent.change(input, { target: { value: '9000' } });
    expect(input.value).toBe('9000');
    fireEvent.blur(input);
    expect(input.value).toBe('2000');

    // A mid-band value survives untouched.
    fireEvent.change(input, { target: { value: '800' } });
    fireEvent.blur(input);
    expect(input.value).toBe('800');

    // Empty ⇒ null ⇒ use the outlet band (no override sent).
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.blur(input);
    expect(input.value).toBe('');
  });

  it('t/467: an anonymous user gets the default outlet band ending at 1,500, with the note; signed in, neither', () => {
    h.anonymous = true;
    const { unmount } = open();
    expect(screen.getByText('1200–1500 words, analytical and evidence-grounded')).toBeTruthy();
    expect(screen.getByText('Without signing in, op-eds are up to 1,500 words.')).toBeTruthy();
    // An outlet inside the cap shows its own band and no note.
    fireEvent.change(screen.getByLabelText('Outlet'), { target: { value: 'Politico' } });
    expect(screen.queryByText('Without signing in, op-eds are up to 1,500 words.')).toBeNull();
    unmount();
    h.anonymous = false;
    open();
    expect(screen.getByText('1200–2000 words, analytical and evidence-grounded')).toBeTruthy();
    expect(screen.queryByText('Without signing in, op-eds are up to 1,500 words.')).toBeNull();
  });

  it('t/467: an anonymous word count override stops at 1,500 and is sent inside the cap', async () => {
    h.anonymous = true;
    open();
    fireEvent.click(screen.getByRole('button', { name: /More options/ }));
    const input = screen.getByLabelText('Word count override') as HTMLInputElement;
    expect(input.max).toBe('1500');
    fireEvent.change(input, { target: { value: '2000' } });
    fireEvent.blur(input);
    expect(input.value).toBe('1500');
    expect(screen.getByText(/^300–1500\. Overrides/)).toBeTruthy();
  });
});

describe('NewOpEdDialog — draft + progress + cancel', () => {
  it('creates, subscribes to progress, and reports the new set id', async () => {
    let resolveCreate!: (v: { set_id: string }) => void;
    createOpEdSet.mockReturnValue(new Promise<{ set_id: string }>(res => { resolveCreate = res; }));
    const onCreated = vi.fn();
    const onClose = vi.fn();
    open({ onCreated, onClose });

    fireEvent.change(screen.getByLabelText(/Topic/), { target: { value: 'Mandatory audits' } });
    // default selects all three (t/2849); narrow to a single Safetyist op-ed
    fireEvent.click(screen.getByRole('button', { name: 'Accelerationist' }));
    fireEvent.click(screen.getByRole('button', { name: 'Skeptic' }));
    fireEvent.click(screen.getByRole('button', { name: 'Draft op-ed' }));

    // Progress panel appears and the subscription is active.
    expect(screen.getByText('Drafting your op-ed…')).toBeTruthy();
    expect(onOpEdProgress).toHaveBeenCalledTimes(1);

    // A progress tick renders the voice's stage.
    act(() => { fireProgress({ set_id: 'set-9', voice: 'safetyist', stage: 'generating' }); });
    expect(screen.getByText('Writing the Safetyist op-ed')).toBeTruthy();

    await act(async () => { resolveCreate({ set_id: 'set-9' }); });

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('set-9'));
    expect(onClose).toHaveBeenCalled();
  });

  it('Cancel aborts the run with the id from the first progress event', async () => {
    createOpEdSet.mockReturnValue(new Promise<{ set_id: string }>(() => { /* never resolves */ }));
    open();

    fireEvent.change(screen.getByLabelText(/Topic/), { target: { value: 'Mandatory audits' } });
    // default selects all three (t/2849); narrow to a single Safetyist op-ed
    fireEvent.click(screen.getByRole('button', { name: 'Accelerationist' }));
    fireEvent.click(screen.getByRole('button', { name: 'Skeptic' }));
    fireEvent.click(screen.getByRole('button', { name: 'Draft op-ed' }));

    act(() => { fireProgress({ set_id: 'set-42', voice: 'safetyist', stage: 'queued' }); });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(cancelOpEdSet).toHaveBeenCalledWith('set-42');
  });

  it('surfaces an ActionableError Next Steps list on failure', async () => {
    createOpEdSet.mockRejectedValue(Object.assign(new Error('boom'), {
      problem: 'The generator could not be reached.',
      nextSteps: ['Check that PowerShell is installed', 'Retry in a moment'],
    }));
    open();

    fireEvent.change(screen.getByLabelText(/Topic/), { target: { value: 'Mandatory audits' } });
    // default selects all three (t/2849); narrow to a single Safetyist op-ed
    fireEvent.click(screen.getByRole('button', { name: 'Accelerationist' }));
    fireEvent.click(screen.getByRole('button', { name: 'Skeptic' }));
    fireEvent.click(screen.getByRole('button', { name: 'Draft op-ed' }));

    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(screen.getByText('The generator could not be reached.')).toBeTruthy();
    expect(screen.getByText('Check that PowerShell is installed')).toBeTruthy();
  });

  // t/467: free-pool refusals show Design's line (t/467#72, #74, #77), never the server's text.
  const refuse = (freePool: Record<string, unknown>) =>
    createOpEdSet.mockRejectedValue(Object.assign(new Error('raw server text'), { problem: 'raw server text', nextSteps: ['raw step'], freePool }));
  const draft = () => {
    fireEvent.change(screen.getByLabelText(/Topic/), { target: { value: 'Mandatory audits' } });
    // t/725: an anonymous visitor picks one voice (none is preselected); signed-in users have all three.
    const voice = screen.queryByRole('radio', { name: 'Safetyist' });
    if (voice) fireEvent.click(voice);
    fireEvent.click(screen.getByRole('button', { name: /^Draft/ }));
  };

  it('t/467: a pre-stream refusal shows the anonymous line, with no server text', async () => {
    h.anonymous = true;
    refuse({ code: 'free_pool_region', midStream: false });
    open();
    draft();
    await waitFor(() => expect(screen.getByText("Free op-eds aren't available in your region. To continue, sign in and add your own API key for this model in Settings > API Keys.")).toBeTruthy());
    expect(screen.queryByText('raw server text')).toBeNull();
    expect(h.loadOpEdSet).not.toHaveBeenCalled();
  });

  it('t/467: a session that could not be started, and the word-cap guard, show their own lines', async () => {
    h.anonymous = true;
    refuse({ code: 'anon_session_unavailable', midStream: false });
    const { unmount } = open();
    draft();
    await waitFor(() => expect(screen.getByText("Couldn't start creating op-eds without signing in. Try again in a minute.")).toBeTruthy());
    unmount();
    refuse({ code: 'anon_word_cap', midStream: false });
    open();
    draft();
    await waitFor(() => expect(screen.getByText('Without signing in, op-eds can be up to 1,500 words. Choose a shorter length, or sign in.')).toBeTruthy());
  });

  it('t/467: a signed-in user without a key gets the remedy without sign-in', async () => {
    refuse({ code: 'free_pool_exhausted', midStream: false });
    open();
    draft();
    await waitFor(() => expect(screen.getByText('Free op-eds have run out for now. Try again later, or add your own API key for this model in Settings > API Keys.')).toBeTruthy());
  });

  it('t/467: a stop partway through checks the set, then says the finished voices are saved', async () => {
    h.anonymous = true;
    h.loadOpEdSet.mockResolvedValue({ opeds: [{ status: 'complete' }, { status: 'failed' }] });
    refuse({ code: 'run_cost_ceiling', midStream: true, setId: 'set-7' });
    open();
    draft();
    await waitFor(() => expect(screen.getByText('This op-ed was stopped because it reached the spending limit for one free run. The voices that finished are saved. Open them from the My tab. Choosing fewer voices or a shorter length uses less.')).toBeTruthy());
    expect(h.loadOpEdSet).toHaveBeenCalledWith('set-7');
  });
});

// t/3992: one optional POV tag for one member, carried as params.tagSelection; refused at setup when
// the tag is too thin (TL t/3957#7 B(a)). Uses the committed registry (skeptic "critical", t/3956).
describe('NewOpEdDialog — POV tag (t/3992)', () => {
  const setSkepticNodes = (n: number) => useTaxonomyStore.setState({
    skeptic: { nodes: Array.from({ length: n }, (_, i) => ({ id: `skp-beliefs-${i}`, pov_tags: ['critical'] })) },
  } as never);
  const pickCritical = (mode: 'Scope' | 'Prioritize' = 'Scope') => {
    fireEvent.change(screen.getByLabelText('Tag within the perspective (optional)'), { target: { value: 'skeptic' } });
    fireEvent.change(screen.getByLabelText('Tag for skeptic'), { target: { value: 'critical' } });
    if (mode === 'Prioritize') fireEvent.click(screen.getByLabelText('Prioritize'));
  };

  it('sends params.tagSelection for the tagged voice', async () => {
    setSkepticNodes(6);
    createOpEdSet.mockReturnValue(new Promise(() => { /* never resolves */ }));
    open();
    fireEvent.change(screen.getByLabelText(/Topic/), { target: { value: 'Licensing' } });
    pickCritical();
    fireEvent.click(screen.getByRole('button', { name: /Draft/ }));
    await waitFor(() => expect(createOpEdSet).toHaveBeenCalledTimes(1));
    expect(createOpEdSet.mock.calls[0][0].params.tagSelection).toEqual({ pov: 'skeptic', tag: 'critical', mode: 'scope' });
  });

  it('an untagged set sends no tagSelection', async () => {
    createOpEdSet.mockReturnValue(new Promise(() => { /* never resolves */ }));
    open();
    fireEvent.change(screen.getByLabelText(/Topic/), { target: { value: 'Licensing' } });
    fireEvent.click(screen.getByRole('button', { name: /Draft/ }));
    await waitFor(() => expect(createOpEdSet).toHaveBeenCalledTimes(1));
    expect(createOpEdSet.mock.calls[0][0].params).not.toHaveProperty('tagSelection');
  });

  it('Draft is disabled while a Scope tag is below the minimum', () => {
    setSkepticNodes(3);
    open();
    fireEvent.change(screen.getByLabelText(/Topic/), { target: { value: 'Licensing' } });
    pickCritical();
    expect(screen.getByRole('button', { name: /Draft/ }).getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByRole('alert').textContent).toMatch(/minimum 5/);
  });

  it('deselecting the tagged voice drops the tag from the request', async () => {
    setSkepticNodes(6);
    createOpEdSet.mockReturnValue(new Promise(() => { /* never resolves */ }));
    open();
    fireEvent.change(screen.getByLabelText(/Topic/), { target: { value: 'Licensing' } });
    pickCritical();
    fireEvent.click(screen.getByRole('button', { name: 'Skeptic' }));
    fireEvent.click(screen.getByRole('button', { name: /Draft/ }));
    await waitFor(() => expect(createOpEdSet).toHaveBeenCalledTimes(1));
    expect(createOpEdSet.mock.calls[0][0].params).not.toHaveProperty('tagSelection');
  });
});

// t/725 (t/723; Design t/725#3, p/25#221): an anonymous visitor creates one voice at a time.
describe('NewOpEdDialog — anonymous visitors pick one voice (t/725)', () => {
  it('shows a radio group with no voice selected, the one-voice line, and the reason "Choose a voice"', () => {
    h.anonymous = true;
    open();
    const group = screen.getByRole('radiogroup', { name: /^Voice/ });
    expect(group).toBeTruthy();
    for (const name of ['Accelerationist', 'Safetyist', 'Skeptic']) {
      expect((screen.getByRole('radio', { name }) as HTMLElement).getAttribute('aria-checked')).toBe('false');
    }
    expect(screen.getByText('Without signing in, you can create one voice at a time. Sign in to create all three side by side.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Topic/), { target: { value: 'Mandatory audits' } });
    expect(screen.getByText('Choose a voice')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Draft/ }).getAttribute('aria-disabled')).toBe('true');
  });

  it('choosing a second voice replaces the first, and the count line names the one voice', () => {
    h.anonymous = true;
    open();
    fireEvent.click(screen.getByRole('radio', { name: 'Safetyist' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Skeptic' }));
    expect(screen.getByRole('radio', { name: 'Safetyist' }).getAttribute('aria-checked')).toBe('false');
    expect(screen.getByRole('radio', { name: 'Skeptic' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText('Will create 1 op-ed — Skeptic.')).toBeTruthy();
  });

  it('arrow keys move the choice, and only the checked chip (or the first, when none) is in the tab order', () => {
    h.anonymous = true;
    open();
    const radios = () => ['Accelerationist', 'Safetyist', 'Skeptic'].map(n => screen.getByRole('radio', { name: n }));
    expect(radios().map(r => r.getAttribute('tabindex'))).toEqual(['0', '-1', '-1']);
    fireEvent.keyDown(screen.getByRole('radiogroup', { name: /^Voice/ }), { key: 'ArrowRight' });
    expect(radios().map(r => r.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
    fireEvent.keyDown(screen.getByRole('radiogroup', { name: /^Voice/ }), { key: 'ArrowRight' });
    expect(radios().map(r => r.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false']);
    expect(radios().map(r => r.getAttribute('tabindex'))).toEqual(['-1', '0', '-1']);
    fireEvent.keyDown(screen.getByRole('radiogroup', { name: /^Voice/ }), { key: 'ArrowLeft' });
    expect(radios().map(r => r.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
  });

  it('a late-resolving anonymous session clears the three-voice default; a single choice already made stays', () => {
    const view = open();
    expect(screen.getByText('Will create 3 op-eds on the same topic', { exact: false })).toBeTruthy();
    h.anonymous = true;
    view.rerender(<NewOpEdDialog open onClose={vi.fn()} onCreated={vi.fn()} />);
    expect(screen.getByRole('radio', { name: 'Safetyist' }).getAttribute('aria-checked')).toBe('false');
    fireEvent.click(screen.getByRole('radio', { name: 'Safetyist' }));
    view.rerender(<NewOpEdDialog open onClose={vi.fn()} onCreated={vi.fn()} />);
    expect(screen.getByRole('radio', { name: 'Safetyist' }).getAttribute('aria-checked')).toBe('true');
  });

  it('signed-in users keep the multi-select chips and the three-voice default', () => {
    open();
    expect(screen.queryByRole('radiogroup', { name: /^Voice/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Safetyist' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByText(/create one voice at a time/)).toBeNull();
  });

  it("a 403 anon_oped_voices shows Design's line and never the server text", async () => {
    h.anonymous = true;
    createOpEdSet.mockRejectedValue(Object.assign(new Error('raw server text'), { problem: 'raw server text', nextSteps: [], freePool: { code: 'anon_oped_voices', midStream: false } }));
    open();
    fireEvent.change(screen.getByLabelText(/Topic/), { target: { value: 'Mandatory audits' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Safetyist' }));
    fireEvent.click(screen.getByRole('button', { name: /^Draft/ }));
    await waitFor(() => expect(screen.getByText('Sign in to create more than one voice at a time.')).toBeTruthy());
    expect(screen.queryByText('raw server text')).toBeNull();
  });
});
