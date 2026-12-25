// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The voices of a topic that is not the built-in AI one (t/3272): each camp speaks from its pack's default persona, and there is no AI fallback.

import { resolvePersonaDocuments } from '../debate/personaResolver.js';
import { ActionableError } from '../debate/errors.js';
import { SoulDocumentSchema } from '../debate/soulDocSchema.js';
import type { TopicContext } from '../topic/context.js';
import { readPackFileSync } from '../topic/packFiles.js';
import type { VoiceSoul } from './generatePasses.js';

/** One voice per camp of the topic, or a refusal naming the persona file. Read before any generation, through the safe path. */
export function loadPackVoices(topic: TopicContext): ReadonlyMap<string, VoiceSoul> {
  const set = resolvePersonaDocuments(topic, (file) => {
    const bytes = readPackFileSync(topic.packRoot, file.packPath);
    if (bytes === null) throw Object.assign(new Error(`ENOENT: ${file.packPath}`), { code: 'ENOENT' });
    return bytes.toString('utf8');
  });
  return new Map(topic.camps.map((camp) => {
    const persona = set.defaults[camp.key];
    const provenance = set.provenance[camp.persona];
    const soul = SoulDocumentSchema.safeParse(persona);
    if (!soul.success || !provenance) {
      throw new ActionableError({
        goal: 'Generate an op-ed set',
        problem: `The persona of camp "${camp.key}" on topic "${topic.id}" can't voice an op-ed`,
        location: 'lib/oped/packVoices.ts loadPackVoices',
        nextSteps: [`Check ${camp.persona} in the topic's folder against SoulDocumentSchema.`],
        code: 'oped_persona_invalid',
      });
    }
    return [camp.key, { soul: soul.data, label: camp.label, provenance: { file: provenance.file, hash: provenance.hash } }];
  }));
}
