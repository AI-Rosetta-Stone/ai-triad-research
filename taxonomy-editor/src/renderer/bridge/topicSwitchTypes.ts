// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3371: what the desktop's topic channels answer (t/3344); mirrors main/ipc/topicSwitchHandlers.ts (the renderer must not import src/main).

export interface TopicListAnswer {
  /** Why switching is off, or null. */
  disabled: string | null;
  topics: { path: string; id: string; name: string; open: boolean; missing: boolean }[];
}
export type TopicPick = { cancelled: true } | ({ cancelled: false; path: string } & ({ ok: true; id: string; name: string } | { ok: false; reason: string }));
export type TopicSwitch = { ok: true } | { ok: false; reason: string; cancelled?: true };
