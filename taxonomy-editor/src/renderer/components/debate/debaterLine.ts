// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { howTheyArgueLine } from '../perspectiveProfile/ProfileLink';
import { hasOwnPersonas, topicPersona } from '../../topic/personas';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { SeatKey } from '../../topic/seats';

/** The line under a debater in New Debate: the AI camp's profile line, else what the pack's persona says of itself. */
export function debaterLine(id: SeatKey, aiTopic: boolean): string | null {
  const line = aiTopic ? howTheyArgueLine(id) : null;
  if (line || !hasOwnPersonas()) return line;
  try {
    return topicPersona(id).soul.personality ?? null;
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'new-debate', level: 'warn', message: `No persona description for camp ${id}; the line is left out`,
      error: { name: (err as Error).name, message: (err as Error).message, stack: (err as Error).stack },
    });
    return null;
  }
}
