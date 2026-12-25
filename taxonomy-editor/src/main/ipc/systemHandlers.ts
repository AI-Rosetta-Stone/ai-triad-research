// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// System / shell handlers (t/1689 split of ipcHandlers.ts, ADR-007).
// External open, clipboard, PowerShell prompt-file reads, native file/dir
// pickers, path-validated research-file I/O, feedback + error reporting, and
// window screenshot capture. Handler bodies moved verbatim; channels unchanged.

import { shell, clipboard, BrowserWindow, dialog } from 'electron';
import fs from 'fs';
import path from 'path';
import { PROJECT_ROOT, getDataRootPath, writeJsonFileAtomic, writeStringAtomic } from '../fileIO.js';
import { ActionableError, errorMessage } from '../../../../lib/debate/errors.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { documentExtractionAvailable } from './documentExtractionProbe.js';
import { trustedHandle } from './trustedHandle.js';
import { readDocumentBytes, countWords, MAX_DOCUMENT_BYTES, type DocumentRead } from '../documentFileReader.js';

// Extensions that execute on open — blocked regardless of directory (M13, t/2531).
const BLOCKED_OPEN_EXTS = new Set([
  '.exe', '.bat', '.cmd', '.com', '.ps1', '.vbs', '.lnk', '.msi', '.scr', '.pif',
  '.sh', '.py', '.rb', '.jar',
]);

