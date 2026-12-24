// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment jsdom
// t/3055 (D-262): the acknowledgement starts unticked every time, is sent only when ticked, and is absent when there are no diagnostics.

import '@testing-library/jest-dom/vitest';
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { DebateSubmitDialogHost } from './DebateSubmitDialog';
import { askDebateSubmit, diagnosticsNotice, type DebateSubmitChoice } from './debateSubmit';

afterEach(cleanup);

function open(hasDiagnostics = true): Promise<DebateSubmitChoice | null> {
  let answer!: Promise<DebateSubmitChoice | null>;
  act(() => { answer = askDebateSubmit({ title: 'A debate', isAdmin: false, hasDiagnostics }); });
  return answer;
}
const box = () => screen.getByRole('checkbox', { name: 'I understand. Also publish the AI diagnostics.' });
const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Submit' }));

describe('debate submit dialog (t/3055)', () => {
  it('submits without the acknowledgement unless ticked, and starts unticked again', async () => {
    render(<DebateSubmitDialogHost />);
    const first = open();
    expect(box()).not.toBeChecked();
    fireEvent.click(box());
    submit();
    await expect(first).resolves.toEqual({ publishDiagnosticsAck: true });

    const second = open();
    expect(box()).not.toBeChecked();
    submit();
    await expect(second).resolves.toEqual({});
  });

  it('tells a web admin it publishes at once; a desktop admin is told it is reviewed', () => {
    render(<DebateSubmitDialogHost />);
    act(() => { void askDebateSubmit({ title: 'A debate', isAdmin: true, hasDiagnostics: true }); });
    expect(screen.getByRole('dialog').textContent).toContain('as soon as you publish.');
    (window as { electronAPI?: unknown }).electronAPI = {};
    try {
      act(() => { void askDebateSubmit({ title: 'A debate', isAdmin: true, hasDiagnostics: true }); });
      expect(screen.getByRole('dialog').textContent).toContain('If your debate is approved');
      expect(screen.getByRole('button', { name: 'Submit' })).toBeInTheDocument();
    } finally { delete (window as { electronAPI?: unknown }).electronAPI; }
  });

  it('cancel answers null', async () => {
    render(<DebateSubmitDialogHost />);
    const answer = open();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await expect(answer).resolves.toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a debate with no diagnostics shows no diagnostics group', async () => {
    render(<DebateSubmitDialogHost />);
    const answer = open(false);
    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '  look at S2  ' } });
    submit();
    await expect(answer).resolves.toEqual({ note: 'look at S2' });
  });
});

describe('diagnosticsNotice (t/3055)', () => {
  const ticked = { publishDiagnosticsAck: true as const };

  it('says nothing was published only to someone who ticked the box', () => {
    expect(diagnosticsNotice('not_published', ticked, false)).toBe('Submitted without diagnostics.');
    expect(diagnosticsNotice('not_published', ticked, true)).toBe('Published to the community without diagnostics.');
    expect(diagnosticsNotice('not_published', {}, false)).toBeNull();
    expect(diagnosticsNotice('published', ticked, false)).toBeNull();
    expect(diagnosticsNotice(undefined, ticked, false)).toBeNull();
  });

  it('gives the size reason, and never calls a desktop submission published', () => {
    expect(diagnosticsNotice('over_cap', ticked, false)).toBe('Submitted without diagnostics: they were too large.');
    expect(diagnosticsNotice('over_cap', ticked, true)).toBe('Published to the community without diagnostics: they were too large.');
    (window as unknown as { electronAPI?: object }).electronAPI = {};
    try {
      expect(diagnosticsNotice('not_published', ticked, true)).toBe('Submitted without diagnostics.');
    } finally {
      delete (window as unknown as { electronAPI?: object }).electronAPI;
    }
  });

  it('lists deleted statements among what can be published', () => {
    render(<DebateSubmitDialogHost />);
    act(() => { void askDebateSubmit({ title: 'T', isAdmin: false, hasDiagnostics: true }); });
    expect(screen.getByText('statements you deleted, where a later prompt quotes them')).toBeInTheDocument();
  });
});
