// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3634: what the reflections run did: which model wrote it, and why a debater has no edits to show.

import { draftMayCall, isDraftDebate } from '../../../bridge/draftConfinement';
import { MODELS_BY_BACKEND } from '../../../hooks/useTaxonomyStore/slices/settingsSlice';
import { useDebateStore, type ReflectionResult } from '../../../hooks/useDebateStore';
import { modelLabel } from '../../inquiry/InquiryOptionsSummary';
import { ReflectionModelChoice } from './ReflectionModelChoice';

/** Which model wrote them (nothing for results saved before that was recorded), and the choice of another (t/3827). */
export function ReflectionModelNote({ reflections }: { reflections: readonly ReflectionResult[] }) {
  const models = [...new Set(reflections.flatMap(r => r.model ?? []))];
  const choice = <ReflectionModelChoice hasResults={reflections.length > 0} />;
  if (models.length === 0) return choice;
  const options = Object.values(MODELS_BY_BACKEND).flat();
  const name = (model: string) => modelLabel(model, options);
  return (
    <>
      <p className="rp-order-note">Reflections written by {models.map(name).join(', ')}.</p>
      <FallbackNote reflections={reflections} name={name} />
      {choice}
    </>
  );
}

/** t/3634 part 2: the model meant to write the reflections couldn't run (any failure, not only a missing key). Names the debaters only when some of them got it. */
function FallbackNote({ reflections, name }: { reflections: readonly ReflectionResult[]; name: (model: string) => string }) {
  const onDraft = useDebateStore(s => isDraftDebate(s.activeDebate));
  const fellBack = reflections.filter(r => r.unavailable_model);
  if (fellBack.length === 0) return null;
  const wanted = [...new Set(fellBack.map(r => name(r.unavailable_model!)))].join(', ');
  const whom = fellBack.length < reflections.length ? ` for ${fellBack.map(r => r.label).join(', ')}` : '';
  // t/3938: on a draft, a writer from another company is refused, and the reason is that rule, not a fault.
  if (onDraft && fellBack.every(r => !draftMayCall(r.unavailable_model))) {
    return <p className="rp-order-note" role="status">{wanted} wasn&apos;t used{whom}: a debate on your own draft stays with the AI company you chose. The debate&apos;s own model was used.</p>;
  }
  return <p className="rp-order-note" role="status">{wanted} couldn&apos;t run{whom}, so the debate&apos;s own model was used.</p>;
}

/** The counts are absent when the reply couldn't be read or the call failed, so neither reason is claimed then. */
function reason({ suggested_count: suggested, matched_current_count: matched, new_item_proposals: proposals }: ReflectionResult): string | null {
  if (matched) return `${matched} suggested edit${matched === 1 ? ' was' : 's were'} left out because ${matched === 1 ? 'it' : 'they'} matched the current text.`;
  // Beside new-item cards, "no edits" would contradict them.
  if (proposals?.length) return suggested === undefined ? null : 'The model suggested no changes to existing ideas.';
  return suggested === 0 ? 'The model suggested no edits.' : null;
}

/** t/3659: the answer ran out of room (any writing model), so whatever was read from it may be only part. */
function cutOff({ edits, new_item_proposals: proposals }: ReflectionResult): string {
  const lost = edits.length || proposals?.length ? 'some suggestions may be missing' : 'no suggested edits could be read';
  return `The model's answer was cut off before it finished, so ${lost}.`;
}

export function NoEditsNote({ result }: { result: ReflectionResult }) {
  if (result.cut_off) return <div className="rp-no-edits" role="status">{cutOff(result)}</div>;
  if (result.edits.length > 0) return null;
  const why = reason(result);
  // With new items shown, "no edits" alone says nothing the cards don't.
  if (!why && (result.new_item_proposals?.length ?? 0) > 0) return null;
  return <div className="rp-no-edits">{why ?? 'No taxonomy edits proposed.'}</div>;
}
