// @vitest-environment jsdom
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const bridge = vi.hoisted(() => ({ topicList: vi.fn() }));
vi.mock('@bridge', () => ({ api: bridge }));

import { DocumentsMissingNote } from './DocumentsMissingNote';

const row = (open: boolean, documentsMissing: boolean) => ({ path: 'C:\\t', id: 't', name: 'T', open, documentsMissing });

beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);

describe('DocumentsMissingNote (t/3462)', () => {
  it('says so when the open topic is missing its documents', async () => {
    bridge.topicList.mockResolvedValue({ disabled: null, topics: [row(true, true)] });
    render(<DocumentsMissingNote />);
    expect((await screen.findByRole('status')).textContent).toBe("This topic's documents aren't on this computer, so they can't be opened here.");
  });

  it('says nothing for the open topic with documents, whatever other topics lack', async () => {
    bridge.topicList.mockResolvedValue({ disabled: null, topics: [row(false, true), row(true, false)] });
    render(<DocumentsMissingNote />);
    await waitFor(() => expect(bridge.topicList).toHaveBeenCalled());
    expect(screen.queryByRole('status')).toBeNull();
  });
});
