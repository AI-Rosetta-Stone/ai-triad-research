# HLD: glossary terms link to any registry item (t/1616)

Tech Lead, 2026-12-08. Tier T2: it changes the persisted glossary schema and what the public glossary read serves. Parent: t/1524. Design spec: t/1617, `docs/ux/debate-glossary.md` §12.

## 1. Problem

The PI added the term "National Institute of Standards and Technology" (aka NIST) and chose "Link to an existing entity". The search found nothing, because NIST is `org-014` in `taxonomy/Origin/organizations.json`. Today the editor searches only the entity registry (`entities.json`, `ent-*`) through `/api/entities/similar` and `rankSimilarEntities`. The glossary validator also accepts only `entity_ref` matching `ent-<id>` (`lib/debate/debateGlossary.ts:174`).

The PI wants one search across every linkable registry, choosing which item to link to: organizations, vocabulary, intellectual lineage and entities.

## 2. Scope

The v1 kinds are the four the PI named:

| kind | registry | id form | example |
|---|---|---|---|
| `entity` | `taxonomy/Origin/entities.json`, approved only | `ent-<n>` | `ent-436` |
| `organization` | `taxonomy/Origin/organizations.json` | `org-<n>` | `org-014` |
| `vocabulary` | `dictionary/standardized/*.json` | `term:<canonical_form>` (the `ConceptLinkRef` form) | `term:accountability_algorithmic` |
| `lineage` | `taxonomy/Origin/lineage_categories.json` `mapping` keys | the exact lineage name, 1-200 chars | `AI Alignment research` |

Out of v1 unless the PI asks: taxonomy nodes, situations and policy actions. The ref shape below admits them later without another schema change.

Lineage items have no ids, only their names, which is also how nodes cite them (`graph_attributes.intellectual_lineage`). The ref therefore stores the exact name. A renamed lineage item resolves to "not found" and the reader falls back as in §5. That's acceptable, because lineage names are curated and rarely change.

## 3. Data model (Debate Engine, `lib/debate/debateGlossary.ts`)

- A glossary entry with `kind: 'entity'` gains an optional `link: { kind, id }`, where `kind` is one of `entity`, `organization`, `vocabulary` or `lineage`. `kind: 'entity'` keeps its meaning of "this term is defined by a linked item".
- **Back-compatible read.** An entry with `entity_ref` and no `link` reads as `link: { kind: 'entity', id: entity_ref }`. One normalizer in lib, `entryLink(entry)`, is the only place that reads either field.
- **Write.** New writes set `link`, and also set `entity_ref` when `link.kind === 'entity'`, so readers older than this change keep working until every reader is on it. `entity_ref` stays valid input forever.
- **Validator.** It checks `link.kind` against the closed list and `link.id` against that kind's form (the table in §2). It rejects both `link` and `entity_ref` when they disagree. The plain-text rule for definitions is unchanged.
- `schema_version` stays 1, because the change is additive. Checked in the code: the validator doesn't reject unknown keys, but it strips them. The known-fields copy at `debateGlossary.ts:222` does this, and `GLOSSARY_PUBLIC_ENTRY_FIELDS` (`:60`) is the public allowlist. So `link` must be added to both, or every save and every public read silently drops it. A reader that hasn't been updated (an older desktop build) strips `link` and still has `entity_ref` for the entity kind. For the other kinds it shows the term without a definition, which is the §5 fallback. That's acceptable, so there's no ordering hazard inside the single feature PR.

## 4. Search (Shared Lib, then the TaxonomyServer endpoint and the ElectronMain IPC)

