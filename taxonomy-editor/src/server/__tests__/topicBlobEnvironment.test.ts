// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { topicBlobEnvironment } from '../topicBlobEnvironment.js';

const ACCOUNT = 'https://acct.blob.core.windows.net';

describe('topicBlobEnvironment (t/2172 PR3)', () => {
  it('a staging app name or AI_TRIAD_ENV=staging is staging, even with an account', () => {
    expect(topicBlobEnvironment({ CONTAINER_APP_NAME: 'taxonomy-editor-staging', AZURE_STORAGE_ACCOUNT_URL: ACCOUNT })).toBe('staging');
    expect(topicBlobEnvironment({ AI_TRIAD_ENV: 'staging', AZURE_STORAGE_ACCOUNT_URL: ACCOUNT })).toBe('staging');
    expect(topicBlobEnvironment({ AI_TRIAD_ENV: ' STAGING ', AZURE_STORAGE_ACCOUNT_URL: ACCOUNT })).toBe('staging');
  });
  it('a hosted app that is not staging, or AI_TRIAD_ENV=prod, is prod', () => {
    expect(topicBlobEnvironment({ CONTAINER_APP_NAME: 'taxonomy-editor', AZURE_STORAGE_ACCOUNT_URL: ACCOUNT })).toBe('prod');
    expect(topicBlobEnvironment({ AI_TRIAD_ENV: 'prod', AZURE_STORAGE_ACCOUNT_URL: ACCOUNT })).toBe('prod');
  });
  it('an account with NEITHER name of the environment is refused, never guessed as prod', () => {
    expect(() => topicBlobEnvironment({ AZURE_STORAGE_ACCOUNT_URL: ACCOUNT })).toThrow(/neither CONTAINER_APP_NAME nor AI_TRIAD_ENV/);
    expect(() => topicBlobEnvironment({ AZURE_STORAGE_ACCOUNT_URL: ACCOUNT, AI_TRIAD_ENV: 'qa' })).toThrow(/staging or prod/);
  });
  it('with no account (every local run) nothing is refused', () => {
    expect(topicBlobEnvironment({})).toBe('prod');
    expect(topicBlobEnvironment({ AZURE_STORAGE_ACCOUNT_URL: '  ' })).toBe('prod');
  });
  it('server.ts asks it, so the choice is made once and the refusal comes at the wiring line', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '..', 'server.ts'), 'utf8');
    expect(src).toMatch(/env: topicBlobEnvironment\(process\.env\)/);
  });
});
