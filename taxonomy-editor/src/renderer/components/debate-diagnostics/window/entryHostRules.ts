// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1849: the small host rules EntryDetailRouter's parts apply, kept out of the JSX so the parts' complexity stays flat.

import type { EntryTab } from './types';

/** The tabs a host shows: all of them, minus the ones it hides (hosted: the Engine-class tabs). */
export function withoutHiddenTabs<T extends { id: EntryTab }>(tabs: readonly T[], hidden: readonly EntryTab[] | undefined): T[] {
  return hidden && hidden.length > 0 ? tabs.filter(t => !hidden.includes(t.id)) : [...tabs];
}

/** The 'Prompt Diff' jump needs the window's overview tab; the workspace has none. */
export function canJumpToPromptDiff(host: 'window' | 'workspace' | undefined, hasPrompts: boolean): boolean {
  return host !== 'workspace' && hasPrompts;
}

/** The 'no diagnostics' reason is replaced by the host's one Engine note when tabs are hidden. */
export function wantsNoDiagnosticsReason(missingDiag: boolean, hidden: readonly EntryTab[] | undefined): boolean {
  return missingDiag && !(hidden && hidden.length > 0);
}

/** The window's 'Back' clears its selection to return to the overview; the workspace has its own 'Back to transcript list'. */
export function showWindowBack(host: 'window' | 'workspace' | undefined): boolean {
  return host !== 'workspace';
}
