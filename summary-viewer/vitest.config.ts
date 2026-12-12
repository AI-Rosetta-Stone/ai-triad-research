// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import path from 'node:path';
import { defineConfig } from 'vitest/config';

// Minimal vitest setup (t/1682). summary-viewer had zero test infra, which is why
// the t/1677 prefix-map-vs-validator drift shipped silently. Node environment —
// the current tests are pure main-process logic (no DOM). Add jsdom here if a
// renderer test needs it later.
//
// t/1632: the shared-library aliases mirror vite.config.ts so a test can import the real
// renderer store (useStore.ts imports @lib/debate and @lib/flight-recorder). Keep the two lists identical.
export default defineConfig({
  resolve: {
    alias: {
      '@renderer': path.resolve(__dirname, 'src/renderer'),
      '@lib/debate': path.resolve(__dirname, '../lib/debate'),
      '@lib/flight-recorder': path.resolve(__dirname, '../lib/flight-recorder'),
      '@lib/electron-shared': path.resolve(__dirname, '../lib/electron-shared'),
      '@lib/topic': path.resolve(__dirname, '../lib/topic'),
    },
  },
  test: {
    environment: 'node',
    // t/1995: at most 4 workers on a developer machine (several agents share it); CI keeps vitest's default.
    maxWorkers: process.env.CI ? undefined : 4,
    include: ['src/**/*.test.ts'],
    setupFiles: ['./src/test/setupDataRootGuard.ts'],
    globalSetup: ['../lib/test-support/dataRootGuardGlobalSetup.ts'],
  },
});
