// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3504: tells the desktop app while any setup edit is typed and not yet stored, so a restart or a close asks first.

import { api } from '@bridge';

const waiting = new Set<object>();

/** `owner` is one step screen; the app hears only when the first starts waiting and when the last stops. */
export function setEditWaiting(owner: object, is: boolean): void {
  const before = waiting.size > 0;
  if (is) waiting.add(owner); else waiting.delete(owner);
  if (waiting.size > 0 !== before) api.setTopicDraftWaiting(waiting.size > 0);
}

/** Test hook. */
export function __resetWaitingEditsForTests(): void { waiting.clear(); }
