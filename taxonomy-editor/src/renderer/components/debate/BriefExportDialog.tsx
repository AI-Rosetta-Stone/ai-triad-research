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
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { BRIEF_ARTIFACTS, type BriefPreset, type BriefArtifactName } from '../../../../../lib/brief/types';
import type { BriefExportJobView, BriefExportRecord, BriefTemplateRecord } from '../../bridge/types';
import {
  CURRENT, buildExportBody, errorText, failureMessage, jobFailureMessage, nextPollStep,
  recordOutcome, resolveTemplateFields,
} from './briefExportHelpers';
import { DoneView, FailedView, FormView, ProgressView, type FormValues, type TemplateControls } from './BriefExportDialogParts';
import './BriefExportDialog.css';

const POLL_MS = 1500;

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

/** Slide-template state (t/2853): on web, upload → templateId; on desktop, read bytes inline. */
function useTemplates(isElectron: boolean): TemplateControls {
  const [templateFile, setTemplateFile] = useState<File | null>(null);
  const [storedTemplates, setStoredTemplates] = useState<BriefTemplateRecord[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('');
  const [templateUploading, setTemplateUploading] = useState(false);
  const [templateError, setTemplateError] = useState<string | null>(null);

  // Load stored templates on web (t/2853).
  useEffect(() => {
    if (isElectron) return;
    api.listBriefTemplates().then(setStoredTemplates).catch(() => { /* telemetry — silent by design */ });
  }, [isElectron]);

  const onFileChange = useCallback(async (file: File | null) => {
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

  const onDeleteStored = useCallback(async (templateId: string) => {
    await api.deleteBriefTemplate(templateId).catch(() => { /* telemetry — silent by design */ });
    setStoredTemplates(prev => prev.filter(t => t.templateId !== templateId));
    if (selectedTemplateId === templateId) setSelectedTemplateId('');
  }, [selectedTemplateId]);

  const onClear = useCallback(() => { setTemplateFile(null); setSelectedTemplateId(''); setTemplateError(null); }, []);
  const onSelectStored = useCallback((id: string) => { setSelectedTemplateId(id); setTemplateFile(null); }, []);

  return {
    templateFile, storedTemplates, selectedTemplateId, templateUploading, templateError,
    onFileChange: f => void onFileChange(f), onClear, onSelectStored, onDeleteStored: id => void onDeleteStored(id),
  };
}

/** The export form's own values (preset, model, review and narration switches). */
function useFormValues(geminiModel: string): FormValues {
  const [preset, setPreset] = useState<BriefPreset>('conference');
  const [modelChoice, setModelChoice] = useState<string>(CURRENT);
  const [makerChecker, setMakerChecker] = useState(false);
  const [checkerModel, setCheckerModel] = useState<string>(geminiModel || '');
  const [skipNarration, setSkipNarration] = useState(false);
  const [framingMeta, setFramingMeta] = useState(true);
  return { preset, setPreset, modelChoice, setModelChoice, makerChecker, setMakerChecker, checkerModel, setCheckerModel, skipNarration, setSkipNarration, framingMeta, setFramingMeta };
}

export function BriefExportDialog({ debateId, debateTitle, debatePhase, onClose, onExported }: Props) {
  const { geminiModel } = useTaxonomyStore();
  const isClosed = debatePhase === 'closed';
  const isElectron = isElectronMode();
  const f = useFormValues(geminiModel);
  const t = useTemplates(isElectron);

  const [pdfSaving, setPdfSaving] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>('form');
  const [job, setJob] = useState<BriefExportJobView | null>(null);
  const [record, setRecord] = useState<BriefExportRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stopPoll = useCallback(() => { if (pollRef.current) { clearTimeout(pollRef.current); pollRef.current = null; } }, []);
  useEffect(() => stopPoll, [stopPoll]);

  // A durable record is the source of truth once the in-memory job expires: a failed one
  // surfaces its REAL reason (t/2888/t/2889), anything else finishes the dialog.
  const settleWithRecord = useCallback((rec: BriefExportRecord | null) => {
    setRecord(rec);
    const outcome = recordOutcome(rec);
    if (outcome.phase === 'failed') { setError(outcome.error); setPhase('failed'); }
    else { setPhase('done'); onExported?.(); }
  }, [onExported]);

  const finishFromRecord = useCallback(async (exportId: string) => {
    // Terminal: pull the durable record (source of truth once the in-memory job expires).
    try {
      const list = await api.listBriefExports(debateId);
      settleWithRecord(list.find(r => r.exportId === exportId) ?? null);
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'brief-export-ui', level: 'error', message: 'Failed to load export record', error: { name: (err as Error).name ?? 'Error', message: String(err) } });
      // Job said done but the list read failed — still show done (artifacts are addressable by id).
      setPhase('done'); onExported?.();
    }
  }, [debateId, onExported, settleWithRecord]);

  // 404 (per-replica registry TTL, T6 §5): the job view is gone — fall back to the
  // durable exports list rather than treating expiry as an error.
  const pollFallback = useCallback(async () => {
    try {
      const rec = (await api.listBriefExports(debateId))[0];
      if (rec) { settleWithRecord(rec); return; }
    } catch { /* telemetry — silent by design */ }
    // No durable record either: the in-memory job view is gone (per-replica TTL / cross-replica)
    // AND nothing was persisted. Don't imply expiry — it may still be finishing on another
    // replica; point at the Exports list rather than asserting a cause we don't know (t/2889).
    setError('Could not retrieve this export’s status — it may still be finishing on the server. Check the Exports list in a moment.');
    setPhase('failed');
  }, [debateId, settleWithRecord]);

  const poll = useCallback(async (jobId: string) => {
    let view: BriefExportJobView;
    try {
      view = await api.getBriefExportJob(jobId);
    } catch {
      /* telemetry — silent by design */
      await pollFallback();
      return;
    }
    setJob(view);
    const step = nextPollStep(view);
    if (step === 'finish') { await finishFromRecord(view.exportId!); return; }
    if (step === 'fail') { setError(jobFailureMessage(view)); setPhase('failed'); return; }
    pollRef.current = setTimeout(() => void poll(jobId), POLL_MS);
  }, [finishFromRecord, pollFallback]);

  const submit = useCallback(async () => {
    setError(null); setJob(null); setRecord(null); setPhase('running');
    try {
      // Web uses templateId; desktop passes bytes inline via IPC.
      const fields = await resolveTemplateFields(t.templateFile, isElectron, t.selectedTemplateId);
      const body = buildExportBody({ ...f, geminiModel }, fields);
      const { jobId } = await api.createBriefExport(debateId, body as Parameters<typeof api.createBriefExport>[1]);
      pollRef.current = setTimeout(() => void poll(jobId), POLL_MS);
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'brief-export-ui', level: 'error', message: 'Failed to start brief export', error: { name: (err as Error).name ?? 'Error', message: String(err) } });
      setError(errorText(err));
      setPhase('failed');
    }
  }, [f, geminiModel, debateId, poll, t.templateFile, t.selectedTemplateId, isElectron]);

  const savePdf = useCallback(async () => {
    if (!record) return;
    setPdfError(null);
    setPdfSaving(true);
    try {
      const blob = await api.downloadBriefArtifact(record.exportId, BRIEF_ARTIFACTS.htmlDoc);
      const html = await blob.text();
      await api.printBriefToPdf(html);
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'brief-export-ui', level: 'error', message: 'PDF save failed', error: { name: (err as Error).name ?? 'Error', message: String(err) } });
      setPdfError(errorText(err));
    } finally {
      setPdfSaving(false);
    }
  }, [record]);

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
          <FormView f={f} t={t} geminiModel={geminiModel} isClosed={isClosed} isElectron={isElectron} error={error} onClose={onClose} onSubmit={() => void submit()} />
        )}
        {phase === 'running' && <ProgressView job={job} />}
        {phase === 'done' && (
          <DoneView record={record} pdfSaving={pdfSaving} pdfError={pdfError} onDownload={n => void download(n)} onSavePdf={() => void savePdf()} onClose={onClose} />
        )}
        {phase === 'failed' && <FailedView job={job} error={error} onClose={onClose} onBack={() => setPhase('form')} />}
      </div>
    </div>
  );
}
