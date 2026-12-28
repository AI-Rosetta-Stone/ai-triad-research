// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment jsdom

// t/3554: saving a rewrite as its own item instead of changing the idea.

import '@testing-library/jest-dom/vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const nearestCopy = vi.hoisted(() => vi.fn(async () => null as string | null));
vi.mock('./useNearCopies', () => ({ nearestCopy }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { NewItemForm, type AddResult } from './NewItemForm';

const proposed = { label: 'Open weights', description: 'Narrower point.\nEncompasses: school audits.\nExcludes: closed APIs.' };

function Harness({ onAdd, onAdded = () => {}, parentLabel }: { onAdd: () => Promise<AddResult>; onAdded?: (id: string) => void; parentLabel?: string }) {
  const [text, setText] = useState(proposed);
  return <NewItemForm parentLabel={parentLabel} currentLabel="Open weights" proposed={proposed} text={text} onText={setText} prefix="acc" onAdd={onAdd} onAdded={onAdded}
    onBack={() => {}} onDismiss={() => {}} renderCopy={id => <span>{id}</span>} />;
}

const add = () => screen.getByRole('button', { name: 'Add new item' });
const title = () => screen.getByLabelText('Title for the new item');

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('NewItemForm', () => {
  it('needs a title of its own and keeps the three lines', () => {
    render(<Harness onAdd={vi.fn()} />);
    expect(title()).toHaveFocus();
    expect(add()).toBeDisabled();
    expect(screen.getByText('Give the new item a title of its own.')).toBeInTheDocument();
    fireEvent.change(title(), { target: { value: 'School audits' } });
    expect(add()).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'one line' } });
    expect(add()).toBeDisabled();
    expect(screen.getByText('The text needs its three lines: the idea, Encompasses, Excludes.')).toBeInTheDocument();
  });

  it('says where the new item will be filed', () => {
    render(<Harness onAdd={vi.fn()} />);
    expect(screen.getByText(/filed under it, as a narrower version/)).toBeInTheDocument();
    cleanup();
    render(<Harness onAdd={vi.fn()} parentLabel="Access" />);
    expect(screen.getByText(/filed beside it, under “Access”/)).toBeInTheDocument();
  });

  it('warns about a near-copy after a changed field is left, and can still add', async () => {
    render(<Harness onAdd={vi.fn()} />);
    nearestCopy.mockResolvedValue('acc-beliefs-002');
    fireEvent.change(title(), { target: { value: 'School audits' } });
    fireEvent.blur(title());
    expect(await screen.findByText('acc-beliefs-002')).toBeInTheDocument();
    expect(add()).toBeEnabled();
    expect(add()).not.toHaveClass('btn-primary');
  });

  it('offers the override after a gate refuses, and sends it on the next press', async () => {
    const onAdd = vi.fn(async () => ({ ok: false, error: 'Unsupported by debate evidence', refusedBy: 'evidence' as const }));
    render(<Harness onAdd={onAdd} />);
    fireEvent.change(title(), { target: { value: 'School audits' } });
    fireEvent.click(add());
    fireEvent.click(await screen.findByRole('button', { name: 'Add anyway (no evidence)' }));
    await waitFor(() => expect(onAdd).toHaveBeenLastCalledWith(expect.anything(), { allowUnsupportedEvidence: true }));
  });

  it('keeps the text and says why when the save fails', async () => {
    const onAdded = vi.fn();
    render(<Harness onAdd={async () => ({ ok: false, error: 'disk full' })} onAdded={onAdded} />);
    fireEvent.change(title(), { target: { value: 'School audits' } });
    fireEvent.click(add());
    expect(await screen.findByText('disk full')).toBeInTheDocument();
    expect(title()).toHaveValue('School audits');
    await waitFor(() => expect(add()).toBeEnabled());
    expect(onAdded).not.toHaveBeenCalled();
  });
});
