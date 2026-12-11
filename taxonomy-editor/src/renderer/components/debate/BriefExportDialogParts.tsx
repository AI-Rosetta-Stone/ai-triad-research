// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Presentational sections of BriefExportDialog (t/1873, t/1576): the form, the progress
// view, the done view and the failed view. They hold no state of their own — the dialog
// owns every state setter, timer and recorder call and passes values and handlers down.

import { AI_BACKENDS, MODELS_BY_BACKEND } from '../../hooks/useTaxonomyStore';
import { BRIEF_ARTIFACTS, type BriefPreset, type BriefArtifactName } from '../../../../../lib/brief/types';
import type { BriefExportJobView, BriefExportRecord, BriefTemplateRecord } from '../../bridge/types';
import { CURRENT } from './briefExportHelpers';
import './BriefExportDialog.css';

export const PRESETS: { value: BriefPreset; label: string; hint: string }[] = [
  { value: 'policymaker', label: 'Policymaker', hint: 'Tight, decision-oriented brief.' },
  { value: 'conference', label: 'Conference', hint: 'Balanced talk-style deck.' },
  { value: 'classroom', label: 'Classroom', hint: 'Teaching deck with framing.' },
];

/** Human labels for the frozen T6 job states (spec §5). */
export const PHASE_LABEL: Record<string, string> = {
  queued: 'Queued', extracting: 'Extracting deck spec', narrating: 'Narrating',
  checking: 'Maker-checker review', rendering: 'Rendering slides', verifying: 'Verifying',
  done: 'Done', failed: 'Failed',
};

export const ARTIFACT_LABEL: Record<BriefArtifactName, string> = {
  [BRIEF_ARTIFACTS.deckSpec]: 'Deck spec (JSON)',
  [BRIEF_ARTIFACTS.narration]: 'Narration (JSON)',
  [BRIEF_ARTIFACTS.manifest]: 'Audit manifest (JSON)',
  [BRIEF_ARTIFACTS.pptx]: 'Slides (PPTX)',
  // brief.html is the "Save as PDF" source (browser print on web, native printToPDF on
  // Electron); label kept so Record<BriefArtifactName> stays exhaustive after htmlDoc
  // was added to BRIEF_ARTIFACTS.
  [BRIEF_ARTIFACTS.htmlDoc]: 'HTML (PDF source)',
};

function ModelOptions() {
  return (
    <>
      {AI_BACKENDS.map(b => (
        <optgroup key={b.value} label={b.label}>
          {(MODELS_BY_BACKEND[b.value] ?? []).map(m => <option key={m.value} value={m.value} title={m.title}>{m.label}</option>)}
        </optgroup>
      ))}
    </>
  );
}

function PresetFieldset({ preset, disabled, onChange }: { preset: BriefPreset; disabled: boolean; onChange: (p: BriefPreset) => void }) {
  return (
    <fieldset className="bx-fieldset">
      <legend>Preset</legend>
      {PRESETS.map(p => (
        <label key={p.value} className="bx-radio">
          <input type="radio" name="bx-preset" value={p.value} checked={preset === p.value} onChange={() => onChange(p.value)} disabled={disabled} />
          <span className="bx-radio-label">{p.label}</span>
          <span className="bx-hint">{p.hint}</span>
        </label>
      ))}
    </fieldset>
  );
}

export interface FormValues {
  preset: BriefPreset; setPreset: (p: BriefPreset) => void;
  modelChoice: string; setModelChoice: (m: string) => void;
  makerChecker: boolean; setMakerChecker: (b: boolean) => void;
  checkerModel: string; setCheckerModel: (m: string) => void;
  skipNarration: boolean; setSkipNarration: (b: boolean) => void;
  framingMeta: boolean; setFramingMeta: (b: boolean) => void;
}

