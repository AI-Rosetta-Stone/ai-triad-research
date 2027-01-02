// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Who receives a draft, and the words that say whose keys pay and how many AI calls a run takes.

import type { CallCounts } from './callCounts';

/** `run` null = the author's own server. */
export interface DraftRecipients { run: string | null; check?: string }

export const keyLine = ({ run, check }: DraftRecipients): string =>
  `${run === null ? 'Runs on your Ollama server' : `Uses your ${run} key`}${check ? `, and your ${check} key to double-check what the critics find` : ''}.`;

export const usually = ({ fewest, most, ceiling }: CallCounts): string =>
  `Usually ${fewest === most ? most : `${fewest} to ${most}`} AI calls, never more than ${ceiling}.`;
