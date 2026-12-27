# UX Specs Index

**Last updated:** 2026-08-18
**Author:** Design (Orca)

Active UX specs in `docs/ux/`. Design owns these; coding agents reference them during implementation. Add a row when a new spec lands (this index replaces the inline inventory that used to live in the Design role AGENTS.md).

| Spec | Purpose |
|---|---|
| `reflection-review.md` | Post-debate reflection review card: outcome, kind, sum in words, entry-by-entry changes, replaced-scope warning, the seven cases; mock in `mocks/reflection-review/` (t/3554) |
| `past-edit-review.md` | Screen for reviewing old reflection edits: list with detail pane, how-it-changed history, editable proposal, checks, the off and interrupted states; mock in `mocks/past-edit-review/` (t/3565) |
| `onboarding.md` | *Superseded:* first-time user tour (t/664, t/665), replaced by the Rosetta Stone home page (t/4542) |
| `possibly-aligned-tab.md` | Possibly Aligned tab: the AI-matched, unchecked cross-camp tab on a BDI item (caption, no strength number, expandable rows, Expand all, pop-out card, default only with rows); replaces `aligned-tab.md` (t/2509, t/2558, t/2581) |
| `admin-community-removal.md` | Admin removal of community items (t/748) |
| `delete-api-keys.md` | Per-key deletion from Settings (t/774) |
| `share-review-notice.md` | Review/approval notice after sharing (t/775) |
| `sbom-help-tab.md` | SBOM tab in Help dialog (t/789) |
| `debate-diagnostics-redesign.md` | Debate Diagnostics review + 5-phase plan (t/1384–t/1389) |
| `de-engineering-pass.md` | Nine-item read-mode/chips/IDs/polish pass (t/1414) |
| `login-redesign.md` | "Specimen" front door: jacket/paper split, debate excerpt hero |
| `chat-export.md` | Export chat as PDF/Markdown/text, mirrors the debate export pattern (t/1477) |
| `conflict-detail-redesign.md` | Conflict page read-mode redesign; supersedes de-engineering-pass §2 |
| `org-detail-redesign.md` | Organization detail readability pass: key-figure rows, link/source rows, no raw JSON/URLs |
| `aitriad-help-redesign.md` | Show-AITriadHelp auto-gen page: sidebar nav + search for 158 cmdlets (t/1570) |
| `entity-mentions-detail.md` | Inline entity mentions + entity/term detail renderers + entity browser tool (rendering half of the entity ontology; t/1766/t/1767) |
| `entity-more-info-link.md` | Entity card: More info link (placement, label rule, external-link affordance, 390), nothing when no ref, AI-drafted note, entity detail (t/1695, t/1692) |
| `debate-fact-check-card.md` | Fact checks: verdict pill + one-sentence finding + points with a Limit, sources visible, Show details for reasoning and web evidence, collapse like turns (2026-11-26) |
| `debate-statement-density.md` | Less overwhelming debate: Brief (claim + bullets) default, Brief|Full, read-more link, labelled tabs, plain header, collapsed older turns (2026-11-25) |
| `debate-view-mode-controls.md` | Two-mode (Text / Analysis) redesign of the debate statement + global view-mode button row (p/351) |
| `debate-action-bar-redesign.md` | Debate window bottom bar → clean composer + `Tools ▾` menu consolidating secondary actions (t/2279) |
| `oped-claims-section.md` | Op-ed study view: "Claims" section (above Taxonomy grounding) + per-element claim linkage, mirroring the grounding `<details>` pattern (t/2890) |
| `debate-header-redesign.md` | Debate window header → title+source / status+metadata / per-POV DEBATERS strip; POV bars keep acc/saf/skp colors (t/2293) |
| `debate-list-tables.md` | My/Community debate tabs → full-width tables (Title/Status/Date/Turns/Model/Actions); Title wraps, per-row Open/Export/Share|Copy controls (t/2305) |
| `base-scale-calibration.md` | Raise base type baseline + tokenize icon sizes so 100% reads comfortably on web (fonts/icons tiny at 100%) |
| `regenerate-phrases-toggle.md` | Opt-in phrase regeneration on reflection edits (t/611, done) |
| `usage-analytics-instrumentation.md` | Hierarchical engagement tracking proposal — visit/dwell heuristic, tool→camp→category→node roll-up, admin + per-user dashboards (t/2463) |
| `usage-hierarchy-navigation.md` | Presentation UX for the roll-up: breadcrumb drill-down + tree + user/session scope filtering across all tools (Taxonomy/Chat/Lineage/Situations); KIND registry, leaf cross-axis, endpoint additions. Builds on `usage-analytics-instrumentation.md`, supersedes `analytics-dashboard.md` §3 |
| `oped-tool-theory-of-operations.md` | Op-Ed tool Theory of Operations: how one request becomes a set of op-eds, each pipeline stage, grounding selection and ranking logic, guards, and performance considerations; implementation references point to code (t/174) |
| `oped-tool-theory-of-outlets.md` | Op-Ed tool Outlet Register: outlet bands and their readability/style/guidance settings, outlet-aware readability edit, readability measurement targets and formula (t/174) |
| `oped-tool-theory-of-success.md` | Op-Ed tool Theory of Success: intended user workflows, dialog settings, pipeline stages with failure modes, grounding visibility and reliability in the Why section, and known limitations (t/174) |
| `oped-studio.md` | Op-Ed Studio — GUI for `New-OpEd`: My/Community library, multi-voice create (one topic → one op-ed per camp), tabbed multi-voice sets, clickable taxonomy grounding (t/2570) |
| `debate-setup-details.md` | Debate Setup drill-in — modal surfacing full topic, source URL/document pointer, background, and setup config; retires the situations-only `Details`/`CrossCuttingDialog` (t/2731) |
| `vocabulary-panel-readability.md` | Vocabulary panel (shared) readability fix — the panel ships with NO CSS (unstyled run-on rows); columns/spacing/tokens/a11y spec for Dictionary/Colloquial/Lint (t/3287) |
| `pov-tag-chip-tint.md` | Camp-tint the node-editor POV tag chips (`PovTagEditor`) so Skeptic tags read as camp-scoped, not neutral; 12% camp wash + camp border, primary text, `color-mix` off `--bg-secondary`; a11y checklist (p/351) |
| `node-detail-redesign.md` | Node detail panel redesign from PI mockups. Covers the panel-local Simple/Advanced toggle (separate from the global view mode), the meta line, moving the description out of the tabs, Formal Encompasses/Excludes rendering, Content→Analysis, and count pills (p/351#36). Its toggle and tab sections are amended by `node-detail-tab-groups.md` |
| `node-detail-tab-groups.md` | Node detail `[What \| Why \| How]` tab-group filter replaces Simple/Advanced; Analysis splits into Steelman Vulnerability + Intellectual Lineage (t/4826) |
| `public-chat-share-provenance.md` | Mandatory "Shared by a user, not verified by AI Rosetta Stone" label on public chat share views: wording, placement above the fold, tokens, link-preview metadata (t/4787, PI K7) |
| `debate-synthesis.md` | Debate Synthesis as one scannable view (not tabs): "Synthesis" header, section strip with counts, top-3 + Show N more, camp chips / "All three", one expand pattern (t/4914) |
| `debate-synthesis-v2.md` | Synthesis panel as a sponsor briefing: bottom line, outcome strip, disputes with verdicts, next moves, common ground, cruxes, open questions; adapted from the human's PDF with a differences table (t/807, 2026-11-27) |
| `inquiry-new-question-dialog.md` | Ask a Question: New question becomes a dialog like New Chat/New Op-Ed (phase 1: shell, entry points, footer budget, failure keeps the dialog open), then its run settings collapse into an inline Options disclosure (phase 2: t/4639 accordion, live summary, New Debate's change badge, blocked-tag auto-expand); why not a nested settings modal (t/4666, t/4667, p/351#51) |
| `navigation-location-bar.md` | In-app history UI: a location bar at the top of the content pane (← → ▾ Recent + breadcrumb) replaces the rail/column Back/Forward controls; per-build/breakpoint contents, breadcrumb per place, Recent menu with `go(delta)`, a11y. Clickable mockup in `mockups/` (t/4640, PI-approved option B). Amended for t/4685 option C: items open in place, a clickable breadcrumb is the one way up, ⧉ opens a separate window, a running-work dot/Recent row/toast, a first-open hint, and retired per-tool return controls (t/4686) |
| `semantic-tint-tokens.md` | Tinted badges, pills and banners: one solid-hex `-bg`/`-text` token pair per tone (danger, warning, success, info, accent, violet) plus camp tints, all AA in four themes; dark `--color-skp` lift (t/48); new `--input-border` for 3:1 field boundaries (t/66); migration map from hand-rolled `rgba`/`color-mix` pairs (t/124, contrast burn-down t/123) |
| `debate-statement-how.md` | Per-statement HOW (Layout A): claim grid with per-claim collapse, Focus, planned moves, assumption cards, anticipated responses and convergence, in the Openings card style (t/469) |
| `debate-glossary.md` | Debate glossary: term marking, text and entity popups, Define-this-term editor, Terms list (t/1533, t/1524) |
| `debate-terms-section.md` | Debate outline Terms section: placement, grouping, rows, filter, states, relation to the admin Manage terms dialog (t/1600, t/1599) |
| `home-featured-debates-editor.md` | Home Featured debates: admin Edit button, picker dialog (3 max, search, missing ids, over-3 pool), save and concurrent edit, 390, web-only default (t/1708, D-95) |
| `debate-inline-entity-mark.md` | Registry entity mentions marked inline in statement text: same mark as glossary terms, card, keyboard, 390 (t/1697) |
| `debate-outline-scroll-spy.md` | Debate outline highlights the section being read: rule, look, 390 button label, behaviour (human request, DW files the ticket) |
| `debate-three-views.md` | Debate page as Report / Brief / Transcript views: three-level outline (desktop and 390), header per view, switching and focus, empty/running states, More menu order, breadcrumb overflow, Find (t/1766) |
| `debate-report-calmer.md` | The Report, calmer: an At a glance band, sections as closable rows, a three-tier dispute card, and Why without the Well-tested and Cited badges (PI-approved 2026-12-18) |
| `glossary-also-add-rejected-warning.md` | Glossary editor: Also add warns (never blocks) when the name matches a rejected entity: inline step, per-match content, Back to the editor / Add anyway, multi-match, focus, 390 (t/1783) |
| `debate-round2-breadcrumb-outline.md` | Debate round 2: 20-character debate name rules, Share and Open-in-new-window icons on every breadcrumb per place type, outline as a three-level tree (t/1802) |
| `debate-dispute-card-round2.md` | Dispute card round 2: BDI sentence on the D line, always-visible stronger reason under the camp badge, drew-on links in Advanced only (t/1801 items 5-7) |
| `debate-why-tab.md` | Synthesis Why tab: what each camps case is grounded in (BDI nodes by POV, reasoning per statement), data source, 390, empty states (t/1683) |
| `oped-submit-to-community.md` | Op-ed library Submit to Community: label, confirm copy (admin/non-admin), single toast, guest state, newest-first default order (t/1741) |
| `fact-source-card.md` | Facts tab: source details card (title, authors, date, summary), Open document / Search for it, 390 (t/1746) |
| `debate-statement-label.md` | Every debate statement shows its own label (S3) so S-links say where they land; landing highlight; reverses the hidden-id parts of the density and fact-check specs (t/1678) |
| `debate-dispute-row-layout.md` | Dispute row: qualifier beside the type chip, the verdict on the winning position pill, the reason as a popover from it (t/1679) |
| `debate-term-marks-everywhere.md` | Defined terms marked wherever debate prose appears: one mark, every occurrence, surface list, hosts that cannot hold a mark, the delegated toggle, card never clipped (t/1822) |
| `debate-dispute-tiles.md` | Conclusions card: dispute tiles as cards with the whole question always shown, no Disputes label, 390, dark, 1-6 disputes, reading order (t/1815) |
| `debate-generated-title.md` | Debate heading with a generated title, 2-4 sentence description, Source link and AI-drafted chip; fallback and loading states, 390 (t/1857, t/1855) |
| `debate-evidence-line.md` | Debate sources: the statement line "Sources: n offered, m cited" with a per-document list, the header Sources (n) sheet (More menu under 640 px), the general_public one-line variant, 390 and a11y rules (t/2333; accepted by Design 2026-12-16) |
| `navigation-tool-memory.md` | Rail, bottom nav and menu: each tool returns to its last state, double-click and its keyboard/touch equivalents go to the collection, remembered state persistence, the Recent dropdown removed (t/1935, t/1934) |
| `doc-links.md` | Doc links: the open-book glyph is retired for one text-link form (label plus a small arrow), where it goes (line under a page's intro, first line of a collapsible section, once above a repeated-row table), its accessible name, the `Debate system overview` link on the Debates page, and doc links in Simple view (t/2152) |
| `multi-topic-site.md` | Several topics on one site (D-158): the topic chip (1280) and rail tile (390), the switcher, what a person keeps across topics, the unknown-topic page, and three options for the root page for the PI to decide (t/2181) |
| `pilot-topic-reading-only.md` | A topic that offers reading only (D-212 a): its front page (search, browse by perspective, starting points) and the rule that a tool the topic does not offer is hidden, with the page a pasted link to it gets (t/2588) |
| `topic-copy-sort.md` | Which words are the product's, the topic's or the pack's: the sort of the apps' AI-topic text, the count-and-list template, and the neutral wording a topic with no copy of its own gets (t/2765) |
| `debate-statement-readability.md` | Debate statements: model-written paragraphs, render-time fallback for old one-block statements, reading typography (15 px, 75ch, 0.8em gap), restrained two-line initial; mocks in `mocks/` (human ask, t2.png) |
| `debate-round-headings.md` | Debate: a left-aligned `Round N: Title` heading above each round's first statement in Brief and Transcript (one level below the phase hairline), none when a debate has no stored titles, outline target and scroll-spy move to the heading, scroll anchor held when titles arrive (t/2336, draft 1) |
| `new-topic-flow.md` | New Topic flow (steps 1-5), Topic Home, topic switcher, unsourced mark and the 175-node list, camp palette; mocks in `mocks/new-topic/` (t/1990, t/1947) |
| `design-system.md` | Design system reference (living document) |
| `remote-ollama.md` | Remote Ollama: server URL field and Test, live-model picker states, debate/op-ed warning (t/1518, t/1511) |
