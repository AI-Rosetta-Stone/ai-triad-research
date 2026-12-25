// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

const h = vi.hoisted(() => ({ read: undefined as undefined | (() => Promise<unknown>) }));
vi.mock('@bridge', () => ({ api: { get getSourceMarks() { return h.read; } } }));

import { useWithoutEvidenceFilter } from './withoutEvidence';
import { resetSourceMarksForTests } from './useSourceMarks';

const NODES = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
function List({ camp = 'x' }: { camp?: string }) {
  const { shown, bar } = useWithoutEvidenceFilter(NODES, camp);
  return <>{bar}<p data-testid="shown">{shown.map(n => n.id).join(',')}</p></>;
}
const marks = async () => ({ status: 'marks', noSourceNodeIds: ['a'], citedDocumentCounts: { c: 1 } });
const shown = () => screen.getByTestId('shown').textContent;

describe("the 'Without evidence' filter (t/3196)", () => {
  beforeEach(() => { resetSourceMarksForTests(); vi.unstubAllEnvs(); h.read = marks; });

  it('counts both levels, keeps only them when on, and is off again for another camp', async () => {
    const { rerender } = render(<List />);
    expect(await screen.findByText('3 nodes · 2 without evidence')).toBeInTheDocument();
    expect(shown()).toBe('a,b,c');
    fireEvent.click(screen.getByRole('checkbox', { name: /Without evidence/ }));
    expect(shown()).toBe('a,c');
    rerender(<List camp="y" />);
    expect(shown()).toBe('a,b,c');
  });

  it.each([['the setting is off', async () => ({ status: 'off' })], ['the index cannot tell', async () => ({ status: 'cannot-tell' })]])('is not offered when %s', async (_name, read) => {
    h.read = read;
    render(<List />);
    await new Promise(r => setTimeout(r, 0));
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(shown()).toBe('a,b,c');
  });

  it('is not offered on the hosted site', async () => {
    vi.stubEnv('VITE_TARGET', 'web');
    render(<List />);
    await new Promise(r => setTimeout(r, 0));
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });
});
