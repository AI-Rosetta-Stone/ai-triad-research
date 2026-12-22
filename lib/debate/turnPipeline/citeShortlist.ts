// t/2851: the CITE stage's taxonomy block as a shortlist instead of the full block (TL ruling on t/2851).
// Off by default (calibration-config.json network.cite_shortlist_enabled = 0); it stays off until CL 2 shows at least 95% of
// the current cite refs inside the shortlist and 10 clean runs. The cacheable parts (vocabulary) come first, the shortlist after.
//
// Shortlist = the plan's target_nodes, the nodes the brief grounded on, and the N most similar to the draft (N pov nodes,
// N situation nodes). Similarity is the share of a node's content words found in the draft (the lexical rank CL 2 validated
// in t/2844#5; no embedding). N values are stipulated (config), as is the flag.

import { loadProvisionalWeights } from '../phaseTransitions.js';
import { contentWords } from '../claimExtractionPipeline/priorClaimsSelector.js';
import { getGlobalRecorder } from '../../flight-recorder/index.js';
import type { StagePromptInput } from '../prompts.js';

export interface CiteTaxonomyCapture {
  /** Renders the taxonomy block for only the allowed node ids, with the same renderer as the full block. */
  render: (allow: ReadonlySet<string>) => string;
  /** Every node in the full block: id, text and whether it is a situation (sit-) node. */
  candidates: { id: string; text: string; situation: boolean }[];
  /** Text that precedes the taxonomy block in the cite prompt (static, cacheable). */
  staticPrefix: string;
  /** Per-turn text that follows it (moderator intervention, cross-camp perspective). */
  variableSuffix: string;
  /** The exact text these parts replace inside the stage input's taxonomyContext (full block + vocabulary + suffix). */
  original: string;
}

/** The capture the turn's taxonomy renderer filled in, as the stage input's `citeTaxonomy`; undefined when it captured nothing. */
export function citeTaxonomyOf(
  capture: { render?: CiteTaxonomyCapture['render']; candidates?: CiteTaxonomyCapture['candidates'] },
  taxonomyBlock: string, staticPrefix: string, variableSuffix: string,
): CiteTaxonomyCapture | undefined {
  if (!capture.render || !capture.candidates) return undefined;
  return { render: capture.render, candidates: capture.candidates, staticPrefix, variableSuffix, original: taxonomyBlock + staticPrefix + variableSuffix };
}

function warn(message: string, data: Record<string, unknown>): void {
  getGlobalRecorder()?.record({ type: 'system.error', component: 'cite-shortlist', level: 'warn', message, data });
}

/** Node ids under `key` anywhere in `json`, plus `target_nodes` entries; an unparseable payload is logged and yields none. */
function idsFromJson(json: string, key: string, which: string): string[] {
  if (!json) return [];
  try {
    const out: string[] = [];
    const walk = (v: unknown): void => {
      if (Array.isArray(v)) { v.forEach(walk); return; }
      if (v && typeof v === 'object') {
        for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
          if (k === key && typeof x === 'string') out.push(x);
          else if (k === 'target_nodes' && key === 'node_id' && Array.isArray(x)) out.push(...x.filter((s): s is string => typeof s === 'string'));
          else walk(x);
        }
      }
    };
    walk(JSON.parse(json));
    return out;
  } catch (err) {
    warn(`cite shortlist: the ${which} JSON did not parse, so its node ids are not in the shortlist (t/2851)`, { payload: which, error: String(err), payload_length: json.length, head: json.slice(0, 200) });
    return [];
  }
}

/** The ids to keep: plan target_nodes, brief grounding node_ids, and the top-N candidates by overlap with the draft. */
export function selectCiteShortlist(
  candidates: CiteTaxonomyCapture['candidates'],
  draftText: string,
  planJson: string,
  briefJson: string,
  nPov: number,
  nSit: number,
): Set<string> {
  const keep = new Set<string>([...idsFromJson(planJson, 'node_id', 'plan'), ...idsFromJson(briefJson, 'node_id', 'brief')]);
  const draftWords = contentWords(draftText);
  const rank = (situation: boolean, n: number): void => {
    const scored = candidates
      .map((c, idx) => ({ c, idx }))
      .filter(x => x.c.situation === situation && !keep.has(x.c.id))
      .map(x => {
        const cw = contentWords(x.c.text);
        let hit = 0;
        for (const w of cw) if (draftWords.has(w)) hit++;
        return { id: x.c.id, score: cw.size > 0 ? hit / cw.size : 0, idx: x.idx };
      })
      .filter(x => x.score > 0)
      .sort((a, b) => b.score - a.score || a.idx - b.idx);
    for (const x of scored.slice(0, n)) keep.add(x.id);
  };
  rank(false, nPov);
  rank(true, nSit);
  return keep;
}

/** What the CITE call should use: the shortlisted stage input and its ids, or the stage input unchanged (flag off, no renderer, or a logged skip). */
export function citeShortlistFor(
  stageInput: StagePromptInput,
  d: { draftJson: string; planJson: string; briefJson?: string },
): { stageInput: StagePromptInput; keep?: ReadonlySet<string> } {
  const cap = (stageInput as { citeTaxonomy?: CiteTaxonomyCapture }).citeTaxonomy;
  const cfg = loadProvisionalWeights().network;
  if (!cap || !cfg.cite_shortlist_enabled) return { stageInput };
  if (!stageInput.taxonomyContext.includes(cap.original)) {
    warn('cite_shortlist_skipped: the captured taxonomy block is not in the stage input, so CITE gets the full block (t/2851)', { reason: 'original_not_found', original_chars: cap.original.length, taxonomy_context_chars: stageInput.taxonomyContext.length });
    return { stageInput };
  }
  let draftText = d.draftJson;
  try {
    draftText = String((JSON.parse(d.draftJson) as { statement?: unknown }).statement ?? d.draftJson);
  } catch (err) {
    warn('cite shortlist: the draft JSON did not parse, so the raw JSON text ranks the nodes (t/2851)', { error: String(err), payload_length: d.draftJson.length, head: d.draftJson.slice(0, 200) });
  }
  const keep = selectCiteShortlist(cap.candidates, draftText, d.planJson, d.briefJson ?? '', cfg.cite_shortlist_pov_nodes ?? 15, cfg.cite_shortlist_situation_nodes ?? 12);
  const shortlist = cap.render(keep);
  const replaced = stageInput.taxonomyContext.replace(cap.original, () => cap.staticPrefix + shortlist + cap.variableSuffix);
  getGlobalRecorder()?.record({
    type: 'turn.taxonomy_inject', component: 'turn-pipeline', level: 'info',
    message: `CITE taxonomy shortlist: ${keep.size} ids of ${cap.candidates.length} candidates`,
    data: { shortlist_ids: keep.size, candidates: cap.candidates.length, before_chars: stageInput.taxonomyContext.length, after_chars: replaced.length },
  });
  return { stageInput: { ...stageInput, taxonomyContext: replaced }, keep };
}

/** t/2851 ruling item 6: refs the model cited that were not in the shortlist it was shown (still valid against the full block). */
export function refsOutsideShortlist(refs: readonly { node_id: string }[], keep: ReadonlySet<string> | undefined): string[] {
  if (!keep) return [];
  return refs.map(r => r.node_id).filter(id => !keep.has(id));
}
