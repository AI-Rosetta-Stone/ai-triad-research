// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/969: a trusted IPC event for tests that drive handlers wrapped in trustedHandle. */

import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { configureTrustedPages } from '../ipc/trustedHandle.js';

export const TEST_INDEX_FILE = path.join(os.tmpdir(), 'trusted-test', 'index.html');
export const TEST_INDEX_URL = pathToFileURL(TEST_INDEX_FILE).href;

export function trustTestPages(devOrigin: string | null = null): void {
  configureTrustedPages({ indexFileUrl: TEST_INDEX_URL, devOrigin });
}

/** An event whose sender is the top frame of the app's own page. */
export function trustedEvent(): { senderFrame: { url: string; parent: null } } {
  return { senderFrame: { url: TEST_INDEX_URL, parent: null } };
}
