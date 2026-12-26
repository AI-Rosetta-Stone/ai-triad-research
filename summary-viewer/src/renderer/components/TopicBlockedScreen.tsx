// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The blocking screen for a topic that cannot be opened (t/3364, t/3367). Design approved the wording and layout (t/3367#3):
 * a full replacement of the app UI — Summary Viewer reads with the AI topic's camps, so read-only views of another topic's
 * data would be wrong. The heading is an h1 that takes focus; a centred column about 480px wide; theme tokens only; no buttons.
 * The gate is read once at start, so states 1 and 2 carry the restart line.
 */

import { useEffect, useRef } from 'react';
import type { TopicGateState } from '../../main/topicGate';

/** The copy for a blocked gate state; null when the gate is open (nothing to block). Wording: Design, t/3367#3. */
export function blockingMessageFor(gate: TopicGateState): { heading: string; text: string; detail?: string } | null {
  if (gate.open) return null;
  switch (gate.reason) {
    case 'other_topic':
      return {
        heading: `Summary Viewer can't open ${gate.topicName} yet`,
        text: 'Open this topic in the Taxonomy Editor. Summary Viewer will only open the AI topic for now. If you switch to the AI topic, restart Summary Viewer.',
      };
    case 'in_setup':
      return {
        heading: 'This topic is still being set up',
        text: 'Finish the setup in the Taxonomy Editor. Summary Viewer will only open the AI topic for now. If you switch to the AI topic, restart Summary Viewer.',
      };
    case 'broken':
      return {
        heading: 'The topic folder could not be read',
        text: 'Repair its topic.json, then restart Summary Viewer.',
        detail: gate.detail,
      };
    case 'check_failed':
      return {
        heading: 'Summary Viewer could not check the topic',
        text: 'Restart Summary Viewer.',
        detail: gate.detail,
      };
  }
}

/**
 * t/3367 (TL change request on #8772): when the gate call itself rejects, App's gate stays null and `if (!loaded)
 * return null` leaves the window blank. Map any rejection onto the `check_failed` state so the blocking screen
 * renders with the error as its detail. Design (p/426#26): the fetch failure gets its own reason and wording —
 * the folder is not necessarily unreadable, the check itself failed — not the `broken` state's repair-topic.json line.
 * Pure, so the wording-matrix test pins it.
 */
export function gateStateFromFetchFailure(err: unknown): TopicGateState {
  return { open: false, reason: 'check_failed', detail: err instanceof Error ? err.message : String(err) };
}

export default function TopicBlockedScreen({ gate }: { gate: TopicGateState }) {
  const message = blockingMessageFor(gate);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  if (!message) return null;

  return (
    <div className="topic-blocked">
      <div className="topic-blocked-column">
        <h1 ref={headingRef} tabIndex={-1}>{message.heading}</h1>
        <p>{message.text}</p>
        {message.detail !== undefined && message.detail !== '' && (
          <p className="topic-blocked-detail">{message.detail}</p>
        )}
      </div>
    </div>
  );
}
