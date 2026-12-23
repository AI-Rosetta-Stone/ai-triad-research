// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3004 (PI; Design t/3004#3): what Refresh Models would add, remove and relabel, shown before Accept. The registry total is never
// presented as a count of new models. Field names: Shared Lib, t/3005#2.

import { AI_BACKENDS } from '../../hooks/useTaxonomyStore';

export interface ModelRef { backend: string; id: string; apiModelId: string; label: string }
export interface ModelChanges {
  added: ModelRef[];
  removed: (ModelRef & { reason: 'delisted' | 'superseded' | 'filtered'; supersededBy?: string })[];
  relabelled: (Omit<ModelRef, 'label'> & { from: string; to: string })[];
  keptNotOnThisMachine: ModelRef[];
}

export const providerName = (backend: string): string => AI_BACKENDS.find(b => b.value === backend)?.label ?? backend;

export const hasModelChanges = (c: ModelChanges | undefined): boolean => !!c && c.added.length + c.removed.length + c.relabelled.length > 0;

const counted = (n: number): string => `${n} ${n === 1 ? 'model' : 'models'}`;

/** `7 models will be added, 7 removed, 2 relabelled`: only the non-zero parts, the noun on the first. */
export function headlineFor(c: ModelChanges): string {
  const parts = ([['added', c.added.length], ['removed', c.removed.length], ['relabelled', c.relabelled.length]] as const).filter(([, n]) => n > 0);
  return parts.map(([verb, n], i) => (i === 0 ? `${counted(n)} will be ${verb}` : `${n} ${verb}`)).join(', ');
}

export function savedSummary(c: ModelChanges, total: number): string {
  const parts = ([['added', c.added.length], ['removed', c.removed.length], ['relabelled', c.relabelled.length]] as const).filter(([, n]) => n > 0);
  return `Saved: ${parts.map(([verb, n]) => `${n} ${verb}`).join(', ')}. ${counted(total)}.`;
}

const removalReason = (m: ModelChanges['removed'][number]): string =>
  m.reason === 'superseded' && m.supersededBy ? `replaced by ${m.supersededBy}`
    : m.reason === 'filtered' ? 'still listed by the provider, but no longer offered'
      : 'no longer listed by the provider';

function Section<T extends { backend: string; id: string }>({ kind, title, mark, items, row }: {
  kind: 'removed' | 'added' | 'relabelled'; title: string; mark: string; items: T[]; row: (item: T) => React.ReactNode;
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
      <Section kind="relabelled" title="Label changes" mark="~" items={changes.relabelled}
        row={m => <>{m.from} → {m.to} <code className="model-changes-id">{m.apiModelId}</code></>} />
    </div>
  );
}
