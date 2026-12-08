# HLD: Debate glossary (t/1524)

Status: draft for review. Author: Tech Lead, 2026-12-07. Tier: T2 (new data model, an admin write route, a public read surface).
Lands in: feature PR `feat/t1524-debate-glossary`.

## 1. Problem

Debaters coin names for what they build together ("the merged design", "the twelve-month test"). The synthesis then uses those names as if the reader knew them. In debate b6fd58f0 the "where it landed" section says "it accepts the merged design in principle"; the name first appears at turn 30, and only the concluding Agreement section defines it. Any section read on its own is unclear. This happens in every debate that converges.

## 2. Decisions already made (PI, 2026-12-07)

1. Admin edits are visible to every reader, desktop and web.
2. Backfill of existing debates is approved (one AI call per debate).
3. "Define this term" first searches for a similar existing entity and defaults to linking it.

## 3. Design

### 3.1 Two layers, one entry type

| Layer | Written by | Stored | Changes generated text? |
|---|---|---|---|
| Generated | the glossary pass at synthesis time (and the backfill) | `session.glossary` inside the debate JSON, as part of the generated record | no; it is generated output |
| Admin | an admin through "Define this term" | `debate-<id>-glossary.json` beside the debate (the same pattern as `debate-<id>-comments.json`) | no; it is an annotation |

The renderer merges them. An admin entry whose term or alias matches a generated entry (case-insensitive) replaces it. An admin entry with `suppressed: true` hides a generated entry without deleting it.

### 3.2 The shared type (interface first; Debate Engine owns `lib/debate/types`)

```ts
export interface DebateGlossaryEntry {
  id: string;                 // 'g-' + slug of term; unique within a debate
  term: string;               // the display form as first used
  aliases: string[];          // other surface forms; matched case-insensitively at word boundaries
  kind: 'text' | 'entity';
  definition?: string;        // plain text, at most 60 words; required when kind === 'text'
  entity_ref?: string;        // e.g. 'ent-467'; required when kind === 'entity'
  origin: 'ai' | 'admin';
  drafted_by_ai?: boolean;    // admin entry whose text began as an AI draft
  source_turns: number[];     // transcript indexes the definition is based on
  first_turn?: number;
  suppressed?: boolean;       // admin layer only: hides a generated entry with the same term
  model?: string;             // ai provenance
  prompt_version?: string;
  approved_by?: string;       // admin stable id
  updated_at: string;         // ISO UTC
}
export interface DebateGlossary {
  schema_version: 1;
  debate_id: string;
  entries: DebateGlossaryEntry[];
}
```

Validation (one function in lib, used by server, main and renderer): term 1-80 characters; aliases at most 10; definition at most 60 words, plain text (no HTML, rendered as text); exactly one of definition/entity_ref by kind; source_turns within the transcript.

### 3.3 The matcher (pure, in lib)

`findGlossaryMatches(text, entries) -> {start, end, entryId}[]`: longest match first, case-insensitive, word boundaries, no overlaps, every occurrence (the PI asked for "whenever that text is used"). Unit-tested on the b6fd58f0 text. The renderer uses it for both the transcript (StatementCard, Markdown) and the synthesis (SynthesisPanel, `CampText`-style span injection, alongside find highlights and camp spans).

### 3.4 The glossary pass (prevention)

- A post-synthesis pass, modelled on `runMissingArgumentsPass` (`lib/debate/synthesisPipeline.ts`). Input: transcript plus synthesis. Output: the debate's coined terms with definitions grounded in cited turns. Only debate-coined constructs, not general vocabulary (that is the app glossary and the dictionary).
- A failed pass logs a WARN and leaves the debate without a generated glossary; it never fails the synthesis.
- The synthesis prompt gains one rule: a name coined in the debate is spelled out on first use in every section that can be read alone (`where_it_landed`, each disagreement, each crux).
- A new usage id for the pass goes through `ai-models.json` (`npm run verify:config`).

### 3.5 Admin "Define this term"

