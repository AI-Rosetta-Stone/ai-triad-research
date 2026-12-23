// t/2853 E: the PLAN and DRAFT prompts get the verbatim text and speaker of the argument-network claims they target, so the
// drafter attributes only what was actually said (debate acb97bc9: the brief credited the Skeptic's AN-41 to the Accelerationist
// and every draft claim targeted it). Text is read from the network, never paraphrased; the total is capped by
// calibration-config.json network.targeted_claims_max_chars (start 1200, stipulated), truncating per claim.

import { loadProvisionalWeights } from '../phaseTransitions.js';
import { getGlobalRecorder } from '../../flight-recorder/index.js';
import type { StagePromptInput } from '../prompts.js';

export type AnClaimLookup = (anId: string) => { speaker: string; text: string } | undefined;

const AN_ID = /^AN-\d+$/;

/** The lookup the PLAN and DRAFT prompts use for the claims they target: the network node's speaker label and text. */
export function anClaimLookupFor(
  network: { nodes: { id: string; speaker: string; text: string }[] } | undefined,
  poverInfo: Record<string, { label: string } | undefined>,
): AnClaimLookup {
  return anId => {
    const n = network?.nodes.find(x => x.id === anId);
    return n ? { speaker: poverInfo[n.speaker]?.label ?? n.speaker, text: n.text } : undefined;
  };
}

function warn(message: string, data: Record<string, unknown>): void {
  getGlobalRecorder()?.record({ type: 'system.error', component: 'targeted-claims', level: 'warn', message, data });
}

/** AN ids a JSON work product names: brief `an_id`s, plan `target_claims` and `planned_moves[].target`. Unparseable JSON is logged. */
export function anIdsIn(json: string, stage: 'brief' | 'plan'): string[] {
  if (!json) return [];
  try {
    const v = JSON.parse(json) as Record<string, unknown>;
    const raw: unknown[] = [];
    if (stage === 'plan') {
      if (Array.isArray(v.target_claims)) raw.push(...v.target_claims);
      if (Array.isArray(v.planned_moves)) raw.push(...(v.planned_moves as { target?: unknown }[]).map(m => m?.target));
    } else {
      const walk = (x: unknown): void => {
        if (Array.isArray(x)) { x.forEach(walk); return; }
        if (x && typeof x === 'object') for (const [k, y] of Object.entries(x as Record<string, unknown>)) { if (k === 'an_id') raw.push(y); else walk(y); }
      };
      walk(v);
    }
    return [...new Set(raw.filter((s): s is string => typeof s === 'string' && AN_ID.test(s.trim())).map(s => s.trim()))];
  } catch (err) {
    warn(`targeted claims: the ${stage} JSON did not parse, so no claim text is added to the next prompt (t/2853)`, { stage, error: String(err), payload_length: json.length, head: json.slice(0, 200) });
    return [];
  }
}

/** The block for `ids`, or '' when there is nothing to show. An id the network does not hold is logged and skipped. */
export function buildTargetedClaimsBlock(ids: readonly string[], lookup: AnClaimLookup, maxChars: number): string {
  const found: { id: string; speaker: string; text: string }[] = [];
  for (const id of ids) {
    const c = lookup(id);
    if (!c) { warn(`targeted claims: ${id} is not in the argument network; skipped (t/2853)`, { an_id: id }); continue; }
    found.push({ id, speaker: c.speaker, text: c.text });
  }
  if (found.length === 0) return '';
  const header = '\n\n=== TARGETED CLAIMS (verbatim, as made; attribute them only to the speaker shown) ===\n';
  const perClaim = Math.max(80, Math.floor((maxChars - header.length) / found.length));
  const lines = found.map(c => {
    const prefix = `${c.id} (${c.speaker}): "`;
    const room = Math.max(20, perClaim - prefix.length - 2);
    const t = c.text.length > room ? `${c.text.slice(0, room - 1).trimEnd()}…` : c.text;
    return `${prefix}${t}"`;
  });
  return header + lines.join('\n');
}

/** The stage input with `targetedClaims` set from the ids `json` names; unchanged when the turn has no lookup or no ids. */
export function withTargetedClaims(stageInput: StagePromptInput, json: string, stage: 'brief' | 'plan'): StagePromptInput {
  const lookup = (stageInput as { anClaimLookup?: AnClaimLookup }).anClaimLookup;
  if (!lookup) return stageInput;
  const block = buildTargetedClaimsBlock(anIdsIn(json, stage), lookup, loadProvisionalWeights().network.targeted_claims_max_chars ?? 1200);
  return block ? { ...stageInput, targetedClaims: block } : stageInput;
}
