// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment jsdom
// t/3055 (D-262): the acknowledgement starts unticked every time, is sent only when ticked, and is absent when there are no diagnostics.

import '@testing-library/jest-dom/vitest';
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { DebateSubmitDialogHost } from './DebateSubmitDialog';
import { askDebateSubmit, type DebateSubmitChoice } from './debateSubmit';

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
