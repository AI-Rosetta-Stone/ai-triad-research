// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import { flatModelOptions, ModelPickerFlat } from './ModelPickerFlat';

const REGISTRY = {
  gemini: [{ value: 'g-flash', label: 'Flash' }, { value: 'g-pro', label: 'Pro' }],
  empty: [],
  claude: [{ value: 'c-haiku', label: 'Haiku' }],
};

describe('flatModelOptions (t/1515)', () => {
  it('flattens every backend in registry order and suffixes the label with the backend', () => {
    expect(flatModelOptions(REGISTRY)).toEqual([
      { value: 'g-flash', label: 'Flash (gemini)', backend: 'gemini' },
      { value: 'g-pro', label: 'Pro (gemini)', backend: 'gemini' },
      { value: 'c-haiku', label: 'Haiku (claude)', backend: 'claude' },
    ]);
  });

  it('applies the caller\'s filter to the option AS DISPLAYED (suffix included), keeping order', () => {
    expect(flatModelOptions(REGISTRY, (o) => /claude/.test(o.label)).map((o) => o.value)).toEqual(['c-haiku']);
    expect(flatModelOptions(REGISTRY, (o) => o.backend === 'gemini' && o.value !== 'g-flash').map((o) => o.value)).toEqual(['g-pro']);
  });

  it('is empty for an empty registry or a filter that accepts nothing', () => {
    expect(flatModelOptions({})).toEqual([]);
    expect(flatModelOptions(REGISTRY, () => false)).toEqual([]);
  });

  it('does not mutate the registry', () => {
    const copy = JSON.parse(JSON.stringify(REGISTRY));
    flatModelOptions(REGISTRY, () => true);
    expect(REGISTRY).toEqual(copy);
  });
});

describe('ModelPickerFlat (t/1515)', () => {
  it('renders one select with one option per entry, the given class and value, and no other attribute on the options', () => {
    const { container } = render(<ModelPickerFlat className="my-select" value="b" onChange={() => {}} options={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]} />);
    const select = container.querySelector('select') as HTMLSelectElement;
    expect(container.children).toHaveLength(1);
    expect(select.className).toBe('my-select');
    expect(select.value).toBe('b');
    expect(Array.from(select.options).map((o) => [o.value, o.textContent, o.getAttributeNames().join(',')])).toEqual([['a', 'A', 'value'], ['b', 'B', 'value']]);
  });

  it('has no class attribute when none is given and reports the chosen value to onChange', () => {
    const onChange = vi.fn();
    const { container } = render(<ModelPickerFlat value="a" onChange={onChange} options={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]} />);
    const select = container.querySelector('select') as HTMLSelectElement;
    expect(select.hasAttribute('class')).toBe(false);
    fireEvent.change(select, { target: { value: 'b' } });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('b');
  });
});
