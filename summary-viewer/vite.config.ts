// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  root: 'src/renderer',
  base: './',
  resolve: {
    alias: {
      '@renderer': path.resolve(__dirname, 'src/renderer'),
      '@lib/debate': path.resolve(__dirname, '../lib/debate'),
      '@lib/flight-recorder': path.resolve(__dirname, '../lib/flight-recorder'),
      '@lib/electron-shared': path.resolve(__dirname, '../lib/electron-shared'),
      '@lib/topic': path.resolve(__dirname, '../lib/topic'), // t/1972: import '@lib/topic/browser' only (browser-safe entry)
    },
    // Ensure shared lib files (lib/electron-shared/) resolve React from this project
    dedupe: ['react', 'react-dom'],
  },
  build: {
    outDir: '../../dist/renderer',
    emptyOutDir: true,
  },
  server: {
    port: 5175,
    strictPort: true,
  },
});
