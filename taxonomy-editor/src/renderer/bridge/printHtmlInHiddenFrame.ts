// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2487 (t/2485): the web chat PDF used to open a blank window and print it, so the browser's header and footer read "about:blank". This prints from a hidden
// same-origin iframe instead, and sets the page's title to the chat's title while the print dialog is up (browsers print the top document's title and address
// in the header and footer of an iframe's print). The title is put back and the frame removed when printing ends. A browser's own header/footer setting is the
// reader's; it cannot be switched off from a page.

import { getGlobalRecorder } from '@lib/flight-recorder/index';

/** Prints `html` (a complete document) from a hidden iframe; `title` is shown as the page title meanwhile. */
export function printHtmlInHiddenFrame(html: string, title: string): void {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.setAttribute('tabindex', '-1');
  frame.title = title;
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  document.body.appendChild(frame);

  const previousTitle = document.title;
  let cleaned = false;
  const cleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    document.title = previousTitle;
    frame.remove();
  };

  const win = frame.contentWindow;
  const doc = frame.contentDocument;
  if (!win || !doc) { cleanup(); return; }
  doc.open();
  doc.write(html);
  doc.close();
  document.title = title;
  win.addEventListener('afterprint', cleanup);
  // afterprint is not fired by every browser (and a blocked print never reaches it): put the page back after a minute at the latest.
  setTimeout(cleanup, 60_000);
  // Security (t/2487, #7815): this iframe is same-origin, so it is safe only because chatToPrintHtml's markdownToHtml escapes & < > first and emits attribute-free tags,
  // with no links and no raw HTML. If markdownToHtml ever gains links or raw HTML, give this frame `sandbox` before it prints chat text.
  // Let the frame lay out its content before the dialog opens.
  setTimeout(() => { try { win.focus(); win.print(); } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'chat-export', level: 'warn', message: 'Chat PDF: the print dialog could not be opened', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      cleanup();
    }
  }, 50);
}
