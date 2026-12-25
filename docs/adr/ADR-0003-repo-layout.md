# ADR-0003: Repository layout for the platform and its topics

**Last updated:** 2026-12-21  **Author:** Platform Architect

**Status:** Accepted (TL review t/1940#3, 2026-12-11). Amended 2026-12-21 for D-138 as re-decided and for D-208 (t/2184) · **Date:** 2026-12-11
**Deciders:** Tech Lead for the layout (t/1931#3; D-129 withdrawn from the PI). PI for what is frozen (D-127), the names (D-128), separate topics (D-130), ownership (D-131), the AI data licence (D-135), and the retired viewer and the kept Workflow Runner (D-138).
**Context ticket:** t/1931 · **Design:** `docs/design/HLD-platform-topic-separation.md`

## Context

The project is a platform for building and refining a BDI taxonomy on a topic. It is also one use
of that platform, the civic conversation about AI. The PI wants the platform to serve other
topics (t/1931).

There are three repositories today: `ai-triad-research` (code), `ai-triad-data` (taxonomy,
summaries, debates) and `ai-triad-sources` (documents). The split between code and data is
already made (`docs/data-separation-plan.md`). It is incomplete, because content that belongs to
the AI topic still lives in the code repository.

- The debater personas (soul documents) are in `lib/debate/soul-docs/` and are imported at build
  time (`lib/debate/poverInfo.ts:6-14`).
- The camp list is defined in about 28 code files. Three of them each claim to be the source of
  truth (`lib/debate/types/synthesis.ts:243`, `lib/debate/nodeIdUtils.ts:13`,
  `lib/electron-shared/povMeta.ts:13`).
- Camp colours and glyphs are in CSS and TypeScript (`taxonomy-editor/src/renderer/styles.css`,
  `CampGlyph.tsx`).
- The shared prompt templates name the AI topic in their fixed text. In TypeScript,
  `lib/debate/prompts/turn.ts:155` says "AI policy". Of the 60 files in
  `scripts/AITriad/Prompts/`, 43 mention AI or a camp by name (13 contain the literal "AI policy",
  39 the word "AI", 23 a camp name).
- No file in the data repository declares which camps exist. The set is implied by file names
  (`accelerationist.json`, `safetyist.json`, `skeptic.json`).

The delivery machinery is built around one code repository: the merge queue, the area trains,
more than 60 workflows, and per-folder ownership by role.

## Decision

### 1. `ai-triad-research` becomes the platform repository

The code repository is not split. It holds the engine, the apps, the PowerShell module, the
schemas and the prompt templates, and after the migration it holds no content that belongs to one
topic. The repository is not renamed now (see section 7).

The platform's apps are the Taxonomy Editor (`taxonomy-editor/`), the Summary Viewer
(`summary-viewer/`) and the Workflow Runner (`workflow-app/`). The PI retired the Workflow Runner
with the viewer on 2026-12-11 and kept it on 2026-12-14 (D-138, restored under t/2183), so the
separation converts it like the other two. Its owner is AI Rosetta Stone (TL, p/471#154).

### 2. A topic is a topic pack: one data repository and one sources repository

Everything that differs between topics lives in the topic's data repository. A manifest file in
that repository declares what the code hard-codes today:

| Moves into the topic pack | Stays in the platform |
|---|---|
| The camp list: ids, labels, descriptions, colours, glyphs | The BDI categories and the situations layer |
| The soul documents | The soul-document schema and loader |
| The topic's name and framing, and the worked examples used in prompts | The prompt templates, with placeholders where the topic wording goes |
| The taxonomy, edges, embeddings, dictionary, entities (already there) | The schemas for all of these |

The exact shape of the manifest is specified in the HLD. Its camp section follows the
camp-structure ADR (`ADR-0005-camp-structure.md`).

For a new topic, the sources repository sits at `sources/` inside the data repository's folder. The data repository ignores that
folder and never tracks a file in it.

### 3. The AI topic's pack is today's `ai-triad-data` and `ai-triad-sources`

Nothing inside them is renamed or moved. The manifest is added to describe what is already there,
with today's file names and node ids. The PI has frozen the AI topic's ids and data file names
for good (D-127, t/1931#9). The manifest format must therefore be able to describe the AI pack as
it stands, including per-camp file names such as `accelerationist.json`. A new topic is free to
use the default layout from the template.

### 4. A new topic starts from template repositories

One template for the data repository and one for the sources repository. The data template
carries the manifest skeleton, the folder layout and the data repository's own checks (the AI
data repository has 11 workflows of its own, for example `bdi-boundary-check` and
`node-completeness`).

### 5. A platform PowerShell module is added, and `AITriad` stays as a wrapper

The PI decided to add a platform module and keep `AITriad` as a thin wrapper whose commands keep
working (D-127). The platform module is named `RosettaStone` (TL, t/1940#3). It holds the
topic-neutral commands and takes the topic from the pack. `AITriad` keeps its name and its 260
exported names (253 functions and 7 aliases), and binds them to the AI pack. Scripts written
against `AITriad` run unchanged. The count was 256 until the PI retired two apps (D-138). He then
kept the Workflow Runner (2026-12-14, t/2183), so `Show-WorkflowRunner` and its alias `Workflow` are
back; only the viewer's launch command and alias stay gone, and a script that calls those two names no
longer runs. Publishing `RosettaStone` to the PowerShell Gallery is the PI's
decision.

The decision speaks of "the module and app". For the desktop app I read it the same way. The
installed identity (`com.berkmanklein.ai-triad.taxonomy-editor`) is left as it is, so installed
copies keep upgrading, and any new platform identity is added beside it.

### 6. Each topic has an id, and references that leave a topic carry it

The PI decided that topics are separate, with topic-qualified references so that sharing or
linking can be added later without changing ids (D-130, t/1931#10). The manifest gives each topic
a short id that never changes. The id is a lowercase slug matching
`^[a-z][a-z0-9-]{1,38}[a-z0-9]$`, checked by the manifest schema. The AI topic is `ai-policy` and
the pilot is `energy-policy` (TL, t/1940#3). Inside a topic, node ids stay as they are today
(`acc-beliefs-001`). A reference that crosses a topic's boundary is the topic id together with
the node id. Entities, organisations, the dictionary and sources belong to one topic. Nothing is
shared between topics yet.

### 7. The platform is named Rosetta Stone, and the AI topic stays AI Triad

The PI decided the names on 2026-12-11 (D-128, t/1931#11). The platform is Rosetta Stone. AI
Triad is the name of the AI topic. This matches the GitHub organisation (`AI-Rosetta-Stone`) and
the desktop window title already in use.

The PI also accepted that the design keeps the name easy to change. So the display name lives in
one branding source that the apps, the module and the documents read. Identifiers that are costly
to rename are a separate choice, made once by their owners when the work reaches them. These are
the package scope, the environment-variable prefix and the Azure resource prefix for new
deployments. The module name is already chosen (section 5). The existing `AI_TRIAD_*` variables
and `aitriad` resource names stay valid for the AI topic.

This repository is not renamed now, because local paths, worktrees, hooks, scheduled tasks and
documents embed its name. The TL revisits the question after the pilot (t/1940#3).

One thing is left open. I raised in D-128 that Rosetta Stone is also a language-learning
company's name. No trademark check has been done, and that is the PI's to weigh before the name
is used on a public product page.

### 8. A topic's repositories belong to whoever runs the topic

The PI decided on 2026-12-11 (D-131, t/1931#12) that each topic's data lives in a repository
owned by whoever runs the topic, public by default, with private allowed. Our own topics (AI
Triad, and the energy policy pilot chosen in D-133) live in the `AI-Rosetta-Stone` organisation.
A partner's topic lives in the partner's organisation.

- The template repositories are public, so a partner can create a pack without access to ours.
- The platform must read a pack it does not own. On the desktop that is a local clone. For a
  hosted deployment it is the GitHub App installed in the owner's organisation.
- A private pack must not be readable by anonymous visitors, so anonymous reading becomes a
  setting of each deployment. It is on for the AI topic today.
- Each pack carries its own licence, chosen by its owner. The PI chose CC BY 4.0 for the AI data
  repository (D-135). It covers the project's own work, and a note in the licence file says that
  third-party text quoted in the data remains its owners'. The licence files are added under
  t/1997.

## Consequences

- **Review moves with the content.** A change to a persona or to a topic's prompt wording is
  reviewed under the data repository's rules, not in code review. The data repository needs a
  schema check for the manifest and the soul documents.
- **Platform CI needs a topic that isn't AI.** CI checks out `ai-triad-data` today (`ci.yml`,
  `container.yml`, `release.yml`). To prove the platform holds no AI content, its tests need a
  small fixture pack inside the code repository.
- **The container image copies in a snapshot of the AI data**
  (`taxonomy-editor/Dockerfile:305-309`). The hosting ADR requires an image that holds no topic,
  so the snapshot is removed (t/2179). An earlier version of this ADR called it a fallback for
  GitHub outages and said the HLD moved it to each deployment's state share. No code read it, and
  no fallback is built (D-208; hosting ADR, section 3).
- **The boundary needs a guard.** Once the camp list comes from the manifest, a CI check should
  stop camp names from returning to platform code. The HLD says how.
- **Reversibility.** The decision is reversible until template repositories are created and a
  second topic uses the manifest. The one-way door is the manifest format once a pack exists
  outside our organisation, which section 8 allows. The HLD therefore gives the manifest a
  version from the start.

## Related decisions

The licence of the AI data repository, the last item that was open with the PI, is CC BY 4.0
(D-135, section 8).

Hosting was decided after this draft was first written, and changed on 2026-12-14 (D-158, which
replaces D-124). One shared site hosts the topics the PI runs, and a partner who needs isolation
gets a separate deployment of the same image. A site selects its packs from configuration. See
`ADR-0004-hosting-model.md`.

Camp structure (D-126) was decided the same day. The manifest declares two to five camps, each
with a role toward the topic's overall issue, and says whether the topic has policy actions. See
`ADR-0005-camp-structure.md`.

## Alternatives rejected

- **A new platform repository with published packages; `ai-triad-research` becomes the AI
  application.** This gives the cleanest boundary and versioned releases. It also splits CI, the
  merge queue, ownership and history, and makes many changes need two pull requests. The cost is
  high and the gain is small until outside contributors arrive.
- **One repository holding the platform and a folder per topic.** Topic data runs to gigabytes
  (`ai-triad-data` holds about 5 GB of debates alone), partners need their own ownership and
  visibility, and it would undo the code and data separation already made.
