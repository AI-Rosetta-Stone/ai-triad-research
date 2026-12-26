// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3371: what the desktop's topic channels answer (t/3344); mirrors main/ipc/topicSwitchHandlers.ts (the renderer must not import src/main).

export interface TopicListAnswer {
  /** Why switching is off, or null. */
  disabled: string | null;
  topics: TopicListRow[];
}
export interface TopicListRow {
  path: string; id: string; name: string; open: boolean; missing: boolean;
  /** Null when the folder is missing or cannot be read (t/3460). */
  state: 'builtin' | 'setup' | 'ready' | null;
  /** 1 to 5 while the state is 'setup'. */
  step: number | null;
  description: string | null;
  /** Documents were read into this topic, and they are not on this computer (t/3462). */
  documentsMissing: boolean;
}
export type TopicPick = { cancelled: true } | ({ cancelled: false; path: string } & ({ ok: true; id: string; name: string } | { ok: false; reason: string }));
export type TopicSwitch = { ok: true } | { ok: false; reason: string; cancelled?: true };
/** Where a new topic would go (t/3190). `problem` is why it can't be made, or null. */
export interface NewTopicPlace {
  folder: string; problem: string | null;
  /** 'place' when the problem is where it would be kept (OneDrive); absent for a problem with the name. */
  about?: 'place';
}
