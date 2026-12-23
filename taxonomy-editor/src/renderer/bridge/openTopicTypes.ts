// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3047: mirrors main/openTopicTypes.ts (the renderer must not import src/main; __typecheck__/preloadElectronApiContract.ts fails on drift).

import type { PublicTopic } from '@lib/topic/pageContext';

export type OpenTopicAnswer =
  | { id: string; manifest: PublicTopic; slots: Record<string, unknown> }
  /** The data root holds no topic.json: the page keeps the built-in AI topic. */
  | { noManifest: true }
  | { error: { code: string; message: string; file: string } };
