// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/3581: the File menu's way to the past-edit screen, offered only when there is a run to review. */

import type { MenuItemConstructorOptions } from 'electron';

export const OPEN_PAST_EDIT_REVIEW = 'open-past-edit-review';

export function pastEditMenuItems(reviewFiles: readonly string[], send: (channel: string) => void): MenuItemConstructorOptions[] {
  if (!reviewFiles.some((name) => name.endsWith('.json') && !name.endsWith('.decisions.json'))) return [];
  return [{ label: 'Past reflection edits', click: () => send(OPEN_PAST_EDIT_REVIEW) }];
}
