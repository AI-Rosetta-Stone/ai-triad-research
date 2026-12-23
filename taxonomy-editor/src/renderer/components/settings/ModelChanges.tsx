// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3004 (PI; Design t/3004#3): what Refresh Models would add, remove and relabel, shown before Accept. The registry total is never
// presented as a count of new models. Types: Shared Lib (t/3005).

import type { ModelChanges } from '@lib/electron-shared/refreshPolicy';
import { AI_BACKENDS } from '../../hooks/useTaxonomyStore';

export type { ModelChanges };

export const providerName = (backend: string): string => AI_BACKENDS.find(b => b.value === backend)?.label ?? backend;

const countsOf = (c: ModelChanges): [string, number][] =>
  ([['added', c.added.length], ['removed', c.removed.length], ['re-pointed', c.retargeted.length], ['relabelled', c.relabelled.length]] as [string, number][])
    .filter(([, n]) => n > 0);

export const hasModelChanges = (c: ModelChanges | undefined): boolean => !!c && countsOf(c).length > 0;

const counted = (n: number): string => `${n} ${n === 1 ? 'model' : 'models'}`;

/** `7 models will be added, 7 removed, 2 relabelled`: only the non-zero parts, the noun on the first. */
export function headlineFor(c: ModelChanges): string {
  return countsOf(c).map(([verb, n], i) => {
    // Design (t/3004): a re-pointed model is said in plain words.
    if (verb === 're-pointed') return i === 0 ? (n === 1 ? '1 model name will point to a different model' : `${n} model names will point to different models`) : `${n} will point to a different model`;
    return i === 0 ? `${counted(n)} will be ${verb}` : `${n} ${verb}`;
  }).join(', ');
}

export function savedSummary(c: ModelChanges, total: number): string {
  return `Saved: ${countsOf(c).map(([verb, n]) => `${n} ${verb}`).join(', ')}. ${counted(total)}.`;
}

const removalReason = (m: ModelChanges['removed'][number]): string =>
  m.reason === 'superseded' && m.supersededBy ? `replaced by ${m.supersededBy}`
    : m.reason === 'filtered' ? 'still listed by the provider, but no longer offered'
      : 'no longer listed by the provider';

function Section<T extends { backend: string; id: string }>({ kind, title, mark, items, row }: {
  kind: 'removed' | 'added' | 'retargeted' | 'relabelled'; title: string; mark: string; items: T[]; row: (item: T) => React.ReactNode;
}) {
  if (items.length === 0) return null;
  const providers = [...new Set(items.map(i => i.backend))];
  return (
    <section className={`model-changes-section model-changes-${kind}`}>
      <h4 className="model-changes-heading">{title} ({items.length})</h4>
      {providers.map(p => (
        <div key={p}>
          <div className="model-changes-provider">{providerName(p)}</div>
          <ul className="model-changes-list">
            {items.filter(i => i.backend === p).map(i => (
              <li key={i.id} className="model-changes-row">
                <span className="model-changes-mark" aria-hidden="true">{mark}</span>
                <span>{row(i)}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

const nameAndId = (label: string, id: string) => <>{label} <code className="model-changes-id">{id}</code></>;

export function ModelChangeLists({ changes }: { changes: ModelChanges }) {
  if (!hasModelChanges(changes)) return null;
  return (
    <div className="model-changes" role="region" aria-label="Model changes" tabIndex={0}>
      <Section kind="removed" title="Removed" mark="-" items={changes.removed}
        row={m => <>{nameAndId(m.label, m.apiModelId)}<span className="model-changes-reason">{removalReason(m)}</span></>} />
      <Section kind="added" title="Added" mark="+" items={changes.added} row={m => nameAndId(m.label, m.apiModelId)} />
      <Section kind="retargeted" title="Same name, different model" mark="~" items={changes.retargeted}
        row={m => <>{m.label}: <code className="model-changes-id">{m.from}</code> → <code className="model-changes-id">{m.to}</code></>} />
      <Section kind="relabelled" title="Label changes" mark="~" items={changes.relabelled}
        row={m => <>{m.from} → {m.to} <code className="model-changes-id">{m.apiModelId}</code></>} />
    </div>
  );
}