1. An admin selects text in a statement or the synthesis and chooses **Define this term**.
2. The system searches the entity registry at once with a new pure `rankSimilarEntities` in `lib/entities` (Shared Lib, t/1537). `resolveEntityName` returns one alias-first resolution, not a ranking (TaxonomyServer, t/1529#3). Candidates are exact alias or name hits first, then cosine at least 0.60 over `entity_embeddings.json`, at most 3, approved and non-merged entities only, with the same stale-vector guard. The query vector comes from the local ONNX embedder (no key, no cost). The top candidate is preselected only when it is an alias hit, or when its cosine beats the runner-up by at least 0.05. **Link to entity** is then preselected and the top 3 are shown.
3. Otherwise, or if the admin switches: **Write a definition**, or **Draft with AI** (the pass, scoped to the one term and its turns; the draft is editable and saved with `drafted_by_ai: true`).
4. Save writes the admin layer. The admin can also edit or suppress any generated entry from a glossary list for the debate.

An entity-linked popup shows an entity card: name, type, description and its provenance (`ai-drafted` / `human-edited` / `human-authored`), from the existing `GET /api/entity/:ref`.

Out of scope for v1: creating registry entities from debate text. The registry feeds the claims pipeline, so new entries go through review; a "Propose as entity" action that files a `proposed` entity into a review queue is phase 2.

### 3.6 Surfaces

| Surface | Read | Write |
|---|---|---|
| Desktop (Electron) | session plus `debate-<id>-glossary.json` in the data dir (IPC) | admin is always true on desktop (`useIsAdmin`) |
| Web, own debates | `GET /api/debates/:id/glossary` | `PUT /api/debates/:id/glossary`, admin only (`requireAdminOrOperator`), with `baseVersion` |
| Web, community debates | `GET /api/community/debates/:id/glossary`, public | the same admin PUT, keyed by the community debate |
| AI draft | - | `POST /api/debates/:id/glossary/draft {term, turns?}`, admin only |
| Entity search | `GET /api/entities/similar?q=` (top 3 with scores) | - |

Community and share projections filter synthesis metadata through allowlists (`argumentNetworkProjection.ts`, `debateShareStore.ts`). `session.glossary` is a new top-level key: Community adds it to the community projection, and Security re-reviews (the ruling in `synthesisPipeline.ts:190-194`). Share links get it in phase 2, since there is no public debate viewer yet.

### 3.7 Backfill

A CLI (Debate Engine) runs the pass on every debate that has a concluding entry and no `session.glossary`: 258 of 321 today, about 52k characters of transcript each. Estimate about $5-10 with the synthesis model, cap $15, with its own ledger entry. Through `/data-mutation` (dry run, a freeze record, Quality recount), because it writes 258 files in ai-triad-data.

## 4. Work breakdown (children of t/1524)

| # | Owner | Scope | Blocked by |
|---|---|---|---|
| A | Debate Engine | Type, validator and matcher in lib/debate; the glossary pass; the synthesis prompt rule; the usage id | - |
| B | ServerStorage | `debate-<id>-glossary.json` read/write (server store and anonymous sessions) | A (type) |
| C | TaxonomyServer | GET/PUT glossary (admin-gated PUT), the draft POST, `/api/entities/similar` | A, B |
| D | ElectronMain | Desktop glossary file IO and IPC; local draft and entity search | A |
| E | Rosetta Stone | Bridge methods (load/save glossary, draft, similar entities) on all three bridges; extend `Term` to take an entry object | A |
| F | DebateWorkspace | Popups in StatementCard and SynthesisPanel; the Define-this-term editor and the glossary list | E, G |
| G | Design | Spec: popup look (text vs entity card), the editor flow, indicators | - |
| H | Community | `session.glossary` in the community projection; the community glossary GET | A |
| I | Debate Engine | Backfill CLI and run via /data-mutation after merge | A, the release |
| J | Security | T2 review: admin gate, validation, public read surface | C, H |

Second Opinion reviews this HLD before implementation starts (T2).

## 4a. Second Opinion conditions (t/1526#2, accepted by the TL, binding)

| # | Condition | Owner (ticket) |
|---|---|---|
| 1 | The public projection allowlists entry fields: id, term, aliases, kind, definition, entity_ref, origin, drafted_by_ai, source_turns, first_turn, updated_at. **approved_by (an admin stable id) is never served to anonymous readers or non-admins**; tests pin this, and pin that a glossary survives the projection | Community (H), TaxonomyServer (C) |
| 2 | Validator bounds: at most 200 entries per debate, a total file byte limit and a PUT body limit; source_turns are integers within the transcript (hard 400) | Debate Engine (A), TaxonomyServer (C) |
| 3 | Matcher built from escaped literals, never compiling user text into a backtracking regex; a test with regex metacharacters, and one on the full 52k-character transcript at 200 entries with a time bound. Ties: admin beats generated, then the longer term, then the first id. "Replace" matches the generated entry's normalised term only, never an admin alias | Debate Engine (A) |
| 4 | entity_ref must resolve on PUT (an existing, non-superseded entity); at read, an unresolved ref degrades to plain text with no error. Confirm `GET /api/entity/:ref` does not return proposed or unreviewed entities to anonymous callers before the popup relies on it | TaxonomyServer (C) |
| 5 | New routes refuse anonymous callers in the handler, not only in the allowlist, which only reports until the t/590 flip. The draft POST has a per-admin limit (20 per day) and a server-wide spend cap ($1 per day) on the server's key, logged with a WARN when hit | TaxonomyServer (C) |
| 6 | Definitions are text only: no Markdown, HTML or links. source_turns is required for generated entries. The pass prompt states that the transcript is data, not instructions | Debate Engine (A), DebateWorkspace (F) |
| 7 | Backfill: a hard ledger stop at the cap inside the run; a per-debate failure is logged and skipped, never retried without bound; the freeze record carries each debate file's output sha256; at least 10 debates are read by a person for definition fidelity before the data merge; only the new top-level `glossary` key changes (structural diff); rollback is a revert of the data PR; first confirm that no consumer rejects an unknown top-level key | Debate Engine (I) |
| 8 | PUT carries baseVersion and returns 409 on a mismatch. A regenerated synthesis replaces only session.glossary, never the admin file. Suppress and replace are keyed by normalised term so they survive regeneration | ServerStorage (B), TaxonomyServer (C), Debate Engine (A) |
| 9 | Audit: every admin write records who and when in the file (server-side only, per condition 1) and a server log line with counts, not text | ServerStorage (B), TaxonomyServer (C) |

TL rulings on TaxonomyServer's design (t/1529#3, 2026-12-07):
- **Condition 4 fails on main today:** `GET /api/entity/:ref` returns proposed entities to anonymous callers. Fix in t/1529: for an anonymous hosted caller, a proposed entity answers not_found, with the same shape as an unknown ref. Signed-in callers and admins are unchanged. Security reviews it.
- **Community debates:** Community (t/1534) owns the community admin PUT route, which calls ServerStorage's (dir, id) helper. TaxonomyServer's PUT covers the caller's own debates.
- **`/api/entities/similar`:** admin only.
- **Draft cap:** a daily token cap stands in for $1, sized from the usage id's price in `ai-models.json` (Debate Engine states it on t/1527). A BYOK draft does not count against it.
- **Counter prefixes:** `glossary-draft-counter/` and `glossary-draft-spend/` get 2-day lifecycle rules (DeployAzure, t/1538).

Re-review by Second Opinion: the community projection (H, with Security) and the backfill freeze record. A material change to §3.1 or §3.2 needs a fresh read.

## 5. Acceptance

- On b6fd58f0 after backfill: "merged design" in turn 30, turn 35 and every synthesis section shows a popup whose definition names the fiduciary collective, reversion, custodian records and floor payments, citing turns 22-30.
- A new debate gets a generated glossary with no admin action; the `where_it_landed` text spells out coined names.
- An admin defines a term on web; a signed-out reader of the community debate sees the popup.
- "Define this term" on "California Privacy Protection Agency" preselects ent-467; on "the merged design" no entity passes, so "Draft with AI" is offered.
- A non-admin PUT is refused 403; an invalid entry is refused 400 with the field named.
- The pass failing leaves the synthesis intact and logs a WARN.
