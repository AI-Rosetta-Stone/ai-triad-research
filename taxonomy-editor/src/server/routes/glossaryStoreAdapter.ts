// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1529 (t/1524 C): the production GlossaryStore, over ServerStorage's debate store (t/1528). The route's baseVersion is the
// opaque string of the store's numeric _saveVersion; null means "I loaded no file" (version 0). A stale version is the store's
// 409 version_conflict, which the route reports in its own words. Reads pass forAdmin so approved_by/updated_by never leave
// for a non-admin reader (HLD cond. 9).
import { loadDebateGlossary, saveDebateGlossary } from '../storage/debateStore.js';
import { getStableId } from '../security/userContext.js';
import { log } from '../logger.js';
import type { GlossaryStore } from './glossary.js';
import type { DebateGlossary } from './glossaryValidation.js';

/** The actor recorded when there is no signed-in admin (the local operator, auth disabled). The store refuses an empty actor, so
 *  the adapter must never pass ''. The route stamps the same id (t/1562). */
export const GLOSSARY_OPERATOR_ACTOR = 'operator';

export const debateStoreGlossary: GlossaryStore = {
  async read(debateId, forAdmin) {
    const file = await loadDebateGlossary(debateId, { forAdmin });
    const version = file._saveVersion ?? 0;
    if (version === 0 && file.entries.length === 0) return null;
    return { glossary: file as DebateGlossary, version: String(version) };
  },
  async write(debateId, glossary, baseVersion, turnCount, allowNonEntityLinks) {
    const expectedVersion = baseVersion === null ? 0 : Number(baseVersion);
    if (!Number.isInteger(expectedVersion) || expectedVersion < 0) return { ok: false, reason: 'conflict' };
    try {
      // The store returns the stamped file it WROTE (t/1606): no read-back that could fail after the write landed or return a later writer's file.
      // allowNonEntityLinks is the route's per-request glossary.linkKinds, passed only when exactly true (t/1641).
      const { newVersion, glossary: written } = await saveDebateGlossary(debateId, glossary, { expectedVersion, actor: getStableId() ?? GLOSSARY_OPERATOR_ACTOR, turnCount, allowNonEntityLinks: allowNonEntityLinks === true });
      return { ok: true, version: String(newVersion), glossary: written as DebateGlossary };
    } catch (err) {
      if ((err as { code?: string }).code === 'version_conflict') {
        log.api.warn({ component: 'glossary', op: 'put', debateId: debateId.slice(0, 64) }, 'Glossary write refused: stale version');
        return { ok: false, reason: 'conflict' };
      }
      throw err;
    }
  },
};
