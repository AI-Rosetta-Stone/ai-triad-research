// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1971: resolveDataRepoUrl's refusals say why, as a WARN record (type, component, the reason text, the Fallback error) — the CI mutation
// gate found these texts unpinned. The reason is what an admin reads to fix .aitriad.json, so each is pinned exactly.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clearGlobalRecorder, setGlobalRecorder, type FlightRecorder } from '../../../../lib/flight-recorder/index.js';
import { DEFAULT_DATA_REPO_URL, resolveDataRepoUrl } from '../dataRepoUrl.js';

let records: Array<Record<string, unknown>>;
beforeEach(() => { records = []; setGlobalRecorder({ record: (e: Record<string, unknown>) => { records.push(e); } } as unknown as FlightRecorder); });
afterEach(() => clearGlobalRecorder());

const refused = (why: string) => `data_repo_url in .aitriad.json was not used (${why}); cloning from the default ${DEFAULT_DATA_REPO_URL}`;

describe('resolveDataRepoUrl refusal records', () => {
  it.each([
    [42, 'it is not text'],
    ['http://example.org/x.git', 'it must start with https://'],
    ['https://user:secret@example.org/x.git', 'it must not contain a user name or password'],
  ])('%s -> the default, with the reason %s as a Fallback WARN', (configured, why) => {
    expect(resolveDataRepoUrl(configured)).toBe(DEFAULT_DATA_REPO_URL);
    expect(records).toEqual([{ type: 'system.error', component: 'dataRepoUrl', level: 'warn', message: refused(why), error: { name: 'Fallback', message: refused(why) } }]);
  });

  it('an address that is not a web address records the parse error and returns the default', () => {
    expect(resolveDataRepoUrl('https://')).toBe(DEFAULT_DATA_REPO_URL);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ type: 'system.error', component: 'dataRepoUrl', level: 'warn', message: refused('it is not a web address') });
    const error = records[0].error as { name: string; message: string; stack: string };
    expect(error.name).toBe('TypeError');
    expect(error.message).toContain('Invalid URL');
    expect(typeof error.stack).toBe('string');
  });

  it('a configured override is used and logged by host only, as a Fallback-free WARN', () => {
    expect(resolveDataRepoUrl('https://git.example.org:8443/private/path.git')).toBe('https://git.example.org:8443/private/path.git');
    expect(records).toEqual([{ type: 'system.error', component: 'dataRepoUrl', level: 'warn', message: 'cloning the data repository from a configured address (data_repo_url) on host git.example.org:8443, not the default', error: { name: 'Fallback', message: 'cloning the data repository from a configured address (data_repo_url) on host git.example.org:8443, not the default' } }]);
  });
});
