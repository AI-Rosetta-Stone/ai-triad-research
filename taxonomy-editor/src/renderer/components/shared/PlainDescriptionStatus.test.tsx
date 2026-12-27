// @vitest-environment jsdom
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3561: what the reader is told about a plain description, and the button that writes all the missing ones.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

const h = vi.hoisted(() => ({ missing: ['a', 'b', 'c'], request: vi.fn(), stop: vi.fn() }));
vi.mock('../../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: Object.assign((select: (s: object) => unknown) => select({}), { getState: () => ({}) }) }));
vi.mock('../../utils/plainDescriptionQueue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/plainDescriptionQueue')>()),
  missingPlainDescriptions: () => h.missing,
  requestPlainDescriptions: h.request,
  stopPlainDescriptions: h.stop,
}));
vi.mock('@bridge', () => ({ api: {} }));

import { PlainDescriptionStatus } from './PlainDescriptionStatus';
import { usePlainDescriptionStore, type PlainJob } from '../../utils/plainDescriptionQueue';

function show(job: PlainJob | null, plain: string | null = null, showState = true) {
  usePlainDescriptionStore.setState({ jobs: job ? { a: job } : {} });
  return render(<PlainDescriptionStatus nodeId="a" plainDescription={plain} showState={showState} />);
}

afterEach(() => { cleanup(); h.request.mockReset(); h.missing = ['a', 'b', 'c']; });

describe('PlainDescriptionStatus (t/3561)', () => {
  // The region is there before it has anything to say, so a screen reader announces the change.
  it('keeps an empty status region when there is a plain description', () => {
    show(null, 'Plain.');
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('while several are being written offers Stop, which empties the line', () => {
    usePlainDescriptionStore.setState({ jobs: { a: { state: 'queued' }, b: { state: 'queued' } } });
    render(<PlainDescriptionStatus nodeId="a" plainDescription={null} showState />);
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(h.stop).toHaveBeenCalled();
  });

  it('a missing one says so and offers to write all the missing ones', () => {
    show(null);
    expect(screen.getByText('No plain version yet. This is the full text.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Write all 3 missing plain versions' }));
    expect(h.request).toHaveBeenCalledWith(expect.any(Function), ['a', 'b', 'c']);
  });

  it('writes this one from its own button, with no "all" button when it is the only one missing', () => {
    h.missing = ['a'];
    show(null);
    expect(screen.getAllByRole('button')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Write the plain version' }));
    expect(h.request).toHaveBeenCalledWith(expect.any(Function), ['a']);
  });

  it('a failed one can be tried again from the message', () => {
    show({ state: 'failed', reason: 'The key was refused.' });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(h.request).toHaveBeenCalledWith(expect.any(Function), ['a']);
  });

  it.each([
    [{ state: 'waiting' } as PlainJob, 'A new plain version is written when you save.'],
    [{ state: 'queued' } as PlainJob, 'Writing the plain version…'],
    [{ state: 'failed', reason: 'The key was refused.' } as PlainJob, 'Couldn’t write the plain version. The key was refused.'],
  ])('%o', (job, line) => {
    show(job);
    expect(screen.getByText(line)).toBeInTheDocument();
  });

  it('beside the full text shows only that a hand-fixed version was removed', () => {
    show({ state: 'waiting', replacedHandWritten: true }, null, false);
    expect(screen.getByRole('status')).toHaveTextContent('The full text changed, so the plain version fixed by hand was removed.');
    expect(screen.queryByText(/written when you save/)).toBeNull();
  });
});
