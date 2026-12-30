// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3772: the step between the Home request and the dialog: the host hands the prefill's use to NewDebateDialog.
import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';

const { dialog } = vi.hoisted(() => ({ dialog: vi.fn(() => null) }));
vi.mock('./NewDebateDialog', async importOriginal => ({ ...await importOriginal<object>(), NewDebateDialog: dialog }));

const { NewDebateDialogHost } = await import('./DebateLibraryPanel');

describe('NewDebateDialogHost (t/3772)', () => {
  it('opens the dialog with the prefill\u2019s use', () => {
    render(<NewDebateDialogHost prefill={{ topic: '', use: 'test_draft' }} onClose={() => {}} />);
    expect(dialog).toHaveBeenCalledWith(expect.objectContaining({ initialUse: 'test_draft' }), undefined);
  });
});
