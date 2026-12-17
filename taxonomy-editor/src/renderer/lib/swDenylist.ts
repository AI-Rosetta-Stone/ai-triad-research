// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2177 S3-1: the paths the service worker must NOT answer with the app shell when they are NAVIGATED to (workbox `navigateFallbackDenylist`).
// Each takes an optional `/t/<topic>` prefix: a page under a topic builds its links with the prefix (siteAddress.ts), and the server strips it, so
// `/t/x/api/...` is the same server route as `/api/...`. Imported by vite.config.ts (a plain module, no renderer imports) and tested here.

const TOPIC = '(?:/t/[^/]+)?';

export const SW_NAVIGATE_FALLBACK_DENYLIST: RegExp[] = [
  new RegExp(`^${TOPIC}/api/`),
  new RegExp(`^${TOPIC}/\\.auth/`), // t/1487; /.auth/login/* is the hosting platform's (root only), /.auth/anonymous is ours; the prefix is a harmless superset
  new RegExp(`^${TOPIC}/login`), // t/1487: the server's sign-in fallback page; a service worker must not answer it with the SPA shell
];

/** True when a navigation to `pathname` must go to the network, not the shell. */
export function isDeniedNavigation(pathname: string): boolean {
  return SW_NAVIGATE_FALLBACK_DENYLIST.some(re => re.test(pathname));
}