export function registerSystemHandlers(): void {
  trustedHandle('open-external', (_event, url: string) => {
    // Only allow http/https URLs
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
    }
  });

  trustedHandle('open-file', (_event, filePath: string) => {
    // S-M13: Containment + extension denylist before shell.openPath.
    // shell.openPath executes .exe/.bat/.ps1/.lnk etc. — restrict to known safe
    // directories and non-executable extensions to prevent renderer-bug RCE.
    const resolved = path.resolve(filePath);
    const dataRoot = getDataRootPath();
    const inDataRoot = resolved.startsWith(dataRoot + path.sep);
    const inProjectRoot = resolved.startsWith(PROJECT_ROOT + path.sep);
    if (!inDataRoot && !inProjectRoot) return;
    if (BLOCKED_OPEN_EXTS.has(path.extname(resolved).toLowerCase())) return;
    if (fs.existsSync(resolved)) void shell.openPath(resolved);
  });

  // Clipboard (Electron 40: renderer clipboard API deprecated → use main process)
  trustedHandle('clipboard-write-text', (_event, text: string) => {
    // Fire-and-forget: Electron 44 types clipboard.writeText as a Promise; a copy-to-clipboard
    // has no meaningful completion value for the caller, so void it (mirrors `void shell.openPath`
    // above). Handler contract stays void — no behavioural change (t/electron-44 bump #1652).
    void clipboard.writeText(text);
  });

  // PowerShell prompt file reader (for Prompt Inspector)
  const PROMPT_DIR_SEGMENTS: Record<string, string[]> = {
    ps: ['scripts', 'AITriad', 'Prompts'],
    oped: ['lib', 'oped', 'prompts'],
  };
  trustedHandle('read-ps-prompt', (_event, promptName: string, dir = 'ps') => {
    // Sanitize: only allow alphanumeric, hyphens, no path traversal
    if (!/^[a-z0-9-]+$/.test(promptName)) {
      return { text: null, error: 'Invalid prompt name' };
    }
    const segments = PROMPT_DIR_SEGMENTS[dir];
    if (!segments) return { text: null, error: `Unknown prompt directory: ${dir}` };
    const promptPath = path.join(PROJECT_ROOT, ...segments, `${promptName}.prompt`);
    if (!fs.existsSync(promptPath)) {
      return { text: null, error: `Prompt file not found: ${promptName}.prompt` };
    }
    try {
      const text = fs.readFileSync(promptPath, 'utf-8');
      return { text };
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'ipc-handlers',
        level: 'error',
        message: 'Operation failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      return { text: null, error: String(err) };
    }
  });

  // List all available PS prompt files
  trustedHandle('list-ps-prompts', () => {
    const promptDir = path.join(PROJECT_ROOT, 'scripts', 'AITriad', 'Prompts');
    if (!fs.existsSync(promptDir)) return [];
    return fs.readdirSync(promptDir)
      .filter(f => f.endsWith('.prompt'))
      .map(f => f.replace('.prompt', ''));
  });

  trustedHandle('pick-document-file', async () => {
    const win = BrowserWindow.getFocusedWindow();
    if (!win) return { cancelled: true };
    const result = await dialog.showOpenDialog(win, {
      title: 'Select a document for debate',
      filters: [
        { name: 'Documents', extensions: ['md', 'txt', 'pdf', 'docx', 'html'] },
        { name: 'All Files', extensions: ['*'] },
      ],
      properties: ['openFile'],
    });
    if (result.canceled || result.filePaths.length === 0) return { cancelled: true };
    
    const filePath = result.filePaths[0];
    // Return filePath for debate mode (used by NewDebateDialog.tsx:1076), plus extracted content.
    const out = await extractPickedDocument(filePath, 'pick-document-file', false);
    return { cancelled: false, filePath, fileName: out.fileName, content: out.content, format: out.format };
  });

  // t/966 (t/428): a File dropped onto the Document zone. The preload resolves the OS path with
  // webUtils.getPathForFile and passes it here; the renderer never sees the path, and this
  // handler never returns it. Same extraction, same size cap and errors as pick-document-file.
  // Refusals are results, not throws: { cancelled: true, reason }.
  trustedHandle('pick-document-by-path', async (_event, filePath: unknown) => {
    const read = readDocumentBytes(filePath, { restrictExtensions: true });
    if (!read.ok) return { cancelled: true, reason: read.reason };
    const out = await extractPickedDocument(filePath as string, 'pick-document-by-path', true, read);
    return { cancelled: false, fileName: out.fileName, content: out.content, format: out.format, wordCount: countWords(out.content) };
  });

  /** Read + extract one document; records and throws an ActionableError on failure (t/275). */
  async function extractPickedDocument(
    filePath: string,
    handler: string,
    restrict: boolean,
    already?: Extract<DocumentRead, { ok: true }>,
  ): Promise<{ fileName: string; content: string; format: string }> {
    try {
      // t/275: read as bytes, not UTF-8; PDF/DOCX need binary extraction (lib extractDocumentText, t/273).
      const read = already ?? readDocumentBytes(filePath, { restrictExtensions: restrict });
      if (!read.ok) {
        throw new ActionableError({
          goal: 'Read the selected document',
          problem: read.reason === 'too-large'
            ? `The document is larger than ${MAX_DOCUMENT_BYTES / (1024 * 1024)} MB`
            : `The document could not be read (${read.reason})`,
          location: `systemHandlers ${handler}`,
          nextSteps: ['Choose a document of up to 10 MB that you can open'],
        });
      }
      const { extractDocumentText } = await import('../../../../lib/extraction/extractDocumentText.js');
      const extracted = await extractDocumentText(read.bytes, read.fileName);
      return { fileName: read.fileName, content: extracted.text, format: extracted.format };
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'systemHandlers', level: 'error',
        message: `Document extraction failed in ${handler}: ${(err as Error).message}`,
        error: { name: (err as Error).name ?? 'Error', message: String((err as Error).message ?? err), stack: (err as Error).stack },
      });
      if (err instanceof ActionableError) throw err;
      throw new ActionableError({
        goal: 'Extract text from document',
        problem: errorMessage(err),
        location: `systemHandlers ${handler}`,
        nextSteps: ['Check that the file is a valid PDF, DOCX, TXT, MD or HTML document'],
      });
    }
  }

  // t/634: can a pick be extracted at all? Probed once per process, cached; never throws.
  trustedHandle('document-extraction-available', () => documentExtractionAvailable());

  trustedHandle('pick-directory', async (_event, defaultPath?: string) => {
    const win = BrowserWindow.getFocusedWindow();
    if (!win) return { cancelled: true };
    const result = await dialog.showOpenDialog(win, {
      title: 'Select research data directory',
      defaultPath: defaultPath || undefined,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) return { cancelled: true };
    return { cancelled: false, path: result.filePaths[0] };
  });

  // ── Research file access (path-validated) ───────────────────────────────────
  const RESEARCH_DIR = path.join(PROJECT_ROOT, 'research');
  const MAX_RESEARCH_FILE_SIZE = 10 * 1024 * 1024; // 10 MB

  function resolveResearchPath(relativePath: string): string {
    const resolved = path.resolve(RESEARCH_DIR, relativePath);
    if (!resolved.startsWith(RESEARCH_DIR + path.sep) && resolved !== RESEARCH_DIR) {
      throw new ActionableError({
        goal: 'Access research file',
        problem: `Path traversal blocked: "${relativePath}" resolves outside research/`,
        location: 'ipcHandlers:resolveResearchPath',
        nextSteps: ['Use a relative path within the research/ directory'],
      });
    }
    return resolved;
  }

  trustedHandle('read-research-file', (_event, relativePath: string) => {
    const filePath = resolveResearchPath(relativePath);
    let fd: number | undefined;
    try {
      // Open ONE descriptor and fstat+read through it (js/file-system-race, t/2022): statting a
      // path then reading the same path is a TOCTOU; a single fd is race-free. Dropping the
      // existsSync guard alone was insufficient — the residual statSync→readFileSync kept the
      // alert open (#5401), so this mirrors the embeddings fd fix. A missing file (openSync
      // ENOENT) is treated as null in the catch.
      fd = fs.openSync(filePath, 'r');
      const stat = fs.fstatSync(fd);
      if (stat.size > MAX_RESEARCH_FILE_SIZE) {
        throw new ActionableError({
          goal: 'Read research file',
          problem: `File exceeds 10 MB size limit (${(stat.size / 1024 / 1024).toFixed(1)} MB)`,
          location: `ipcHandlers:read-research-file(${relativePath})`,
          nextSteps: ['Use a smaller file or process it in chunks'],
        });
      }
      const raw = fs.readFileSync(fd, 'utf-8');
      return JSON.parse(raw);
    } catch (err) {
      if (err instanceof ActionableError) throw err;
      // Missing file → null quietly (matches the pre-fix existsSync behavior), no error noise.
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'ipc-research-file',
        level: 'error',
        message: `Failed to read research file: ${relativePath}`,
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      return null;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  });

  trustedHandle('write-research-file', (_event, relativePath: string, data: unknown) => {
    const filePath = resolveResearchPath(relativePath);
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    writeJsonFileAtomic(filePath, data);
  });

  trustedHandle('submit-feedback', (_event, rating: string, text?: string, category?: string, context?: Record<string, unknown>) => {
    if (rating !== 'up' && rating !== 'down') return { ok: false };
    const feedbackDir = path.join(getDataRootPath(), 'admin', 'feedback');
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const ts = new Date().toISOString().replace(/:/g, '-');
    const entry = { id, timestamp: new Date().toISOString(), rating, text: text?.trim() || null, category: category || 'general', context: context || null };
    // t/3330: through the safe path, which makes the folders and refuses a link out of the data folder.
    writeStringAtomic(path.join(feedbackDir, `feedback-${ts}-${id.slice(0, 8)}.json`), JSON.stringify(entry, null, 2), 'submit-feedback');
    return { ok: true, id };
  });

  trustedHandle('capture-screenshot', async (_event, opts?: { width?: number; height?: number; defaultName?: string }) => {
    const win = BrowserWindow.getFocusedWindow();
    if (!win) return { cancelled: true };

    const width = opts?.width ?? 960;
    const height = opts?.height ?? 600;
    const originalBounds = win.getBounds();

    // Resize, wait for paint, capture, restore
    win.setContentSize(width, height);
    await new Promise(r => setTimeout(r, 500));
    const image = await win.webContents.capturePage();
    win.setBounds(originalBounds);

    const result = await dialog.showSaveDialog(win, {
      title: 'Save Screenshot',
      defaultPath: opts?.defaultName ?? 'screenshot.png',
      filters: [{ name: 'PNG Image', extensions: ['png'] }],
    });
    if (result.canceled || !result.filePath) return { cancelled: true };

    fs.writeFileSync(result.filePath, image.toPNG());
    return { cancelled: false, filePath: result.filePath };
  });

  trustedHandle('report-error', (_event, error: Record<string, unknown>, context?: Record<string, unknown>) => {
    const errorsDir = path.join(getDataRootPath(), 'admin', 'errors');
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const ts = new Date().toISOString().replace(/:/g, '-');
    const entry = { id, timestamp: new Date().toISOString(), error, context: context ?? {} };
    // t/3330: through the safe path, which makes the folders and refuses a link out of the data folder.
    writeStringAtomic(path.join(errorsDir, `error-${ts}-${id.slice(0, 8)}.json`), JSON.stringify(entry, null, 2), 'report-error');
    return { ok: true };
  });
}
