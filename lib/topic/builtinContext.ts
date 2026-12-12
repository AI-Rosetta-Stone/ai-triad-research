// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The ONE built-in AI topic context (t/1944#13, phase 2 pattern): BUILTIN_AI_MANIFEST through createTopicContext, built once.
 * Legacy exports (POV_META, POV_BY_ID_PREFIX, ...) stay as `@deprecated` wrappers over this constant; every new function takes a
 * TopicContext as a REQUIRED argument. Only an app's edge (and a test standing for it) passes this constant down; nothing else
 * should import it. It is immutable and has no I/O, so it is not module-level state in the ADR-0004 sense.
 *
 * `packRoot` is the sentinel '<built-in>', not '' (which would join to a root-relative path) and not a real directory: a persona
 * path resolved against it reads as obviously not a file, so nothing can mistake the built-in for an installed pack.
 */

import { BUILTIN_AI_MANIFEST } from './builtinAi.js';
import { createTopicContext, type TopicContext } from './context.js';
import type { TopicManifest } from './schema.js';

export const BUILTIN_PACK_ROOT = '<built-in>';
export const BUILTIN_AI_CONTEXT: TopicContext = createTopicContext(BUILTIN_AI_MANIFEST as TopicManifest, { packRoot: BUILTIN_PACK_ROOT });
