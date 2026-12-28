// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3600 (PI D-305): bulk adds only new items the debater proposed, and never one that is flagged, unchecked or a near-copy.

import type { ReflectionResult } from '../../../hooks/useDebateStore';
import type { ReflectionEdit } from '../../../hooks/useDebateStore/types';
import { isRewrite } from './rewriteModel';
import { editItemKey, proposalItemKey, useNearCopies } from './useNearCopies';

export function useBulkNewItems(
  reflections: readonly ReflectionResult[],
  editAllowed: (edit: ReflectionEdit) => boolean,
  proposalPending: (pover: string, index: number) => boolean,
) {
  const { copies: nearCopies, failed: checkFailed } = useNearCopies(reflections);
  const clear = (key: string): boolean => nearCopies[key]?.near === null;
  const editInBulk = (pover: string, edit: ReflectionEdit, i: number): boolean => editAllowed(edit) && clear(editItemKey(pover, i));
  const proposalInBulk = (pover: string, i: number): boolean => proposalPending(pover, i) && clear(proposalItemKey(pover, i));
  const bulkCount = reflections.reduce((sum, r) =>
    sum + r.edits.filter((e, i) => editInBulk(r.pover, e, i)).length
        + (r.new_item_proposals ?? []).filter((_, i) => proposalInBulk(r.pover, i)).length, 0);
  const rewritePending = reflections.some(r => r.edits.some(e => e.status === 'pending' && isRewrite(e)));
  return { nearCopies, editInBulk, proposalInBulk, bulkCount, rewritePending, checkFailed };
}
