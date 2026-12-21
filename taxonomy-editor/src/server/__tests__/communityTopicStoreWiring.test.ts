// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2176 PR 1: server.ts hands the community topic stores the default topic id and the per-topic blob stores, once, right after the blob stores are built.
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

describe('server.ts configures the community topic stores (t/2176)', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '..', 'server.ts'), 'utf8');
  it('calls configureCommunityTopicStores once, with the registry default id and the blob stores, after they are built', () => {
    expect(src.match(/configureCommunityTopicStores\(/g)).toHaveLength(1); // one call (the import names it without a parenthesis)
    expect(src).toMatch(/configureCommunityTopicStores\(\{ defaultTopicId: topicRegistry\.defaultId, blobs: topicBlobBackends \}\)/);
    expect(src.indexOf('configureCommunityTopicStores({')).toBeGreaterThan(src.indexOf('const topicBlobBackends = createTopicBlobBackends('));
  });
});
