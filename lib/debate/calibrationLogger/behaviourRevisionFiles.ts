// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Declared set of behaviour-bearing source files for behaviour_revision hashing.
 *
 * This list is DATA, reviewed by the Computational Linguist (t/4166). Edit it to
 * include or exclude files from the behaviour_revision key segment.
 *
 * Directories (prompts/, turnPipeline/) are enumerated at call time — *.test.ts
 * and *.generated.ts are excluded. Explicit individual files are listed below.
 *
 * Normalization uses the TypeScript scanner (t/4205), so `//` inside string and
 * template literals is preserved as code and not stripped as a comment.
 *
 * soul-docs/*.soul.json and pov-tags.json are hashed too (t/1419): the runtime reads them
 * (poverInfo.ts, soulDocLoader.ts), so what a debater is told changes when they change. JSON is
 * hashed canonicalised (parsed, keys sorted, no whitespace), so a reformat does not move the
 * revision. The *.soul.md mirrors are not hashed. CI's debate: paths filter (lib/debate/**)
 * already covers lib/debate/soul-docs/.
 */

import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const thisDir = path.dirname(fileURLToPath(import.meta.url));
const debateDir = path.resolve(thisDir, '..');

/** Enumerate *.ts (no tests, no generated) from a directory, sorted. */
function tsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter(
      e =>
        e.isFile() &&
        e.name.endsWith('.ts') &&
        !e.name.endsWith('.test.ts') &&
        !e.name.endsWith('.generated.ts'),
    )
    .map(e => path.join(dir, e.name))
    .sort();
}

/** Enumerate the runtime-read soul JSON files (*.soul.json plus pov-tags.json), sorted. */
function soulDocJsonFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter(e => e.isFile() && (e.name.endsWith('.soul.json') || e.name === 'pov-tags.json'))
    .map(e => path.join(dir, e.name))
    .sort();
}

/**
 * Returns the sorted list of absolute paths that make up the behaviour_revision hash.
 * Called by genBehaviourRevision.ts at build time and by behaviourRevision.test.ts in CI.
 */
export function getBehaviourFiles(): string[] {
  return [
    ...tsFiles(path.join(debateDir, 'prompts')),
    ...tsFiles(path.join(debateDir, 'turnPipeline')),
    ...soulDocJsonFiles(path.join(debateDir, 'soul-docs')),
    // t/2895: flags and thresholds a debate reads at runtime (metadata keys are not hashed, see genBehaviourRevision).
    path.join(debateDir, 'calibration-config.json'),
    path.join(debateDir, 'convergenceSignals.ts'),
    path.join(debateDir, 'phaseTransitions.ts'),
    path.join(debateDir, 'cruxResolution.ts'),
    // t/2892: the policy list's ranking and the section that renders it change the debater prompt (CL: policy_refs are not pooled across revisions).
    path.join(debateDir, 'openingRule.ts'),
    // t/2924 item 2: the rule text the brief drops.
    path.join(debateDir, 'drafterRules.ts'),
    // t/2928: the verified-source list shown to the drafter.
    path.join(debateDir, 'citationResolution.ts'),
    path.join(debateDir, 'policySelect.ts'),
    path.join(debateDir, 'policyRanker.ts'),
    path.join(debateDir, 'taxonomyContext.ts'),
    path.join(debateDir, 'debateEngine', 'modelResolution.ts'),
    // t/2821 (t/2821#3): prompt sources sent to a model that the list missed, and the moderator (t/2754#7). The research brief and plans are
    // text a person copies to an outside tool, not a model input, so they stay out.
    path.join(debateDir, 'argumentNetwork', 'prompts.ts'),
    // t/3550: the attribution block both extraction prompts carry.
    path.join(debateDir, 'argumentNetwork', 'claimItems.ts'),
    path.join(debateDir, 'documentAnalysis.ts'),
    path.join(debateDir, 'turnValidator', 'repair.ts'),
    path.join(debateDir, 'topicCritique.ts'),
    path.join(debateDir, 'moderator.ts'),
    // t/3397 (CL): the fact check's wording sent to the model, and what a verdict or no search does to a claim.
    path.join(debateDir, 'factCheckSearchPrompt.ts'),
    path.join(debateDir, 'claimExtractionPipeline', 'gapAndDrift.ts'),
    // Cross-package: taxonomy-editor model config (debate engine reads this at runtime).
    // NOTE: CI must include this path in the debate: paths filter so the staleness test
    // runs when only modelConfig.ts changes (see ci.yml debate: paths).
    path.resolve(
      debateDir,
      '../../taxonomy-editor/src/renderer/hooks/useDebateStore/shared/modelConfig.ts',
    ),
  ].sort();
}
