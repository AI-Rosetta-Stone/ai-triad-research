// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Debate handlers (t/1689 split of ipcHandlers.ts, ADR-007).
// Debate session/comment persistence, news-report generation, evidence QBAF,
// debate export (md/txt/pdf/zip), and the harvest write-back handlers.
// Handler bodies moved verbatim; channel names unchanged.

import { BrowserWindow, dialog } from 'electron';
import fs from 'fs';
import path from 'path';
import { z } from 'zod';
import {
  listDebateSessions,
  loadDebateSession,
  saveDebateSession,
  deleteDebateSession,
  loadDebateComments,
  saveDebateComments,
} from '../debateIO.js';
import { debateToText, debateToMarkdown, debateToPdf, debateToPackage } from '../debateExport.js';
import { servedTopic } from '../servedTopic.js';
import { updateConflictStore } from '../conflictStore.js';
import { getDataRootPath, getSourcesDir, PROJECT_ROOT, readEntities, getServedTaxonomyDir, dataFiles, writeStringAtomic } from '../fileIO.js';
import { readEntityEmbeddings } from '../entityEmbeddingsIO.js';
import { generateText, computeQueryEmbedding } from '../embeddings.js';
import crypto from 'crypto';
import { draftTermForDebate } from '../glossaryDraft.js';
import { generateViaGlossaryUsage, glossaryUsageModel } from '../glossaryUsage.js';
import type { TranscriptEntry } from '../../../../lib/debate/types.js';
import { findSimilarEntities } from '../glossarySimilarEntities.js';
import type { GlossaryDraftRequest, SaveGlossaryRequestOptions } from '../debateGlossaryTypes.js';
import { glossaryLinkCapabilities, loadGlossaryWithCards, saveGlossaryWithRegistry, searchLinkTargetsIpc, warnIfLinkKindsOff } from '../glossaryLinkIpc.js';
import { getMainRegistry } from '../modelConfigCache.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { stripRestorePoint } from '../../../../lib/debate/restorePoint.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { DEFAULT_MODEL } from '../../../../lib/ai-client/index.js';
// t/2628: static import type forces tsc to emit newsReport.js + prompts.js into
// dist/main (rootDir=../ → dist/main/lib/debate/). Both files are reached ONLY by
// dynamic import() in the news-report handler and never enter the tsc program otherwise
// → 'Cannot find module' in the packaged Electron build. Mirrors cf4b735e (server-side fix).
import type * as NewsReportModule from '../../../../lib/debate/newsReport.js';
import type * as PromptsModule from '../../../../lib/debate/prompts.js';
import { createValidPov, NodeId } from '../ipcSchemas.js';
import { assertSafeId } from '../../../../lib/electron-shared/safeId.js';
import { trustedHandle } from './trustedHandle.js';
import type { TopicContext } from '../../../../lib/topic/index.js';

/** t/2471: `stripRestorePoint` for a value that may not be an object (a bad payload is the handler's own problem, not a throw here). */
function withoutRestorePoint(session: unknown): unknown {
  return session !== null && typeof session === 'object' ? stripRestorePoint(session) : session;
}

