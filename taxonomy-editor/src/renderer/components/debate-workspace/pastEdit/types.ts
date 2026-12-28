// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3565: what the past-edit review screen is given and what it asks of its caller. The caller reads the files and the taxonomy and
// does the saving (t/3564); the screen reads and writes nothing itself.

import type { ReviewText } from '@lib/debate/reflectionReview/types';
import type { IdeaState } from './pastEditModel';

/** The action being saved, if any. */
export type Busy = 'accept' | 'keep' | 'skip' | 'undo' | 'retry' | null;

export interface UsageCounts { used: number; challenged: number }

export interface ScreenIdea extends IdeaState {
  /** The camp's name as the topic writes it, e.g. "Safety". */
  campName: string;
  usage?: { wording: UsageCounts; life: UsageCounts };
  /** An interrupted Accept that recovery finished. */
  finishedByRecovery?: boolean;
  /** Accepted, but its plain description was not written. */
  plainDescriptionMissing?: boolean;
}

export interface AcceptRequest {
  nodeId: string;
  text: ReviewText;
  newIdeas: Array<{ index: number } & ReviewText>;
  editedByPerson: boolean;
}

/** Each resolves when the files are written and reloaded; a rejection is shown with its message, and nothing is assumed saved. */
export interface PastEditActions {
  accept: (request: AcceptRequest) => Promise<void>;
  keep: (nodeId: string) => Promise<void>;
  skip: (nodeId: string) => Promise<void>;
  undo: (nodeId: string) => Promise<void>;
  retryPlainDescription: (nodeId: string) => Promise<void>;
  openIdea: (nodeId: string) => void;
}

export interface Failure {
  action: Exclude<Busy, null>;
  message: string;
  /** The main process turned the write down, so nothing was saved. */
  refused: boolean;
}

/** What the person has typed or ticked for one idea and not yet saved. */
export interface Draft {
  text?: ReviewText;
  /** proposalKey() of the proposal this was typed over (t/3592). */
  over?: string;
  /** Text typed over an earlier proposal, offered beside the newer one. */
  earlier?: ReviewText;
  newIdeas: Record<number, { ticked: boolean; text: ReviewText }>;
}
