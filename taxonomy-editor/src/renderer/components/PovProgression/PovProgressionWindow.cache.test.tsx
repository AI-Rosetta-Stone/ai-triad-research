// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2020: the POV Progression window's label lookup reads the four files through the shared cache.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { makeCountingTaxonomy, type CountingTaxonomy } from '../../bridge/__tests__/taxonomyCacheHarness';

const h = vi.hoisted(() => ({ load: (() => Promise.resolve(null)) as (pov: string, opts?: { fresh?: boolean }) => Promise<unknown> }));
vi.mock('@bridge', () => ({ api: { loadTaxonomyFile: (pov: string, opts?: { fresh?: boolean }) => h.load(pov, opts), onDiagnosticsStateUpdate: () => () => undefined } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../../hooks/usePopoutTheme', () => ({ usePopoutTheme: () => undefined }));
vi.mock('./PovProgressionView', () => ({ PovProgressionView: () => null }));

const { PovProgressionWindow } = await import('./PovProgressionWindow');

let tax: CountingTaxonomy;
beforeEach(() => { tax = makeCountingTaxonomy(); h.load = tax.loadTaxonomyFile; });

describe('PovProgressionWindow through the shared taxonomy cache', () => {
  it('opening the window twice: one GET per file in all', async () => {
    const first = render(<PovProgressionWindow />);
    await waitFor(() => expect(tax.total()).toBe(4));
    first.unmount();
    render(<PovProgressionWindow />);
    await new Promise(r => setTimeout(r, 20));
    expect(tax.total()).toBe(4);
    for (const pov of ['accelerationist', 'safetyist', 'skeptic', 'situations']) expect(tax.gets(pov)).toBe(1);
  });
});
