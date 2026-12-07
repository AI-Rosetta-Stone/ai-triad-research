// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Brief Export dialog (t/2805, T7 — spec §7). Client of the T6 REST API: kicks off an
// async export job, polls phase-level progress, and on completion lists the artifacts
// with download buttons. Web-first v1 (pptx + json); t/2852 adds framingMeta toggle
// (classroom preset) and a post-export "Save as PDF" action (shown whenever the run
// produced an htmlDoc artifact) — the bridge routes it to the browser print dialog on
// web and native printToPDF on Electron; closed-debate only (open shows an explanatory
// notice — TL ruling A, t/2805#5).
//
// Consumes T6's frozen contract verbatim: job-state names, artifact names (BRIEF_ARTIFACTS),
// and the error taxonomy (shown as the verbatim gate message on failure).

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, isElectronMode } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { backendForModelWithFallback, type AIBackend } from '../../hooks/useTaxonomyStore';
import { ModelPicker } from '../shared/ModelPicker';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { BRIEF_ARTIFACTS, type BriefPreset, type BriefArtifactName } from '../../../../../lib/brief/types';
import type { BriefExportJobView, BriefExportRecord, BriefTemplateRecord } from '../../bridge/types';
import './BriefExportDialog.css';

const PRESETS: { value: BriefPreset; label: string; hint: string }[] = [
  { value: 'policymaker', label: 'Policymaker', hint: 'Tight, decision-oriented brief.' },
  { value: 'conference', label: 'Conference', hint: 'Balanced talk-style deck.' },
  { value: 'classroom', label: 'Classroom', hint: 'Teaching deck with framing.' },
];

/** Human labels for the frozen T6 job states (spec §5). */
const PHASE_LABEL: Record<string, string> = {
  queued: 'Queued', extracting: 'Extracting deck spec', narrating: 'Narrating',
  checking: 'Maker-checker review', rendering: 'Rendering slides', verifying: 'Verifying',
  done: 'Done', failed: 'Failed',
};

const ARTIFACT_LABEL: Record<BriefArtifactName, string> = {
  [BRIEF_ARTIFACTS.deckSpec]: 'Deck spec (JSON)',
  [BRIEF_ARTIFACTS.narration]: 'Narration (JSON)',
  [BRIEF_ARTIFACTS.manifest]: 'Audit manifest (JSON)',
  [BRIEF_ARTIFACTS.pptx]: 'Slides (PPTX)',
  // brief.html is the "Save as PDF" source (browser print on web, native printToPDF on
  // Electron); label kept so Record<BriefArtifactName> stays exhaustive after htmlDoc
  // was added to BRIEF_ARTIFACTS.
  [BRIEF_ARTIFACTS.htmlDoc]: 'HTML (PDF source)',
};

const POLL_MS = 1500;
const CURRENT = '__current__';

type Phase = 'form' | 'running' | 'done' | 'failed';

interface Props {
  debateId: string;
  debateTitle: string;
  /** Debate phase; export is closed-only for v1 (TL ruling A). */
  debatePhase: string;
  onClose: () => void;
  /** Fired after a successful export so the parent can refresh its Exports list. */
  onExported?: () => void;
}