/** @param ctx The topic these handlers serve (t/2778, PA t/2778#33): an export reads the debate with its camps. */
export function registerDebateHandlers(ctx: TopicContext): void {
  // ── Debate session handlers ────────────────────────────
  trustedHandle('list-debate-sessions', () => {
    return listDebateSessions();
  });

  trustedHandle('load-debate-session', (_event, id: string) => {
    return loadDebateSession(id);
  });

  trustedHandle('save-debate-session', async (_event, session: unknown, caller: string) => {
    await saveDebateSession(session, caller, ctx); // t/2778: the harvest on save serves the topic these handlers were registered with
  });

  trustedHandle('delete-debate-session', (_event, id: string) => {
    deleteDebateSession(id);
  });

  trustedHandle('load-debate-comments', (_event, debateId: string) => {
    return loadDebateComments(debateId);
  });

  trustedHandle('save-debate-comments', (_event, debateId: string, data: unknown) => {
    saveDebateComments(debateId, data);
  });

  // ── Debate glossary, admin layer (t/1530, HLD t1524 §3.6) ──
  trustedHandle('load-debate-glossary', (_event, debateId: string) => {
    return loadGlossaryWithCards(debateId);
  });

  trustedHandle('save-debate-glossary', (_event, debateId: string, glossary: unknown, baseVersion: string, opts?: SaveGlossaryRequestOptions) => {
    return saveGlossaryWithRegistry(debateId, glossary, typeof baseVersion === 'string' ? baseVersion : '', opts);
  });

  warnIfLinkKindsOff();
  trustedHandle('search-link-targets', (_event, req: unknown) => searchLinkTargetsIpc(req));

  trustedHandle('get-glossary-link-capabilities', () => glossaryLinkCapabilities());

  trustedHandle('draft-glossary-term', async (_event, req: GlossaryDraftRequest) => {
    const session = await loadDebateSession(req?.debateId) as { transcript?: TranscriptEntry[] };
    return draftTermForDebate(session.transcript ?? [], req, {
      generate: generateViaGlossaryUsage,
      model: glossaryUsageModel(),
      warn: (operation, error, recovery) => getGlobalRecorder()?.record({
        type: 'system.error', component: 'glossaryDraft', level: 'warn', message: `${operation}: ${recovery}`,
        error: { name: (error as Error)?.name ?? 'Error', message: String(error) },
      }),
    });
  });

  trustedHandle('find-similar-entities', (_event, term: string) => {
    return findSimilarEntities(term, {
      entities: readEntities(),
      embeddings: readEntityEmbeddings(),
      embedQuery: computeQueryEmbedding,
      digest: (bytes) => crypto.createHash('sha256').update(bytes).digest('hex'),
    });
  });

  trustedHandle('generate-news-report', async (_event, debateId: string) => {
    const session = await loadDebateSession(debateId) as Record<string, unknown>;
    const transcript = (session.transcript ?? []) as Array<{ type: string; content: string; speaker: string }>;
    const hasSynthesis = transcript.some(e => e.type === 'synthesis' || e.type === 'concluding');
    if (!hasSynthesis) {
      throw new ActionableError({
        goal: 'Generate news report from debate',
        problem: 'No synthesis entry found in the debate transcript',
        location: 'ipcHandlers.generateNewsReport',
        nextSteps: ['Run synthesis before generating the news report'],
      });
    }

    const { extractTranscriptHighlights, summarizeArgumentNetwork }: typeof NewsReportModule =
      await import('../../../../lib/debate/newsReport.js');
    const { newsReportPrompt }: typeof PromptsModule =
      await import('../../../../lib/debate/prompts.js');

    const anNodes = ((session.argument_network as Record<string, unknown>)?.nodes ?? []) as unknown[];
    const anEdges = ((session.argument_network as Record<string, unknown>)?.edges ?? []) as unknown[];
    const highlights = extractTranscriptHighlights(transcript as never[], anNodes as never[], ctx);
    const argSummary = summarizeArgumentNetwork(anNodes as never[], anEdges as never[], ctx);
    const synthesisEntry = transcript.find(e => e.type === 'synthesis' || e.type === 'concluding');
    const synthesisJson = synthesisEntry?.content ?? '';
    const docAnalysis = (session.document_analysis as string | undefined) ?? undefined;
    const topic = ((session.topic as Record<string, unknown>)?.refined ?? (session.topic as Record<string, unknown>)?.original ?? '') as string;

    const audience = (session.audience as string | undefined) ?? undefined;
    const prompt = newsReportPrompt(ctx, topic, synthesisJson, argSummary, highlights, docAnalysis, undefined, audience as import('../../../../lib/debate/types.js').DebateAudience | undefined);
    const { text } = await generateText(prompt, undefined, undefined, { timeoutMs: 120_000 });
    return { article: text };
  });

  // ── Evidence QBAF (runs full pipeline in main process) ──
  trustedHandle('run-evidence-qbaf', async (_event, claimText: string, claimId: string, model?: string) => {
    const sourcesDir = getSourcesDir();
    if (!sourcesDir || !fs.existsSync(sourcesDir)) return null;

    try {
      const { retrieveEvidence } = await import('../../../../lib/debate/evidenceRetriever.js');
      const { buildEvidenceQbaf } = await import('../../../../lib/debate/evidenceQbaf.js');
      type AIAdapter = import('../../../../lib/debate/aiAdapter.js').AIAdapter;

      const evidenceItems = retrieveEvidence(claimText, sourcesDir, { topK: 10 });
      if (evidenceItems.length === 0) return null;

      const adapter: AIAdapter = {
        generateText: async (prompt: string, mdl: string, opts?: { temperature?: number; maxTokens?: number; timeoutMs?: number }) => {
          const { text } = await generateText(prompt, mdl, undefined, { timeoutMs: opts?.timeoutMs, temperature: opts?.temperature });
          return text;
        },
        // t/3614: registry is a required AIAdapter member (getModelMinTimeout removed).
        registry: getMainRegistry(path.join(PROJECT_ROOT, 'ai-models.json')),
      };

      const evalModel = model || DEFAULT_MODEL;
      const result = await buildEvidenceQbaf(claimText, evidenceItems, adapter, evalModel, {
        claimBaseStrength: 0.5,
      });
      return { ...result, claim_id: claimId };
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'ipc-handlers',
        level: 'error',
        message: 'Operation failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[ipc] run-evidence-qbaf failed for ${claimId}: ${msg}`);
      return null;
    }
  });

  trustedHandle('export-debate-to-file', async (event, sessionIn: unknown, format?: string, exportOptions?: { includeTaxonomyRefs?: boolean; includeReasoning?: boolean }) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return { cancelled: true };
    const options = { ...exportOptions, camps: ctx }; // t/2778: the camps are the registered topic's, never the renderer's
    // t/2471: the restore point holds the DELETED text and never leaves in an export, in any format: strip it once, before any format reads the session.
    const session = withoutRestorePoint(sessionIn);

    const data = session as { title?: string };
    const defaultName = (data.title || 'debate')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .substring(0, 60);

    // Map format to default extension for the save dialog
    const formatExtMap: Record<string, string> = { json: 'json', markdown: 'md', text: 'txt', pdf: 'pdf', package: 'zip' };
    const defaultExt = formatExtMap[format || 'json'] || 'json';

    // Put the requested format first in the filter list
    const allFilters = [
      { name: 'JSON', extensions: ['json'] },
      { name: 'Markdown', extensions: ['md'] },
      { name: 'Plain Text', extensions: ['txt'] },
      { name: 'PDF', extensions: ['pdf'] },
      { name: 'Package (ZIP)', extensions: ['zip'] },
    ];
    const selectedIdx = allFilters.findIndex(f => f.extensions[0] === defaultExt);
    const filters = selectedIdx > 0
      ? [allFilters[selectedIdx], ...allFilters.filter((_, i) => i !== selectedIdx)]
      : allFilters;

    const result = await dialog.showSaveDialog(win, {
      title: 'Export Debate',
      defaultPath: `${defaultName}.${defaultExt}`,
      filters,
    });

    if (result.canceled || !result.filePath) {
      return { cancelled: true };
    }

    const fs = await import('fs');
    const filePath = result.filePath;
    const ext = filePath.split('.').pop()?.toLowerCase() || 'json';

    const debate = session as any;

    switch (ext) {
      case 'md': {
        const md = debateToMarkdown(debate, options);
        fs.writeFileSync(filePath, md, 'utf-8');
        break;
      }
      case 'txt': {
        const txt = debateToText(debate, options);
        fs.writeFileSync(filePath, txt, 'utf-8');
        break;
      }
      case 'pdf': {
        const pdfBuffer = await debateToPdf(debate, options);
        fs.writeFileSync(filePath, pdfBuffer);
        break;
      }
      case 'zip': {
        const zipBytes = await debateToPackage(debate, {
          ...options,
          generatePdf: async (s) => {
            const buf = await debateToPdf(s, options);
            return new Uint8Array(buf);
          },
        });
        fs.writeFileSync(filePath, Buffer.from(zipBytes));
        break;
      }
      default: {
        fs.writeFileSync(filePath, JSON.stringify(session, null, 2) + '\n', 'utf-8');
        break;
      }
    }

    return { cancelled: false, filePath };
  });

  // ── Brief HTML → PDF (t/2852) ────────────────────────────
  // Render brief.html to PDF via an offscreen BrowserWindow, mirroring debateToPdf.
  trustedHandle('brief:html-to-pdf', async (_event, html: string) => {
    const { canceled, filePath } = await dialog.showSaveDialog({
      title: 'Save brief as PDF',
      defaultPath: 'brief.pdf',
      filters: [{ name: 'PDF Files', extensions: ['pdf'] }],
    });
    if (canceled || !filePath) return { cancelled: true };

    const pdfWindow = new BrowserWindow({
      show: false,
      width: 1024,
      height: 768,
      webPreferences: { offscreen: true, sandbox: true, contextIsolation: true },
    });
    try {
      await pdfWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
      const pdfBuffer = await pdfWindow.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true });
      fs.writeFileSync(filePath, Buffer.from(pdfBuffer));
      return { cancelled: false, filePath };
    } finally {
      pdfWindow.destroy();
    }
  });

  // ── Harvest IPC handlers ──────────────────────────────────

  trustedHandle('harvest-create-conflict', async (_event, conflict: Record<string, unknown>) => {
    const conflictId = assertSafeId(conflict.claim_id as string, 'conflict id');
    const conflictsDir = path.join(getDataRootPath(), 'conflicts');
    if (servedTopic().kind === 'pack') { // t/3328: a new topic reads only the one conflicts.json
      await updateConflictStore(conflictsDir, (all) => {
        const at = all.findIndex((c) => c.claim_id === conflictId);
        all.splice(at < 0 ? all.length : at, 1, conflict);
        return true;
      });
      console.log(`[harvest] Created conflict: ${conflictId}`);
      return { created: true, path: path.join(conflictsDir, 'conflicts.json') };
    }
    const filePath = path.join(conflictsDir, `${conflictId}.json`);
    writeJson(filePath, conflict, 'harvest-create-conflict');
    console.log(`[harvest] Created conflict: ${conflictId}`);
    return { created: true, path: filePath };
  });

  trustedHandle('harvest-add-debate-ref', async (_event, nodeId: string, debateId: string) => {
    NodeId.parse(nodeId);
    z.string().min(1).parse(debateId);
    const taxonomyDir = getServedTaxonomyDir();
    // Find which file contains this node
    for (const fname of [...ctx.camps.map(c => c.taxonomyFile), ctx.manifest.situations.file]) {
      const filePath = path.join(taxonomyDir, fname);
      if (!dataFiles.exists(filePath)) continue;
      const data = JSON.parse(dataFiles.read(filePath).toString('utf-8'));
      const node = data.nodes?.find((n: { id: string }) => n.id === nodeId);
      if (!node) continue;
      if (!node.debate_refs) node.debate_refs = [];
      if (!node.debate_refs.includes(debateId)) {
        node.debate_refs.push(debateId);
        writeJson(filePath, data, 'harvest-add-debate-ref');
        console.log(`[harvest] Added debate_ref ${debateId} to ${nodeId}`);
      }
      return { updated: true };
    }
    return { updated: false, error: `Node ${nodeId} not found` };
  });

  trustedHandle('harvest-update-steelman', async (_event, nodeId: string, attackerPov: string, newText: string) => {
    NodeId.parse(nodeId);
    createValidPov(ctx).parse(attackerPov);
    z.string().min(1).parse(newText);
    const taxonomyDir = getServedTaxonomyDir();
    for (const fname of [...ctx.camps.map(c => c.taxonomyFile), ctx.manifest.situations.file]) {
      const filePath = path.join(taxonomyDir, fname);
      if (!dataFiles.exists(filePath)) continue;
      const data = JSON.parse(dataFiles.read(filePath).toString('utf-8'));
      const node = data.nodes?.find((n: { id: string }) => n.id === nodeId);
      if (!node) continue;
      if (!node.graph_attributes) node.graph_attributes = {};
      const sv = node.graph_attributes.steelman_vulnerability;
      if (typeof sv === 'string') {
        // Migrate from string to object
        node.graph_attributes.steelman_vulnerability = { [`from_${attackerPov}`]: newText };
      } else if (typeof sv === 'object' && sv !== null) {
        sv[`from_${attackerPov}`] = newText;
      } else {
        node.graph_attributes.steelman_vulnerability = { [`from_${attackerPov}`]: newText };
      }
      writeJson(filePath, data, 'harvest-update-steelman');
      console.log(`[harvest] Updated steelman on ${nodeId} from_${attackerPov}`);
      return { updated: true };
    }
    return { updated: false, error: `Node ${nodeId} not found` };
  });

  trustedHandle('harvest-add-verdict', async (_event, conflictId: string, verdict: Record<string, unknown>) => {
    assertSafeId(conflictId, 'conflict id');
    const conflictsDir = path.join(getDataRootPath(), 'conflicts');
    if (servedTopic().kind === 'pack') { // t/3328
      const found = await updateConflictStore(conflictsDir, (all) => {
        const entry = all.find((c) => c.claim_id === conflictId);
        if (entry) entry.verdict = verdict;
        return entry !== undefined;
      });
      if (!found) return { updated: false, error: `Conflict ${conflictId} not found` };
      console.log(`[harvest] Added verdict to conflict: ${conflictId}`);
      return { updated: true };
    }
    const filePath = path.join(conflictsDir, `${conflictId}.json`);
    if (!dataFiles.exists(filePath)) return { updated: false, error: `Conflict ${conflictId} not found` };
    const data = JSON.parse(dataFiles.read(filePath).toString('utf-8'));
    data.verdict = verdict;
    writeJson(filePath, data, 'harvest-add-verdict');
    console.log(`[harvest] Added verdict to conflict: ${conflictId}`);
    return { updated: true };
  });

  trustedHandle('harvest-queue-concept', async (_event, concept: Record<string, unknown>) => {
    const queuePath = path.join(getDataRootPath(), 'harvest-queue.json');
    let queue: { queued_at: string; items: Record<string, unknown>[] } = { queued_at: new Date().toISOString(), items: [] };
    if (dataFiles.exists(queuePath)) {
      const raw = dataFiles.read(queuePath).toString('utf-8'); // a refused link is not a corrupt queue
      try { queue = JSON.parse(raw); } catch { /* telemetry — silent by design;  start fresh */ }
    }
    queue.items.push({ ...concept, status: 'queued', queued_at: new Date().toISOString() });
    queue.queued_at = new Date().toISOString();
    writeJson(queuePath, queue, 'harvest-queue-concept');
    console.log(`[harvest] Queued concept: ${concept.label}`);
    return { queued: true };
  });

  trustedHandle('harvest-save-manifest', async (_event, manifest: Record<string, unknown>) => {
    const harvestsDir = path.join(getDataRootPath(), 'harvests');
    const debateId = assertSafeId(manifest.debate_id as string, 'debate id');
    const filePath = path.join(harvestsDir, `${debateId}.json`);
    writeJson(filePath, manifest, 'harvest-save-manifest');
    console.log(`[harvest] Saved manifest: ${debateId}`);
    return { saved: true };
  });
}

/** t/3217: a topic's file, written whole through the safe path. */
function writeJson(filePath: string, value: unknown, caller: string): void {
  writeStringAtomic(filePath, JSON.stringify(value, null, 2) + '\n', caller);
}
