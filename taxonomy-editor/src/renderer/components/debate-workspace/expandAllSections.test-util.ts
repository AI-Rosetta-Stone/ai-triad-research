// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2595: the Report opens with only some sections open, so a test that looks inside a closed one first presses the section list's `Expand all`.

import { screen, fireEvent } from '@testing-library/react';

export function expandAllSections(): void {
  const b = screen.queryByRole('button', { name: 'Expand all' });
  if (b) fireEvent.click(b);
}
