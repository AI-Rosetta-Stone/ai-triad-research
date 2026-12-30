// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3753 (PI): the debates list shows the time under the date to admins (the desktop's person included), and to nobody else.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';

const h = vi.hoisted(() => ({ admin: false }));
vi.mock('../../hooks/useDesktopOrWebAdmin', () => ({ useDesktopOrWebAdmin: () => h.admin }));

import { DEBATE_COLUMNS } from './debateLibraryConfig';

const cell = () => {
  const column = DEBATE_COLUMNS.find(c => c.key === 'date')!;
  const row = { id: 'd', updated_at: '2026-12-10T19:53:00' } as never;
  return render(<>{column.render(row, 'my')}</>).container.querySelector('.debate-lib-date')!;
};

afterEach(cleanup);

describe('the Date cell of the debates list', () => {
  it('shows an admin the date and the time', () => {
    h.admin = true;
    expect(cell().querySelector('.debate-lib-date-time')?.textContent).toMatch(/\d{1,2}:53/);
  });

  it('shows anyone else only the date, and keeps the full date and time in the hover text', () => {
    h.admin = false;
    const shown = cell();
    expect(shown.querySelector('.debate-lib-date-time')).toBeNull();
    expect(shown.textContent).not.toContain(':53');
    expect(shown.getAttribute('title')).toContain(':53');
  });
});
