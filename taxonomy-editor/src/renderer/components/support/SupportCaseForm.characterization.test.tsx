// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3256: characterization of SupportCaseForm, written against the code before its refactor.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const createSupportCase = vi.fn();
const uploadCaseAttachment = vi.fn();
vi.mock('@bridge', () => ({ api: { createSupportCase, uploadCaseAttachment } }));
const record = vi.fn();
const buildDump = vi.fn();
let recorder: unknown;
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => recorder }));
vi.mock('../../lib/dumpRedaction', () => ({ redactDumpForSharing: (s: string) => `redacted:${s}` }));

const { SupportCaseForm } = await import('./SupportCaseForm');

const GOOD = 'x'.repeat(20);
const MB = 1024 * 1024;
const onClose = vi.fn();
const onSubmitted = vi.fn();
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const subject = () => screen.getByPlaceholderText<HTMLInputElement>('Brief summary of the issue');
const description = () => screen.getByPlaceholderText<HTMLTextAreaElement>(/^Describe what happened/);
const overlay = () => document.querySelector('.dialog-overlay')!;
const names = () => [...document.querySelectorAll('.support-form-attachment-name')].map((e) => e.textContent);
const attachError = () => document.querySelector('.support-form-attach-error')?.textContent;
const hints = () => [...document.querySelectorAll('.support-form-label-hint')].map((e) => e.textContent);

const file = (name: string, type = 'text/plain', size = 4) => {
  const f = new File(['data'], name, { type });
  Object.defineProperty(f, 'size', { value: size });
  return f;
};
const fileInput = () => document.querySelector<HTMLInputElement>('input[type=file]')!;
const add = (...files: File[]) => fireEvent.change(fileInput(), { target: { files } });
const fill = (s = 'Subject', d = GOOD) => {
  fireEvent.change(subject(), { target: { value: s } });
  fireEvent.change(description(), { target: { value: d } });
};
const click = async (name: string) => { await act(async () => { fireEvent.click(button(name)); }); };
const show = () => render(<SupportCaseForm onClose={onClose} onSubmitted={onSubmitted} />);

