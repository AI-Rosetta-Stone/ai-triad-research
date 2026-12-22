// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// ADR-007 extract: soul resolution pre-flight, factored out of DebateEngine.run() (t/4007).

import { POVER_INFO, type SpeakerId, type PovInfo } from '../types.js';
import { ActionableError } from '../errors.js';
import type { SoulProvenance } from '../soulDocSchema.js';
import type { PovNode } from '../taxonomyTypes.js';
import { speakerCampNodes } from '../campAccessors.js';
import type { DebateTaxonomy } from '../taxonomyLoader.js';
import { checkTagScope } from '../relevanceSelection.js';
import { TAG_SCOPE_MINIMUM_NODES } from '../debateConfig.js';
import { getGlobalRecorder } from '../../flight-recorder/index.js';
import type { DebateConfig } from './internals.js';
import type { CampSlice } from '../campSlice.js';
import type { TopicContext } from '../../topic/context.js';
import { isBuiltinTopic } from '../seatInfo.js';

/** What the pack path needs of the topic: its camps and the persona files that carry provenance. */
export type PackedTopic = CampSlice & Pick<TopicContext, 'personaFiles'>;

/** The refusal for a non-AI topic with neither a persona set nor a soulResolver: the built-in table is the AI topic's only. */
function noPersonaSet(topic: CampSlice): ActionableError {
  return new ActionableError({
    goal: `Start a debate on topic "${topic.id}"`,
    problem: 'no resolved persona set or soulResolver in DebateConfig; the built-in persona table belongs to the AI topic only',
    location: 'DebateEngine.run() › soul resolution pre-flight',
    nextSteps: ['Pass config.personas: resolvePackPersonas(topic) from personaResolverNode (Node), or the resolved set of the open pack.'],
    code: 'persona_set_required',
  });
}

/** A non-AI topic's seats from its resolved persona set (t/2878): variant for a tagged seat, else the camp's default; never the AI table or a soulResolver built on it. */
function resolveSoulsFromPack(config: DebateConfig, topic: PackedTopic): { resolvedSouls: Partial<Record<string, PovInfo>>; soulProv: Partial<Record<string, SoulProvenance>> } {
  const set = config.personas;
  if (!set) throw noPersonaSet(topic);
  const resolvedSouls: Partial<Record<string, PovInfo>> = {};
  const soulProv: Partial<Record<string, SoulProvenance>> = {};
  for (const camp of config.activePovers) {
    const tag = config.seat_tags?.[camp]?.pov_tag;
    const soul = (tag ? set.variants[camp]?.[tag] : undefined) ?? (tag ? undefined : set.defaults[camp]);
    if (!soul) {
      throw new ActionableError({
        goal: `Resolve the persona for seat "${camp}"${tag ? ` / variant "${tag}"` : ''}`,
        problem: `topic "${topic.id}" has no such ${tag ? 'variant' : 'camp persona'} in its resolved set`,
        location: 'DebateEngine.run() › soul resolution pre-flight',
        nextSteps: [`Seat only camps of the topic: ${topic.campKeys.join(', ')}`, tag ? `Use a variant the manifest declares for ${camp}.` : 'Check the personas/ files of the pack.'],
        code: 'persona_not_in_pack',
      });
    }
    resolvedSouls[camp] = soul;
    const file = topic.personaFiles().find(f => f.campKey === camp && f.variantId === (tag ?? null));
    const prov = file ? set.provenance[file.packPath] : undefined;
    if (prov) soulProv[camp] = prov;
  }
  return { resolvedSouls, soulProv };
}

/**
 * Resolve per-seat souls from DebateConfig before initSession().
 * Tagged seats: scope-check via checkTagScope, then soulResolver (ActionableError propagates).
 * Untagged seats: soulResolver returns base POVER_INFO soul with provenance; no resolver → POVER_INFO fallback + warn.
 * soulResolver is runtime-injected (t/3975): cli/server pass soulDocLoader.resolvePoverInfo, renderer passes tagSoulRegistry.resolvePoverInfo.
 */
export function resolveSouls(
  config: DebateConfig,
  taxonomy: DebateTaxonomy,
  topic: PackedTopic,
): {
  resolvedSouls: Partial<Record<string, PovInfo>>;
  soulProv: Partial<Record<string, SoulProvenance>>;
} {
  // t/2878: a resolved persona set decides a non-AI topic's seats; without one a host-injected soulResolver still serves it (the host owns what it resolves), and with neither the AI table is never the answer.
  if (!isBuiltinTopic(topic) && config.personas) return resolveSoulsFromPack(config, topic);
  const resolvedSouls: Partial<Record<string, PovInfo>> = {};
  const soulProv: Partial<Record<string, SoulProvenance>> = {};
  for (const poverId of config.activePovers) {
    const seatTag = config.seat_tags?.[poverId];
    const tagSelection = seatTag ? { tag: seatTag.pov_tag, mode: seatTag.tag_mode } : undefined;
    if (tagSelection) {
      const campNodes: PovNode[] = [...speakerCampNodes(taxonomy, poverId)];
      const scopeCheck = checkTagScope(campNodes, tagSelection);
      if (!scopeCheck.sufficient) {
        throw new ActionableError({
          goal: `Start tagged debate (${poverId}/${tagSelection.tag})`,
          problem: scopeCheck.reason === 'none-tagged'
            ? `No nodes carry tag "${tagSelection.tag}" in the ${poverId} camp`
            : `Scope too thin for tag "${tagSelection.tag}" in ${poverId}: ${scopeCheck.inScope.length} groundable nodes (minimum ${TAG_SCOPE_MINIMUM_NODES})`,
          location: 'DebateEngine.run() › soul resolution pre-flight',
          nextSteps: [
            `Add pov_tags: ["${tagSelection.tag}"] to at least ${TAG_SCOPE_MINIMUM_NODES} nodes under the ${poverId} POV and run Update-TaxEmbeddings.`,
            'Or switch to Prioritize mode to boost tagged nodes without filtering.',
          ],
        });
      }
      if (!config.soulResolver) {
        throw new ActionableError({
          goal: `Start tagged debate (${poverId}/${tagSelection.tag})`,
          problem: 'No soulResolver provided in DebateConfig — tagged debates require a runtime soul resolver.',
          location: 'DebateEngine.run() › soul resolution pre-flight',
          nextSteps: ['Pass soulResolver: resolvePoverInfo from soulDocLoader (Node) or tagSoulRegistry (browser) in DebateConfig.'],
        });
      }
    }
    if (config.soulResolver) {
      const { soul, soulProvenance: provenance } = config.soulResolver(
        poverId as Exclude<SpeakerId, 'user'>,
        tagSelection,
      );
      resolvedSouls[poverId] = soul;
      if (provenance) {
        soulProv[poverId] = { file: provenance.file, hash: provenance.hash };
      }
    } else {
      if (!isBuiltinTopic(topic)) throw noPersonaSet(topic);
      resolvedSouls[poverId] = POVER_INFO[poverId as keyof typeof POVER_INFO];
      getGlobalRecorder()?.record({
        type: 'system.info',
        component: 'debate-engine',
        level: 'warn',
        message: `No soulResolver in DebateConfig — soul_provenance will not be recorded for ${poverId}. Pass soulResolver to enable cross-run comparison (t/3963).`,
      });
    }
  }
  return { resolvedSouls, soulProv };
}
