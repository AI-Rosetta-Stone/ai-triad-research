# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- New summaries are checked against their paper: a second model marks each key-point sentence, unsupported ones are taken out and kept in a `fidelity` block, and a summary that could not be fully checked says so. The weekly report counts what was removed per document (t/3960).
- The weekly curation report lists the targeted gaps and whether a summary now links each, beside how many uncited ideas nobody targeted gained a link (`Invoke-AITWeeklyCuration -GapsPath`), and heads each waiting idea with the short name its summary saved (t/3955).

### Fixed
- Cost figures for Claude were too low: text stored for re-use cost nothing, and new text was reduced by the amount re-read (t/4016).
- An AI step run from the command line or topic setup no longer keeps the program waiting up to a minute after the answer has arrived (t/3970).
- From January 12, Gemini 4 input that wasn't read from the cache is costed at 1.25 times the input price, Google's cache-write charge, which its replies don't count. The estimate can be high, never low (t/3922).
- `Set-PovNodeTags` leaves camp files in their canonical format; it wrote a new tag list on one line (t/3950).
- A new idea that a summary marks as belonging to no camp (`none`) is no longer treated as a camp by the health report, the width signal or the proposal prompt (t/3947). In Summary Viewer its card draws no empty camp pill, and Add to Taxonomy says a camp is needed (t/3947).
- `Import-AITriadDocument -NoSummarize` returns the new document id, so the weekly curation run no longer reports each import as left incomplete (t/3905).
- Metadata for a long document is read from its opening sent whole, followed by the sample. The sample alone cut author names at the end of a window (t/3945).
- Summary Viewer treats a `suggested_pov` of `none` as no camp chosen (t/3942).

### Changed
- Document summaries ask for fewer new ideas (t/3933): only a position the document argues and no existing idea states, with `suggested_pov` `none` when the document does not place it in a camp. `Repair-ResolvedBackfill` skips `none`.

