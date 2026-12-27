// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3569: the desktop never sets `permission-admin-features`, so a tool gated on the flag alone
// disappears there. A tool the desktop's person should have asks this instead.

import { isElectronMode } from '@bridge';
import { useFlag } from './useFeatureFlags';

/** True on the desktop app, and on the website for an admin. */
export function useDesktopOrWebAdmin(): boolean {
  // useFlag is a hook: call it before the `||`, never inside it.
  const adminFlag = useFlag('permission-admin-features');
  return isElectronMode() || adminFlag;
}
