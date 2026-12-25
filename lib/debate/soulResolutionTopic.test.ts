// t/2878 (A4.2a): the engine core takes a seat's persona and label from the debate's topic, never the AI table for another topic.
import { describe, it, expect, beforeAll } from 'vitest';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveSouls } from './debateEngine/soulResolution.js';
import { seatInfoFor, seatLabelFor, isBuiltinTopic } from './seatInfo.js';
import { selectTopic } from './topicSelect.js';
import { resolvePackPersonas } from './personaResolverNode.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';
import { POVER_INFO } from './types.js';
import { buildIntervention, buildInterventionBriefInjection } from './moderator.js';
import type { TopicContext } from '../topic/context.js';
import type { DebateConfig } from './debateEngine/internals.js';

const here = path.dirname(fileURLToPath(import.meta.url));
let pack: TopicContext;
beforeAll(async () => { pack = (await selectTopic(path.resolve(here, '../topic/__fixtures__/two-pack/pack-a'), here)).ctx; });

const cfg = (extra: Partial<DebateConfig>): DebateConfig => ({ activePovers: [], ...extra }) as DebateConfig;
const taxonomy = {} as never;

describe('seatInfo', () => {
  it('built-in topic: the AI table, byte for byte', () => {
    expect(isBuiltinTopic(BUILTIN_AI_CONTEXT)).toBe(true);
    expect(seatInfoFor(BUILTIN_AI_CONTEXT)).toBe(POVER_INFO);
    expect(seatLabelFor(BUILTIN_AI_CONTEXT, 'skeptic')).toBe(POVER_INFO.skeptic.label);
  });
  it('a pack: its camps, labelled by the pack; a camp named like an AI camp is not the AI one', () => {
    const fake = { id: 'other', campKeys: ['skeptic'], camps: [{ key: 'skeptic', label: 'Pack Skeptic' }] } as never;
    expect(seatLabelFor(fake, 'skeptic')).toBe('Pack Skeptic');
    expect(seatLabelFor(fake, 'accelerationist')).toBe('accelerationist');
    expect(seatLabelFor(pack, pack.campKeys[0])).toBe(pack.camps[0].label);
    expect(seatLabelFor(pack, 'user')).toBe('user');
  });
});

describe('resolveSouls by topic', () => {
  it('non-AI topic with neither a persona set nor a soulResolver: refused, never the AI table', () => {
    expect(() => resolveSouls(cfg({ activePovers: [pack.campKeys[0]] as never }), taxonomy, pack)).toThrow(/persona set/);
  });
  it('non-AI topic with only a host soulResolver: the host soul is used', () => {
    const soul = { ...POVER_INFO.skeptic, label: 'Host' };
    const r = resolveSouls(cfg({ activePovers: [pack.campKeys[0]] as never, soulResolver: () => ({ soul }) as never }), taxonomy, pack);
    expect(r.resolvedSouls[pack.campKeys[0]]).toBe(soul);
  });
  it('non-AI topic with its set: each seat gets its own pack persona and provenance', () => {
    const personas = resolvePackPersonas(pack);
    const seats = pack.campKeys.slice(0, 2);
    const { resolvedSouls, soulProv } = resolveSouls(cfg({ activePovers: seats as never, personas }), taxonomy, pack);
    for (const s of seats) {
      expect(resolvedSouls[s]).toEqual(personas.defaults[s]);
      expect(soulProv[s]?.file).toBeTruthy();
    }
  });
  it('non-AI topic, a seat that is not a camp of the pack: refused', () => {
    const personas = resolvePackPersonas(pack);
    expect(() => resolveSouls(cfg({ activePovers: ['skeptic'] as never, personas }), taxonomy, pack)).toThrow(/no such camp persona/);
  });
  it('built-in topic: the soulResolver path is unchanged, and a supplied persona set is ignored', () => {
    const soul = POVER_INFO.skeptic;
    const personas = resolvePackPersonas(pack);
    const r = resolveSouls(cfg({ activePovers: ['skeptic'] as never, personas, soulResolver: () => ({ soul, soulProvenance: { file: 'f', hash: 'h' } }) as never }), taxonomy, BUILTIN_AI_CONTEXT);
    expect(r.resolvedSouls.skeptic).toBe(soul);
    expect(r.soulProv.skeptic).toEqual({ file: 'f', hash: 'h' });
  });
});

describe('the brief injection takes the target label from the topic (TL review of #8298)', () => {
  const fake = { id: 'other', campKeys: ['skeptic'], camps: [{ key: 'skeptic', label: 'Pack Skeptic' }] } as never;
  const int = buildIntervention({ proceed: true, validated_move: 'PIN', validated_family: 'elicitation', validated_target: 'skeptic' }, 'Pin text', 'reason', 'evidence');
  it('a pack camp keyed skeptic is targeted under its own label, not the AI one', () => {
    expect(buildInterventionBriefInjection(int, 'Pack Skeptic', seatLabelFor(fake, 'skeptic'))).not.toContain('directed at');   // the responder is the target
    expect(buildInterventionBriefInjection(int, 'Pack Skeptic', POVER_INFO.skeptic.label)).toContain('directed at');   // the AI label does not match the pack's, so the seat would be read as not targeted
  });
  it('the AI topic is unchanged: the AI label targets', () => {
    expect(buildInterventionBriefInjection(int, POVER_INFO.skeptic.label, seatLabelFor(BUILTIN_AI_CONTEXT, 'skeptic'))).not.toContain('directed at');
  });
});

describe('the cross-respond phase passes its topic to the brief injection (source pin, Quality and TL review of #8298)', () => {
  it('crossRespondInput.ts calls buildInterventionBriefInjection with engine.topic', async () => {
    const fs = await import('node:fs');
    const src = fs.readFileSync(path.resolve(here, 'debateEngine/phases/crossRespondInput.ts'), 'utf8');
    expect(src).toMatch(/buildInterventionBriefInjection\(activeIntervention, undefined, seatLabelFor\(engine\.topic, activeIntervention\.target_debater\)\)/);
  });
});