function ModelFields({ f, geminiModel, locked }: { f: FormValues; geminiModel: string; locked: boolean }) {
  return (
    <>
      <div className="bx-field">
        <label htmlFor="bx-model">Model</label>
        <select id="bx-model" value={f.modelChoice} onChange={e => f.setModelChoice(e.target.value)} disabled={locked}>
          <option value={CURRENT}>Use current model ({geminiModel || 'default'})</option>
          <ModelOptions />
        </select>
      </div>

      <label className="bx-check">
        <input type="checkbox" checked={f.makerChecker} onChange={e => f.setMakerChecker(e.target.checked)} disabled={locked || f.skipNarration} />
        Enable maker-checker review
      </label>
      {f.makerChecker && !f.skipNarration && (
        <div className="bx-field bx-indent">
          <label htmlFor="bx-checker">Checker model</label>
          <select id="bx-checker" value={f.checkerModel} onChange={e => f.setCheckerModel(e.target.value)} disabled={locked}>
            <ModelOptions />
          </select>
        </div>
      )}
    </>
  );
}

function NarrationFields({ f, locked }: { f: FormValues; locked: boolean }) {
  return (
    <>
      <label className="bx-check">
        <input type="checkbox" checked={f.skipNarration} onChange={e => f.setSkipNarration(e.target.checked)} disabled={locked} />
        Skip narration (deterministic, no model calls)
      </label>

      {f.preset === 'classroom' && (
        <label className="bx-check">
          <input type="checkbox" checked={f.framingMeta} onChange={e => f.setFramingMeta(e.target.checked)} disabled={locked} />
          Include framing &amp; meta slide
        </label>
      )}
    </>
  );
}

export interface TemplateControls {
  templateFile: File | null;
  storedTemplates: BriefTemplateRecord[];
  selectedTemplateId: string;
  templateUploading: boolean;
  templateError: string | null;
  onFileChange: (file: File | null) => void;
  onClear: () => void;
  onSelectStored: (id: string) => void;
  onDeleteStored: (id: string) => void;
}

function StoredTemplates({ t, locked }: { t: TemplateControls; locked: boolean }) {
  return (
    <div className="bx-field bx-stored-templates">
      <label htmlFor="bx-template-select">Or select a stored template</label>
      <select id="bx-template-select" value={t.selectedTemplateId} onChange={e => t.onSelectStored(e.target.value)} disabled={locked}>
        <option value="">— None —</option>
        {t.storedTemplates.map(s => (
          <option key={s.templateId} value={s.templateId}>{s.name}</option>
        ))}
      </select>
      {t.selectedTemplateId && (
        <button type="button" className="bx-btn-ghost bx-btn-sm" onClick={() => t.onDeleteStored(t.selectedTemplateId)}>
          Delete
        </button>
      )}
    </div>
  );
}

function TemplateFieldset({ t, locked, isElectron }: { t: TemplateControls; locked: boolean; isElectron: boolean }) {
  return (
    <fieldset className="bx-fieldset">
      <legend>Slide template (.potx)</legend>
      <div className="bx-field">
        <label htmlFor="bx-template-file" className="bx-template-label">
          {t.templateFile ? t.templateFile.name : 'No file chosen'}
          {t.templateUploading && <span className="bx-hint"> Uploading…</span>}
        </label>
        <input
          id="bx-template-file"
          type="file"
          accept=".potx"
          className="bx-file-input"
          disabled={locked || t.templateUploading}
          onChange={e => t.onFileChange(e.target.files?.[0] ?? null)}
        />
        <button
          type="button"
          className="bx-btn-ghost bx-btn-sm"
          disabled={!t.templateFile || t.templateUploading}
          onClick={t.onClear}
        >
          Clear
        </button>
      </div>
      {t.templateError && <div className="bx-error bx-template-error" role="alert">{t.templateError}</div>}
      {!isElectron && t.storedTemplates.length > 0 && <StoredTemplates t={t} locked={locked} />}
    </fieldset>
  );
}

export interface FormViewProps {
  f: FormValues;
  t: TemplateControls;
  geminiModel: string;
  isClosed: boolean;
  isElectron: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: () => void;
}

