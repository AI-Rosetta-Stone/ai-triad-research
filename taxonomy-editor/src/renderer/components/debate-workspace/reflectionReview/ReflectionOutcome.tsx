// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3634: what the reflections run did: which model wrote it, and why a debater has no edits to show.

import { MODELS_BY_BACKEND } from '../../../hooks/useTaxonomyStore/slices/settingsSlice';
import type { ReflectionResult } from '../../../hooks/useDebateStore';
import { modelLabel } from '../../inquiry/InquiryOptionsSummary';

/** Nothing for results saved before the model was recorded. */
export function ReflectionModelNote({ reflections }: { reflections: readonly ReflectionResult[] }) {
  const models = [...new Set(reflections.flatMap(r => r.model ?? []))];
  if (models.length === 0) return null;
  const options = Object.values(MODELS_BY_BACKEND).flat();
  return <p className="rp-order-note">Reflections written by {models.map(m => modelLabel(m, options)).join(', ')}.</p>;
}

/** The counts are absent when the reply couldn't be read or the call failed, so neither reason is claimed then. */
function reason({ suggested_count: suggested, matched_current_count: matched, new_item_proposals: proposals }: ReflectionResult): string | null {
  if (matched) return `${matched} suggested edit${matched === 1 ? ' was' : 's were'} left out because ${matched === 1 ? 'it' : 'they'} matched the current text.`;
  // Beside new-item cards, "no edits" would contradict them.
  if (proposals?.length) return suggested === undefined ? null : 'The model suggested no changes to existing ideas.';
  return suggested === 0 ? 'The model suggested no edits.' : null;
}

export function NoEditsNote({ result }: { result: ReflectionResult }) {
  if (result.edits.length > 0) return null;
  const why = reason(result);
  // With new items shown, "no edits" alone says nothing the cards don't.
  if (!why && (result.new_item_proposals?.length ?? 0) > 0) return null;
  return <div className="rp-no-edits">{why ?? 'No taxonomy edits proposed.'}</div>;
}
