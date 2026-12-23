// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2880: a seat's label in a debate-store action comes from the document's topic, never straight from the AI table.

import { seatLabelFor } from '@lib/debate/seatInfo';
import { storeTopic } from './storeTopic';

/** The seat's label under this document's topic; the id itself when the topic has no such seat (the user, a retired id). */
export function storeSeatLabel(speaker: string): string {
  return seatLabelFor(storeTopic(), speaker);
}
