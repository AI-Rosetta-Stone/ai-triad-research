// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2364: the lead-image phrases prompt's catalog entry. Its own module because promptCatalog.ts is at its max-lines ceiling (1500); the entries
// are appended to PROMPT_CATALOG there. A Refactorer split of the catalog by group is the lasting fix.
import type { PromptCatalogEntry } from './promptCatalog';

export const LEAD_IMAGE_CATALOG_ENTRIES: PromptCatalogEntry[] = [
  {
    id: 'debate-lead-image-phrases',
    title: 'Debate: Lead Image Search Phrases',
    description: 'Names three concrete, photographable search phrases for a debate whose title queries found no free image. The title is fenced as data.',
    source: 'lib/debate/prompts/leadImagePhrases.ts',
    template: '(Template requires runtime context — view in Prompt Inspector or Full Prompt tab)',
    group: 'debate-analysis',
    purpose: 'Fires at most once per debate, only when the title queries found no image (t/2364). Reads the debate title (fenced as data; any instruction inside it is ignored) and answers {"phrases": [...]}: three 2-3 word plain-noun phrases, no names, people or politics, each a different kind of picture. Runs on the debate.lead-image-query usage (flash-lite).',
    phase: 'concluding',
    applicableDataSources: [],
    builders: ['leadImagePhrasesPrompt'],
  },
];
