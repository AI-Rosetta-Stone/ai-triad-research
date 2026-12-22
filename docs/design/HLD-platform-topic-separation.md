# HLD: Separating the platform (Rosetta Stone) from the AI topic (AI Triad)

**Last updated:** 2026-12-21  **Author:** Platform Architect

**Status:** Accepted by the Tech Lead on 2026-12-11, with amendments A1 to A4 folded in (t/1940#3); corrected for D-135 to D-138 (t/2016); amended for D-158 (t/2155); amended for the decisions and rulings of the week of 2026-12-14 (t/2184) · **Author:** Platform Architect · **Date:** 2026-12-11
**Tickets:** t/1931 (feature), t/1941 (ticket DAG) · **ADRs:** `docs/adr/ADR-0003-repo-layout.md`, `docs/adr/ADR-0004-hosting-model.md`, `docs/adr/ADR-0005-camp-structure.md`

## Problem

The project is two things in one. It is a platform for finding, growing, curating and refining a
BDI taxonomy on a topic. It is also one use of that platform, the civic conversation about AI.
The code couples the two, so the platform cannot serve another topic.

The PI wants three things (t/1931).

1. An end state in which the platform is separate from any one topic, including the changes to
   GitHub and Azure.
2. A safe, step-by-step path from today to that state, with the AI topic in production
   throughout.
3. A getting-started experience that teaches a newcomer to build a taxonomy for their own topic.

## Decisions this design rests on

| Id | Decision | Decided by |
|---|---|---|
| D-124 | Replaced by D-158 on 2026-12-14. It was one deployment per topic from one image, with a shared service as the later goal. | PI |
| D-158 | One shared site hosts the topics the PI runs, starting with energy policy. A separate deployment is only for a partner who needs its data kept apart. | PI |
| D-125 | Topics are created by the PI first, then by invited partner teams. The PI approves each hosted topic. The New Topic flow lives in the desktop app, backed by PowerShell commands. | PI |
| D-126 | A topic declares two to five camps. BDI and the situations layer are fixed. Policy actions are optional. The tool helps identify camps. The default shape is a camp for the issue, a camp against it and a skeptic camp. | PI |
| D-127 | The AI topic's ids and data file names are frozen for good. A platform module is added and `AITriad` stays as a thin wrapper. | PI |
| D-128 | The platform is named Rosetta Stone. The AI topic stays AI Triad. | PI |
| D-129 | This repository becomes the platform. AI content becomes a topic pack in the AI data repository. New topics start from template repositories. | TL |
| D-130 | Topics are separate. References that leave a topic carry the topic id. | PI |
| D-131 | A topic's data repository belongs to whoever runs the topic. Public by default, private allowed. The AI data gets a licence (chosen in D-135). | PI |
| D-132 | Partners pay for creating and growing their topic with their own key. The PI's pilot runs on project keys under a budget set after an estimate. | PI |
| D-133 | The pilot topic is energy policy, run by the PI. Religion is used as a paper check of the design. No date was set. | PI |
| D-135 | The AI data repository is licensed CC BY 4.0. A note in the licence file says that third-party text quoted in the data remains its owners'. | PI |
| D-136 | The pilot's AI spending ceiling is $100, released in two parts. The first is $30, and the rest follows a report to the PI of what that part cost. | PI |
| D-137 | The AI topic's overall issue is "The rapid development and deployment of advanced AI". Accelerationist is for it, Safetyist is against it and Skeptic is the skeptic. | PI |
| D-138 | Of two older apps, the viewer (`poviewer`) is retired and removed from the repository (t/1998), with its launch command and alias, which D-127 would otherwise have kept. The Workflow Runner (`workflow-app`) stays. The PI retired both on 2026-12-11 and re-decided on 2026-12-14 as "(c) keep one", because he uses the Workflow Runner. It was restored under t/2183. | PI |
| D-160 | The site's front page stays the AI topic, exactly as today, while energy policy is a pilot. A section on the AI Home that lists other topics, and later a list of topics as the front page, are accepted as later steps, each a new decision. | PI |
| D-161 | About $1 to $2 a month of new Azure cost is approved for hosting topics beside the AI topic: one file share, two blob containers and one alert rule, created once. | PI |
| D-195 | The site's state that cannot be rebuilt moves from the file share into the versioned blob storage the site already has. No backup resource is bought. | PI |
| D-208 | No fallback for a GitHub outage is built. The documents that described one are corrected. | PI |
| D-211 | A topic that is not public is read only by the people named in its entry, and by admins. | PI |
| D-212 | The hosted energy policy pilot offers reading only at first: browse the taxonomy, open a node with its sources, search. Each further tool is its own decision. | PI |

## What exists today

The full survey with citations is on t/1931#2. The parts that shape the design follow.

**Where the AI topic is hard-coded**

| Coupling | Evidence |
|---|---|
| The camp list has no single home | About 28 TypeScript definitions; three claim to be the source of truth (`lib/debate/types/synthesis.ts:243`, `lib/debate/nodeIdUtils.ts:13`, `lib/electron-shared/povMeta.ts:13`). 28 `ValidateSet` attributes in `scripts/AITriad/`. |
| Three camps are structural | `taxonomy/schemas/pov-taxonomy.schema.json:28,70`; `situations-taxonomy.schema.json:112`; about 38 files with objects keyed by all three camps; debates seat three. |
| Taxonomy file names are fixed | `POV_FILE_MAP` in three apps' `fileIO.ts`; `lib/debate/taxonomyLoader.ts:323`. |
| Camps are in the app's addresses | The taxonomy route is `/taxonomy/<prefix>` with the four prefixes `acc`, `saf`, `skp` and `sit` written into its pattern. The pattern and its prefix-to-tab map exist twice (`taxonomy-editor/src/renderer/routing/appRoutes.ts:241-247`, `taxonomy-editor/src/renderer/navigation/activateTool.ts:32,73`), and the rail falls back to `acc` as the default camp (`activateTool.ts:33`). The second copy arrived with the navigation memory of t/1936, after the survey. Phase 3's routing by topic has to cover both (TL, p/471#47). |
| Topic content lives in code | Personas in `lib/debate/soul-docs/`; colours in CSS; glyphs in `CampGlyph.tsx`; the AI topic named in the fixed text of prompt templates (`lib/debate/prompts/turn.ts:155` says "AI policy"; 43 of the 60 files in `scripts/AITriad/Prompts/` mention AI or a camp by name, 13 of them with the literal "AI policy"). |
| One data root per process | `AI_TRIAD_DATA_ROOT`, `.aitriad.json`; the data repository URL is a literal (`taxonomy-editor/src/main/ipc/dataRepoHandlers.ts:42`). |
| Azure serves one topic | `deploy/azure/main.bicep`: one data share, one `GITHUB_REPO`, every name contains `aitriad`. |
| The image carries AI data | A snapshot of `ai-triad-data` is copied into the image (`taxonomy-editor/Dockerfile:305-309`). The layer's comment calls it a fallback for GitHub outages, but no code reads it (t/2547). |
| CI is tied to one data repository | `ci.yml`, `container.yml`, `release.yml`, `cluster-conflicts.yml`, `sources-index.yml`, `batch-summarize.yml`. |
| AI research artefacts are tracked in this repository | `research/` (1,391 tracked files), `analyses/` (66), `evals/` (10), `taxonomy/proposals/` (10), `calibration/` (2). Part of `research/comp-linguist/` is platform code that ships in the image and runs in CI (inventory t/1957#2; ruling near the end of this document). |

**What is already neutral and can be built on**

- Code and data are in separate repositories, and the data location is configurable.
- Debate personas reach the engine through an injection point (`lib/debate/debateEngine/soulResolution.ts:23`), and `lib/debate/soul-docs/pov-tags.json` is a small manifest of camp variants.
- PowerShell prompts support `{{KEY}}` placeholders (`scripts/AITriad/Private/Get-Prompt.ps1`).
- The module finds camp files by their JSON shape at load (`AITriad.psm1`, about `:763-794`).
- The desktop app can switch its active taxonomy folder (`taxonomy-editor/src/main/fileIO.ts:250,265`).
- Users can store their own API key, and user tiers and daily caps exist (`ai/proxyTiers.ts`).
- Staging is already a second deployment of the same template with its own data repository.
- Most getting-started steps have a command today (see "Getting-started experience").

## End state

### Three things with clear edges

| Thing | What it is | Where it lives |
|---|---|---|
| **Platform** (Rosetta Stone) | The engine, the apps, the PowerShell module, the schemas, the prompt templates, CI. It holds no content of any topic. | This repository |
| **Topic pack** | Everything that differs between topics: a manifest, the taxonomy, personas, prompt wording, dictionary, entities, summaries, debates, and the source documents. | One data repository and one sources repository per topic, owned by whoever runs the topic |
| **Site** | One hosted copy of the platform, serving the packs in its list. | Azure. Our site serves the PI's topics. A partner who needs isolation gets a site of its own. A topic needs none to exist. |

The platform reads a pack through one door, the topic context. Nothing else in the platform
knows a camp's name.

### The topic manifest

A file `topic.json` at the root of the data repository declares what the code hard-codes today.
The shape below is a sketch for review. The contract is a Zod schema owned by Shared Lib, with
types inferred from it, and a JSON Schema generated from it so that PowerShell and the data
repository's CI validate the same thing (the convention of ADR-0002, decisions 2 and 3).

```json
{
  "packFormat": 1,
  "topic": {
    "id": "ai-policy",
    "name": "AI Triad",
    "issue": "The rapid development and deployment of advanced AI",
    "framing": { "domainPhrase": "AI policy", "examples": "prompts/examples.json" },
    "subtopics": ["compute governance", "labour displacement"],
    "taxonomyDir": "taxonomy/Origin"
  },
  "campsVersion": 1,
  "camps": [
    {
      "key": "accelerationist", "prefix": "acc", "label": "Accelerationist", "role": "for",
      "description": "…", "color": "#…", "glyph": "…",
      "taxonomyFile": "accelerationist.json",
      "persona": "personas/accelerationist.soul.json"
    }
  ],
  "situations": { "prefix": "sit", "file": "situations.json" },
  "modules": {
    "policyActions": { "enabled": true, "prefix": "pol", "file": "policy_actions.json" },
    "empiricalFactCheck": { "enabled": true }
  },
  "license": "CC-BY-4.0"
}
```

Points that matter:

- **`packFormat`** is a version. A platform build refuses a pack with a newer major version, reads
  the same major tolerantly, and migrates older ones at read time in one shared parser.
- **A camp has a key and a prefix** because the AI data uses both (`accelerationist` as an object
  key, `acc` in node ids) and both are frozen (D-127).
- **File names are in the manifest** so that the AI pack can be described as it stands. A new
  topic takes the default layout from the template. `topic.taxonomyDir` names the taxonomy
  directory. A camp's `taxonomyFile`, the situations `file` and `modules.policyActions.file` are
  file names inside it, not paths. An earlier version of this example showed paths.
- **The platform's own files sit beside the camp files under fixed names** (t/2202#11, t/2222).
  The manifest has no field for them, and a manifest that gives a camp, situations or policy
  file one of those names is refused. Otherwise a loader would read one file as two things. The
  names are one list in the code, `RESERVED_TAXONOMY_FILES` in `lib/topic/schema.ts`, compared
  without regard to case. On 2026-12-21 it holds 20 files and one directory:
  `edges.json`, `_archived_edges.json`, `edge_discovery_log.json`, `embeddings.json`,
  `interpretation_embeddings.json`, `entity_embeddings.json`, `lineage_categories.json`,
  `entities.json`, `entity_mentions.json`, `entity_extraction_log.json`, `organizations.json`,
  `organization_edges.json`, `organization_stance_claims.json`, `source_evidence_index.json`,
  `source_index.json`, `sources-index.json`, `similarity-cache.json`, `pov-tag-proposals.json`,
  `aggregated-cruxes.json`, `cc-to-sit-mapping.json` and the directory `synthetic`. The list in
  the code is the authority, and this copy is not kept in step with it.
- **A few of the platform's files have fixed paths outside the taxonomy directory** (ruling
  t/2172#18). They sit under the pack root and the manifest does not name them. The hosted
  server's table of them is `PACK_FIXED_PATHS` in
  `taxonomy-editor/src/server/storage/topicPackFileReaders.ts`. On 2026-12-21 it has three
  files, `conflicts/conflicts.json`, `conflicts/_conflict-clusters.json` and
  `calibration/core/lineage-enrichments.json`, and three folders, `sources`,
  `dictionary/standardized` and `dictionary/colloquial`. A pack's layout never comes from a
  machine's `.aitriad.json`. For a topic, an absent file means the pack has none, and a file that
  is present but cannot be read is an error, never an empty answer.
- **`role`** is `for`, `against`, `skeptic` or `other` (camp ADR, section 4).
- **`modules`** turns optional parts on or off. Policy actions are the first (D-126). The paper
  check against religion adds a second, empirical fact-checking (see "Paper check").
- **`topic.id` never changes.** The ids are `ai-policy` and `energy-policy` (accepted by the TL,
  t/1940#3). An id is a lowercase slug matching `^[a-z][a-z0-9-]{1,38}[a-z0-9]$`, checked by the
  manifest schema, and frozen once written.

### The platform's code

| Part | End state |
|---|---|
| **Topic context** | A new `lib/topic/` (Shared Lib): the manifest schema, a loader, and a `TopicContext` object (id, camps, lookups by key and prefix, file locations, modules). Every camp list, colour map, file map and id check in the platform derives from it. Code receives the context as an argument, or reads it from the provider in a component, and no module holds one. The one scoped exception is a renderer document's binding of its own topic (hosting ADR, section 4, condition 1). |
| **Engine** (`lib/debate`) | Takes a `TopicContext` as an argument. Seats one debater per declared camp. Personas come from the pack through the existing resolver. |
| **Prompts** | Templates stay in the platform. The topic's wording (domain phrase, camp descriptions, worked examples, reframing prompts) is filled in from the pack. Role-based wording replaces camp-name wording, for example the skeptic's duty to reframe. |
| **Schemas** | Camp enums become patterns, and code validates ids and interpretations against the manifest. BDI categories stay as enums. |
| **Apps** | Colours and glyphs come from the manifest at run time. Screens with three fixed columns lay out one column per camp. The desktop app can open any pack folder and switch between packs. A switch clears each tool's remembered state (the rail navigation memory of t/1934), so nothing from one pack shows in another. |
| **PowerShell** | A platform module, `RosettaStone`, holds the topic-neutral commands and reads the same manifest. `AITriad` remains, with its 254 exported names (247 functions and 7 aliases, from `tests/baselines/module-surface.json`), as a wrapper bound to the AI pack. The count was 256 before the viewer's launch command and alias were removed (D-138). Camp `ValidateSet` lists become dynamic completers fed by the manifest. |
| **Boundary guard** | A lint rule (TypeScript, beside the existing rules in `lib/eslint-rules/`) and a script check (PowerShell) fail a change that adds a camp name to platform code. It starts as a count that may only go down and becomes blocking when the count reaches zero. |
| **Fixture packs** | Two small packs inside this repository for tests: one with three camps and one with five, no policy actions. Platform CI runs on them and no longer needs the AI data. |

### GitHub

| Area | Today | End state |
|---|---|---|
| Platform repository | `ai-triad-research` | The same repository, not renamed. Local paths, worktrees, hooks, scheduled tasks and documents embed the name. The TL revisits this after the pilot. |
| AI pack | `ai-triad-data`, `ai-triad-sources`, `ai-triad-data-staging` | The same repositories, unchanged, plus `topic.json` and a `personas/` folder. Licensed CC BY 4.0 (D-135). |
| Templates | none | `topic-data-template` and `topic-sources-template`, public, in `AI-Rosetta-Stone`. |
| Pilot pack | none | `energy-policy-data` and `energy-policy-sources` in `AI-Rosetta-Stone`. |
| Partner packs | none | In the partner's own organisation, made from the templates. |
| Platform CI | Checks out the AI data | Unit and integration tests run on the fixture packs. A separate required job, "AI pack compatibility", checks out the AI data and runs the parity tests. |
| Pack CI | 11 workflows copied into `ai-triad-data` | The checks become reusable workflows published from this repository. A pack repository calls them at a pinned version, so a fix reaches every pack without copying files. |
| Jobs that write pack data | `cluster-conflicts`, `sources-index`, `batch-summarize` run here against the AI data | The jobs take the pack as an input. For a partner pack they run in the partner's repository with the partner's secrets, which keeps the spend with the partner (D-132). |
| Releases | Desktop installers, the container image, the `AITriad` module | The same, plus the `RosettaStone` module. The image name `ghcr.io/ai-rosetta-stone/taxonomy-editor` is already neutral and stays. |

Creating repositories, changing repository settings and publishing a new module to the PowerShell
Gallery are the PI's decisions. Each becomes a decision item when its step is reached.

### Azure

Our hosted topics share one site, the present AI production deployment (hosting ADR). The
template is not split now.

| What | Shared site | A partner's separate deployment (not built now) |
|---|---|---|
| Container app, identity, sign-in configuration, Key Vault for users' stored keys | One, as today | Its own |
| Data and state file shares, blob containers | The AI topic keeps its present ones and its present layout. Other topics are stored beside it, never inside it: one more file share, where each topic has its own root under `/mnt/topics/<id>/`, and two more blob containers, one for data private to a person and one for data already published, with names `<kind>/<topicId>/...`. These are created once, for production and for staging, and not per topic (hosting ADR, condition 2; D-161). | Its own storage account |
| What a topic's root on the share holds | Only what can be rebuilt. A pack's source is always a git repository, and nothing that cannot be rebuilt is kept in a topic's state directory (t/2182, precondition 14). | The same |
| Site state that cannot be rebuilt (authorized users, admin and role lists, feature flags, runtime configuration, audit records) | Moves, store by store, from the state file share to versioned blobs under `site-state/` in the existing user-content container. No new resource (D-195, `docs/design/site-state-to-blob.md`). | Its own |
| Fallback for a GitHub outage | None. The image's snapshot was read by nothing and is removed (t/2179), and no per-topic snapshot replaces it (D-208). | None |
| Settings | The list of topics and the default topic, as one environment setting on the revision. Each entry holds the topic's id, its roots, its pack repository, whether it can be read without signing in, who may read it if not (D-211), which tools it offers beyond reading (D-212), and whether its derived files must exist for it to report ready. The key-pool caps stay site-wide. | One topic |
| Container Apps environment, Log Analytics, Application Insights, monitoring, the budget | Shared | Shared with ours |

**Cost.** The budget in the template is $30 a month (`monthlyBudgetUsd`,
`deploy/azure/main.bicep:2075`). The actual bill is about five times that: $191, $169 and $143
for September to November 2026 (DeployAzure, t/1975#2). Compute is 93% of it, because the
production app is kept running most of the day. A topic added to the shared site costs its
storage. The share, the two containers and the alert rule for topics other than the AI topic are
created once, and the PI approved them at about $1 to $2 a month (D-161), most of which is the
alert rule. DeployAzure's estimate is that a second topic of the AI topic's size needs no more
memory, and that one about four times larger would need roughly $3 a month more, asked for
separately. A separate deployment costs about $0.20 to $0.70 a
month idle, $2 to $10 with light use, and $40 to $118 if a replica stays up all day. Each one is
the PI's spend decision.

The choices below follow the TL's rulings (t/1940#3, t/1931#26, t/2155#3):

- **The server meets the six conditions of the hosting ADR** before a second topic is served in
  production. Enforcement of per-topic admin rights is the one part that may wait.
- **One staging deployment serves the platform.** It runs the AI staging pack and a fixture
  pack, so two topics are served together on staging before they are in production.
- **Rollout order is staging, then production.** Each has its own smoke test and automatic
  rollback.
- **The AI snapshot leaves the image, and nothing replaces it.** An earlier version of this
  document called the snapshot a working fallback and planned one per pack on the state share.
  No code ever read it (t/2547). The Tech Lead amended his ruling (p/471#271), and the PI decided
  that no fallback for a GitHub outage is built (D-208). The image carries only a fixture pack
  for smoke tests. The Dockerfile change is Rosetta Stone's and the workflow steps are DevOps
  Lead's (t/2179).
- **A topic is named by a path prefix**, and addresses without one belong to the AI topic, so
  no existing address changes. A prefix that names no topic of the site gets a 404. No sign-in
  address is added for a topic.
- **Each route says whether it serves a topic's own data.** Every route has one class in one
  table: it answers from the request's topic, it is the same for every topic, or it still reads
  the default topic's data. A request under another topic to a route of the third kind is
  refused, so the default topic's data is never served at another topic's address (hosting ADR,
  section 8).
- **A hosted pilot topic offers reading only** (D-212). The entry's `tools` field says what else
  a topic offers, and each tool is added by its own decision. A topic that is not public is read
  only by the people its entry names, and by admins (D-211).
- **A partner's separate deployment keeps its own identity, storage account and Key Vault.** The
  template is split, and AI production adopted with a what-if that reports no change, when the
  PI approves the first one.

Things only the PI can do for a new topic on the shared site, each a decision item when
reached: approve hosting it, and install the GitHub App for the pack's repository. What the
site's root shows is decided (D-160). A separate deployment adds its cost and its address at the
sign-in providers.

### What stays the same for the AI topic

| Invariant | How it is checked |
|---|---|
| Node ids, data file names and data content | The data repository's existing checks; the manifest only describes them |
| Every prompt sent for the AI topic | Parity test: rendered prompts equal today's, character for character |
| `AITriad` command names and outputs | Snapshot tests of command output on the AI pack |
| The hosted address, sign-in and users' data | What-if shows no change; existing smoke and persona tests |
| Installed desktop apps keep upgrading | The app identity is unchanged |

## Getting-started experience

The audience is the PI first, then invited partner teams (D-125). The experience has three parts
that share one design: a guided New Topic flow in the desktop app, a set of PowerShell commands
that do the same steps, and a written tutorial that follows the energy policy pilot as its
worked example.

The flow is a sequence of stages. Each stage ends with something a person approves, and each
writes its result into the pack, so the work can stop and resume.

| Stage | What the person does | What the tool does | Exists today? |
|---|---|---|---|
| 1. Frame the topic | States the overall issue in one sentence, and what is in and out of scope | Critiques the statement and suggests sharper wording | Partly: the debate topic critique and Topic Scope (`lib/debate/topicPipeline.ts`) |
| 2. Pick key sub-topics | Picks five to eight from a suggested list | Proposes sub-topics and the main tensions within the issue | New |
| 3. Set the camps | Edits and accepts the proposed camps | Proposes camps on the for, against and skeptic template, each with a description, typical proponents and key texts | New |
| 4. Seed the BDI | Reviews a first set of beliefs, desires and intentions per camp, and a first set of situations | Drafts them. Every seed node is marked as unsourced until a document supports it. | Partly: `Invoke-TaxonomyProposal`, `Find-SituationCandidates` |
| 5. Draft the personas | Reads each camp's persona and adjusts it | Drafts a soul document per camp, then runs one short debate so the person can hear the voices | New drafting; the debate exists |
| 6. Find and pick documents | Chooses documents to ingest, guided by a coverage grid of camps against sub-topics | Suggests search queries and sources for the thin cells, ingests, summarises, and proposes taxonomy changes to accept or reject | Mostly: `Get-IngestionPriority`, `Find-AITSource`, `Import-AITriadDocument`, `Invoke-POVSummary`, `Approve-TaxonomyProposal` |
| 7. Review the camps | Looks at how documents and nodes spread over the camps and decides whether the camps still fit | Shows the stage 6 measures per camp and sub-topic and the concepts that fit no node. It suggests no change to the camps (D-156). | Mostly: the stage 6 coverage grid |
| 8. Debate to improve the BDI | Picks debate topics from a ranked list and reviews what each debate adds | Proposes topics where a debate will teach the most, runs the debate, and harvests new and refined nodes | Mostly: `Find-Conflict`, `Export-AggregatedCruxes`, `Invoke-AITDebate`, `Show-DebateHarvest` |
| 9. Share or host | Pushes the pack to GitHub; asks for hosting | Checks the pack; hosting needs the PI's approval | Partly |

**What the experience teaches at each stage**

- **Stage 3, camps.** A camp is a coherent worldview, and a sub-topic is a subject. People new to
  the method confuse the two. The flow shows the same sub-topic seen from each camp to make the
  difference concrete.
- **Stage 4, seeds.** Seed nodes are the tool's guesses. The flow keeps them visibly apart from
  sourced nodes and reports the sourced share, so nobody mistakes a generated taxonomy for a
  researched one.
- **Stage 6, documents.** Start with ten to fifteen documents per camp, and prefer texts in which
  a camp states its own position. The coverage grid shows which camp and sub-topic cells are
  thin, and that drives what to look for next.
- **Stage 8, when to debate.** Debates pay off once each camp has enough sourced nodes to argue
  from. The flow holds the stage back until a health check passes (`Get-TaxonomyHealth`).
- **Stage 8, which topics.** The ranked list draws on four signals: conflicts and cruxes between
  camps, situations whose interpretations are thin or far apart, nodes that much depends on and
  little supports, and cells of the coverage grid that documents have not filled.
- **Stage 8, when to stop.** The flow tracks how much each debate adds. When new and refined
  nodes per debate fall off, it says so.

A "Topic Home" page shows where the topic stands on these measures and names the next best
action. The same page works for the AI topic, which gives the existing users something new.

The thresholds above (ten to fifteen documents, the health check's values) are starting values.
The pilot measures them.

The flow is user-facing, so its screens need Design's approval, and its direction is the PI's.
The first deliverable of this workstream is a UX spec for Design and the PI, before any build.

## Migration

### Principles

1. **The AI topic is the reference pack.** Every step is proved by showing that the AI topic
   behaves as it did.
2. **Add first, switch second, remove last.** New paths arrive beside old ones, behind a fallback
   that logs a `WARN` when taken. Old paths are removed only after the new ones have run in
   production.
3. **Interfaces first.** The manifest schema and the `TopicContext` shape are reviewed as a design
   comment before consumers start (`docs/tl-decomposition-rules.md`).
4. **Owners implement the behaviour-preserving steps, and RefactorerComplex gates each slice.**
   Characterisation tests come first, and the mutation gate runs in CI (t/1928). Phase 2 was
   done this way, while Refactorer was paused (D-89, t/1576#18). In phase 3 the
   behaviour-preserving slices on the pilot's path are implemented by RefactorerComplex at
   feature priority and reviewed by the owner (TL, t/1945#17), under the refactoring exception of
   `docs/ownership-exceptions.md`.
5. **Desktop before Azure.** A second topic is proved on the PI's machine before any hosted
   resource changes.

### Phases

| Phase | What happens | Proof it is safe | How to undo |
|---|---|---|---|
| **0. Safety net** | Capture AI baselines: rendered prompts, taxonomy load, key API responses, key command outputs. Record `BEHAVIOUR_REVISION` (`lib/debate/calibrationLogger/behaviourRevision.generated.ts`) and the calibration baselines, so the debate-quality check in phase 8 has a "before". Add the boundary guard in counting mode. Inventory the AI research artefacts tracked here. Review the manifest schema. | Baselines are green on `main` before any change | Nothing to undo |
| **1. Manifest for the AI pack** | Add `topic.json` to the AI data and staging data repositories. Add `lib/topic` and the PowerShell reader. If a pack has no manifest, the platform uses a built-in AI default and logs a `WARN`. | A test shows the manifest yields the same camp list, prefixes and file names as the code | Delete the file; the default applies |
| **2. One source of truth** | Replace the 28 TypeScript definitions and the 28 `ValidateSet` lists with reads from the topic context. Still three camps. Each owner does its area in slices, through its area train. | RefactorerComplex gates each slice (characterisation tests first, mutation gate in CI); baselines unchanged; the guard's count falls | Revert the slice |
| **3 A. The pack can supply the content** | Prompt wording, personas, colours, glyphs and intro copy can be read from the pack. The AI topic's copy in the code stays as a fallback that logs a `WARN`, for the built-in AI topic only; another topic that lacks a required file gets an error, never the AI topic's content. Interfaces first (t/2740): the wording contract, the persona resolver, the form of stored records with a value per camp (ADR-0005, section 7), prompt rendering in PowerShell, and the colour rule. | Prompt parity for the AI topic, character for character; the same prompt rendered for a fixture pack holds no AI wording; one engine-level run of a fixture pack with other camps (t/2779); a counter for the files the three camp-literal counters do not read (t/2747) | Switch back to the fallback |
| **3 B. The in-code copy goes** | After 3 A and a soak in production: two releases and seven days with no fallback `WARN` (TL, t/1945#17). The fallbacks are removed, the built-in AI manifest is removed or moved, and the guard blocks. For PowerShell it blocks on `scripts/RosettaStone/`; `scripts/AITriad/` may only fall, and its remainder closes with phase 7. | The guard's counts at zero; visual comparison of the apps | Revert the removal change |
| **4 A. Two packs in one process** | The test that loads two fixture packs in one process, at the library level: camps, prefixes, file map and loaded taxonomy (t/2202). It needs nothing from phase 3. | The two-pack test passes | Revert the test |
| **4 B. Platform stands alone** | After phase 3 A. Platform CI runs on the fixture packs. The AI checks become the separate "AI pack compatibility" job. Personas join the two-pack test. | Both jobs green | Revert the CI change |
| **5. New Topic on the desktop** | Template repositories, the pack-creation command, the desktop app's pack switcher, and stages 1 to 6 of the flow. The PI creates the energy policy pack locally. | The pilot pack loads; the AI pack still passes compatibility | The feature is additive and can stay behind a flag |
| **6. Several topics on one site** | The server resolves the topic for each request. Stored data, caches and log lines are keyed by topic, and abuse limits stay site-wide. Each pack is synced from its own repository. Role records name their topic. The unread AI snapshot leaves the image. Staging serves two topics. Then energy policy is added to the production site's list. | With one topic configured, the AI baselines and the existing smoke and persona tests are unchanged. The two-topic server test passes. Staging serves two topics first. | Remove energy policy from the site's list, and the site serves the AI topic alone. Each server slice is reverted like any other. No stored AI data moves, so there is nothing to move back. |
| **7. Module split** | Add the platform module. `AITriad` becomes the wrapper. | Command output snapshots unchanged | Revert; the wrapper is the same module as before |
| **8. Variable camp count** | Schemas, debate seating and screens accept two to five camps. | Fixture packs with two and five camps; AI parity still holds; a debate-quality check on the AI topic | Revert; no pack depends on it until one declares a count other than three |
| **9. Camp identification (parked)** | Parked by the PI's decision D-156 (2026-12-11): the flow does not discover camps automatically, and stage 7 is a review the person does. The study that was run is recorded on t/1980. | None; nothing is built | Reopened only by a new decision of the PI |

Phases 0 to 4 are the separation. They change no behaviour for anyone. Phases 5 to 7 deliver the
second topic. Phase 8 widens what a topic can be. Phase 9 is parked (D-156). Phase 7 can run beside phases 2
and 3.

Phase 3 was split in two on 2026-12-22 (TL, t/1945#17), as phase 4 was before it. Phases 4 B
and 5, and with them the phase 6 gate, wait on 3 A only. 3 B needs a soak in production and
nothing the pilot uses depends on it.

Phase 0 and the manifest interface of phase 1 start now, at normal priority behind current PI
requests. No work on Azure starts before phase 5 has the pilot pack working on the desktop
(TL, t/1940#3). The server work of phase 6 may start once phase 4 A passes, because
it changes no Azure resource and is proved with one topic configured (TL, p/471#181). Energy policy is added to
the production site only after phase 5 and after conditions 1 to 4 and 6 of the hosting ADR are
met (TL, t/2155#3).

Phase 6 is the shared site of D-158. The template split and a partner's separate deployment are
not a phase. They are planned when the PI approves the first one. The Tech Lead sized phase 6 at
about 30 changes over three to four weeks after phase 4 A, which depends on the debate
library's phase 2 slices (#6894). The pace is set by the T2 review rounds (t/2155#7).

### Who decides each step

| Step | Tier or decision | Decider |
|---|---|---|
| Writing `topic.json` and `personas/` into the AI data repository | T1 under the data-mutation playbook, with a freeze record. It is additive: no existing record changes, and the platform falls back without it. | TL's go |
| Loosening the schemas' camp enums | T1 schema change. A test must show that the manifest check is at least as strict as the enum it replaces, for the AI pack. | TL |
| Making the boundary guard blocking | T1 gate change, under the gate-signal-integrity rules. Branch protection does not change. | TL's gate review |
| Removing the in-code fallbacks | T1 | Owners and the TL |
| New repositories, repository settings, GitHub App installation | PI-only | PI |
| The multi-topic server change | T2, with a Second Opinion round. Security reviews data isolation and per-topic roles. | TL |
| Adding energy policy to the production site | Production configuration change | The TL approves the deploy (D-92). The PI approves hosting the topic (D-125). |
| A partner's separate deployment, and the template split it needs | Production deploy and new spend | The TL approves the deploy. The PI approves the spend. |
| Publishing a new module to the PowerShell Gallery | Accounts and credentials | PI |
| AI spend for the pilot and for the debate-quality check | Spend | For the pilot, the PI's ceiling of $100 in two parts (D-136). For other experiments, the TL up to $10 each and the PI above that. |
| The UX of the New Topic flow | Product and UX direction | PI, with Design |
| Conclusions from the camp-identification study | Research claims | PI |

## Component impact and ownership

Owners are from `resolve-owner` and `docs/ownership-exceptions.md`.

| Component | Owner | Change |
|---|---|---|
| `lib/topic/` (new), `lib/schema/`, `lib/electron-shared/`, `taxonomy/schemas/` | Shared Lib | Manifest schema, loader, topic context; camp metadata derived from it; camp enums in the JSON schemas become patterns |
| `lib/debate/` (engine, prompts, soul documents) | Debate Engine | Engine takes a topic context; prompts take topic wording; personas load from the pack |
| `taxonomy-editor/src/server/` | TaxonomyServer, who leads phase 6's server work (TL, t/2155#3), with ServerStorage for the storage paths | The topic resolved for each request and passed to every handler; storage, caches and logs keyed by topic; abuse limits site-wide with the topic in their reporting; a sync per pack; failure and readiness per topic; role records that name their topic; camp validation from the manifest |
| `taxonomy-editor/src/main/` | ElectronMain | Pack switcher; file map from the manifest; data repository URL from settings |
| `taxonomy-editor/` renderer, `taxonomy-editor/Dockerfile` | Rosetta Stone (the role) | Colours and glyphs from the manifest; per-camp columns; New Topic flow and Topic Home; snapshot out of the image |
| `summary-viewer/` | Summary Viewer | Camp maps from the manifest |
| `workflow-app/` | AI Rosetta Stone (TL, p/471#154) | The camp list, the taxonomy file map and the data location from the topic context (phase 2, t/2196, landed in #7281). The displayed name from the pack's `topic.name` (phase 3, t/2197). The product name and install identity stay, so the settings of the person who uses the app are not stranded. |
| `docs/` | AI Rosetta Stone (documentation owner); the author lands design documents and ADRs | This HLD and ADR-0003 to ADR-0005 |
| `scripts/AITriad/` | PowerShell | Manifest reader, dynamic completers, prompt placeholders, the `RosettaStone` module and the `AITriad` wrapper |
| `deploy/azure/` | DeployAzure | Settings for the list of topics and the default topic; the share and the two blob containers for topics other than the AI topic, created once, with their alert rule (D-161); the version-retention rule and the phase setting for the site state that moves to blob (D-195); staging with two topics. The template split waits for a partner's separate deployment. |
| `.github/workflows/` | DevOps & Release (Docker and Azure for their rows) | Fixture-pack CI, compatibility job, reusable pack workflows, pack as an input |
| Data repository CI | DevOps Lead | Manifest check; move to reusable workflows |
| Gate on behaviour-preserving slices in any folder | RefactorerComplex gates; the owner implements. In phase 3 A, RefactorerComplex also implements the slices on the pilot's path and the owner reviews (t/1945#17). | Phase 2 in the main: characterisation tests first, mutation gate in CI (t/1928) |
| Camp-identification method | Comp Linguist | Phase 9, parked (D-156) |
| Screens and flow | Design | UX spec review and approval |

## Ticket DAG

The tickets are the children of t/1931, created under t/1941. There is one feature parent per
phase. Each child names its owner, its acceptance criteria, what blocks it and a `Lands in:` line,
following `docs/tl-decomposition-rules.md`. The tickets are the record of the plan from here on,
and this section is not kept in step with them.

## Paper check against religion

D-133 asks that the design be checked on paper against the topic that differs most.

| Question | Finding | Effect on the design |
|---|---|---|
| Is there one overall issue? | "Religion" is a domain with many issues. A topic needs one, for example the place of religion in public schooling. | Stage 1 of the flow steers the person toward an issue. A domain becomes several topics. |
| Do the three roles fit? | For an issue, often yes. If the camps are traditions, the roles do not fit, and there may be more than five. | The `other` role and the five-camp limit stay. The flow explains that a camp is a position on the issue. |
| Are there policy actions? | Often none. | Already optional (D-126). |
| Can claims be checked against evidence? | Many beliefs are doctrinal. The fact-checking stage assumes a claim can be verified. | A second module switch, `empiricalFactCheck`, so a topic can turn that stage off. |
| Do situations work? | Yes. Contested concepts such as secularism or religious liberty are read differently by each camp. | None. |
| Is the content sensitive? | More than AI policy. | Private packs and the anonymous-reading setting (D-131) cover it. Moderation is not designed here. |

The check adds one thing to the design, the fact-check switch. It also confirms that phase 8 is
needed before a topic of this kind, and that the pilot does not need it.

## Cost of the pilot

D-132 asked for an estimate before the PI set a budget for the energy policy pilot. This one is
rough. It multiplies costs measured on the AI topic, taken from the spend ledger (t/1050), by the
size of a modest pilot: 100 documents, a taxonomy of about 150 nodes and 30 debates. No money was
spent to produce it.

| Work | Measured on the AI topic | Pilot quantity | Estimate |
|---|---|---|---|
| Summarising documents | $0.038 per document (t/1050#19; 57 documents, $2.18, gemini-3.5-flash-lite) | 100 documents | about $4 |
| Enriching taxonomy nodes | $0.0155 per node (t/1050#90; 120 nodes, $1.86) | 150 nodes | about $2 |
| Debates | $0.093 per short debate of about 46 calls (t/1050#87). Full scripted debates make 142 to 190 calls, and their captured prompts suggest $0.30 to $0.90 each. That upper figure is inferred, not measured. | 30 debates | $3 to $27 |
| Setting up the topic (stages 1 to 5 of the flow) | Not measured; the prompts do not exist yet. A few dozen calls. | once | under $2, assumed |
| Entities, glossary, edges | $0.008 per node and $0.017 per debate where measured (t/1050#196, #162); edge discovery not measured | | under $3, assumed |
| **Pilot estimate** (no stage needs extracted claims since D-156) | | | **about $11 to $38** |
| Claim extraction with its judge, if a topic's owner asks for it | $0.31 per document (t/1050#153; $0.18 for extraction alone) | 100 documents | about $31 |
| **Total with claim extraction** | | | **about $42 to $69** |

What the table does not cover:

- **Claim extraction dominates where it is used.** No stage of the flow needs extracted claims since
  D-156 (stage 7 is a review the person does), so the pilot does not pay for it. A topic whose owner
  wants claim-level analysis does.
- **Estimates have run over before.** The same ledger records one extraction wave about 38% over
  its estimate (t/1050#153). The background research also reported a job at 3.5 times its
  estimate because a model billed its thinking as output (t/1050#212); I did not re-read that
  line.
- **Prices are the registry's** (`ai-models.json`, updated 2026-10-05), for the paid key. Work
  that fits in the free-tier pool costs nothing but is rate-limited.
- **Azure is separate.** A topic on the shared site costs its storage, which DeployAzure
  estimates at well under $0.10 a month for a topic (D-161, see "Azure").

The PI set the ceiling at $100, released in two parts (D-136). The first $30 pays for the setup,
the first 30 documents and 5 debates. The rest is released after the PI has seen a report of
what the first part cost.

## Prior art

These are from my own knowledge of the tools. I did not look them up for this document, so treat
the list as orientation.

- **Deployment stamps and pooled tenancy** (Azure Architecture Center) are the two ends of the
  choice. D-124 chose stamps. D-158 chose a pooled site for the PI's own topics and keeps a stamp
  for a partner who needs isolation.
- **Engines with content packs** (game engines and their mods, static site generators and their
  content repositories, WordPress and its themes) keep a versioned manifest in the content, test
  the engine against a reference pack, and never let content reach into engine internals. The
  manifest's `packFormat`, the fixture packs and the boundary guard follow that practice.
- **Extracting a platform from a running product** is usually done by the strangler approach and
  by branching behind an abstraction: put one interface in front of the old code, move callers to
  it, then replace what is behind it. Phases 1 to 3 are that sequence.

## Non-goals

- A partner's separate deployment and the Azure template split. They are designed (hosting ADR,
  section 2) and built when the PI approves the first one.
- A page that lists all topics. Whether the site gets one is the PI's decision.
- Sharing entities, sources or vocabulary between topics, and links between topics (D-130).
- Public self-service: sign-up, billing, moderation (D-125).
- Changing BDI or the situations layer (D-126).
- Renaming AI ids, files, commands or Azure resources (D-127).
- A custom domain, or any public product page.

## Risks and mitigations

| Risk | Mitigation |
|---|---|
| A prompt for the AI topic changes by accident and debate quality shifts | Character-for-character prompt parity is a required check from phase 0 to the end |
| The refactor in phase 2 is wide (hundreds of files) and collides with other work | Each owner works in slices through its area train; RefactorerComplex gates each slice; the guard's count shows progress |
| Personas move to the data repository and a desktop user has old data | The in-code fallback with a `WARN` stays until removal, and the app reports a pack that is too old |
| Once phase 2 reads the AI pack's `topic.json` live, the file in the data repository is invalid, or differs from what the platform's tests pin | On the main ref, an invalid file at a cold start makes the loader serve the built-in AI manifest and report an ERROR (t/2054). A scheduled job compares the production file with the built-in field by field, and the licence is the only difference it allows (t/2055, t/2056). Until phase 3 removes the built-in, a change to the pack's manifest changes the built-in in the same release (TL, t/1944#3). Making the data repository's own manifest check a required one is the PI's decision and is raised with phase 3. |
| A request for one topic reads or writes another topic's data | The topic is resolved once for each request and passed in. Storage paths are built from it through one containment check. The two-topic server test is a required check. Security reviews the change. |
| The multi-topic change alters the AI topic's behaviour | Every slice is proved with one topic configured against the AI baselines. The AI topic keeps its addresses and its storage layout. |
| One topic's fault takes the site down for the others | Failure and readiness are per topic. An invalid manifest gives that topic's error only. |
| The manifest format is wrong and packs outside our organisation depend on it | `packFormat` versioning and one shared parser; no partner pack before the pilot has exercised the format |
| Camp names creep back into platform code | The boundary guard, blocking once the count is zero |
| Generated seed taxonomies are mistaken for research | Seed nodes are marked and counted apart; the sourced share is always shown |
| Embedding clustering finds sub-topics and is taken for camps | The flow derives camps from no analysis of the documents (D-156): the tool drafts candidates from the issue and the sub-topics, and the person names and reviews them. The clustering helper keeps its present use, thematic grouping and coverage gaps |
| The work competes with current work for the same owners | Phases 0 to 4 are small slices that fit the trains; the TL sequences them against the roadmap |

## Tech Lead rulings on the review (t/1940#3)

| Question | Ruling |
|---|---|
| Topic ids | `ai-policy` and `energy-policy`, lowercase slugs checked by the manifest schema, frozen once written |
| Tiers | The manifest write, the schema loosening and the blocking guard are each T1, as set out under "Who decides each step" |
| Paths no role claims | `taxonomy/schemas/` to Shared Lib. `docs/` to AI Rosetta Stone, with design documents and ADRs landed by their author. The two apps that no role claimed were to go to Rosetta Stone if still used. The PI retired the viewer and kept the Workflow Runner (D-138), and `workflow-app/` belongs to AI Rosetta Stone (TL, p/471#154). |
| Storage and Key Vault | One of each for a partner's separate deployment. The shared site keeps its present ones, with data kept apart per topic (t/1931#26). Other topics are stored beside the AI topic, never inside it (t/1951#8 and #10). |
| Fallback snapshot | Amended on 2026-12-17 (p/471#271). The ruling was one snapshot per topic on the site's state share. The image's snapshot was read by nothing, so it is removed and no per-topic snapshot is built. The PI then decided that no fallback for a GitHub outage is built (D-208). |
| Names | The module is `RosettaStone`. Publishing it to the Gallery is the PI's decision. This repository is not renamed now. |
| The role named "Rosetta Stone" | Noted. The TL tells the PI, who renames roles if wanted. |
| Sequencing | Phase 0 and the phase 1 interface start now. The Platform Architect coordinates and the owners build. Phases 2 and 3 go slice by slice through the area trains. No Azure work before phase 5 works on the desktop. Phase 6's server work may start once phase 4 A, the two-pack test, passes (t/2155#3, p/471#181). |

## Tech Lead ruling on the research artefacts (t/1957#3)

The inventory (t/1957#2) found that `research/comp-linguist/` is not only studies.

| Path | Ruling |
|---|---|
| `research/comp-linguist/scripts/`, `tools/`, `configs/`, `docs/` and the `embedding-drift-gate` | Platform code, a gate and specification. One script ships in the container image and several run in CI. They are inside the boundary count and the camp-literal guard, with their own count for the Python (t/1977). Moving them out of `research/` is deferred until phase 3 shows whether the path is in the way. |
| The rest of `research/`, and `analyses/` | Studies of the AI topic, outside the boundary count |
| `evals/` | Stays, and joins the AI pack compatibility job in phase 4 B |
| `taxonomy/proposals/` | Moves to the AI pack, after PowerShell confirms where `Invoke-TaxonomyProposal` writes by default (t/1978) |
| `calibration/` | Debate Engine says whether the two tracked log files are live (t/1979). If not, they move with the proposals. |

## Open questions

None. The PI answered both questions this section held on 2026-12-11. Of the two apps that no
role claimed, the viewer is retired (t/1998) and the Workflow Runner stays (D-138 as re-decided
on 2026-12-14, t/2183). The AI topic's overall issue and the roles of its three
camps are confirmed as the manifest example above states them (D-137, ADR-0005, section 4).
