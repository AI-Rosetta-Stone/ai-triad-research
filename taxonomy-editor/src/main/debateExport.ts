// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Electron-specific debate export: PDF via BrowserWindow.printToPDF.
 * Text and Markdown converters are re-exported from the shared library.
 */

import { BrowserWindow } from 'electron';
import {
  debateToHtml,
  type DebateExportOptions,
  type ExportableDebateSession,
} from '../../../lib/debate/debateExport.js';

// Re-export shared converters so existing imports keep working
export { debateToText, debateToMarkdown, debateToPackage, debateExportFilename } from '../../../lib/debate/debateExport.js';
export type { DebateExportOptions, ExportableDebateSession, DebateExportFormat } from '../../../lib/debate/debateExport.js';

export async function debateToPdf(session: ExportableDebateSession, options: DebateExportOptions): Promise<Buffer> {
  const fullHtml = debateToHtml(session, options);

  const pdfWindow = new BrowserWindow({
    show: false,
    width: 800,
    height: 600,
    webPreferences: { offscreen: true },
  });

  try {
    await pdfWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(fullHtml)}`);
    const pdfBuffer = await pdfWindow.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: true,
    });
    return Buffer.from(pdfBuffer);
  } finally {
    pdfWindow.destroy();
  }
}
