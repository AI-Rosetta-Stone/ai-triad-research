// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { ChatEntry } from '../../types/chat';
import { MODE_CHANGE_KIND } from '../../types/chat';
import './ModeChangeMarker.css';

/** t/2450: true for the system entry `changeMode` appends where the user switched modes. */
export function isModeChangeMarker(entry: ChatEntry): boolean {
  return entry.speaker === 'system' && entry.metadata?.kind === MODE_CHANGE_KIND;
}

/** A centred divider row ("Mode changed to Inform") in place of a normal message bubble. */
export function ModeChangeMarker({ entry }: { entry: ChatEntry }) {
  const to = typeof entry.metadata?.to === 'string' ? entry.metadata.to : undefined;
  return (
    <div className="chat-mode-change-marker" role="separator" aria-label={entry.content} data-mode={to}>
      <span className="chat-mode-change-marker-text">{entry.content}</span>
    </div>
  );
}
