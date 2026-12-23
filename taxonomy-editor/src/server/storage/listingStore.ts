// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3008 (prevention for t/2970): what listing, scan and index-rebuild code gets instead of a
 * StorageBackend. There is no delete, move or overwrite on it, so such a call does not compile.
 * Index files have their own writers. The one write here creates a new file and never replaces one.
 */

import { writeFileIfAbsentStrict } from './fileIO.js';
import type { StorageBackend, WriteIfAbsentResult } from './storageBackend.js';
import type { UserStoreScope } from './userStoreScope.js';

export interface ListingStore {
  listDirectory(dirPath: string): Promise<string[]>;
  readFile(filePath: string): Promise<string | null>;
  fileExists(filePath: string): Promise<boolean>;
  createFile(filePath: string, content: string): Promise<WriteIfAbsentResult>;
}

/** A new object with these four methods only, so the backend behind it cannot be reached by a cast of the value. */
export function listingStore(backend: StorageBackend): ListingStore {
  return {
    listDirectory: (dirPath) => backend.listDirectory(dirPath),
    readFile: (filePath) => backend.readFile(filePath),
    fileExists: (filePath) => backend.fileExists(filePath),
    createFile: (filePath, content) => writeFileIfAbsentStrict(backend, filePath, content),
  };
}

/** A user folder for listing code: the handle and the folder, with no backend in reach to delete through. */
export function listingScope(scope: UserStoreScope): { store: ListingStore; dir: string } {
  return { store: listingStore(scope.backend), dir: scope.dir };
}
