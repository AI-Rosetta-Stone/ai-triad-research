// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/3054 (Security t/3051#8.D): diagnostics can be another user's text, so a link built from them may only be http or https. */

import { getGlobalRecorder } from '@lib/flight-recorder/index';

let warned = false;

/** The URL to put in an `href`, or undefined to show plain text. */
export function httpHref(url: string | undefined | null): string | undefined {
  if (!url) return undefined;
  if (/^https?:\/\//i.test(url)) return url;
  if (!warned) {
    warned = true;
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'diagnostics-href', level: 'warn',
      message: 'Link in diagnostics shown as text: not http or https',
      error: { name: 'UnsafeHref', message: 'not http or https', stack: '' },
    });
  }
  return undefined;
}