export function BriefExportDialog({ debateId, debateTitle, debatePhase, onClose, onExported }: Props) {
  const { geminiModel } = useTaxonomyStore();
  const isClosed = debatePhase === 'closed';

  const [preset, setPreset] = useState<BriefPreset>('conference');
  const [modelChoice, setModelChoice] = useState<string>(CURRENT);
  const [makerChecker, setMakerChecker] = useState(false);
  const [checkerModel, setCheckerModel] = useState<string>(geminiModel || '');
  const [skipNarration, setSkipNarration] = useState(false);
  const [framingMeta, setFramingMeta] = useState(true);
  const [pdfSaving, setPdfSaving] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);

  // Template (t/2853): on web, upload → templateId; on desktop, read bytes inline.
  const [templateFile, setTemplateFile] = useState<File | null>(null);
  const [storedTemplates, setStoredTemplates] = useState<BriefTemplateRecord[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('');
  const [templateUploading, setTemplateUploading] = useState(false);
  const [templateError, setTemplateError] = useState<string | null>(null);
  const isElectron = isElectronMode();

  const [phase, setPhase] = useState<Phase>('form');
  const [job, setJob] = useState<BriefExportJobView | null>(null);
  const [record, setRecord] = useState<BriefExportRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [checkerFamily, setCheckerFamily] = useState<AIBackend>(() => backendForModelWithFallback(checkerModel));

  const stopPoll = useCallback(() => { if (pollRef.current) { clearTimeout(pollRef.current); pollRef.current = null; } }, []);
  useEffect(() => stopPoll, [stopPoll]);

  // Load stored templates on web (t/2853).
  useEffect(() => {
    if (isElectron) return;
    api.listBriefTemplates().then(setStoredTemplates).catch(() => { /* telemetry — silent by design */ });
  }, [isElectron]);

  const handleTemplateFileChange = useCallback(async (file: File | null) => {
    setTemplateFile(file);
    setTemplateError(null);
    if (!file || isElectron) return;
    // Web: upload immediately so the user gets feedback before submitting.
    setTemplateUploading(true);
    try {
      const rec = await api.uploadBriefTemplate(file);
      setStoredTemplates(prev => [...prev.filter(t => t.templateId !== rec.templateId), rec]);
      setSelectedTemplateId(rec.templateId);
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'brief-export-ui', level: 'error', message: 'Template upload failed', error: { name: (err as Error).name ?? 'Error', message: err instanceof Error ? err.message : String(err) } });
      setTemplateError(err instanceof Error ? err.message : 'Template upload failed');
    } finally {
      setTemplateUploading(false);
    }
  }, [isElectron]);

  const deleteStoredTemplate = useCallback(async (templateId: string) => {
    await api.deleteBriefTemplate(templateId).catch(() => { /* telemetry — silent by design */ });
    setStoredTemplates(prev => prev.filter(t => t.templateId !== templateId));
    if (selectedTemplateId === templateId) setSelectedTemplateId('');
  }, [selectedTemplateId]);

  const finishFromRecord = useCallback(async (exportId: string) => {
    // Terminal: pull the durable record (source of truth once the in-memory job expires).
    try {
      const list = await api.listBriefExports(debateId);
      const rec = list.find(r => r.exportId === exportId) ?? null;
      setRecord(rec);
      if (rec?.status === 'failed') { setError(`Export failed: ${rec.reason ?? rec.errorCode ?? 'unknown gate'}`); setPhase('failed'); }
      else { setPhase('done'); onExported?.(); }
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'brief-export-ui', level: 'error', message: 'Failed to load export record', error: { name: (err as Error).name ?? 'Error', message: String(err) } });
      // Job said done but the list read failed — still show done (artifacts are addressable by id).
      setPhase('done'); onExported?.();
    }
  }, [debateId, onExported]);

  const poll = useCallback(async (jobId: string) => {
    let view: BriefExportJobView;
    try {
      view = await api.getBriefExportJob(jobId);
    } catch {
      /* telemetry — silent by design */
      // 404 (per-replica registry TTL, T6 §5): the job view is gone — fall back to the
      // durable exports list rather than treating expiry as an error.
      try {
        const list = await api.listBriefExports(debateId);
        const rec = list[0];
        if (rec) {
          await finishFromRecord(rec.exportId);
          return;
        }
      } catch { /* telemetry — silent by design */ }
      // No durable record either: the in-memory job view is gone (per-replica TTL / cross-replica)
      // AND nothing was persisted. Don't imply expiry — it may still be finishing on another
      // replica; point at the Exports list rather than asserting a cause we don't know (t/2889).
      setError('Could not retrieve this export's status — it may still be finishing on the server. Check the Exports list in a moment.');
      setPhase('failed');
      return;
    }
    setJob(view);
    if (view.status === 'done' && view.exportId) { await finishFromRecord(view.exportId); return; }
    if (view.status === 'failed') { setError(view.error ?? `Export failed: ${view.errorCode ?? 'unknown gate'}`); setPhase('failed'); return; }
    pollRef.current = setTimeout(() => void poll(jobId), POLL_MS);
  }, [debateId, finishFromRecord, onExported]);

  const download = useCallback(async (name: BriefArtifactName) => {
    if (!record) return;
    try {
      const blob = await api.downloadBriefArtifact(record.exportId, name);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'brief-export-ui', level: 'error', message: 'Artifact download failed', error: { name: (err as Error).name ?? 'Error', message: String(err) } });
      setError(`Could not download ${name}.`);
    }
  }, [record]);

  const modelChoiceIsCurrent = modelChoice === CURRENT;
  const mainModel = modelChoiceIsCurrent ? geminiModel : modelChoice;
  const checkerModelIsCurrent = checkerModel === geminiModel;
  const checkerFamilyFallback = checkerModelIsCurrent ? undefined : backendForModelWithFallback(checkerModel);

  return (
    <div className="bx-overlay" role="dialog" aria-modal="true" aria-label="Export debate brief" onClick={onClose}>
      <div className="bx-dialog" onClick={e => e.stopPropagation()}>
        <div className="bx-header">
          <h2 className="bx-title">Export brief — {debateTitle}</h2>
          <button className="bx-close" onClick={onClose} aria-label="Close">×</button>
        </div>

        {!isClosed && (
          <div className="bx-notice" role="note">
            Brief export is available for <strong>closed</strong> debates only. Close this debate to export a brief.
            <span className="bx-notice-sub"> (Live-snapshot export is planned — t/2816.)</span>
          </div>
        )}

        {phase === 'form' && (
          <div className="bx-form">
            <fieldset className="bx-fieldset">
              <legend>Preset</legend>
              {PRESETS.map(p => (
                <label key={p.value} className="bx-radio">
                  <input type="radio" name="bx-preset" value={p.value} checked={preset === p.value} onChange={() => setPreset(p.value)} disabled={!isClosed} />
                  <span className="bx-radio-label">{p.label}</span>
                  <span className="bx-hint">{p.hint}</span>
                </label>
              ))}
            </fieldset>

            <ModelPicker
              idPrefix="brief-export"
              family={backendForModelWithFallback(mainModel)}
              model={mainModel ?? ''}
              onFamilyChange={(f) => {
                if (modelChoiceIsCurrent) {
                  setModelChoice(MODELS_BY_BACKEND[f]?.[0]?.value ?? '');
                }
              }}
              onModelChange={setModelChoice}
              defaultModelId={geminiModel}
            />

            <label className="bx-check">
              <input type="checkbox" checked={makerChecker} onChange={e => setMakerChecker(e.target.checked)} disabled={!isClosed || skipNarration} />
              Enable maker-checker review
            </label>
            {makerChecker && !skipNarration && (
              <div className="bx-field bx-indent">
                <label htmlFor="bx-checker">Checker model</label>
                <ModelPicker
                  idPrefix="brief-export-checker"
                  family={checkerFamily}
                  model={checkerModel}
                  onFamilyChange={setCheckerFamily}
                  onModelChange={setCheckerModel}
                  defaultModelId={geminiModel}
                />
              </div>
            )}

            <label className="bx-check">
              <input type="checkbox" checked={skipNarration} onChange={e => setSkipNarration(e.target.checked)} disabled={!isClosed} />
              Skip narration (deterministic, no model calls)
            </label>

            {preset === 'classroom' && (
              <label className="bx-check">
                <input type="checkbox" checked={framingMeta} onChange={e => setFramingMeta(e.target.checked)} disabled={!isClosed} />
                Include framing &amp; meta slide
              </label>
            )}

            <fieldset className="bx-fieldset">
              <legend>Slide template (.potx)</legend>
              <div className="bx-field">
                <label htmlFor="bx-template-file" className="bx-template-label">
                  {templateFile ? templateFile.name : 'No file chosen'}
                  {templateUploading && <span className="bx-hint"> Uploading…</span>}
                </label>
                <input
                  id="bx-template-file"
                  type="file"
                  accept=".potx"
                  className="bx-file-input"
                  disabled={!isClosed || templateUploading}
                  onChange={e => void handleTemplateFileChange(e.target.files?.[0] ?? null)}
                />
                <button
                  type="button"
                  className="bx-btn-ghost bx-btn-sm"
                  disabled={!templateFile || templateUploading}
                  onClick={() => { setTemplateFile(null); setSelectedTemplateId(''); setTemplateError(null); }}
                >
                  Clear
                </button>
              </div>
            </fieldset>

            <div className="bx-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void submit()}
                disabled={!isClosed || phase === 'running'}
              >
                {phase === 'running' ? 'Exporting…' : 'Export'}
              </button>
            </div>

            {(phase === 'running' || phase === 'done' || phase === 'failed') && record && (
              <div className="bx-results">
                <div className="bx-status">
                  <span className={`bx-status-icon ${phase === 'failed' ? 'bx-status-error' : phase === 'done' ? 'bx-status-ok' : 'bx-status-running'}`} />
                  {PHASE_LABEL[record.status] ?? record.status}
                </div>
                {record.artifacts && Object.entries(record.artifacts).map(([name, url]) => (
                  <a key={name} className="bx-artifact" href={url} download={name}>
                    <span className="bx-artifact-name">{ARTIFACT_LABEL[name as BriefArtifactName]}</span>
                    <span className="bx-artifact-size">{(record.artifactSizes?.[name] ?? 0) / 1024} KB</span>
                  </a>
                ))}
              </div>
            )}
          </div>
        )}

        {(phase === 'done' || phase === 'failed') && record && (
          <div className="bx-footer">
            {phase === 'failed' && (
              <div className="bx-error">
                <strong>Export failed</strong>: {error ?? record.reason ?? record.errorCode ?? 'unknown gate'}
              </div>
            )}
            {phase === 'done' && (
              <div className="bx-success">
                Export complete. Download your artifacts above.
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
