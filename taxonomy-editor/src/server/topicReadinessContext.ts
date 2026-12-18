// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2421: build what `validateTopicDataRoot` (storage/dataRootValidator.ts, ServerStorage's file) needs for ONE topic from that topic's own loaded
// manifest, so readiness no longer assumes the AI pack's files. PURE: no I/O, no environment, no module state.
//  - taxonomyDir: the manifest's directory (TopicContext.taxonomyDir), never the process-wide `taxonomy_dir`.
//  - requiredFiles: `topic.json`, each camp's taxonomy file and the situations file, all relative to the data root. These are ALWAYS required.
//    The situations fallbackFile is optional by design and is not listed.
//  - derived: the site entry's flag (t/2420). Until that rename is on main the caller passes 'required', which is today's behaviour.

import type { TopicContext } from '../../../lib/topic/context.js';
import type { TopicReadinessContext } from './storage/dataRootValidator.js';

export function buildTopicReadinessContext(topic: TopicContext, derived: 'required' | 'optional' = 'required'): TopicReadinessContext {
  const dir = topic.taxonomyDir;
  const inDir = (file: string): string => `${dir}/${file}`;
  return {
    taxonomyDir: dir,
    requiredFiles: ['topic.json', ...topic.camps.map((c) => inDir(c.taxonomyFile)), inDir(topic.manifest.situations.file)],
    derived,
  };
}
