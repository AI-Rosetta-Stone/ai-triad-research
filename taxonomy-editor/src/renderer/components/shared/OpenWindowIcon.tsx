// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3752, t/3757 (PI; Design t/3758#2): the one mark for "opens in a new window or tab, or outside the app", everywhere.
// The words always stay: the icon never carries the meaning alone.

import { ExternalLink } from 'lucide-react';
import './OpenWindowIcon.css';

/** The desktop opens a window; the website opens a browser tab. */
export const openElsewhereName = (desktop: boolean): string => (desktop ? 'Open in new window' : 'Open in new tab');

/** `iconOnly` is for a button with no text; otherwise the icon is sized to the text it follows. */
export function OpenWindowIcon({ iconOnly = false }: { iconOnly?: boolean }) {
  return <ExternalLink aria-hidden="true" className={iconOnly ? 'open-window-icon-only' : 'open-window-icon'} />;
}

/** `text` followed by the icon, which never wraps onto a line without the last word. */
export function WithOpenWindowIcon({ text }: { text: string }) {
  const cut = text.lastIndexOf(' ') + 1;
  // One element: a flex parent would otherwise make two items and drop the space before the last word.
  return <span>{text.slice(0, cut)}<span className="open-window-tail">{text.slice(cut)}<OpenWindowIcon /></span></span>;
}
