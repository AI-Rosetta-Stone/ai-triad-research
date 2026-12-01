// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { bulkDeleteNote, BULK_DELETE_NOTE_WEB, BULK_DELETE_NOTE_DESKTOP } from './debateBulkDeleteCopy';

// t/920 part 2: web must not say 'permanently' (a backup lives up to 60 days); desktop must not mention a backup.
describe('bulkDeleteNote', () => {
  it('web says what happens now, then the up-to-60-day backup, and never "permanently"', () => {
    const t = bulkDeleteNote(true);
    expect(t).toBe(BULK_DELETE_NOTE_WEB);
    expect(t.startsWith('Session files will be removed now.')).toBe(true);
    expect(t).toContain('up to 60 days');
    expect(t).not.toMatch(/permanently/i);
    expect(t).toContain('Harvested items');
  });

  it('desktop keeps the permanent-delete sentence and mentions no backup', () => {
    const t = bulkDeleteNote(false);
    expect(t).toBe(BULK_DELETE_NOTE_DESKTOP);
    expect(t.startsWith('Session files will be permanently deleted.')).toBe(true);
    expect(t).not.toMatch(/backup|60 days/i);
    expect(t).toContain('Harvested items');
  });
});
