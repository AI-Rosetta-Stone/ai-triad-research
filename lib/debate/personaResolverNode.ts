// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2819: the Node byte adapter for the pure pack persona resolver. No resolved set is cached at module scope.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TopicContext } from '../topic/browser.js';
import { resolvePersonaDocuments, type PersonaResolveOptions, type ResolvedPersonaSet } from './personaResolver.js';

const SOUL_DOCS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'soul-docs');

/** Read the active pack, falling back to the legacy code souls only through the core's built-in-topic-id rule. */
export function resolvePackPersonas(ctx: TopicContext, warn?: PersonaResolveOptions['warn']): ResolvedPersonaSet {
  return resolvePersonaDocuments(ctx, file => fs.readFileSync(file.path, 'utf8'), {
    warn,
    fallbackRead: file => {
      const name = file.variantId === null ? `${file.campKey}.soul.json` : `${file.campKey}.${file.variantId}.soul.json`;
      return fs.readFileSync(path.join(SOUL_DOCS_DIR, name), 'utf8');
    },
  });
}
