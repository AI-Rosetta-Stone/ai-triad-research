// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1687 (Phase 2 server.ts split, ADR-007): the calibration / flight-recorder /
// chat-sessions route run, moved verbatim out of server.ts behind the
// registration seam. This run sits between registerDebatesRoutes and
// registerCommunityRoutes, so registration order — and the routeTable snapshot —
// is preserved by placing registerDiagnosticsRoutes() at its former position.
//
// serverRecorder + appendServerLogs (the server ring-buffer dump path) come
// through ServerCtx (already present). All other helpers are pure module
// imports (flightRecorderDumps / flightRecorderViewer / accessControl / logger /
// community / fileIO), so no new ServerCtx surface is needed. The one non-verbatim
// change is the dynamic import path for calibrationLogger.js: routes/ is one
// directory deeper than server.ts, so '../../../lib/...' becomes '../../../../lib/...'.

import fs from 'fs';
import path from 'path';
import type { Router } from '../httpKit.js';
import type { ServerCtx } from './context.js';
import { json, error, param } from '../httpKit.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { getStateRoot, getProjectRoot, STORAGE_MODE, isEmbeddingWorkerOffloadEnabled } from '../config.js';
import { writeDump, isValidDumpId, readMergedDump, stampUploadedBy, legacyDumpFilename, legacyDumpTopic, dumpTopicVisible, type DumpTopicScope } from '../flightRecorderDumps.js';
import { refuseDumpUpload, isForeignDump, currentDumpOwner, currentDumpScope } from './frDumpAccess.js';
import { escapeForInlineScript } from '../flightRecorderViewer.js';
import { requireAdminOrOperator } from './adminGate.js';
import { requireFlightRecorderAccess, resolveDumpFile } from './flightRecorderAccess.js';
import { clientSafeMessage } from '../security/accessControl.js';
import { getSessionBranchName, isAnonymousRequest } from '../security/userContext.js';
import { serverOmissionReasonFor, frCallerContext } from '../frCallerContext.js';
import { filterSessionEvents } from './sessionScopedDump.js';
import { getRequestId } from '../logger.js';
import { log } from '../logger.js';
import * as fileIO from '../storage/fileIO.js';
import { getWarmupStatus, computeEmbedding } from '../../../../lib/embeddings/onnxEmbedding.js';
import { computeEmbeddingsOffThread } from '../../../../lib/embeddings/offThreadEmbedding.js';
import { tagSoulFileName } from '../../../../lib/schema/povTags.js';

/**
 * Tag souls for /api/health/oped-files: every registry-listed tag must have its
 * soul file present in soul-docs/ (spec §3: `<pov>.<tag>.soul.json`), and no
 * unlisted tag soul may exist there either. Uses tagSoulFileName — single source.
 */
function checkTagSouls(
  soulDocsDir: string, _basePovs: readonly string[], missing: string[], present: string[],
): void {
  const povTagsPath = path.join(soulDocsDir, 'pov-tags.json');
  const expectedTagFiles = new Set<string>();
  try {
    const reg = JSON.parse(fs.readFileSync(povTagsPath, 'utf-8')) as {
      povs?: Record<string, Array<{ id: string }>>
    };
    for (const [pov, entries] of Object.entries(reg.povs ?? {})) {
      for (const entry of (entries ?? [])) {
        const fname = tagSoulFileName(pov, entry.id);
        expectedTagFiles.add(fname);
        const rel = `lib/debate/soul-docs/${fname}`;
        if (fs.existsSync(path.join(soulDocsDir, fname))) { present.push(rel); }
        else { missing.push(rel); }
      }
    }
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'server', level: 'warn',
      message: 'pov-tags.json unreadable — tag soul checks skipped',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    missing.push('lib/debate/soul-docs/pov-tags.json (unreadable or missing)');
    return;
  }

  // Stray detection: .soul.json files in soul-docs/ with a dot in the stem are tag
  // souls; report any not covered by the registry.
  for (const f of fs.readdirSync(soulDocsDir)) {
    if (!f.endsWith('.soul.json')) continue;
    const stem = f.slice(0, -'.soul.json'.length);
    if (!stem.includes('.')) continue; // base soul (e.g. 'skeptic.soul.json') — skip
    if (!expectedTagFiles.has(f)) {
      missing.push(`lib/debate/soul-docs/${f} (stray — not in pov-tags.json registry)`);
    }
  }
}