export function FormView({ f, t, geminiModel, isClosed, isElectron, error, onClose, onSubmit }: FormViewProps) {
  const locked = !isClosed;
  return (
    <div className="bx-form">
      <PresetFieldset preset={f.preset} disabled={locked} onChange={f.setPreset} />
      <ModelFields f={f} geminiModel={geminiModel} locked={locked} />
      <NarrationFields f={f} locked={locked} />
      <TemplateFieldset t={t} locked={locked} isElectron={isElectron} />

      <p className="bx-formats">Produces: <strong>PPTX</strong> + deck spec, narration &amp; audit manifest (JSON). PDF available after export.</p>

      {error && <div className="bx-error" role="alert">{error}</div>}
      <div className="bx-actions">
        <button className="bx-btn-ghost" onClick={onClose}>Cancel</button>
        <button className="bx-btn-primary" onClick={onSubmit} disabled={locked}>Export</button>
      </div>
    </div>
  );
}

export function ProgressView({ job }: { job: BriefExportJobView | null }) {
  return (
    <div className="bx-progress" aria-live="polite">
      <div className="bx-phase">{PHASE_LABEL[job?.status ?? 'queued'] ?? 'Working…'}</div>
      <div className="bx-bar">
        {/* eslint-disable-next-line local/no-inline-style -- dynamic: progress width % */}
        <div className="bx-bar-fill" style={{ width: `${job?.progressPct ?? 5}%` }} />
      </div>
      {(job?.warnings.length ?? 0) > 0 && (
        <ul className="bx-warnings">{job!.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
      )}
    </div>
  );
}

export interface DoneViewProps {
  record: BriefExportRecord | null;
  pdfSaving: boolean;
  pdfError: string | null;
  onDownload: (name: BriefArtifactName) => void;
  onSavePdf: () => void;
  onClose: () => void;
}

function PdfRow({ pdfSaving, pdfError, onSavePdf }: Pick<DoneViewProps, 'pdfSaving' | 'pdfError' | 'onSavePdf'>) {
  return (
    <div className="bx-pdf-row">
      <button className="bx-btn-ghost" onClick={onSavePdf} disabled={pdfSaving}>
        {pdfSaving ? 'Saving PDF…' : 'Save as PDF…'}
      </button>
      {pdfError && <span className="bx-pdf-error" role="alert">{pdfError}</span>}
    </div>
  );
}

function RecordSummary({ record, pdfSaving, pdfError, onDownload, onSavePdf }: DoneViewProps & { record: BriefExportRecord }) {
  return (
    <>
      {record.warnings.length > 0 && (
        <ul className="bx-warnings">{record.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
      )}
      <ul className="bx-artifacts">
        {record.artifacts.map(name => (
          <li key={name}>
            <span className="bx-artifact-name">{ARTIFACT_LABEL[name] ?? name}</span>
            <button className="bx-btn-ghost bx-dl" onClick={() => onDownload(name)}>Download</button>
          </li>
        ))}
      </ul>
      <div className="bx-meta">
        Trace coverage {record.traceCoveragePct}%
        {record.narratorModel ? ` · model ${record.narratorModel}` : ''}
      </div>
      {record.artifacts.includes(BRIEF_ARTIFACTS.htmlDoc) && (
        <PdfRow pdfSaving={pdfSaving} pdfError={pdfError} onSavePdf={onSavePdf} />
      )}
    </>
  );
}

export function DoneView(props: DoneViewProps) {
  const { record, onClose } = props;
  return (
    <div className="bx-done">
      <div className="bx-done-head">✓ Export complete</div>
      {record && <RecordSummary {...props} record={record} />}
      <div className="bx-actions"><button className="bx-btn-primary" onClick={onClose}>Done</button></div>
    </div>
  );
}

export function FailedView({ job, error, onClose, onBack }: { job: BriefExportJobView | null; error: string | null; onClose: () => void; onBack: () => void }) {
  return (
    <div className="bx-failed" role="alert">
      <div className="bx-failed-head">Export failed{job?.errorCode ? ` — ${job.errorCode}` : ''}</div>
      <pre className="bx-failed-msg">{error ?? job?.error ?? 'Unknown failure.'}</pre>
      <div className="bx-actions">
        <button className="bx-btn-ghost" onClick={onClose}>Close</button>
        <button className="bx-btn-primary" onClick={onBack}>Back</button>
      </div>
    </div>
  );
}
