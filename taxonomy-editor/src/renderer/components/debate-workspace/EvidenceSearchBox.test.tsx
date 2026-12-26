// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3535: the Evidence search box never writes over what the reader is typing. Driven with react-dom and real timers, without act(), because the fault is in the
// gap between a search applying and React drawing it, which act() closes. The case is the Tech Lead's (PR #8889).

import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';

vi.mock('./EvidenceParts', () => ({ useQualityOf: () => () => null }));

import { FilterBar } from './EvidenceFilterBar';

const empty = { search: '', type: '', speaker: '', quality: '', source: '' };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const box = () => document.querySelector('input[type=search]') as HTMLInputElement;

function type(text: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box(), text);
  box().dispatchEvent(new Event('input', { bubbles: true }));
}

/** The bar over real filter state; `onApplied` runs inside each apply, before React draws it. */
function mount(onApplied: (applies: number) => void) {
  let applies = 0;
  let clear = () => {};
  function Host() {
    const [filters, setFilters] = useState(empty);
    clear = () => setFilters(empty);
    const props = {
      rows: [], filters, speakerLabel: (s: string) => s, clear, sort: null, onSortBy: () => {}, wide: true, filtersOpen: false, setFiltersOpen: () => {},
      onChange: (next: typeof empty) => { setFilters(next); onApplied(++applies); },
    };
    return <FilterBar {...(props as unknown as Parameters<typeof FilterBar>[0])} />;
  }
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  root.render(<Host />);
  return { applies: () => applies, clear: () => clear(), unmount: () => { root.unmount(); host.remove(); } };
}

describe('Evidence search box (t/3535)', () => {
  const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  let was: boolean | undefined;
  beforeAll(() => { was = g.IS_REACT_ACT_ENVIRONMENT; g.IS_REACT_ACT_ENVIRONMENT = false; });
  afterAll(() => { g.IS_REACT_ACT_ENVIRONMENT = was; });
  afterEach(() => { document.body.innerHTML = ''; }); // a failed case must not leave its box for the next one to find

  it('keeps a key typed after a search applies and before the redraw', async () => {
    const bar = mount(applies => { if (applies === 1) type('abc'); });
    await sleep(80);
    type('ab');
    await sleep(700);
    expect({ box: box().value, applies: bar.applies() }).toEqual({ box: 'abc', applies: 2 });
    bar.unmount();
  });

  it('still empties when the filters are cleared', async () => {
    const bar = mount(() => {});
    await sleep(80);
    type('ab');
    await sleep(500);
    bar.clear();
    await sleep(80);
    expect(box().value).toBe('');
    bar.unmount();
  });
});
