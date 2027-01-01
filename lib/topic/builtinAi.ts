// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The built-in manifest of the AI Triad pack as it stands (D-127: ids and data file names are frozen). It is the FALLBACK an AI
 * app passes to the loader; the platform never assumes it by itself. It is built through the same parser as any manifest, so a
 * schema change that no longer accepts it fails at import time and in the tests, not at run time.
 *
 * Values come from today's code: POV_META (labels, colours, prefixes), CampGlyph (flame, shield, question), POV_FILE_MAP (the
 * file names, with cross-cutting.json as the situations fallback), the soul documents and pov-tags.json (personas and the
 * skeptic variants). The soul documents still live in lib/debate/soul-docs/ until they move into the pack (phases 2 and 3), so
 * the persona paths name where they will be in the pack. The AI pack's own topic.json is drafted from this by t/1962.
 * The role mapping (accelerationist for, safetyist against, skeptic skeptic) is ADR-0005's proposal and awaits the PI.
 */

import { parseTopicManifest } from './parse.js';
import type { TopicManifest } from './schema.js';

const RAW = {
  packFormat: 1,
  topic: {
    id: 'ai-policy',
    name: 'AI Triad',
    issue: 'The rapid development and deployment of advanced AI',
    framing: { domainPhrase: 'AI policy' },
    subtopics: [],
    taxonomyDir: 'taxonomy/Origin',
  },
  campsVersion: 1,
  camps: [
    {
      key: 'accelerationist', slot: 'orange', prefix: 'acc', label: 'Accelerationist', shortLabel: 'Acc', role: 'for',
      description: 'Confident, forward-looking, frames risk as cost-of-inaction', color: '#16a34a', glyph: 'flame',
      wants: 'An AI that wants useful AI put to work quickly',
      taxonomyFile: 'accelerationist.json', persona: 'personas/accelerationist.soul.json',
    },
    {
      key: 'safetyist', slot: 'blue', prefix: 'saf', label: 'Safetyist', shortLabel: 'Saf', role: 'against',
      description: 'Methodical, evidence-driven, frames progress as conditional-on-safeguards', color: '#dc2626', glyph: 'shield',
      wants: 'An AI that wants safeguards proven before AI is put to work',
      taxonomyFile: 'safetyist.json', persona: 'personas/safetyist.soul.json',
    },
    {
      key: 'skeptic', slot: 'purple', prefix: 'skp', label: 'Skeptic', shortLabel: 'Skp', role: 'skeptic',
      description: 'Grounded, dry, unmoved by both utopia and apocalypse; asks what is actually happening and who answers for it', color: '#ca8a04', glyph: 'question',
      wants: 'An AI that doubts big claims about AI, hopeful or fearful, and asks for evidence',
      taxonomyFile: 'skeptic.json', persona: 'personas/skeptic.soul.json',
      variants: [
        {
          id: 'critical', label: 'Critical', persona: 'personas/skeptic.critical.soul.json',
          description: 'AI is overhyped, and the hype is itself a power play; the harm lies in ownership, extraction, and labor. Remedies are structural: antitrust, interoperability, bargaining power.',
        },
        {
          id: 'institutional', label: 'Institutional', persona: 'personas/skeptic.institutional.soul.json',
          description: 'AI is a general-purpose technology whose impact diffuses slowly, like electricity or the internet; existing institutions, adapted sector by sector, can govern it. Resilience over prevention.',
        },
      ],
    },
  ],
  situations: { prefix: 'sit', file: 'situations.json', fallbackFile: 'cross-cutting.json' },
  modules: {
    policyActions: { enabled: true, prefix: 'pol', file: 'policy_actions.json' },
    empiricalFactCheck: { enabled: true },
  },
  license: 'unlicensed',
  // ADR-0005 section 7: the names the AI pack's stored records use for a camp's value, written out (never derived), so no stored file and no prompt of the AI topic changes.
  compat: {
    campFields: {
      'summary.unmapped_concept': { accelerationist: 'Accelerationist Interpretation', safetyist: 'Safetyist Interpretation', skeptic: 'Skeptic Interpretation' },
      'node.steelman_vulnerability': { accelerationist: 'from_accelerationist', safetyist: 'from_safetyist', skeptic: 'from_skeptic' },
      'organization.pov_alignment_derived': { accelerationist: 'acc', safetyist: 'saf', skeptic: 'skp' },
    },
  },
};

export const BUILTIN_AI_MANIFEST: Readonly<TopicManifest> = Object.freeze(parseTopicManifest(RAW, 'BUILTIN_AI_MANIFEST'));
