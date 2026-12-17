// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2161 (Phase 6, PR1, the backend containment check; ADR-0004 section 4): a `StorageBackend` wrapper for ONE topic and ONE blob kind. Every path an operation is given is a blob NAME
 * (`<kind>/<topicId>/...`, built by `topicBlobName`), and is re-checked with `assertBlobNameInTopic` BEFORE the inner backend sees it: topic A's backend can never read, write, list, delete
 * or probe `<kind>/B/...`, whatever builds the name (an id that is a prefix of another's, `..`, a backslash, a name one level too short are all refused with `TOPIC_PATH_ESCAPE`).
 * Nothing in the inner backend changes, and nothing here is wired yet: the per-topic registry of t/2173 hands each topic a backend wrapped like this. An optional method the inner backend
 * lacks stays absent here (so `writeFileIfAbsent?.` checks behave as before). A call with a path outside the topic never reaches the inner backend.
 */

import { assertBlobNameInTopic } from './topicPaths.js';
import type { TopicBlobKind } from './topicBlobKinds.js';
import type { StorageBackend, WriteIfAbsentResult } from './storageBackend.js';

export class TopicContainedBackend implements StorageBackend {
  readonly backendName: string;
  readonly writeFileIfAbsent?: (filePath: string, content: string, opts?: { ref?: string }) => Promise<WriteIfAbsentResult>;
  readonly getBinaryFileSize?: (filePath: string) => Promise<number | null>;
  readonly readFileWithVersion?: StorageBackend['readFileWithVersion'];
  readonly readFilesBatch?: StorageBackend['readFilesBatch'];
  readonly readFileStrict?: (filePath: string) => Promise<string | null>;

  constructor(private readonly inner: StorageBackend, private readonly kind: TopicBlobKind, private readonly topicId: string) {
    this.backendName = `${inner.backendName}+topic`;
    const chk = (p: string): void => assertBlobNameInTopic(p, this.kind, this.topicId);
    if (inner.writeFileIfAbsent) { const f = inner.writeFileIfAbsent.bind(inner); this.writeFileIfAbsent = async (p, c, o) => { chk(p); return f(p, c, o); }; }
    if (inner.getBinaryFileSize) { const f = inner.getBinaryFileSize.bind(inner); this.getBinaryFileSize = async (p) => { chk(p); return f(p); }; }
    if (inner.readFileWithVersion) { const f = inner.readFileWithVersion.bind(inner); this.readFileWithVersion = async (p, o) => { chk(p); return f(p, o); }; }
    if (inner.readFilesBatch) { const f = inner.readFilesBatch.bind(inner); this.readFilesBatch = async (ps, o) => { ps.forEach(chk); return f(ps, o); }; }
    if (inner.readFileStrict) { const f = inner.readFileStrict.bind(inner); this.readFileStrict = async (p) => { chk(p); return f(p); }; }
  }

  private chk(p: string): void { assertBlobNameInTopic(p, this.kind, this.topicId); }

  async readFile(filePath: string, opts?: { ref?: string; optional?: boolean; consultOverlayOnPin?: boolean }): Promise<string | null> { this.chk(filePath); return this.inner.readFile(filePath, opts); }
  async writeFile(filePath: string, content: string, opts?: { ref?: string; baseSha?: string }): Promise<{ version: string }> { this.chk(filePath); return this.inner.writeFile(filePath, content, opts); }
  async listDirectory(dirPath: string, opts?: { ref?: string }): Promise<string[]> { this.chk(dirPath); return this.inner.listDirectory(dirPath, opts); }
  async deleteFile(filePath: string): Promise<void> { this.chk(filePath); return this.inner.deleteFile(filePath); }
  async fileExists(filePath: string, opts?: { ref?: string }): Promise<boolean> { this.chk(filePath); return this.inner.fileExists(filePath, opts); }
  async readBinaryFile(filePath: string, opts?: { ref?: string }): Promise<Buffer | null> { this.chk(filePath); return this.inner.readBinaryFile(filePath, opts); }
  async writeBinaryFile(filePath: string, content: Buffer, opts?: { ref?: string }): Promise<void> { this.chk(filePath); return this.inner.writeBinaryFile(filePath, content, opts); }
}
