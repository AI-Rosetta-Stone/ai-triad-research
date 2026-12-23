// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2821 (DevOps Lead, t/2821#9): the real same-function proof over a fixture repository. A path missing from its HASHED_PATHS either drops
// the commit that changed only that file (selection) or leaves the file out of the extracted tree (ERROR row); both fail here.

import { describe, it, expect, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { prove } from '../../../operations/devops/prove-behaviour-revision.js';
import { computeBehaviourRevision } from './genBehaviourRevision.js';

const ADDED = [
  'calibration-config.json', 'openingRule.ts', 'drafterRules.ts', 'citationResolution.ts', 'policySelect.ts', 'policyRanker.ts', 'taxonomyContext.ts',
  'argumentNetwork/prompts.ts', 'documentAnalysis.ts', 'turnValidator/repair.ts', 'topicCritique.ts', 'moderator.ts',
];

const fileList = (files: string[]) => `import path from 'node:path';
import { fileURLToPath } from 'node:url';
const debateDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export function getBehaviourFiles(): string[] { return ${JSON.stringify(files)}.map(f => path.join(debateDir, f)); }
`;

describe('prove-behaviour-revision covers every added path (t/2821)', () => {
  it('selects the commit that changed each file or the file list, and extracts it', async () => {
    const repo = mkdtempSync(path.join(tmpdir(), 'brfix-'));
    // A git hook exports GIT_DIR and friends, which would point this test's commits (and the proof's reads) at the real repository.
    for (const key of Object.keys(process.env)) if (key.startsWith('GIT_')) vi.stubEnv(key, undefined);
    try {
      const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
      const put = (rel: string, text: string) => {
        const file = path.join(repo, 'lib/debate', rel);
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, text);
      };
      const commit = (listed: string[] = ADDED): string => {
        const hex = computeBehaviourRevision(listed.map(f => path.join(repo, 'lib/debate', f)));
        put('calibrationLogger/behaviourRevision.generated.ts', `export const BEHAVIOUR_REVISION = '${hex}';\n`);
        git('add', '-A');
        git('commit', '-q', '-m', 'c');
        return git('rev-parse', 'HEAD');
      };
      git('init', '-q');
      for (const f of ADDED) put(f, f.endsWith('.json') ? '{"a":0}\n' : 'export const a = 0;\n');
      put('calibrationLogger/behaviourRevisionFiles.ts', fileList(ADDED));
      const commits = [commit()];
      for (const f of ADDED) {
        put(f, f.endsWith('.json') ? '{"a":1}\n' : 'export const a = 1;\n');
        commits.push(commit());
      }
      // A commit that changes ONLY the hashed-file list moves the revision too, so it must be selected (DevOps Lead, t/2821#11).
      put('calibrationLogger/behaviourRevisionFiles.ts', fileList(ADDED.slice(1)));
      commits.push(commit(ADDED.slice(1)));
      const { rows } = await prove({ repo, ref: 'HEAD', count: 20 });
      expect(rows.map(r => r.commit)).toEqual([...commits].reverse());
      expect(rows.map(r => `${r.status} ${r.note ?? ''}`.trim())).toEqual(commits.map(() => 'equal'));
    } finally {
      vi.unstubAllEnvs();
      rmSync(repo, { recursive: true, force: true });
    }
  }, 60_000);
});
