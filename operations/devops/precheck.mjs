// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// t/2888: local precheck for deterministic checks that otherwise wait for CI.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { main as completenessMain, runVitest, parseVitestJson } from './run-completeness-tests.mjs';
import { checkR1 } from './tier-check-predicate.mjs';
import { scheduledWorkflowFiles } from './scheduled-workflow-health.mjs';

export const FIXES = {
  'camp-literal-baseline': 'run node lib/eslint-rules/generate-camp-literal-baseline.mjs and commit lib/eslint-rules/camp-literal-baseline.json',
  'behaviour-revision': 'npm run gen:behaviour-revision',
  'tier-paths': 'edit .github/ci/tier-paths.json r1Paths/r1Globs/r1Exempt',
  'theme-tokens': 'define or repoint the missing CSS custom property in taxonomy-editor/src/renderer/styles.css',
  'document-topic': 'edit the caller allowlist and call site in taxonomy-editor/src/renderer/topic/documentTopic.guard.test.ts',
  'scheduled-workflow-list': 'add the workflow file to operations/devops/scheduled-workflows.json',
};

export const EXTRA_CHECKS = [
  {
    id: 'camp-literal-baseline',
    kind: 'vitest',
    test: 'taxonomy-editor/eslint-rules/__tests__/camp-literal-baseline-generator.test.ts',
    globs: [
      'lib/**/*.ts',
      'lib/**/*.tsx',
      'taxonomy-editor/src/**/*.ts',
      'taxonomy-editor/src/**/*.tsx',
      'summary-viewer/src/**/*.ts',
      'summary-viewer/src/**/*.tsx',
      'workflow-app/**/*.ts',
      'workflow-app/**/*.tsx',
    ],
    runner: 'cd taxonomy-editor && pnpm vitest run eslint-rules/__tests__/camp-literal-baseline-generator.test.ts',
  },
  {
    id: 'tier-paths',
    kind: 'tier-paths',
    globs: [
      '.github/ci/tier-paths.json',
      'taxonomy-editor/src/server/ai/**',
    ],
    args: ['--test', 'operations/devops/tier-paths-safety-net.test.mjs'],
    runner: 'node --test operations/devops/tier-paths-safety-net.test.mjs',
  },
  {
    id: 'theme-tokens',
    kind: 'vitest',
    globs: [
      'taxonomy-editor/src/renderer/**/*.css',
      'taxonomy-editor/src/renderer/**/*.ts',
      'taxonomy-editor/src/renderer/**/*.tsx',
    ],
    test: 'taxonomy-editor/src/renderer/theme-token-completeness.test.ts',
    runner: 'cd taxonomy-editor && pnpm vitest run src/renderer/theme-token-completeness.test.ts',
  },
  {
    id: 'document-topic',
    kind: 'vitest',
    globs: [
      'taxonomy-editor/src/renderer/**/*.ts',
      'taxonomy-editor/src/renderer/**/*.tsx',
    ],
    test: 'taxonomy-editor/src/renderer/topic/documentTopic.guard.test.ts',
    runner: 'cd taxonomy-editor && pnpm vitest run src/renderer/topic/documentTopic.guard.test.ts',
  },
  {
    id: 'scheduled-workflow-list',
    kind: 'scheduled-workflow-list',
    globs: ['.github/workflows/*.yml', '.github/workflows/*.yaml', 'operations/devops/scheduled-workflows.json'],
    runner: 'node operations/devops/scheduled-workflow-health.test.mjs',
  },
];

export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i += 1;
        if (glob[i + 1] === '/') {
          i += 1;
          re += '(?:.*/)?';
        } else {
          re += '.*';
        }
      } else {
        re += '[^/]*';
      }
    } else if (c === '?') {
      re += '[^/]';
    } else {
      re += c.replace(/[\\^$.+()|[\]{}]/g, '\\$&');
    }
  }
  return new RegExp(`^${re}$`);
}

export function selectExtraChecks(changed) {
  const files = changed.map((file) => String(file).replace(/\\/g, '/'));
  return EXTRA_CHECKS.filter((check) => {
    const patterns = check.globs.map(globToRegExp);
    return files.some((file) => patterns.some((pattern) => pattern.test(file)));
  });
}