/** t/3049, t/3067: auto-write the paired server FR dump for the requesting session (fail-CLOSED: anon/no-session gets no server dump). Never throws: a
 *  failure is recorded and the client dump stands. t/2164 K3b: written under the same topic scope as the client half. Extracted from the dump route (t/1910 budget). */
async function writePairedServerDump(serverRecorder: ServerCtx['serverRecorder'], dumpId: string, scope: DumpTopicScope): Promise<boolean> {
  try {
    const sessionBranch = getSessionBranchName();
    if (sessionBranch === undefined) return false; // anon session: client-only dump
    // Pino tee lines (appendServerLogs) are global and excluded from the session-scoped path to prevent cross-user log-line exposure.
    const filteredNdjson = filterSessionEvents(serverRecorder.buildDump('manual').ndjson, sessionBranch);
    await writeDump(getStateRoot(), 'server', dumpId, filteredNdjson, undefined, scope); // t/4372 (t/4264): class-A writable state, never getDataRoot()
    return true;
  } catch (serverErr) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'flight-recorder-dump', level: 'warn',
      message: 'fr.auto_server_dump.failed',
      data: { dumpId },
      error: { name: (serverErr as Error).name ?? 'Error', message: String(serverErr) },
    });
    return false;
  }
}

export function registerDiagnosticsRoutes(r: Router, ctx: ServerCtx): void {
  const { get, post, put, del } = r;
  const { serverRecorder, appendServerLogs } = ctx;

  // ── Calibration log (per-debate metrics — JSONL from core/) ──
  // t/592: admin-only in the handler (the anonymous gate, #5500, refused anonymous callers only).
  get('/api/calibration/log', (_req, res) => {
    if (!requireAdminOrOperator(res)) return;
    try {
      const logPath = path.join(getStateRoot(), 'calibration', 'core', 'calibration-log.jsonl'); // t/2643: calibration is class-A writable state (read side)
      if (!fs.existsSync(logPath)) { json(res, { entries: [], validationReport: null }); return; }

      const entries = fs.readFileSync(logPath, 'utf-8')
        .split('\n')
        .filter((line: string) => line.trim().length > 0)
        .map((line: string) => JSON.parse(line));

      const reportPath = path.join(getStateRoot(), 'calibration', 'validation-report.json'); // t/2643
      let validationReport = null;
      if (fs.existsSync(reportPath)) {
        try { validationReport = JSON.parse(fs.readFileSync(reportPath, 'utf-8')); } catch { /* telemetry — silent by design */ }
      }

      json(res, { entries, validationReport });
    } catch (err) { getGlobalRecorder()?.record({ type: 'system.error', component: 'server', level: 'error', message: 'Failed to load parameter entries', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); error(res, String(err), 500, err); }
  });

  // ── Calibration parameter history ──
  // t/592: admin-only in the handler (the anonymous gate, #5500, refused anonymous callers only).
  get('/api/calibration/history', async (_req, res) => {
    if (!requireAdminOrOperator(res)) return;
    try {
      const { readParameterHistory, captureSnapshot } = await import('../../../../lib/debate/calibrationLogger.js');
      const history = readParameterHistory(getStateRoot()); // t/2643: calibration is class-A writable state
      const current = captureSnapshot();
      json(res, { current, history });
    } catch (err) { getGlobalRecorder()?.record({ type: 'system.error', component: 'server', level: 'error', message: 'Failed to load parameter history', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); error(res, String(err), 500, err); }
  });

  // ── Flight recorder dump ──
  post('/api/flight-recorder/dump', async (req, res, body) => {
    try {
      const { ndjson, dumpId } = body as { ndjson: string; dumpId?: string };
      if (!ndjson || typeof ndjson !== 'string') { error(res, 'Missing ndjson field', 400); return; }

      // t/908: when the client supplies a dumpId, write client-{dumpId}.jsonl into
      // the paired-dump dir (joinable to server-{dumpId}.jsonl). Otherwise keep the
      // legacy timestamped behavior.
      if (dumpId !== undefined) {
        // t/677 item 3: a bad dumpId, an over-cap anonymous upload, or a dumpId another session owns is refused here.
        // t/2164 K3b: the topic comes from the request context only; a body `topic` field is never read.
        const scope = currentDumpScope(ctx.defaultTopicId);
        if (await refuseDumpUpload(req, res, dumpId, ndjson, scope)) return;
        // t/903: stamp the uploader's identity classes into the stored header (after the size and ownership checks above).
        const filePath = await writeDump(getStateRoot(), 'client', dumpId, stampUploadedBy(ndjson, frCallerContext()), currentDumpOwner(), scope); // t/4372 (t/4264): class-A writable state, never getDataRoot()

        // t/3049: auto-write paired server FR dump.
        // t/3067: filter ring buffer to requesting session (fail-CLOSED: anon/no-session
        // → no server dump). Pino tee lines (appendServerLogs) are global and excluded
        // from the session-scoped path to prevent cross-user log-line exposure.
        const serverDumpWritten = await writePairedServerDump(serverRecorder, dumpId, scope);

        json(res, { filePath, filename: path.basename(filePath), dumpId, serverDumpWritten });
        return;
      }

      const dumpDir = path.join(getStateRoot(), 'flight-recorder'); // t/2643: class-A writable state
      fs.mkdirSync(dumpDir, { recursive: true });

      const ts = new Date().toISOString().replace(/:/g, '-');
      const filePath = path.join(dumpDir, legacyDumpFilename(`flight-recorder-${ts}`, currentDumpScope(ctx.defaultTopicId).topicId)); // t/2164 K3b: the topic is part of the name
      fs.writeFileSync(filePath, ndjson, 'utf-8');

      // Retention: keep last 20 files, max 50 MB
      try {
        const files = fs.readdirSync(dumpDir)
          .filter(f => f.startsWith('flight-recorder-') && f.endsWith('.jsonl'))
          .map(f => {
            const fp = path.join(dumpDir, f);
            const stat = fs.statSync(fp);
            return { name: f, path: fp, mtime: stat.mtimeMs, size: stat.size };
          })
          .sort((a, b) => b.mtime - a.mtime);
        for (const f of files.slice(20)) fs.unlinkSync(f.path);
        const remaining = files.slice(0, 20);
        let totalSize = remaining.reduce((s, f) => s + f.size, 0);
        for (let i = remaining.length - 1; i >= 0 && totalSize > 50 * 1024 * 1024; i--) {
          fs.unlinkSync(remaining[i].path);
          totalSize -= remaining[i].size;
        }
      } catch { /* telemetry — silent by design;  retention cleanup is best-effort */ }

      const filename = path.basename(filePath);
      log.fr.info({ filePath }, 'Dump written');
      json(res, { filePath, filename });
    } catch (err) { getGlobalRecorder()?.record({ type: 'system.error', component: 'server', level: 'error', message: 'Failed to write flight-recorder dump', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); error(res, String(err), 500, err); }
  });

  // Server-side flight recorder dump
  // t/579: admin-only. A server dump drains the server log buffer into a file; anyone could create one before.
  post('/api/flight-recorder/server-dump', (_req, res) => {
    if (!requireFlightRecorderAccess(res)) return;
    try {
      const ndjson = appendServerLogs(serverRecorder.buildDump('manual').ndjson);
      const dumpDir = path.join(getStateRoot(), 'flight-recorder'); // t/2643: class-A writable state
      fs.mkdirSync(dumpDir, { recursive: true });
      const ts = new Date().toISOString().replace(/:/g, '-');
      const filename = legacyDumpFilename(`server-flight-recorder-${ts}`, currentDumpScope(ctx.defaultTopicId).topicId); // t/2164 K3b: the topic is part of the name
      const filePath = path.join(dumpDir, filename);
      fs.writeFileSync(filePath, ndjson, 'utf-8');
      log.fr.info({ filePath }, 'Server dump written');
      json(res, { filePath, filename });
    } catch (err) { getGlobalRecorder()?.record({ type: 'system.error', component: 'server', level: 'error', message: 'Failed to write server flight-recorder dump', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); error(res, String(err), 500, err); }
  });


  // t/939: download a single merged (client+server) dump for a dumpId. Mirrors the
  // Merge-FlightRecorderDumps cmdlet — interleaves events by _wall, tags _source,
  // merges headers/dictionaries/contexts; handles a single side gracefully.
  get('/api/flight-recorder/download-merged/:dumpId', async (req, res) => {
    const dumpId = param(req, 'dumpId', '/api/flight-recorder/download-merged/:dumpId');
    // t/2164 K3b (Security p/93#469): an invalid dumpId is answered exactly like a missing one, so neither the id's shape nor another topic's dump can be probed.
    const validDumpId = isValidDumpId(dumpId);
    // t/1064: local/Electron users are '_local' (never admin) — old blanket requireAdmin
    // gate 403'd them. Server dump stays excluded only for anonymous sessions (no branch).
    // t/3070: gate widened from isAdmin() to any authenticated session — the server-side
    // dump is already session-scoped at write time (t/3067 filterSessionEvents), so a
    // non-admin authenticated user only ever receives their own events.
    const includeServer = getSessionBranchName() !== undefined || STORAGE_MODE !== 'github-api';
    // t/3081: derive why server is absent so the merged header is never silently missing it.
    // t/899: a signed-in caller without a session branch is not 'anonymous-session'.
    const serverOmissionReason = !includeServer ? serverOmissionReasonFor(isAnonymousRequest()) : undefined;
    try {
      // t/677 item 3: a dump another session uploaded reads exactly like a missing one (no existence oracle).
      const scope = currentDumpScope(ctx.defaultTopicId);
      const merged = (!validDumpId || (await isForeignDump(dumpId, scope))) ? null
        : await readMergedDump(getStateRoot(), dumpId, { includeServer, serverOmissionReason, requestedBy: frCallerContext() }); // t/899: the downloader, server_source.requested_by // t/4372: must match the writeDump root above
      if (merged === null) {
        // Actionable, copy-pasteable diagnostics (ADR-001 shape) instead of a bare
        // "failed" — relative paths only, no secrets/absolute fs layout.
        json(res, {
          error: 'merged_dump_unavailable',
          goal: `Download the merged flight-recorder dump for dumpId ${dumpId}`,
          // t/1353: since t/1350 dumps persist through the durable storage backend
          // (Azure Blob in production), so replica recycling / ephemeral-/tmp loss is
          // no longer a cause — the remaining causes are upload timing, retention,
          // a wrong dumpId, or a transient backend read failure.
          problem: 'No readable dump exists for this dumpId in durable storage. Likely: the client dump has not finished uploading yet, the pair was pruned by retention (last 20 dumps / 50 MB), the dumpId is wrong, or a transient storage-backend read failure.',
          location: `admin/flight-recorder-dumps/client-${dumpId}.jsonl${includeServer ? ` (and server-${dumpId}.jsonl)` : ''} in the durable storage backend (Azure Blob in production, local filesystem in dev)`,
          nextSteps: [
            'Re-trigger the dump and wait for the "Flight recorder dump saved" toast before clicking download.',
            "Grep the server flight-recorder log for a `flight-recorder.dump.written` event with this dumpId (t/1352) — it records whether the write landed and which backend received it (blob / github-api / local-fs).",
            'Confirm the client upload succeeded — POST /api/flight-recorder/dump should have returned 200 for this dumpId.',
            includeServer
              ? 'For server-side events, confirm the correlated server dump was written (POST /api/admin/flight-recorder/dump, admin only).'
              : 'Server-side events are admin-only in this deployment, so this download would include client events only.',
            'If the FR log shows a successful write but the read still 404s, inspect the storage backend directly (the admin/flight-recorder-dumps/ prefix in the user-content blob container) — this points to a transient read, not ephemeral loss.',
            `dumpId used: ${dumpId} — verify it matches the saved dump's id.`,
          ],
          dumpId,
          requestId: getRequestId(),
        }, 404);
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/x-ndjson',
        'Content-Disposition': `attachment; filename="merged-${dumpId}.jsonl"`,
      });
      res.end(merged);
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'flight-recorder-dumps', level: 'error',
        message: 'Merged dump download failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      json(res, {
        error: 'merged_dump_failed',
        goal: `Download the merged flight-recorder dump for dumpId ${dumpId}`,
        problem: `Merging the dump threw: ${clientSafeMessage(String(err), err)}`,
        location: 'readMergedDump → mergeDumps (server)',
        nextSteps: [
          'Retry the download.',
          'If it persists, download the individual client dump from the same toast and file a bug report with this payload.',
        ],
        dumpId,
        requestId: getRequestId(),
      }, 500);
    }
  });

  // t/579: admin-only. The list named every client and server dump to any caller, anonymous included.
  get('/api/flight-recorder/list', (_req, res) => {
    if (!requireFlightRecorderAccess(res)) return;
    try {
      const dumpDir = path.join(getStateRoot(), 'flight-recorder'); // t/2643: class-A writable state
      if (!fs.existsSync(dumpDir)) { json(res, { files: [] }); return; }
      const files = fs.readdirSync(dumpDir)
        .filter(f => f.endsWith('.jsonl') && /^(server-)?flight-recorder-/.test(f) && dumpTopicVisible(legacyDumpTopic(f), currentDumpScope(ctx.defaultTopicId)))
        .map(f => {
          const stat = fs.statSync(path.join(dumpDir, f));
          return { name: f, size: stat.size, modified: stat.mtime.toISOString() };
        })
        .sort((a, b) => b.modified.localeCompare(a.modified));
      json(res, { files });
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'server',
        level: 'error',
        message: 'Failed to list flight-recorder dumps',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      error(res, String(err), (err as { statusCode?: number }).statusCode ?? 500);
    }
  });

  // t/579: admin-only, and the filename is confined to the dump directory. Before, the name was decoded twice and
  // only regex-checked, so 'flight-recorder-%252F..%252F..%252Fx.jsonl' read any .jsonl the process could read.
  get('/api/flight-recorder/download/:filename', (req, res) => {
    if (!requireFlightRecorderAccess(res)) return;
    try {
      const filename = param(req, 'filename', '/api/flight-recorder/download/:filename');
      const dumpDir = path.join(getStateRoot(), 'flight-recorder'); // t/2643: class-A writable state
      const filePath = resolveDumpFile(dumpDir, filename);
      if (!filePath) { error(res, 'Invalid filename', 400); return; }
      // t/2164 K3b: a dump under another topic (or an untopiced one under a non-default topic) reads exactly like a missing file.
      if (!dumpTopicVisible(legacyDumpTopic(filename), currentDumpScope(ctx.defaultTopicId)) || !fs.existsSync(filePath)) { error(res, 'File not found', 404); return; }
      const content = fs.readFileSync(filePath, 'utf-8');
      res.writeHead(200, {
        'Content-Type': 'application/x-ndjson',
        'Content-Disposition': `attachment; filename="${filename}"`,
      });
      res.end(content);
    } catch (err) { getGlobalRecorder()?.record({ type: 'system.error', component: 'server', level: 'error', message: 'Failed to download flight-recorder dump', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); error(res, String(err), 500, err); }
  });

  // t/579: admin-only, with the same filename confinement as download.
  get('/api/flight-recorder/view/:filename', (req, res) => {
    if (!requireFlightRecorderAccess(res)) return;
    try {
      const filename = param(req, 'filename', '/api/flight-recorder/view/:filename');
      const dumpDir = path.join(getStateRoot(), 'flight-recorder'); // t/2643: class-A writable state
      const filePath = resolveDumpFile(dumpDir, filename);
      if (!filePath) { error(res, 'Invalid filename', 400); return; }
      // t/2164 K3b: a dump under another topic (or an untopiced one under a non-default topic) reads exactly like a missing file.
      if (!dumpTopicVisible(legacyDumpTopic(filename), currentDumpScope(ctx.defaultTopicId)) || !fs.existsSync(filePath)) { error(res, 'File not found', 404); return; }

      const viewerPath = path.join(getProjectRoot(), 'tools', 'flight-recorder-viewer.html');
      if (!fs.existsSync(viewerPath)) { error(res, 'Viewer HTML not found', 500); return; }

      const dumpContent = fs.readFileSync(filePath, 'utf-8');
      const viewerHtml = fs.readFileSync(viewerPath, 'utf-8');

      // Escape for inline <script> embedding — crucially neutralizes any
      // `</script>` sequence in the dump so it can't break out (reflected XSS, M3).
      const escaped = escapeForInlineScript(dumpContent);

      const autoLoadScript = `<script>
document.addEventListener('DOMContentLoaded', function() {
  document.getElementById('fileName').textContent = '${escapeForInlineScript(filename)}';
  parseNdjson(\`${escaped}\`);
});
</script>`;

      const outputHtml = viewerHtml.replace('</body>', `${autoLoadScript}\n</body>`);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(outputHtml);
    } catch (err) { getGlobalRecorder()?.record({ type: 'system.error', component: 'server', level: 'error', message: 'Failed to render flight-recorder viewer', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); error(res, String(err), 500, err); }
  });

  // ── Oped-files runtime asset health (t/2689 AC3) ──
  // No-auth endpoint: asserts all disk-read runtime data assets are present in the
  // container image — soul-docs (three named .soul.json files) and lib/oped/prompts
  // (directory + all files). Returns 200 { ok, assets } or 500 { ok, missing, present }.
  get('/api/health/oped-files', async (_req, res) => {
    try {
      const topic = await ctx.topic.current();
      const root = getProjectRoot();
      const soulDocsDir = path.join(root, 'lib', 'debate', 'soul-docs');
      const promptsDir  = path.join(root, 'lib', 'oped', 'prompts');

      const missing: string[] = [];
      const present: string[] = [];

      // t/1969 S4: the camps whose soul docs must ship come from the topic context, not a literal.
      const BASE_POVS = topic.campKeys;
      for (const pov of BASE_POVS) {
        const rel = `lib/debate/soul-docs/${pov}.soul.json`;
        if (fs.existsSync(path.join(soulDocsDir, `${pov}.soul.json`))) { present.push(rel); }
        else { missing.push(rel); }
      }

      checkTagSouls(soulDocsDir, BASE_POVS, missing, present);

      if (!fs.existsSync(promptsDir)) {
        missing.push('lib/oped/prompts/ (directory missing)');
      } else {
        const files = fs.readdirSync(promptsDir);
        if (files.length === 0) {
          missing.push('lib/oped/prompts/ (empty — no prompt files)');
        } else {
          for (const f of files) { present.push(`lib/oped/prompts/${f}`); }
        }
      }

      if (missing.length === 0) {
        json(res, { ok: true, assets: present });
      } else {
        json(res, { ok: false, missing, present }, 500);
      }
    } catch (err) { getGlobalRecorder()?.record({ type: 'system.error', component: 'server', level: 'error', message: 'Failed to check oped runtime assets', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); error(res, String(err), 500, err); }
  });

  // ── Embedding health (t/2789 Part 2) ──
  // No-auth endpoint: fast-fails on cached warmup status, then runs a 1-vector
  // self-test (compute one embedding, assert 384-dim non-empty). Does NOT gate
  // /healthz — embedding failure is degraded-but-non-fatal.
  // t/520: with the offload on, the worker owns the only ONNX session, so the self-test runs there; the
  // main-thread warmup status does not apply (boot no longer warms the main thread), and computing on the main
  // thread would load a second session. Same response shape either way.
  get('/api/health/embeddings', async (_req, res) => {
    const offload = isEmbeddingWorkerOffloadEnabled();
    const status = getWarmupStatus();
    if (!offload && !status.ready) {
      json(res, { ok: false, error: status.error ?? 'not ready' }, 503);
      return;
    }
    try {
      const vector = offload
        ? Array.from((await computeEmbeddingsOffThread(['health check'], { requester: 'health' }))[0] ?? [])
        : await computeEmbedding('health check');
      const dims = vector.length;
      if (dims !== 384) {
        json(res, { ok: false, error: `unexpected embedding dims: ${dims}` }, 503);
        return;
      }
      json(res, { ok: true, dims });
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'server', level: 'error', message: 'Embedding health self-test failed', error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack } });
      json(res, { ok: false, error: String(err) }, 503);
    }
  });

  // ── Chat sessions ──

  get('/api/chats', async (_req, res) => { json(res, await fileIO.listChatSessions()); });

  get('/api/chats/:id', async (req, res) => {
    try { json(res, await fileIO.loadChatSession(param(req, 'id', '/api/chats/:id'))); }
    catch (err) { getGlobalRecorder()?.record({ type: 'system.error', component: 'server', level: 'warn', message: 'Failed to load chat session', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); error(res, String(err), 404, err); }
  });

  put('/api/chats', async (_req, res, body) => {
    try { await fileIO.saveChatSession(body); json(res, { ok: true }); }
    catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'server',
        level: 'error',
        message: 'Failed to save chat session',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      const status = (err as { statusCode?: number }).statusCode ?? 500;
      const qi = (err as { quotaInfo?: { resource: string; current: number; limit: number } }).quotaInfo;
      if (qi) { json(res, { error: 'quota_exceeded', resource: qi.resource, current: qi.current, limit: qi.limit, message: String(err) }, status); }
      else { error(res, String(err), status); }
    }
  });

  del('/api/chats/:id', async (req, res) => {
    try {
      await fileIO.deleteChatSession(param(req, 'id', '/api/chats/:id'));
      json(res, { ok: true });
    } catch (err) { getGlobalRecorder()?.record({ type: 'system.error', component: 'server', level: 'error', message: 'Failed to delete chat session', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); error(res, String(err), 500, err); }
  });
}
