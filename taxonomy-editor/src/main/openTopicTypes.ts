// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3047: what `get-open-topic` answers about the pack at the data root: the server's GET /api/topic and /api/topic/page-copy bodies in one.
// Errors are values, because Electron drops custom properties (`code`) from an error thrown across IPC.

import type { PublicTopic } from '../../../lib/topic/pageContext.js';

export type OpenTopicAnswer =
  | { id: string; manifest: PublicTopic; slots: Record<string, unknown> }
  /** The data root holds no topic.json: the page keeps the built-in AI topic. */
  | { noManifest: true }
  | { error: { code: string; message: string; file: string } };
