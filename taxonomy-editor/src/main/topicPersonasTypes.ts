// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2751: what `get-topic-personas` answers. The same body as the server's GET /api/topic/personas (t/2750#4), plus the error as a value:
// Electron drops custom properties (`code`) from an error thrown across IPC, so the renderer's bridge checks `error` and throws.

import type { ResolvedPersonaSet } from '../../../lib/debate/personaResolver.js';

export interface TopicPersonasBody {
  id: string;
  personas: Pick<ResolvedPersonaSet, 'defaults' | 'variants' | 'provenance' | 'source'> & {
    /** Each camp's persona pack paths, so a page knows which `provenance` entry is whose. */
    files?: Record<string, { default: string; variants: Record<string, string> }>;
  };
  behaviourRevision: string;
  /** Every wording slot the topic holds, by slot id; `{}` when it holds none. */
  wording: Record<string, unknown>;
}

export type TopicPersonasAnswer = TopicPersonasBody | { error: { code: string; message: string } };