/** One line per element: tag, class, the attributes that matter, and its own text. */
const outline = () => [...document.querySelectorAll('.dialog-overlay, .dialog-overlay *')].map((e) => {
  const attrs = ['id', 'role', 'aria-modal', 'aria-labelledby', 'aria-label', 'type', 'name', 'value', 'title', 'maxlength', 'rows', 'accept', 'multiple', 'disabled', 'checked']
    .filter((a) => e.hasAttribute(a)).map((a) => `${a}=${e.getAttribute(a)}`);
  const text = [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').replace(__APP_VERSION__, 'VERSION');
  return [e.tagName.toLowerCase(), e.className, ...attrs, text].filter(Boolean).join(' ; ');
}).join('\n');

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('UA');
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('OS');
  recorder = { record, buildDump };
  buildDump.mockReturnValue({ ndjson: 'dump' });
  createSupportCase.mockResolvedValue({ id: 'case-1' });
  uploadCaseAttachment.mockResolvedValue({});
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe('SupportCaseForm', () => {
  it('renders the form with an attachment, and the success panel', async () => {
    show();
    add(file('a.txt', 'text/plain', 1536));
    expect(outline()).toMatchSnapshot('form');
    fill();
    await click('Submit Case');
    expect(outline()).toMatchSnapshot('success');
  });

  it.each([
    ['', GOOD, true], ['   ', GOOD, true], ['s', 'x'.repeat(19), true], ['s', `${'x'.repeat(19)}  `, true],
    ['s', GOOD, false], ['s'.repeat(200), 'x'.repeat(5000), false], ['s'.repeat(201), GOOD, true], ['s', 'x'.repeat(5001), true],
  ])('submit is gated on trimmed lengths (case %#)', async (s, d, disabled) => {
    show();
    fill(s, d);
    expect(button('Submit Case').disabled).toBe(disabled);
  });

  it('counts trimmed characters and shows the minimum only while the description is too short', () => {
    show();
    expect(hints().slice(0, 2)).toEqual(['(0/200)', '(0/5000)']);
    fill(' ab ', ' abc ');
    expect(hints().slice(0, 2)).toEqual(['(2/200)', '(3/5000, min 20)']);
    fill('ab', GOOD);
    expect(hints()[1]).toBe('(20/5000)');
  });

  it('sends the trimmed case, uploads in order, then reports success and closes after 2 s', async () => {
    let finishCreate!: (v: { id: string }) => void;
    createSupportCase.mockReturnValue(new Promise((r) => { finishCreate = r; }));
    const finishUpload: (() => void)[] = [];
    uploadCaseAttachment.mockImplementation(() => new Promise<void>((r) => { finishUpload.push(r); }));
    show();
    const [a, b] = [file('a.txt'), file('b.txt')];
    add(a, b);
    fill(' Subject ', ` ${GOOD} `);
    fireEvent.click(screen.getByLabelText('High'));
    await click('Submit Case');
    expect(createSupportCase).toHaveBeenCalledWith({
      subject: 'Subject', description: GOOD, priority: 'high',
      systemInfo: { appVersion: __APP_VERSION__, browser: 'UA', os: 'OS', deploymentMode: 'electron' },
    });
    const busy = (label: string) => {
      expect(button(label).disabled).toBe(true);
      expect(button('Cancel').disabled).toBe(true);
      expect([subject().disabled, description().disabled, button('Add File').disabled, button('Remove a.txt').disabled]).toEqual([true, true, true, true]);
      expect([button('Include Diagnostics').disabled, screen.getByLabelText<HTMLInputElement>('Low').disabled]).toEqual([true, true]);
      fireEvent.mouseDown(overlay());
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
      expect(onClose).not.toHaveBeenCalled();
    };
    busy('Submitting...');
    await act(async () => finishCreate({ id: 'case-9' }));
    busy('Uploading 1/2...');
    await act(async () => finishUpload[0]());
    busy('Uploading 2/2...');
    expect(onSubmitted).not.toHaveBeenCalled();
    await act(async () => finishUpload[1]());
    expect(uploadCaseAttachment.mock.calls).toEqual([['case-9', a], ['case-9', b]]);
    expect(onSubmitted).toHaveBeenCalledExactlyOnceWith('case-9');
    act(() => { vi.advanceTimersByTime(1999); });
    expect(onClose).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1); });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it.each([[new Error('down'), 'Error', 'down', 'Error: down'], ['plain', 'Error', 'plain', 'plain']])(
    'a failed create is recorded and shown, and Retry is on with the fields open (case %#)', async (err, name, shown, message) => {
      createSupportCase.mockRejectedValue(err);
      show();
      add(file('a.txt'));
      fill();
      await click('Submit Case');
      expect(document.querySelector('.support-form-error-msg')?.textContent).toBe(`Failed to create case: ${shown}`);
      expect(record).toHaveBeenCalledExactlyOnceWith({
        type: 'system.error', component: 'support-case-form', level: 'error', message: 'Failed to create support case',
        error: { name, message, stack: (err as Error).stack },
      });
      expect(uploadCaseAttachment).not.toHaveBeenCalled();
      expect([button('Retry').disabled, subject().disabled, button('Cancel').disabled]).toEqual([false, false, false]);
      fireEvent.mouseDown(overlay());
      expect(onClose).toHaveBeenCalledOnce();
    });

  it('Retry after a failed create sends the case again (t/3260)', async () => {
    createSupportCase.mockRejectedValueOnce(new Error('down'));
    show();
    fill();
    await click('Submit Case');
    await click('Retry');
    expect(createSupportCase).toHaveBeenCalledTimes(2);
  });

  it('Retry after a failed upload sends only the rest, to the same case (t/3260)', async () => {
    uploadCaseAttachment.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('413'));
    show();
    const [a, b] = [file('a.txt'), file('b.txt')];
    add(a, b);
    fill();
    await click('Submit Case');
    expect(subject().disabled).toBe(true);
    // The file already on the case says so and can't be removed; the failed one can.
    expect(document.body.textContent).toContain('Sent');
    expect(document.querySelector('[aria-label="Remove a.txt"]')).toBeNull();
    expect(document.querySelector('[aria-label="Remove b.txt"]')).not.toBeNull();
    await click('Retry');
    expect(createSupportCase).toHaveBeenCalledOnce();
    expect(uploadCaseAttachment.mock.calls.map(c => c[1])).toEqual([a, b, b]);
  });

  it('a failed upload stops there, names the file and is recorded', async () => {
    const err = new Error('413');
    uploadCaseAttachment.mockRejectedValue(err);
    show();
    add(file('a.txt'), file('b.txt'));
    fill();
    await click('Submit Case');
    expect(document.querySelector('.support-form-error-msg')?.textContent)
      .toBe('Case created (case-1) but attachment upload failed: a.txt. Press Retry, or remove that file and then press Retry.');
    expect(record).toHaveBeenCalledExactlyOnceWith({
      type: 'system.error', component: 'support-case-form', level: 'error', message: 'Failed to upload attachment a.txt',
      error: { name: 'Error', message: 'Error: 413', stack: err.stack },
    });
    expect(uploadCaseAttachment).toHaveBeenCalledOnce();
    expect(onSubmitted).not.toHaveBeenCalled();
  });

  it.each([
    ['type', [file('x.zip', 'application/zip')], [], 'File type not allowed: application/zip. Allowed: images, video/webm, JSON, text.'],
    ['no type', [file('x', '')], [], 'File type not allowed: unknown. Allowed: images, video/webm, JSON, text.'],
    ['over 10 MB', [file('big', 'image/png', 10 * MB + 1), file('ok')], ['ok'], 'big exceeds 10 MB limit (10.0 MB)'],
    ['exactly 10 MB', [file('ten', 'video/webm', 10 * MB)], ['ten'], undefined],
    ['six files', ['1', '2', '3', '4', '5', '6'].map((n) => file(n)), ['1', '2', '3', '4', '5'], 'Maximum 5 attachments allowed'],
    ['exactly 50 MB', ['1', '2', '3', '4', '5'].map((n) => file(n, 'image/png', 10 * MB)), ['1', '2', '3', '4', '5'], undefined],
  ])('attachment rule: %s', (_, files, kept, error) => {
    show();
    add(...files);
    expect(names()).toEqual(kept);
    expect(attachError()).toBe(error);
    expect(button('Add File').disabled).toBe(kept.length === 5);
    expect(button('Include Diagnostics').disabled).toBe(kept.length === 5);
  });

  it('formats sizes, removes one attachment, and clears an attachment error after 4 s', () => {
    show();
    add(file('b', 'text/plain', 1023), file('k', 'text/plain', 1024), file('m', 'text/plain', MB), file('bad', 'x/y'));
    expect([...document.querySelectorAll('.support-form-attachment-size')].map((e) => e.textContent)).toEqual(['1023 B', '1.0 KB', '1.0 MB']);
    expect(hints()[2]).toBe('(3/5, 1.0 MB)');
    fireEvent.click(button('Remove k'));
    expect(names()).toEqual(['b', 'm']);
    act(() => { vi.advanceTimersByTime(3999); });
    expect(attachError()).toMatch(/x\/y/);
    act(() => { vi.advanceTimersByTime(1); });
    expect(attachError()).toBeUndefined();
  });

  it('Add File opens the hidden file input', () => {
    show();
    const open = vi.spyOn(fileInput(), 'click');
    fireEvent.click(button('Add File'));
    expect(open).toHaveBeenCalledOnce();
  });

  it('Include Diagnostics attaches one redacted dump', async () => {
    show();
    fireEvent.click(button('Include Diagnostics'));
    expect(buildDump).toHaveBeenCalledWith('manual');
    expect(names()).toEqual(['flight-recorder-dump.jsonl']);
    expect([button('Diagnostics Attached').disabled, button('Diagnostics Attached').title]).toEqual([true, 'Diagnostics already attached']);
    fill();
    await click('Submit Case');
    const sent = uploadCaseAttachment.mock.calls[0][1] as File;
    expect([sent.type, sent.size]).toEqual(['application/json', 'redacted:dump'.length]);
  });

  it('Include Diagnostics reports a missing recorder and a failed dump', () => {
    show();
    recorder = null;
    fireEvent.click(button('Include Diagnostics'));
    expect(attachError()).toBe('Flight recorder not available');
    recorder = { record, buildDump };
    const err = new Error('no dump');
    buildDump.mockImplementation(() => { throw err; });
    fireEvent.click(button('Include Diagnostics'));
    expect(attachError()).toBe('Failed to capture diagnostics');
    expect(record).toHaveBeenCalledExactlyOnceWith({
      type: 'system.error', component: 'support-case-form', level: 'error', message: 'Failed to build flight recorder dump for attachment',
      error: { name: 'Error', message: 'Error: no dump', stack: err.stack },
    });
  });

  it('pasting attaches images only, and only while focus is inside the form', () => {
    vi.setSystemTime(1234);
    show();
    const item = (type: string, f: File | null) => ({ type, getAsFile: () => f });
    const paste = (items?: unknown[]) => fireEvent.paste(window, items ? { clipboardData: { items } } : {});
    expect(paste([item('text/plain', file('t'))])).toBe(true);
    expect(paste([item('image/png', null)])).toBe(true);
    expect(paste()).toBe(true);
    expect(names()).toEqual([]);
    expect(paste([item('image/jpeg', file('p', 'image/jpeg')), item('image/', file('q', 'image/png'))])).toBe(false);
    expect(names()).toEqual(['screenshot-1234.jpeg', 'screenshot-1234.png']);
    (document.activeElement as HTMLElement).blur();
    expect(paste([item('image/png', file('r', 'image/png'))])).toBe(true);
    expect(names()).toHaveLength(2);
  });

  it('closes on the overlay, Escape and Cancel, but not on a click inside', () => {
    show();
    fireEvent.mouseDown(screen.getByRole('dialog'));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.mouseDown(overlay());
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    fireEvent.click(button('Cancel'));
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});
