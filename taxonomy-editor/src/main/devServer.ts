// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3494: the one answer to "does this run use the Vite dev server?". Every window that loads a page, the navigation
// guard and the IPC trust check ask here, so a run that shows the built app neither loads nor trusts the dev origin:
// whatever listens on that port then is not ours. No Electron import: unit-testable.

export const DEV_ORIGIN = 'http://localhost:5173';

/**
 * The dev server's origin, or null when the built page is used: a packed app, `--review-mode`
 * (or ELECTRON_REVIEW_MODE=1), and viewer mode (a diagnostics or harvest file on the command line).
 */
export function devServerOrigin(
  app: { isPackaged: boolean },
  argv: readonly string[] = process.argv,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | null {
  const viewer = argv.some(a => a.startsWith('--diagnostics-file=') || a.startsWith('--harvest-file='));
  const review = argv.includes('--review-mode') || env['ELECTRON_REVIEW_MODE'] === '1';
  return app.isPackaged || viewer || review ? null : DEV_ORIGIN;
}

/** Whether a window may navigate to `url` itself: our files, or a page of the dev origin when this run uses it. */
export function isOwnNavigation(url: string, devOrigin: string | null): boolean {
  if (url.startsWith('file://')) return true;
  // By origin, not by prefix: `http://localhost:5173.example.com` starts with the dev origin and is not it.
  return devOrigin !== null && URL.canParse(url) && new URL(url).origin === devOrigin;
}