### Added
- `Invoke-AITWeeklyCuration` ends with a one-page report (what came in, what was not taken and why, cost, waiting ideas with their five nearest existing ideas, integrity and health), and `-ReportOnly` makes it again with no AI call (t/3905).
- PowerShell prices an Azure reply by the model that answered (t/3916), in the spending limit, the claim-extraction budget and the concept-proposal cost. An answering model with no price row counts at the highest Azure price, with a WARN. The limit reserves the highest Azure price before the call. The usage log and cost report are unchanged: the log does not record the answering model.
- Desktop app: **Test my draft** now cuts a draft into parts for you to check, then debates each part and lists the problems found, with the changes that would fix them. It runs only on the models allowed for it. The website doesn't offer it yet (t/3885).
- Every AI request that carries a document's text (metadata, camp classification, summaries) now marks that text as data (t/3923).
- `Invoke-AITWeeklyCuration` (t/3905): the week's source check, imports and summaries in its own data and sources copies, held to a $5 weekly limit and rerunnable; `-Preview` makes no AI call and writes nothing.
- A spending limit for PowerShell AI calls (t/3905): with `AITRIAD_AI_SPEND_FILE` naming a `{ "limitUsd", "spentUsd" }` file, no request is sent that could take the spend past the limit, including in parallel runspaces, jobs and child PowerShell processes. Unset, nothing changes.
- PowerShell: `Test-AITSourceList` checks the SOURCES list of the weekly report (link, title, date, publisher list, duplicates) without any AI call or import. The permitted and refused publishers are in `scripts/AITriad/curation-publishers.json`. A title may match the page's title, `og:title` or `<h1>`; a block or challenge page counts as not opened; a partly matching title needs a look (t/3904).
- **PowerShell module AITriad 0.9.0 -> 0.10.0** (additive): `Show-WorkflowRunner` and the alias `Workflow` return (t/2183, restored in #7179). **Minimum PowerShell is now 7.4** (was 7.0) for AITriad and RosettaStone, because the topic manifest validator reads the draft 2020-12 schema with `Test-Json`, which supports that draft from 7.4; the modules no longer import on PowerShell 7.0 to 7.3 (t/2130, #7270). A topic schema that cannot be loaded now stops the validator with an error instead of passing the manifest.
- `Show-WorkflowRunner` and its alias `Workflow` are back, with the `workflow-app` Electron app (PI, 2026-12-14, t/2183: retiring the app under D-138 was a mistake). `Show-POViewer`, the alias `POViewer` and `poviewer` stay retired. The "Removed" entry below was true for 0.9.0 and is superseded for these two names.
- In-app support ticket filing with file attachments, clipboard paste for screenshots, and one-click flight recorder dump
- Support case bridge methods (CRUD, attachment upload/download, admin management)
- Gemini API key onboarding modal with live validation and adaptive headline
- API key validation bridge method and server endpoint (Gemini, Claude, Groq)
- CopyLinkButton with SVG icons, size prop, and deep-link URL generation
- `test:changed` npm script for fast incremental test feedback
- Admin error dashboard query and aggregation endpoints with bridge methods
- `maxModelId` config to cap failover chain escalation in debates
- `stopAfterStage` support in debate engine `resume()` for fault-injection isolation
- Fault-injection tests for community submit/approve GitHub API failures

### Fixed
- PowerShell: an Azure deployment that has been upgraded to a reasoning model and refuses `max_tokens` or `temperature` is now re-sent once with `max_completion_tokens` (at least 16384) and no temperature, and an answer used up by reasoning is an error rather than empty text (t/3884). **Tested against mocked replies only: we have no Azure resource.**
- Debate markdown links now open in new tab instead of navigating away
- Free-tier exemption for `/api/embeddings/query` so anonymous semantic search completes
- Health probe false degradation alerts and stale THROTTLED state recovery
- Floating promise lint error in GeminiOnboardingModal
- Lineage panel deduplicates casing variants
- Azure OpenAI in the apps: a deployment that Azure has upgraded to a newer model and that now refuses `max_tokens` or `temperature` is called again in the form it accepts (t/3875). Tested against mocked replies only; we have no Azure resource.
- Azure OpenAI costs are priced by the model that answered, not the deployment's name; a model with no Azure price shows as unknown cost, and spending caps count it at the highest Azure price (t/3875).

### Changed
- Gemini 3.6 Flash and 3.8 Flash prices in `ai-models.json` are now 1.50 input, 7.50 output and 0.15 cached input per 1M tokens (were 0.75 / 3.75 / 0.075): Google’s promotion ended on 2026-12-31. Cost figures and spending limits for these two models change to match (t/3921)
- **PowerShell module: `AI_API_KEY` now applies only to Gemini models.** For other providers, set the provider's own key variable (e.g. `ANTHROPIC_API_KEY`, `GROQ_API_KEY`, `OPENAI_API_KEY`); a set `AI_API_KEY` with no provider variable is refused with an error naming the variable to set (t/4102)
- Community chat detail metadata section collapsed by default
- Retired `USER_CONTENT_STORAGE` env var and migration workflow
- Debate CLI, taxonomy-editor server and desktop, and summary viewer: `AI_API_KEY` now applies only to Gemini models. If you relied on it for Claude, Groq, OpenAI, xAI, Z.AI, Moonshot, DeepSeek or Azure, set that provider's own variable (e.g. `ANTHROPIC_API_KEY`, `GROQ_API_KEY`). Until then, calls to that provider are refused with an error naming the variable, and key-status and model-discovery views show it as not configured. A key equal to another provider's variable is now refused before it is sent. Unknown model ids that are neither in `ai-models.json` nor carry a provider prefix now fail instead of defaulting to Gemini (t/4105, t/4101)

### Removed
- **Breaking: PowerShell module AITriad 0.8.6 -> 0.9.0 removes `Show-POViewer`, `Show-WorkflowRunner` and the aliases `POViewer` and `Workflow`**, and retires the apps `poviewer` and `workflow-app` (PI decision D-138, superseding D-127 for these names; t/1998, t/2008). A script that calls one of the four names no longer runs. Exported names go from 256 to 252.

## [0.13.6] - 2026-06-19

### Added
- Clickable POV filter chips in Intellectual Lineage Referenced By section
- Chat resize handle between content pane and detail panel
- Admin error dashboard query and aggregation endpoints
- Topic structure extraction and complexity classification for debates
- Emotional appeal detection for Wachsmuth calibration
- Debate `stopAfterStage` for fault-injection isolation
- Pipeline fault injection test harness (Phase 3)
- `/llms.txt` public discovery file
- Token budget warning and reset headers on AI proxy
- Login-page service worker self-heal and state beacon
- Dev/staging-only `X-Test-Persona` Easy Auth short-circuit
- `CONVERGES_WITH` canonical edge type

### Fixed
- Two pre-existing test failures blocking CI
- Debate AbortSignal threading to prevent indefinite provider hangs
- WebSocket handshake timeout and reconnect backoff
- 60s synthesis timeout that caused Phase 2 failure on large debates
- Debate popout full-page error no longer hijacks active debates
- PWA `skipWaiting` so new service workers activate immediately
- Semantic search for anonymous free-tier users
- `computeEmbeddings` Gemini call bounded with 30s timeout
- Crash-safe `saveDebateSession` with safe-serialize and atomic write
- Immediate save after synthesis to prevent crash data loss

### Security
- Session termination on logout — expire `AppServiceAuthSession`
- Fail fast with 422 `missing_api_key` when no key for the backend
- Provider binding guard to prevent cross-provider account collision

## [0.13.5] - 2026-06-19

### Added
- Runtime config REST endpoints with schema validation and dirty tracking
- Feature flag engine with admin CRUD endpoints and `useFlag()` hook
- Free-tier server-proxied Gemini key with per-IP rate limits
- Multi-key round-robin for BYOK backends
- Client network resilience — circuit breaker, adaptive throttle, retry
- Resilience feedback banners and recovery toasts
- Analytics dashboard with debate health, AI cost, and funnel cards
- Period comparison on analytics summary cards
- Rich hover tooltips on SVG analytics charts
- Cross-domain System Overview row on analytics dashboard
- Correlated server flight-recorder dumps with paired retention
- Merged paired-dump download endpoint
- Flight recorder HMR lifecycle events and stale-module detection
- PII redaction layer in flight recorder serializer
- Per-stage model config in debate settings UI
- Debate incremental snapshot saves for crash recovery
- Config explainer modal in New Debate setup
- Background field threading and `improveDebateTopicPrompt`
- Exploration preset and `--explore-first` CLI flag
- ExplorationSummary seeding for debates
- Debate export consolidation into single dropdown
- `requestId` correlation and email PII stripping in logs

### Fixed
- BYOK Gemini stages fall back to free-tier pool for Claude-only users
- Free-tier maxPromptChars cap that blocked debates
- Stale Easy Auth cookies breaking sign-in loop
- CORS crash when `ALLOWED_ORIGINS` is empty
- Rate-limit `RESOURCE_EXHAUSTED` context-overflow misclassified as 429
- Moderator temperature restoration after `generateWithModel` switch
- Participation floor strengthened to proportional speaker balance
- Duplicate opening statements from double-click race
- Cross-respond error bar with Retry and Dismiss buttons

### Security
- Supply chain hardening from GitHub Security Lab review
- Path traversal and reflected XSS input validation
- CI/CD pipeline hardening — remove GHCR_PAT, pin Actions to SHA digests
- Restrict sync diagnostics/status and data-root to admin
- Content sanitization and CSP tightening
- Production error detail redaction and source map blocking
- Analytics authorization and userId sanitization
- Runtime GitHub credentials scoped per user
- SSRF/DNS-rebinding guard in `fetchUrlContent`

### Changed
- Lazy-load tabs and windows for faster initial render
- Slim Docker base image — removed PowerShell and build tools (~250 MB)
- Lazy-load Azure SDK via dynamic import
- Migrated renderer `fetch()` calls to resilient bridge helpers
- Migrated hardcoded constants to `runtimeConfig` `getConfig()`
- User content storage migrated to Azure Blob Storage
- Server modules relocated into security/storage/ai/community sub-role directories

[Unreleased]: https://github.com/AI-Rosetta-Stone/ai-triad-research/compare/v0.13.6...HEAD
[0.13.6]: https://github.com/AI-Rosetta-Stone/ai-triad-research/compare/v0.13.5...v0.13.6
[0.13.5]: https://github.com/AI-Rosetta-Stone/ai-triad-research/releases/tag/v0.13.5
