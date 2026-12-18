// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';
import { installDataRootGuard } from '../../../lib/test-support/dataRootGuard';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { bindDocumentTopic, resetDocumentTopicForTests } from './topic/documentTopic';

// t/4462 (t/4454 Phase 1): WARN (DATA-ROOT-TEST-WRITE) on any test write under the real ai-triad-data.
// This config also runs most lib/** suites. Idempotent across the per-file setup runs.
installDataRootGuard(); // mode comes from the lib default (warn today; block after t/162, t/160)

// t/1970 S2a: the test environment stands for the entry point (index.tsx): it binds the built-in AI topic as the document's topic, once per test file (each file has its own
// module registry), so a store action that reads documentTopic() runs as it does in the app. A test that needs another topic resets the binding, binds its own context and
// resets again (resetDocumentTopicForTests); the binding tests themselves reset first to test the unbound case.
bindDocumentTopic(BUILTIN_AI_CONTEXT);

afterEach(() => {
  cleanup();
  // PA p/494#71: a test that rebound the document topic cannot leak into the next test: restore the built-in binding (the binding tests reset first themselves).
  resetDocumentTopicForTests();
  bindDocumentTopic(BUILTIN_AI_CONTEXT);
});