function runNodeTest(root, args, timeoutMs = 180000) {
  const r = spawnSync(process.execPath, args, {
    cwd: root,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error) {
    return {
      ok: false,
      why: r.error.code === 'ETIMEDOUT'
        ? 'node test timed out'
        : `could not start node test: ${r.error.message}`,
    };
  }
  if (r.status !== 0) {
    return {
      ok: false,
      why: `${(r.stderr || r.stdout || '').trim().split('\n').slice(-8).join('\n') || 'node test failed'}`,
    };
  }
  return { ok: true, stdout: r.stdout ?? '' };
}

export function main(argv, { log = console.log, err = console.error, env = process.env, spawn = spawnSync } = {}) {
  const o = { base: 'origin/main', repo: process.cwd(), changed: null, list: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--base') o.base = argv[++i];
    else if (argv[i] === '--repo') o.repo = path.resolve(argv[++i]);
    else if (argv[i] === '--changed') {
      o.changed = String(argv[++i] ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (argv[i] === '--list') {
      o.list = true;
    } else {
      err(`precheck: unknown argument ${JSON.stringify(argv[i])}`);
      return 3;
    }
  }

  try {
    if (o.changed === null) {
      const r = spawn(
        'git',
        ['-C', o.repo, 'diff', '--name-only', `${o.base}...HEAD`],
        { encoding: 'utf8' },
      );
      if (r.error || r.status !== 0) {
        throw new Error(`git diff failed: ${r.error?.message ?? String(r.stderr).trim()}`);
      }
      o.changed = String(r.stdout ?? '')
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
    }

    const completenessOut = [];
    const completenessErr = [];
    const completenessCode = completenessMain(
      o.list
        ? ['--changed', o.changed.join(','), '--list', '--repo', o.repo]
        : ['--changed', o.changed.join(','), '--repo', o.repo],
      {
        log: (line) => completenessOut.push(line),
        err: (line) => completenessErr.push(line),
        env,
        git: (root, args) => {
          throw new Error(`unexpected git call ${args.join(' ')}`);
        },
      },
    );

    for (const line of completenessOut) log(line);
    for (const line of completenessErr) err(line);
    const extra = selectExtraChecks(o.changed);
    if (o.list) {
      for (const check of extra) log(`precheck: ${check.id} (${check.runner})`);
      return 0;
    }

    let failed = completenessCode === 1;
    if (completenessCode === 3) err('WARN: completeness runner could not run; extra checks are reported independently');
    for (const check of extra) {
      if (check.kind === 'node') {
        const args = check.runner.split(' ').slice(1);
        const r = spawnSync(process.execPath, args, {
          cwd: o.repo,
          encoding: 'utf8',
          timeout: 180000,
          maxBuffer: 64 * 1024 * 1024,
        });
        if (r.error || r.status !== 0) {
          failed = true;
          err(`FAILED  ${check.id}
  fix: ${FIXES[check.id]}
${String(r.stderr || r.stdout || r.error?.message || '').trim().split('\n').slice(-8).join('\n')}`);
        } else {
          log(`precheck: ${check.id} passed`);
        }
      } else if (check.kind === 'tier-paths') {
        const configPath = path.join(o.repo, '.github/ci/tier-paths.json');
        const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        const r = spawnSync('git', ['-C', o.repo, 'ls-files', '--', 'taxonomy-editor/src/server/ai'], { encoding: 'utf8' });
        if (r.error || r.status !== 0) {
          failed = true;
          err('FAILED  tier-paths\n  fix: edit .github/ci/tier-paths.json r1Paths/r1Globs/r1Exempt\n' + (r.error?.message ?? String(r.stderr).trim()));
        } else {
          const unclassified = String(r.stdout ?? '').split('\n').map((f) => f.trim()).filter(Boolean).filter((f) => !/(^|\/)__tests__\//.test(f) && !/\.(test|spec)\.[cm]?[jt]sx?$/.test(f)).filter((f) => !checkR1([f], config) && !config.r1Exempt?.[f]);
          if (unclassified.length) {
            failed = true;
            err('FAILED  tier-paths\n  fix: edit .github/ci/tier-paths.json r1Paths/r1Globs/r1Exempt\nUnclassified server/ai files:\n' + unclassified.join('\n'));
          } else {
            log('precheck: tier-paths passed');
          }
        }
      } else if (check.kind === 'scheduled-workflow-list') {
        const workflowDir = path.join(o.repo, '.github/workflows');
        const declared = JSON.parse(fs.readFileSync(path.join(o.repo, 'operations/devops/scheduled-workflows.json'), 'utf8')).workflows;
        const listed = new Set(declared.map((w) => w.file));
        const actual = scheduledWorkflowFiles(fs.readdirSync(workflowDir).filter((n) => /\.ya?ml$/i.test(n)).map((n) => ({ name: n, text: fs.readFileSync(path.join(workflowDir, n), 'utf8') })));
        const missing = actual.filter((name) => !listed.has(name));
        if (missing.length) {
          failed = true;
          err('FAILED  scheduled-workflow-list\n  fix: add the workflow file to operations/devops/scheduled-workflows.json\nMissing: ' + missing.join(', '));
        } else {
          log('precheck: scheduled-workflow-list passed');
        }
      } else if (check.kind === 'node-test') {
        const args = check.args ?? ['--test', ...check.runner.split(' ').slice(2)];
        const r = runNodeTest(o.repo, args);
        if (!r.ok) {
          failed = true;
          err(`FAILED  ${check.id}
  fix: ${FIXES[check.id]}
${r.why}`);
        } else {
          log(`precheck: ${check.id} passed`);
        }
      } else if (check.kind === 'vitest') {
        const r = runVitest(o.repo, [check.test]);
        if (!r.ok) {
          failed = true;
          err(`FAILED  ${check.id}
  fix: ${FIXES[check.id]}
${r.why}`);
        } else {
          const p = parseVitestJson(r.stdout);
          if (!p.ok || p.failed.length > 0) {
            failed = true;
            err(`FAILED  ${check.id}
  fix: ${FIXES[check.id]}
${p.ok ? p.failed.map((f) => `${f.name}: ${f.message}`).join('\n') : p.why}`);
          } else {
            log(`precheck: ${check.id} passed`);
          }
        }
      }
    }

    if (failed) return 1;
    log(`precheck: ${o.changed.length} changed file(s), no failures`);
    return 0;
  } catch (e) {
    err(`WARN: precheck could not run: ${e.message}; no failure is inferred`);
    return 3;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
