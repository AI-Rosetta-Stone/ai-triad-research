# Instruction audit, group 5: `docs/error-handling.md` (t/2234, Phase 1)

Author: AI Rosetta Stone. Proposal only: nothing is applied. Owner of the file: AI Rosetta Stone (`resolve-owner`); Shared Lib owns the lint rule it describes and confirms E4. Target models: all roles that write code (root `AGENTS.md` points here for the "Errors" rule). The diff at the end changes 7 lines in and 7 out and passes `git apply --check`. 294 lines, 1,753 words.

## Findings

| # | Where | Quoted text | Class | Why it no longer fits | Confidence |
|---|---|---|---|---|---|
| E1 | `Invoke-WithRecovery` example, next steps | "Run: echo $env:GEMINI_API_KEY \| Select-Object -First 8  (verify key is set)" | contradiction (secret handling) | Root `AGENTS.md` says never to echo an env var that holds a secret. This example, copied into an error message, prints the first eight characters of an API key into logs and transcripts. Replaced with a set / not-set check that prints no part of the value. A safety rule is tightened here, not loosened. | high |
| E2 | Same example | "Try a different backend: -Model claude-sonnet-4-20250514" | stale fact | A pinned model id: a retired name, and the repo's rule is that `ai-models.json` is the one source of model ids (the model-literal lint). Replaced by "an id from ai-models.json". | high |
| E3 | Flight Recorder, heading and first paragraph | "Flight Recorder (MANDATORY)", "**Every `catch` block** ... **MUST** call ... This is not optional", "REQUIRED", "In EVERY catch block" | emphasis, and a rule code already enforces | Capitals and "not optional" are the wording the audit guide says to retire on current models (they over-trigger); the rule is also enforced by `lib/eslint-rules/require-flight-recorder-in-catch.js`, which the document never names, so the reader cannot tell it is checked. Rewritten plainly, with the lint named. | high |
| E4 | Same paragraph | "Every catch block ... MUST call getGlobalRecorder()?.record()" | contradiction with the lint | The lint's own message accepts `log.*.warn/error()` as well in server and main code, and requires the recorder call only in the renderer; the document says the recorder call everywhere. The diff states the lint's version. **Shared Lib** confirms that is the intended rule. | medium |
| E5 | Fallback-Path Logging, rationale | "In the t/3165 embedding-saturation incident, a cache-miss->recompute returned a normal `200` at every layer ..." | history as a rule (kept) | The rule ("log every fallback with WARN") and its reason stay; the incident story is a short reason clause, which the plan keeps. Left as written, noted. | n/a |
| E6 | Principles 2 and 5 together | "prefer making it work over reporting failure ... Retry transient errors, try fallbacks" | tension, not a defect | Several recent changes (a worktree run that refuses, t/2198) choose refusal over a fallback on purpose. The document gives no rule for when refusing beats recovering (when the fallback could act on the wrong data). A missing-guidance candidate: one sentence "do not fall back when the fallback would write to or commit in a different place than the user meant". No diff: it is a design statement for the TL and Platform Architect. | medium |
| E7 | Audit checklist | nine boxes repeating the rules above | duplicate that agrees | Kept. | n/a |

## Kept as written

Principles 1, 3, 4 and 5, the structured error format and the rendered-label note (a fragile detail with a ticket behind it), the PowerShell and TypeScript utility examples (all names checked against the tree: `Install-AITriadData`, `Test-Dependencies`, `withRetry` and `CLI_RETRY_CONFIG` in `lib/ai-client/retry.ts` exist), the pattern table, the two flight-recorder exceptions.

## Proposed diff

```diff
diff --git a/docs/error-handling.md b/docs/error-handling.md
index 582dc8ed2..af5277566 100644
--- a/docs/error-handling.md
+++ b/docs/error-handling.md
@@ -105,5 +105,5 @@ $result = Invoke-WithRecovery -Goal 'Calling Gemini API for summarization' `
     -NextSteps @(
-        'Run: echo $env:GEMINI_API_KEY | Select-Object -First 8  (verify key is set)'
+        'Check the key is set without printing it: if ($env:GEMINI_API_KEY) { "set" } else { "not set" }'
         'Check API quota at https://aistudio.google.com/apikey'
-        'Try a different backend: -Model claude-sonnet-4-20250514'
+        'Try a different model: -Model <an id from ai-models.json>'
     )
@@ -244,7 +244,7 @@ try {
 
-## Flight Recorder (MANDATORY)
+## Flight Recorder
 
-**Every `catch` block** in `taxonomy-editor/src/server/`, `taxonomy-editor/src/renderer/`, and `lib/debate/` **MUST** call `getGlobalRecorder()?.record()` before throwing or returning. This is not optional — it is the primary diagnostic channel for production debugging.
+Every `catch` block in `taxonomy-editor/src/server/`, `taxonomy-editor/src/renderer/` and `lib/debate/` calls `getGlobalRecorder()?.record()` before throwing or returning: it is the primary diagnostic channel for production debugging. The ESLint rule `require-flight-recorder-in-catch` checks it; per its message, server and main code may log with `log.*.warn/error()` instead of the recorder call, and the renderer needs the recorder call.
 
-### Required fields
+### Fields
 
@@ -253,3 +253,3 @@ import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
 
-// In EVERY catch block:
+// In each catch block:
 getGlobalRecorder()?.record({
@@ -262,3 +262,3 @@ getGlobalRecorder()?.record({
     message: String(err),
-    stack: (err as Error).stack,  // REQUIRED — stack traces are essential for diagnosis
+    stack: (err as Error).stack,  // keep the stack: it is how a diagnosis finds the origin
   },
```
