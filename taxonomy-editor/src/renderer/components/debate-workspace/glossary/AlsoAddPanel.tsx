// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1625 (Design docs/ux/debate-glossary.md §12.9; t/1616 G): on 'Write a definition', the kind of thing the term is, and 'Also add it to
// <registry>'. The kind is a label (None by default); the checkbox needs the desktop (capabilities say so, with the reason when not).
// An exact or alias duplicate in that registry replaces the checkbox with a banner and 'Link to it instead'.
import { useId } from 'react';
import type { EntityType, GlossaryLinkCapabilities, GlossaryLinkKind, LinkTargetRow, OrganizationType, RegistryRefusal } from '../../../bridge/debateGlossaryTypes';
import type { AddFields, EditorForm } from './editorLogic';
import { GROUP_LABEL } from './linkPickerLogic';
import { MoreInfoLinkBlock } from './MoreInfoLinkBlock';

const KINDS: { value: GlossaryLinkKind; label: string }[] = [
  { value: 'organization', label: 'Organization' }, { value: 'entity', label: 'Entity' },
  { value: 'vocabulary', label: 'Vocabulary term' }, { value: 'lineage', label: 'Intellectual lineage' },
];
const ENTITY_TYPES: EntityType[] = ['person', 'artifact', 'event', 'legislation', 'institution'];
const ORG_TYPES: OrganizationType[] = ['corporate', 'regulatory', 'advocacy', 'civil_society', 'research_lab', 'academic', 'think_tank', 'intergovernmental', 'standards_body'];
const human = (s: string): string => { const t = s.replace(/_/g, ' '); return t.charAt(0).toUpperCase() + t.slice(1); };

function TypeSelect<T extends string>({ label, value, options, error, onChange }: { label: string; value: T | ''; options: readonly T[]; error: string | null; onChange: (v: T | '') => void }) {
  const id = useId();
  return (
    <div className="glossary-field">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} aria-invalid={!!error || undefined} onChange={(e) => onChange(e.target.value as T | '')}>
        <option value="">Choose…</option>
        {options.map(o => <option key={o} value={o}>{human(o)}</option>)}
      </select>
      {error && <span role="alert" className="glossary-error">{error}</span>}
    </div>
  );
}

function OrgMore({ f, onChange }: { f: AddFields; onChange: (p: Partial<AddFields>) => void }) {
  const field = (key: 'shortName' | 'url' | 'headquarters' | 'founded', label: string) => (
    <label className="glossary-field"><span>{label} (optional)</span>
      <input type="text" value={f[key]} onChange={(e) => onChange({ [key]: e.target.value })} /></label>
  );
  return (
    <details className="glossary-more">
      <summary>More about this organization</summary>
      {field('shortName', 'Short name')}{field('url', 'URL')}{field('headquarters', 'Headquarters')}{field('founded', 'Founded (year)')}
    </details>
  );
}

function AddFieldsBlock({ kind, f, typeError, showLinkErrors, onChange }: { kind: GlossaryLinkKind; f: AddFields; typeError: string | null; showLinkErrors: boolean; onChange: (p: Partial<AddFields>) => void }) {
  // t/1861: the 'More info link' sits directly under an ENTITY's Type (TL: organizations keep their own URL field and get no link input).
  const link = <MoreInfoLinkBlock fields={f} showErrors={showLinkErrors} onChange={onChange} />;
  if (kind === 'entity') return (<><TypeSelect label="Type" value={f.entityType} options={ENTITY_TYPES} error={typeError} onChange={(entityType) => onChange({ entityType })} />{link}</>);
  if (kind === 'organization') {
    return (<><TypeSelect label="Type" value={f.orgType} options={ORG_TYPES} error={typeError} onChange={(orgType) => onChange({ orgType })} /><OrgMore f={f} onChange={onChange} /></>);
  }
  return null;
}

function RegistryAdd({ form, registry, blocked, reason, typeError, showLinkErrors, onForm }: {
  form: EditorForm; registry: string; blocked: boolean; reason: string; typeError: string | null; showLinkErrors: boolean; onForm: (p: Partial<EditorForm>) => void;
}) {
  return (
    <>
      <label><input type="checkbox" checked={form.alsoAdd} disabled={blocked} aria-describedby={blocked ? 'glossary-add-reason' : undefined}
        onChange={(e) => onForm({ alsoAdd: e.target.checked })} /> Also add it to {registry}</label>
      {blocked && <p id="glossary-add-reason" className="glossary-muted">{reason}</p>}
      <p role="status" className="glossary-muted">{form.alsoAdd ? `This adds “${form.term.trim()}” to ${registry} and is available at once.` : ''}</p>
      {form.alsoAdd && <AddFieldsBlock kind={form.termKind as GlossaryLinkKind} f={form.addFields} typeError={typeError} showLinkErrors={showLinkErrors} onChange={(p) => onForm({ addFields: { ...form.addFields, ...p } })} />}
    </>
  );
}

export function AlsoAddPanel({ form, caps, duplicate, typeError, showLinkErrors = false, onForm, onLinkInstead }: {
  form: EditorForm; caps: GlossaryLinkCapabilities | null; duplicate: LinkTargetRow | null; typeError: string | null; showLinkErrors?: boolean;
  onForm: (p: Partial<EditorForm>) => void; onLinkInstead: (row: LinkTargetRow) => void;
}) {
  const kind = form.termKind;
  const registry = kind && kind !== 'lineage' ? GROUP_LABEL[kind] : '';
  const blocked = caps ? !caps.registryAdd : true;
  const reason = caps?.registryAddReason || 'Adding to a registry is available in the desktop app.';
  return (
    <div className="glossary-panel glossary-kind">
      <label className="glossary-field">
        <span>What kind of thing is it?</span>
        <select value={kind ?? ''} onChange={(e) => onForm({ termKind: (e.target.value || null) as GlossaryLinkKind | null, alsoAdd: false })}>
          <option value="">None</option>
          {KINDS.map(k => <option key={k.value} value={k.value}>{k.label}</option>)}
        </select>
      </label>
      {kind === 'lineage' && <p className="glossary-muted">Intellectual lineage items can&rsquo;t be added from here. The kind is only a label on the card.</p>}
      {registry && duplicate && (
        <p className="glossary-banner" role="status">“{form.term.trim()}” is already in {registry}.{' '}
          <button type="button" className="glossary-link" onClick={() => onLinkInstead(duplicate)}>Link to it instead</button></p>
      )}
      {registry && !duplicate && <RegistryAdd form={form} registry={registry} blocked={blocked} reason={reason} typeError={typeError} showLinkErrors={showLinkErrors} onForm={onForm} />}
    </div>
  );
}

/** What the guard refused, in place (the save RESOLVED with these; nothing was written). The admin's text is kept. */
export function RefusalList({ refusals, onLinkInstead }: { refusals: readonly RegistryRefusal[]; onLinkInstead: (kind: GlossaryLinkKind, id: string) => void }) {
  if (!refusals.length) return null;
  return (
    <div role="alert" className="glossary-refusals">
      {refusals.map((r, i) => (
        <p key={`${r.entryId}:${i}`} className="glossary-error">{r.message}{' '}
          {r.existing && <button type="button" className="glossary-link" onClick={() => onLinkInstead(r.existing!.kind, r.existing!.id)}>Link to it instead</button>}</p>
      ))}
    </div>
  );
}
