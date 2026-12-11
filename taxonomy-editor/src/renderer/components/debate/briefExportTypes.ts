// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Types for briefExportHelpers (t/1873): kept apart so the helper file holds only runtime code.

import type { BriefPreset } from '../../../../../lib/brief/types';
import type { BriefExportRecord } from '../../bridge/types';

export type OptionalText = string | null | undefined;
export type MaybeRecord = BriefExportRecord | null;
export type RecordOutcome = { phase: 'failed'; error: string } | { phase: 'done' };
export type PollStep = 'finish' | 'fail' | 'wait';
export type ModelSource = 'global' | 'explicit';
export type FileLike = Pick<File, 'arrayBuffer'> | null;
export interface TemplateFields { templateId?: string; templateBytes?: Uint8Array }

export interface ExportFormValues {
  preset: BriefPreset;
  modelChoice: string;
  geminiModel: string | undefined;
  makerChecker: boolean;
  checkerModel: string;
  framingMeta: boolean;
  skipNarration: boolean;
}
