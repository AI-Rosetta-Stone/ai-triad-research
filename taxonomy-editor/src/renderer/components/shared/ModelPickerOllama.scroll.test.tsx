// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Design (#6221): the picker's error and empty lines are brought into view when the status turns to error or empty (a sticky dialog footer
// otherwise hides them); loading and loaded do not scroll.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render } from '@testing-library/react';
import { OllamaStateLine } from './ModelPickerOllama';
import type { AvailableModelsResult } from '../../hooks/useAvailableModels';

const scroll = vi.fn();
beforeEach(() => { scroll.mockClear(); Element.prototype.scrollIntoView = scroll; });

const avail = (status: AvailableModelsResult['status'], extra: Partial<AvailableModelsResult> = {}) => ({ status, host: '127.0.0.1:11434', models: [], ...extra }) as AvailableModelsResult;
const line = (a: AvailableModelsResult) => <OllamaStateLine id="x" avail={a} listed={false} model="" onSetServer={() => {}} />;

describe('OllamaStateLine scroll into view', () => {
  it('scrolls an error line into view, nearest', () => {
    render(line(avail('error', { error: "Can't reach Ollama at http://127.0.0.1:9: connection refused." })));
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
  });
  it('scrolls an empty line into view', () => {
    render(line(avail('empty')));
    expect(scroll).toHaveBeenCalledTimes(1);
  });
  it('does not scroll while loading or when loaded', () => {
    render(line(avail('loading')));
    render(line(avail('loaded')));
    expect(scroll).not.toHaveBeenCalled();
  });
  it('holds no hooks: the pickers call it as a function, and the status changes between renders (React #310 in the packed app)', () => {
    const Host = ({ a }: { a: AvailableModelsResult }) => <>{OllamaStateLine({ id: 'x', avail: a, listed: false, model: '', onSetServer: () => {} })}</>;
    const { rerender } = render(<Host a={avail('loading')} />);
    expect(() => rerender(<Host a={avail('error', { error: 'down' })} />)).not.toThrow();
    expect(scroll).toHaveBeenCalledTimes(1);
  });
});