- **Lib (Shared Lib).** `searchLinkTargets(query, aliases, registries, { limit })` returns, per kind, rows of `{ kind, id, label, matchReason: 'exact' | 'alias' | 'similar', score }`.
  - **Ranking:** an exact match on the label or acronym first, then an exact alias, then a fuzzy match. For `entity`, the fuzzy match uses the existing embedding cosine. For the other kinds, it is token overlap only, with no new embeddings in v1.
  - **Query:** the term plus each of its aliases (Design §12: prefilled with the term, also searching its aliases). Lowercase, whole words.
  - **Shape:** at most 5 rows per kind. A registry that fails to load returns `{ kind, error }` for that group, never an empty list (Design's per-registry failure state).
- **Server.** `GET /api/link-targets/search?q=&alias=…`. It is admin-only like the glossary PUT, so anonymous callers get 403 through the existing anonymous route deny. It replaces the editor's use of `/api/entities/similar`, which stays for its other callers.
- **Desktop.** A matching IPC over the same lib function, reading the local registries.

## 5. Reading (the public glossary GET, the desktop and community items)

- **Resolver.** One lib resolver, `resolveLinkCard(link, registries)`, returns `{ kind, id, label, summary, found }`. Per kind:
  - entity: label plus description.
  - organization: name plus its one-line description.
  - vocabulary: display form, plus a definition per perspective (Design §12: list each perspective's definition).
  - lineage: the name plus its L1 and L2 category labels.
- **Public read.** The public `GET /api/community/debates/:id/glossary` and the local glossary GET return the resolved card next to the entry. A link that doesn't resolve (`found: false`) renders as the term with no definition, logs a WARN with the ref, and is never an error.
- **Security review (t/1536 surface).** Every card field above already comes from data served to anonymous readers on the web (the taxonomy, organizations, dictionary and lineage views). The resolver must not add any field that isn't already public, and it must not echo internal notes, review state or provenance. Security confirms this in the T2 review.
- **Community projection (Community).** `projectSessionGlossary` validates the new `link` with the same validator; an invalid entry is dropped whole, as today.

## 6. Editor (DebateWorkspace), per Design §12

- The radio becomes "Link to an existing item". Its search field is prefilled with the term, and results are grouped by kind, each with a badge and a match reason.
- One radio group spans all the groups, and an exact or alias match is preselected. Keyboard navigation and the 390 px layout follow the spec.
- Save writes `link`, plus `entity_ref` for the entity kind (§3).
- The reader card and the Terms section placement follow Design §12.6.

## 7. Work breakdown and order

Each step lands on the feature branch `feat/t1616-link-kinds`. It is one feature PR, because the work spans more than two owners.

1. **Debate Engine:** the `link` type, the validator, the `entryLink` normalizer, `resolveLinkCard` and the glossary layers. Readers accept `link` first.
2. **Shared Lib:** `searchLinkTargets` and the registry loaders for organizations, dictionary and lineage. Reuse any existing loaders in the code; don't add new parsers.
3. **TaxonomyServer:** the search endpoint, plus resolved cards on both glossary GETs. **ElectronMain:** the desktop IPC and local resolution. **Rosetta Stone:** the bridge methods. **Community:** projection validation. These four run in parallel after steps 1 and 2.
4. **DebateWorkspace:** the editor and the reader card, per Design §12.
5. **Reviews:**
   - Second Opinion reviews this HLD before step 1.
   - Security does the T2 review of the search route and the card fields.
   - Quality reviews every step.
   - Design stamps the built screenshots at 1280 and 390 px.

Acceptance:
- The NIST case from t/1616: a search for "NIST" from the term "National Institute of Standards and Technology" lists `org-014` under Organizations as an alias or exact match, preselected. After saving, the public GET serves an organization card for it.
- An old `entity_ref` entry still renders.
- A broken ref renders as text with a WARN.
- The anonymous search route returns 403.

## 10. Second Opinion's conditions (t/1618), accepted by the TL; these override §3-§5 where they differ

1. **§3 was wrong.** The current validator requires `entity_ref` when `kind` is `'entity'`. So an organization, vocabulary or lineage entry that has only `link` makes the whole glossary invalid to any reader that hasn't been updated: the community GET drops it after a rollback, and an older desktop refuses the file. Therefore:
   - Writing a non-entity `link` sits behind a server and desktop flag, `GLOSSARY_LINK_KINDS`, which is off by default. Every reader ships the new validator first, with the flag off. The flag goes on only once every reader, prod and the desktop builds in use, carries the new validator.
   - Rollback rule: with the flag on, a rollback to a build without the new validator needs the flag set off and the non-entity links migrated back to text terms first, by a /data-mutation script that's written and rehearsed before the flag goes on.
2. **Existence check at write time, per kind.** The PUT refuses a `link` whose id doesn't resolve in that kind's registry (approved, or proposed by this same save under §9).
3. **The card is a positive allowlist per kind**, a named list of fields and never a copy of the record. Organization and dictionary records hold internal fields. The dictionary has ONE definition string, not one per perspective, so the vocabulary card shows that single definition. That corrects Design §12.4.
4. **Lineage lookup** is case-sensitive and own-property only, an exact key in `mapping`, with no fuzzy resolve at read time; there are 237 near-duplicate names. Search may be fuzzy, but the saved ref must be an exact key.
5. **The search route uses `requireAdmin`**, not just the anonymous deny.

## 13. Second Opinion's §12 re-read (t/1618): no dissent from the PI's choice; 8 conditions, accepted by the TL, overriding §12 where they differ

1. **A rejection rule, defined.** `aliasPolicy` is a matching-mode policy (`insensitive` / `exact_case` / `stop`), not a rejection policy. So the write helper applies these rules to the term and to each alias:
   - Reject a name that's empty or only whitespace, or that the policy marks `stop`.
   - A **single-token** name is accepted only as `exact_case`, and only if it is 2 or more characters with at least one capital, an acronym or proper name such as `NIST`. It's stored with matching mode `exact_case`. A lowercase single common word is refused, with the reason "single words must be a proper name or acronym".
   - A name of more than one token is accepted with matching mode `insensitive`.
   - The reason shown to the admin is the rule's own wording (Design §12.9's error line).
2. **The idempotency key is (debate id, glossary entry id),** because entry ids are only unique within a debate.
3. **One lock covers the duplicate check across every registry and the write,** a single critical section in the lib helper.
4. **The reverse script also handles derived data and inbound links.** Before removing an entry, it lists the glossary links that point at it (every debate, local and community copy) and anything derived from the entry: entity embeddings and mention indexes if they've been rebuilt since. It refuses to remove while inbound links exist unless `--unlink`, which turns those glossary entries back into text terms. It checks the content hash before removing (Security).
5. **Records are minimal and schema-valid.** Each created record passes its registry's own schema or validator: the entity Zod schema, the organization schema, and the dictionary term schema, whose shape Comp-Linguist supplies.
6. **Vocabulary entries are `provisional`.** They're live (D-80) but carry `status: 'provisional'`, so curation (Comp-Linguist) can find and review them later. A reader treats provisional as live.
7. **Desktop-only doesn't bypass the data gates.** A desktop write changes the local ai-triad-data checkout. Those changes reach the shared data repo only through its normal data PR and gates, exactly as any other local data edit. Nothing in this feature pushes data.
8. **Security's (a) to (d) stand,** with this section.

## 12. PI decision D-80 (2026-12-08): (b), new entries go live at once. This overrides §9 and §11 where they differ

- "Also add it to <registry>" writes an **approved** entry straight into the registry: entities as `status: 'approved'`, organizations into `organizations.json` in its normal lifecycle state, and vocabulary into `dictionary/standardized/` as a full term file, not the review queue.
- There's no proposed state, no proposals files, no approval step and no "awaiting approval" UI. Design uses its §12.9 approved-at-once wording. The glossary links to the new item, which resolves everywhere like any other registry item.
- Kept from §11:
  - Lineage stays not creatable: the mapping is script-built (§11.2).
  - Creation stays desktop-only in v1 (§11.3).
  - Writes stay versioned, locked and idempotent on the glossary entry id (§11.4).
  - Registry ids are generated by the server or desktop (Security).
- **Guards that replace the review step,** because a live entry feeds claim extraction across the whole corpus:
  1. **Alias policy at write time.** A new entity's or organization's name and aliases must pass `lib/entities/aliasPolicy` (the curated rules from t/1467). A rejected alias blocks the save with its reason; it's never added silently.
  2. **Duplicate check.** An exact or alias match to an existing item in any registry refuses the add and offers to link to it instead (Design §12.9's banner).
  3. **An audit record per created entry,** in `data-writes.jsonl`: who, when, which debate, the glossary entry id and the new id. A reverse script can remove an entry by the glossary entry id; it's written and tested with the feature.
  4. **Vocabulary entries carry the provenance `coined_in_debate: <id>`** and are logged in `dictionary/coinage_log.md`. Comp-Linguist confirms the term-file shape.
- Second Opinion's §11.7 said that if the PI picks "live", it should be vocabulary only, with a re-read. The PI chose (b) for all the lists offered, which is the PI's call on product. Second Opinion re-reads §12 for safety conditions within that decision. If Second Opinion still dissents after the guards above, the dissent goes to the PI with the T2 approval, as `docs/change-tiers.md` requires.

## 11. Second Opinion's conditions on §9 (t/1618), accepted by the TL; these override §9 where they differ

1. **Proposed organization and lineage entries never go into the registry files.** "Status absent means approved" fails open for any reader that doesn't filter. Proposals live in separate files beside each registry: `organizations.proposals.json`, plus the entities and dictionary queues that already exist. Approval moves an entry from proposals into the registry.
2. **Lineage is cut from "Also add" in v1.** The lineage mapping is script-built, and an admin can't assign L1 and L2 properly. Lineage stays linkable (search and pick) but not creatable.
3. **Creating entries is desktop-only in v1.** On the web it's a write to the production corpus and needs its own T2 later. The web editor shows the checkbox disabled with its reason (Design §12.9 already has this state).
4. **Registry writes are versioned, locked and idempotent.** Each write is keyed on the glossary entry id, so a retried save creates no duplicate, and a concurrent edit is refused, not merged.
5. **A proposed item resolves only inside its own debate's glossary,** never in search for other debates nor in registry views. It's checked in the resolver, not the UI.
6. Plus the remaining conditions as listed on t/1618 (Second Opinion's §9 read), which bind as written.
7. **D-80:** Second Opinion also recommends "proposed". If the PI picks "live", it's limited to vocabulary, and Second Opinion re-reads.

## 9. Addendum (PI, 2026-12-08): pick a kind and add the term to that registry

When an admin defines a term in a debate, they pick its kind: Organization, Vocabulary, Entity, Intellectual lineage, or none. "None" is today's debate-only text term. For any other kind they may tick "Also add it to <registry>". If they do:

1. A new registry entry is created from the term, its aliases and its definition, through a lib helper per registry. Neither the server nor the desktop hand-edits the JSON.
   - Entity: a new `ent-<n>` with `status: 'proposed'`. The resolver and claim extraction already read only approved entities (`lib/entities/cli.ts`, default statuses).
   - Vocabulary: an entry in `dictionary/review_queue.json`.
   - Organization and lineage: they have no proposal state today. Each registry gets a `status` field, absent meaning approved, so the existing entries are untouched, and every reader filters on it.
2. The glossary entry gets `link: { kind, id }` to the new item at once, and readers see its card. A proposed item's card is served only inside that debate's glossary until approval. It doesn't appear in registry search for other debates, nor in any registry view.
3. Approval happens in the existing review queues (entities, dictionary). Organizations and lineage need a small admin approve action; that's in scope.
4. Where the write goes:
   - Desktop: the local data root, through the registry helpers, logged in `data-writes.jsonl`.
   - Web: the hosted data-sync path the taxonomy editor already uses for registry edits. TaxonomyServer confirms how. If there's none for these files, web creation is v2 and the web editor shows the option disabled with a reason.
5. Live or proposed: decision D-80. The default is proposed. If the PI picks "live at once", step 1 writes approved entries and step 3 falls away.

Extra owners: ServerStorage or TaxonomyServer (the web write path), Shared Lib (the registry write helpers), Comp-Linguist (the vocabulary entry shape and the coinage log), and DebateWorkspace plus Design (the kind picker and the "also add" control, an extension of §12).

## 8. Decisions recorded

- A typed `{kind, id}` link rather than more id prefixes inside `entity_ref`. It is explicit, it can be checked per kind, and the next kind needs no regex games.
- Lineage refs are the exact name, because no id exists; adding lineage ids is a data change out of scope here.
- No new embeddings for the non-entity kinds in v1; lexical matching covers acronyms and names, which is the PI's case.
