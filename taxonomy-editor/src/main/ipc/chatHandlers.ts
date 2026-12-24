// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Chat handlers (t/1689 split of ipcHandlers.ts, ADR-007).
// Chat session persistence + chat export (md/txt/pdf). Handler bodies moved
// verbatim; channel names unchanged.

import { BrowserWindow, dialog } from 'electron';
import {
  listChatSessions,
  loadChatSession,
  saveChatSession,
  deleteChatSession,
} from '../chatIO.js';
import { chatToMarkdown, chatToText, chatToPrintHtml, chatToJson, chatExportFilename, type ChatExportEntry, type ChatExportOptions } from '../../../../lib/chat/chatExportFormatters.js';
import { chatPrintToPdfOptions } from '../chatPdfFooter.js';
import { createNodeTitleLookup } from '../chatNodeTitles.js';
import { readTaxonomyFileFor } from '../fileIO.js';
import { assertTopicServed, servedTopic } from '../servedTopic.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { trustedHandle } from './trustedHandle.js';

let warnedNoBaseUrl = false;

/** The served topic for every export format (t/3121). A pack gets no `baseUrl`: the community server is the AI topic's site. */
export function chatTopicOptions(options: ChatExportOptions): ChatExportOptions {
  assertTopicServed();
  const { kind, ctx } = servedTopic();
  return { ...options, topic: ctx, ...(kind === 'pack' ? { baseUrl: undefined } : {}) };
}

/**
 * The options chatToPrintHtml gets in the desktop PDF (t/2488, TL p/112#286): the renderer's `communityServerUrl` arrives as `options.baseUrl` and is passed on as
 * it is (the lib refuses anything that is not http(s)); main reads no config and has no constant. With none, refs stay plain titles and one WARN is recorded per
 * run of the app. `nodeTitle` is built here from the active taxonomy, since a function cannot cross IPC.
 */
export function chatPrintOptions(options: ChatExportOptions): ChatExportOptions {
  const scoped = chatTopicOptions(options);
  const baseUrl = typeof scoped.baseUrl === 'string' && scoped.baseUrl.trim() !== '' ? scoped.baseUrl.trim() : undefined;
  if (!baseUrl && servedTopic().kind === 'ai' && !warnedNoBaseUrl) {
    warnedNoBaseUrl = true;
    getGlobalRecorder()?.record({ type: 'system.error', component: 'chat-export', level: 'warn', message: 'Chat PDF: no communityServerUrl was given, so taxonomy references are plain text, not links' });
  }
  const { baseUrl: _ignored, nodeTitle: _fn, ...rest } = scoped;
  const { ctx } = servedTopic(); // t/3121: the served topic's camp files; a refused topic refuses at the read
  const campKeys = ctx.camps.map(c => c.key);
  return { ...rest, ...(baseUrl ? { baseUrl } : {}), nodeTitle: createNodeTitleLookup(campKeys, (key) => readTaxonomyFileFor(ctx, key)) };
}

export function registerChatHandlers(): void {
  trustedHandle('list-chat-sessions', () => {
    return listChatSessions();
  });

  trustedHandle('load-chat-session', (_event, id: string) => {
    return loadChatSession(id);
  });

  trustedHandle('save-chat-session', (_event, session: unknown) => {
    saveChatSession(session);
  });

  trustedHandle('delete-chat-session', (_event, id: string) => {
    deleteChatSession(id);
  });

  // Chat export (t/1485) — mirrors export-debate-to-file. Formatters live in lib/chat
  // (main-safe, like lib/debate); PDF is print-to-PDF via an offscreen window like debateToPdf.
  trustedHandle('export-chat-to-file', async (event, entries: ChatExportEntry[], format: 'markdown' | 'text' | 'pdf' | 'json', options: ChatExportOptions) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return { cancelled: true };

    // Map requested format to a default extension and put it first in the filter list.
    const formatExtMap: Record<string, string> = { markdown: 'md', text: 'txt', pdf: 'pdf', json: 'json' };
    const defaultExt = formatExtMap[format] || 'md';
    const allFilters = [
      { name: 'Markdown', extensions: ['md'] },
      { name: 'Plain Text', extensions: ['txt'] },
      { name: 'PDF', extensions: ['pdf'] },
      { name: 'JSON', extensions: ['json'] },
    ];
    const selectedIdx = allFilters.findIndex(f => f.extensions[0] === defaultExt);
    const filters = selectedIdx > 0
      ? [allFilters[selectedIdx], ...allFilters.filter((_, i) => i !== selectedIdx)]
      : allFilters;

    const result = await dialog.showSaveDialog(win, {
      title: 'Export Chat',
      defaultPath: chatExportFilename(options.title, defaultExt),
      filters,
    });

    if (result.canceled || !result.filePath) {
      return { cancelled: true };
    }

    const fs = await import('fs');
    const filePath = result.filePath;
    const ext = filePath.split('.').pop()?.toLowerCase() || defaultExt;

    switch (ext) {
      case 'txt': {
        fs.writeFileSync(filePath, chatToText(entries, chatTopicOptions(options)), 'utf-8');
        break;
      }
      case 'pdf': {
        // Print-to-PDF via an offscreen window, mirroring debateToPdf.
        const pdfWindow = new BrowserWindow({ show: false, width: 800, height: 600, webPreferences: { offscreen: true } });
        try {
          const html = chatToPrintHtml(entries, chatPrintOptions(options));
          await pdfWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
          const pdfBuffer = await pdfWindow.webContents.printToPDF(chatPrintToPdfOptions(options?.title));
          fs.writeFileSync(filePath, pdfBuffer);
        } finally {
          pdfWindow.destroy();
        }
        break;
      }
      case 'json': {
        fs.writeFileSync(filePath, chatToJson(entries, chatTopicOptions(options)), 'utf-8');
        break;
      }
      case 'md':
      default: {
        fs.writeFileSync(filePath, chatToMarkdown(entries, chatTopicOptions(options)), 'utf-8');
        break;
      }
    }

    return { cancelled: false, filePath };
  });
}
