# Which words belong to the product, the topic or the pack, and what a topic with no copy of its own shows

**Last updated:** 2026-12-22  **Author:** Design

Status: UX spec, draft 1, 2026-12-22. Owner: Design. Ticket t/2765 (A12a; parent t/2740). It unblocks the copy slices t/2758 (Shared Lib), t/2759 (Rosetta Stone) and t/2761 (TaxonomyServer). Builds on `pilot-topic-reading-only.md` (t/2588), which already settles the front page of a reading-only topic.

The sweep: an inventory of the apps' source found **53 files and 122 places** that show the product name or describe the AI topic or "three perspectives" (Platform Architect's earlier count was 41 files; the difference is mostly product-name sites). 22 places are the product's name. The other 100 describe the AI topic. None is generic wording that would be true for any topic. The inventory was a line-based search, so a string built from several lines may be missing; the build slices each re-run it for their own files.

## 1. The three classes and the rule for each

| Class | What it is | Where the words come from | Under another topic |
|---|---|---|---|
| **Product** | The app's own name and chrome: window titles, brand lines, sign-in and first-run words, "Rosetta Stone" in navigation | One constant for the product name, never a topic's data (D-128) | Unchanged |
| **Topic** | A name or count the topic already declares: its name, its camps (label, short label, description, colour), the number of camps | `topic.name`, `topic.camps`, `topic.camps.length` (the page's public topic form), through a template | The topic's own, by the template |
| **Pack copy** | Wording written about the subject: sample questions, the hero lede, how-it-works steps, voices, examples in tooltips, the topic description in help | The pack: `topic.summary` and `topic.intro` (t/2741), and slots of the wording contract for the prompts | The pack's, or the neutral wording of section 3, **never the AI topic's** |

**Two rules that matter more than any row:**

1. **A topic other than the AI topic never falls back to the AI topic's copy.** Where its pack has no copy for a field, the field shows the neutral wording of section 3 (or nothing, where stated). The AI topic's text in the code is a fallback for the AI topic only, and it logs a `WARN` once per topic and field until the AI pack carries it (t/2740's rule for the code copy).
2. **A count or a list of camps is never typed as words.** "Three camps", "all three perspectives" and "Accelerationist, Safetyist and Skeptic" become a template over the topic's camps. The count is written as a word for two to five (`two`, `three`, `four`, `five`), `both` for two ("both perspectives"), `all {number word}` otherwise ("all four perspectives"); the list is `A, B and C` in the topic's order.

## 2. The sort

Paths are under `taxonomy-editor/src/renderer/` unless stated. "Template" means class Topic; "Pack" means class Pack copy, with the neutral fallback of section 3.

### Product (stays; one constant)

| Where | Today | Decision |
|---|---|---|
| `index.html` title, `App.tsx` mobile header, `HamburgerMenu`, `toolMemory`, `placeOf`, `navConfig` label, `Toolbar` | "AI Rosetta Stone", "Rosetta Stone" | Product constant |
| Public views (`PublicPovView`, `PublicInquiryShareContent`, `PublicOpEdView`, `PublicOpEdIndexView`), `HomeSections` footer, `llmsTxt.ts` first line | "AI Triad Research" | Product constant |
| `FirstRunDialog` ("Welcome to AI Triad", "needs research data to operate"), `HelpDialog` title lines | "AI Triad", "AI Rosetta Stone Help" | Product constant |
| `server/loginPage.ts` titles | "Sign In — AI Rosetta Stone" | Product constant |
| Page titles of a tool page | `{Tool} · {Topic name} · Rosetta Stone` (`pilot-topic-reading-only.md` section 1) | Template: tool, topic, product |

**Open point, not Design's to settle: the product has two or three names on screen today** ("AI Rosetta Stone", "AI Triad Research", "AI Triad", and "Rosetta Stone" in navigation and the pilot's page titles), and two of them contain "AI", which reads wrongly on a topic that is not about AI. D-128 settled the product's name; the sites above all read from one constant once it is named, and I recommend the constant has a short form for navigation and page titles. Which words are the name is Platform Architect's and the PI's call. Summary Viewer's window title and the Workflow app's are outside this sweep.

### Topic (a template over the topic's name and camps)

| Where | Today | Becomes |
|---|---|---|
| `MainAppParts.tsx:33` | "Loading Accelerationist Perspective..." | "Loading {first camp label}..." (the camp being opened) |
| `ValidationTab` (two filters), `SearchPanel` filter | three fixed options | One option per camp (`CampOptions`, already in the shared kit) |
| `TaxonomyRefDetail` ("From Accelerationist:" etc.), `PovTagValueBasis` ("Possibly misplaced in Skeptic"), `PerspectiveProfileDialog` aria-label, `GroundingPanel` and `INodeRow` tooltips | a camp's name typed | `{camp label}` (and its manifest description for the tooltip) |
| `commonGroundPoints.ts` ("Points all three camps accept."), `CommonGroundMeta` ("All three camps"), `SynthesisSections` ("Held by all three perspectives") | the count typed | "Points {all N perspectives} accept.", "{All N perspectives}" by rule 2 |
| `wordingSimilarity.ts` (badge and tooltip), `PerspectiveStrip` heading ("Meet the three perspectives") | the count typed | "Meet the {N number word} perspectives" and the same count template |
| `navConfig` hint "Understand a question: three perspectives argue it" | the count typed | "Understand a question: {N} perspectives argue it" |
| `DebateGettingStarted` title "Argue it out across three perspectives" and body "Debates use all three perspectives by default" | the count typed | "Argue it out across {N} perspectives"; "Debates use {all N perspectives} by default" |
| `TopicCritique/constants.ts` ("POV balance: do all three perspectives (accelerationist, safetyist, skeptic)...") | count and names typed | "do {all N perspectives} ({list of camp labels})..." |
| `HelpDialog` section "The three perspectives" | typed | "The {N} perspectives", then one row per camp from the manifest's label and description |

### Pack copy (the pack supplies it; the neutral wording fills a gap)

| Where | Today | Pack field |
|---|---|---|
| `lib/electron-shared/introCopy.ts`: hero title (:109 "Three camps argue about AI..."), body (:111), lede (:73), sample question (:52), voices (one line per camp), steps (:87, :91, :98), sample questions (:116, :121), audience cards (:138, :140), "across all three camps" | AI text | `topic.intro`: `heroTitle`, `heroBody`, `sampleQuestion`, `voices` (one line per camp key), `steps` (three), `audiences` (a list). The AI pack carries today's words unchanged (Documentation's and Comp-Linguist's approved text). |
| The four getting-started screens: sample questions and the "Ask anything about AI policy & safety" line (`ChatGettingStarted`, `DebateGettingStarted`, `InquiryGettingStarted`, `OpEdGettingStarted`), `ChatTab.tsx:216`, `NewOpEdDialog` placeholder | AI text | `topic.intro.starters` (a list of question starters; each screen shows the first three) and `topic.intro.askLine` (the one line under the chat title) |
| `HelpDialog` lines about "AI policy and safety literature" and the taxonomy | AI text | `topic.summary` (one line) in the help's "About this topic" paragraph |
| `server/llmsTxt.ts` lines 10 to 12 (what the platform covers) | AI text | If a topic route serves an `/llms.txt`, it is built from `topic.name`, `topic.summary` and the camp list; the product line stays |
| `data/fallacyInfo.ts`, `epistemicTypeInfo.ts`, `rhetoricalStrategyInfo.ts`, `emotionalRegisterInfo.ts` | The **definition** is platform copy (it teaches the method and is true for any topic). The **example sentence** is about AI (frontier models, accelerationist and safetyist examples). | The definition stays in code. The example is pack copy: a slot of the wording contract (proposed name `explainerExamples`, one text per term id; Shared Lib to confirm it fits the registry). A topic without one shows the definition alone. |
| `data/promptCatalog.ts`, `prompts/research.ts`, `harvest.ts`, `chat.ts`, `analysis.ts`, `argumentNetwork.ts`, `synthesisSlice.ts` ("AI policy debate", "viewpoint on AI policy and safety") | "AI policy" typed | Not screen copy. They read `framing.domainPhrase` ("AI policy") and the wording-contract slots (t/2740), not this spec's fields. |
| `FallacyPanel.tsx:240` "Example (AI Policy)" | AI text | The same `explainerExamples` slot; the heading is "Example" with the topic name when an example is shown |

### Out of scope here

`summary-viewer` (its camp labels in `KeyPointsPane`, its prompts) is a separate desktop app with no topic binding; it stays AI-only until a topic can reach it. `workflow-app` is not part of the product's screens. Neither is a gap for any slice.

## 3. The neutral wording (a topic with no copy of its own)

Built only from `topic.name`, `topic.summary` (or, when the pack gives none, the manifest's `issue`), and the camps (count, labels, order). Where a sentence below would need an invented subject, the block is **left out**; the page never invents a question, a quotation or a claim about the subject.

| Where | Wording | If the input is missing |
|---|---|---|
| Home hero title | `{Topic name}` | (always present) |
| Home hero body | `{summary}`, shown verbatim as plain text (markdown stripped, never cut mid-sentence; the place wraps it) | the manifest `issue` (when both exist, the summary wins); if neither: `Explore {Topic name} through {N number word} perspectives: {list of camp labels}.` |
| Hero sample question and the voices block | **Omitted** | not applicable |
| Home "how it works" | 1. `Pick a question about {Topic name}.`  2. `{N Number word} perspectives answer it: {list of camp labels}.`  3. `See where they agree, where they differ, and why.` | not applicable |
| Chat title line | `Ask anything about {Topic name}` | not applicable |
| Chat, debate, inquiry and op-ed starters | Three generic prompts that name the topic, because a starter is sent to the model as the person's first message and must make sense without the screen around it: `Where do the perspectives on {Topic name} disagree most?`, `What would change each perspective's mind about {Topic name}?`, `What do {both/all N number word} perspectives on {Topic name} accept?` (op-ed screen: `Write about a claim in {Topic name} that the perspectives dispute.`) (Comp-Linguist, t/2765#3) | not applicable |
| Debate getting-started title and body | `Argue it out across {N number word} perspectives` and `Debates use {all N perspectives} by default.` (a neutral line does not promise a control) | not applicable |
| Op-ed field placeholder | `e.g. a claim in {Topic name} you want to argue` | not applicable |
| Help: topic paragraph | `{summary}` | omitted |
| Explainer examples (tooltips, fallacy and register info) | Definition only, no example | not applicable |
| `/llms.txt` for the topic | Product line, then `{Topic name}: {summary}` and `Perspectives: {list of camp labels}` | `issue` instead of `summary` |

Rules for the neutral wording: **outside two to five camps** (the schema allows two to five, but a build must not depend on that) the count is written in digits (`{N} perspectives`, `all {N} perspectives`), never a number word; sentence case; no `yet`, no `coming soon`; the number word is `two` to `five` (a topic has two to five camps) and the first word of a sentence is capitalised; a camp list is `A and B` for two, `A, B and C` for three or more.

## 4. What the reading-only front page (t/2588) already settles

`pilot-topic-reading-only.md` already decides, so this sort does not repeat them: the h1 is the topic's name and the one description line is the manifest's issue (section 2, item 1); the search card line `Finds items in the {Topic name} taxonomy...` (item 2); the camp cards from the manifest (item 3); the page for a tool the topic does not offer, with its title format `{Tool} · not offered here · {Topic name} · Rosetta Stone` (1); the empty states for missing source fields (3b). What this spec adds to that page: the product constant in its title (once named), and the number-word template wherever it counts the camps.

## 5. How the three slices use it

- **Shared Lib (t/2758):** the template helpers (`numberWord`, `allOf`, `listOf`) in `lib/topic`, tested at 2 to 5 camps; the `topic.intro` fields of section 2 in the schema and the neutral builder of section 3 as one function.
- **Rosetta Stone (t/2759):** replace the sites in the Topic and Pack rows by the helpers and fields; the AI fallbacks stay for the AI topic with the `WARN`; no non-AI topic reads AI text.
- **TaxonomyServer (t/2761):** `llms.txt`, the login page title (product constant) and any server-built text.
- **Check for each:** run the topic fixture (`orchard-trade`, three camps) and a two-camp and a five-camp fixture through the screens, and grep the rendered text for `AI`, `Accelerationist`, `Safetyist`, `Skeptic` and `three`. Anything left is a miss. Design stamps with captures of Home and one getting-started screen under a neutral topic, at 1280 and 390, light and dark.

## 6. Open points

- **Product name (section 2):** the one constant and its short form are Platform Architect's and the PI's to name; every Product row waits only on that name, not on this spec.
- The field names of `topic.intro` and the example slot are proposals; Shared Lib's schema decides them. The wording of the neutral sentences is mine; Comp-Linguist and Documentation should read section 3 before it ships, because the AI pack's approved Home words are theirs.
