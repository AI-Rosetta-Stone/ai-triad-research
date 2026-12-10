// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1768 (TL review of #6527): pressing the active view row scrolls the page to the top; with no scroller to scroll that is a logged fallback, not silence.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, fireEvent, cleanup } from '@testing-library/react';
import { TranscriptOutline, type OutlineTranscriptEntry } from './TranscriptOutline';
import * as fallbackWarn from './fallbackWarn';

vi.mock('../../utils/scrollWithin', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../utils/scrollWithin')>()), scrollWithin: vi.fn() }));
afterEach(() => { cleanup(); document.body.innerHTML = ''; vi.restoreAllMocks(); });

const entry = (id: string, type: string, speaker?: string): OutlineTranscriptEntry => ({ id, type, speaker });
const transcript = [entry('o1', 'opening', 'acc'), entry('d1', 'statement', 'acc')];
const pressActive = () => fireEvent.click(document.querySelector('.transcript-outline-view--active') as HTMLElement);

describe('scrollTopOfView', () => {
  it('warns once when there is no .debate-scroll-content', () => {
    const warn = vi.spyOn(fallbackWarn, 'warnFallback').mockImplementation(() => {});
    render(<TranscriptOutline transcript={transcript} view="brief" reportState={{ available: true }} />);
    pressActive();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe('TranscriptOutline');
  });
  it('scrolls the scroller to the top and does not warn when it exists', () => {
    const warn = vi.spyOn(fallbackWarn, 'warnFallback').mockImplementation(() => {});
    const scroller = document.createElement('div');
    scroller.className = 'debate-scroll-content';
    scroller.scrollTo = vi.fn() as never;
    document.body.appendChild(scroller);
    render(<TranscriptOutline transcript={transcript} view="brief" reportState={{ available: true }} />, { container: document.body.appendChild(document.createElement('div')) });
    pressActive();
    expect(scroller.scrollTo).toHaveBeenCalledWith({ top: 0 });
    expect(warn).not.toHaveBeenCalled();
  });
});
