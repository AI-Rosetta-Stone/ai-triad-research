# Error Handling Standard

**Last updated:** 2026-12-28  **Author:** Documentation

This document defines the project-wide error handling standard for AI Triad Research. All agents and contributors must follow these patterns when writing or modifying code.

## Principles

1. **Detect** — every operation that can fail must be wrapped in error handling.
2. **Recover** — prefer making it work over reporting failure. Retry transient errors, try fallbacks, accept partial results.
3. **Report** — when recovery fails, produce a structured diagnostic for humans AND AI agents.
4. **Never** silently swallow errors or produce bare `throw "something broke"`.
5. **Never** take a fallback path silently — see **Fallback-Path Logging** below.
6. **Never** put a password, key or token, or any part of one, in an error message or a log.

## Fallback-Path Logging (log every fallback, and why)

**Rule.** Whenever code takes a **fallback / degraded / alternate path** instead of the primary one, it MUST emit a `WARN` log (or a flight-recorder event) recording **both**:

1. **That** a fallback was taken — name the path, e.g. `embeddings: recompute instead of cache-hit`.
2. **Why** — the specific triggering condition, *with the discriminating data*, e.g. `cache miss: 47 of 798 ids absent from cache: [sit-… ]`, `primary backend 429`, `feature flag X off`.

**Rationale.** A silent fallback is *invisible degradation*: every layer reports local success while the aggregate is broken. In the t/3165 embedding-saturation incident, a cache-miss→recompute returned a normal `200` at every layer, so **nothing logged an error** — the failure was only reconstructable from latency traces hours later. A one-line fallback WARN turns a slow-success into a greppable signal, diagnosable in seconds.

**Applies to** (non-exhaustive): cache miss → recompute; primary backend → secondary/fallback backend; retry-exhausted → default value; ADR-001 graceful-empty (empty result substituted for missing data); feature-flag-off branches; any `catch`-and-continue that proceeds on a degraded path.

**Level discipline.** Use **`WARN`** — a fallback is *visible* by design (not buried at `INFO`), but it is *not itself a failure* (not `ERROR`; the fallback succeeded). If a fallback path is expected to be common and benign, it may log at `INFO` **only** with an explicit comment justifying why it is not a degradation worth surfacing — the default is `WARN`.

**This generalizes Principle #2** ("try fallbacks") and ADR-001's "degradation must be observable" from graceful-empty to *every* fallback path. Recover, yes — but never silently.

## Structured Error Format

Every unrecoverable error must include these four fields:

| Field | Description | Example |
|-------|-------------|---------|
| **Goal** | What operation was being attempted | "Importing document 'ai-safety-2026.pdf'" |
| **Problem** | What went wrong | "File not found at /data/sources/ai-safety-2026/raw/" |
| **Location** | Function/file where it occurred | "Import-AITriadDocument (Public/Import-AITriadDocument.ps1:42)" |
| **Next Steps** | Specific actions to resolve | "1. Verify the file path exists 2. Check file permissions" |

> **Rendered labels ≠ field names (PowerShell).** The names above are the *field / parameter* names. The PowerShell `New-ActionableError` renderer emits the message surface with **different labels**: `Goal:` / **`Error:`** / `Location:` / **`Resolve:`** — i.e. the `-Problem` field prints under `Error:` and `-NextSteps` prints under `Resolve:`. This is the authoritative emitted vocabulary. When you write a test, log parser, or review assertion against the *emitted text* of a PowerShell actionable error, match `Error:` and `Resolve:` — matching the field names `Problem` / `Next Steps` will spuriously fail against a correctly-formed error (t/2952). (The TypeScript `ActionableError` is a separate surface and is not covered by this note.)

A worked example of the exact rendered shape is in the PowerShell section below.

---

## PowerShell

### Utilities (in `scripts/AITriad/Private/New-ActionableError.ps1`)

#### `New-ActionableError` — Emit a structured error

```powershell
# Basic usage — writes to error stream
New-ActionableError -Goal 'Loading taxonomy' `
    -Problem 'File not found: accelerationist.json' `
    -Location 'Get-Tax (Public/Get-Tax.ps1)' `
    -NextSteps @(
        'Run Install-AITriadData to clone the data repository'
        'Verify $env:AI_TRIAD_DATA_ROOT points to the correct directory'
    )

# Throw instead of Write-Error (use in mandatory operations)
New-ActionableError -Goal '...' -Problem '...' -Location '...' -NextSteps @('...') -Throw

# Capture as string (for logging or embedding in other messages)
$msg = New-ActionableError -Goal '...' -Problem '...' -Location '...' -NextSteps @('...') -PassThru

# Include the original exception for debugging
catch {
    New-ActionableError -Goal '...' -Problem $_.Exception.Message `
        -Location '...' -NextSteps @('...') -InnerError $_
}
```

**Rendered output shape.** `New-ActionableError` renders the message with the surface labels `Goal:` / `Error:` / `Location:` / `Resolve:` — note `-Problem` prints as **`Error:`** and `-NextSteps` prints as **`Resolve:`**. Given:

```powershell
New-ActionableError -Goal 'Loading taxonomy' `
    -Problem 'File not found: accelerationist.json' `
    -Location 'Get-Tax (Public/Get-Tax.ps1)' `
    -NextSteps @('Run Install-AITriadData to clone the data repository',
                 'Verify $env:AI_TRIAD_DATA_ROOT points to the correct directory') -PassThru
```

the emitted text is:

```text
  Goal:     Loading taxonomy
  Error:    File not found: accelerationist.json
  Location: Get-Tax (Public/Get-Tax.ps1)
  Resolve:
   1. Run Install-AITriadData to clone the data repository
   2. Verify $env:AI_TRIAD_DATA_ROOT points to the correct directory
```

Assert against `Error:` / `Resolve:` (the rendered labels), not `Problem` / `Next Steps` (the field names). With `-InnerError`, an extra `Inner error: <message>` line is appended under `Error:`.

#### `Invoke-WithRecovery` — Retry + fallback + actionable error

```powershell
# Retry an API call twice, then fail with actionable error
$result = Invoke-WithRecovery -Goal 'Calling Gemini API for summarization' `
    -Location 'Invoke-POVSummary (Public/Invoke-POVSummary.ps1)' `
    -Action { Invoke-GeminiCompletion -Prompt $prompt } `
    -MaxRetries 2 -RetryDelaySeconds 5 `
    -NextSteps @(
        'Run: [bool]$env:GEMINI_API_KEY  (True if the key is set; never print the value)'
        'Check API quota at https://aistudio.google.com/apikey'
        'Try a different backend: -Model claude-sonnet-4-20250514'
    )

# With fallback to a different backend
$result = Invoke-WithRecovery -Goal 'Generating AI summary' `
    -Location 'Invoke-DocumentSummary (Private/Invoke-DocumentSummary.ps1)' `
    -Action { Invoke-GeminiCompletion -Prompt $prompt } `
    -Fallback { Invoke-ClaudeCompletion -Prompt $prompt } `
    -MaxRetries 1 `
    -NextSteps @(
        'Check both GEMINI_API_KEY and ANTHROPIC_API_KEY are set'
        'Run Test-Dependencies to verify API connectivity'
    )
```

### Patterns for Common Operations

#### File I/O
```powershell
try {
    $content = Get-Content -Raw -Path $JsonPath | ConvertFrom-Json -Depth 20
}
catch {
    New-ActionableError -Goal "Reading taxonomy file '$($JsonPath | Split-Path -Leaf)'" `
        -Problem $_.Exception.Message `
        -Location "$($MyInvocation.MyCommand.Name) ($($MyInvocation.ScriptName | Split-Path -Leaf):$($MyInvocation.ScriptLineNumber))" `
        -NextSteps @(
            "Verify the file exists: Test-Path '$JsonPath'"
            "Check the file is valid JSON: Get-Content '$JsonPath' -Raw | ConvertFrom-Json"
            'Run Install-AITriadData if data files are missing'
        ) -InnerError $_ -Throw
}
```

#### Validation with early exit
```powershell
if (-not (Test-Path $DataRoot)) {
    New-ActionableError -Goal 'Resolving data directory' `
        -Problem "Data root not found: $DataRoot" `
        -Location 'Resolve-DataPath (Private/Resolve-DataPath.ps1)' `
        -NextSteps @(
            'Clone the data repo: git clone <url> ../ai-triad-data'
            'Or set $env:AI_TRIAD_DATA_ROOT to the data directory path'
            'Or create .aitriad.json with: { "data_root": "../ai-triad-data" }'
        ) -Throw
}
```

---

## TypeScript

### Utilities (in `lib/debate/errors.ts`)

#### `ActionableError` — Structured error class

```typescript
import { ActionableError, errorMessage } from 'lib/debate';

// Throw an actionable error
throw new ActionableError({
  goal: 'Loading taxonomy from disk',
  problem: `File not found: ${filePath}`,
  location: 'taxonomyLoader.ts:loadTaxonomy',
  nextSteps: [
    'Run the PowerShell setup: Import-Module AITriad; Install-AITriadData',
    `Verify the data directory exists: ls ${dataRoot}`,
    'Check .aitriad.json points to the correct data_root',
  ],
});

// Wrap a caught error
try {
  const data = JSON.parse(fs.readFileSync(path, 'utf-8'));
} catch (err) {
  throw new ActionableError({
    goal: `Parsing JSON config at ${path}`,
    problem: errorMessage(err),
    location: 'aiAdapter.ts:loadRegistry',
    nextSteps: [
      `Validate the file: node -e "JSON.parse(require('fs').readFileSync('${path}','utf-8'))"`,
      'Check for trailing commas or syntax errors in the JSON',
    ],
    innerError: err,
  });
}
```

#### Retry + Fallback

Use `withRetry()` from `lib/ai-client/retry.ts` for transient API failures:

```typescript
import { withRetry, CLI_RETRY_CONFIG } from 'lib/ai-client';

const result = await withRetry(
  () => callProvider(fetch, backend, prompt, modelId, apiKey, opts),
  CLI_RETRY_CONFIG,
  `${backend}/${modelId}`,
);
```

#### React error boundaries (Taxonomy Editor)
```typescript
// In catch blocks within React hooks/components
try {
  await loadTaxonomy();
} catch (err) {
  if (err instanceof ActionableError) {
    // Structured error — display goal + next steps in UI
    setError({ message: err.message, steps: err.nextSteps });
  } else {
    // Unexpected error — wrap it
    const wrapped = new ActionableError({
      goal: 'Loading taxonomy data',
      problem: errorMessage(err),
      location: 'useTaxonomyStore:load',
      nextSteps: ['Reload the app', 'Check the developer console for details'],
      innerError: err,
    });
    setError({ message: wrapped.message, steps: wrapped.nextSteps });
  }
}
```

---

## When to Use Which Pattern

| Situation | Pattern |
|-----------|---------|
| Single operation, no retry needed | `try/catch` → `New-ActionableError` / `throw new ActionableError(...)` |
| Transient failures (API, network) | `Invoke-WithRecovery` (PS) / `withRetry()` from `lib/ai-client` (TS) |
| Multiple backends available | `Invoke-WithRecovery` (PS) / fallback chain in `aiAdapter.ts` |
| Validation / precondition checks | `if (!condition)` → `New-ActionableError -Throw` / `throw new ActionableError(...)` |
| Partial results acceptable | Catch per-item, accumulate errors, report summary at end |

## Flight Recorder (MANDATORY)

**Every `catch` block** in `taxonomy-editor/src/server/`, `taxonomy-editor/src/renderer/`, and `lib/debate/` **MUST** call `getGlobalRecorder()?.record()` before throwing or returning. This is not optional — it is the primary diagnostic channel for production debugging.

### Required fields

```typescript
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';

// In EVERY catch block:
getGlobalRecorder()?.record({
  type: 'system.error',          // or domain-specific: 'storage.error', 'api.error', etc.
  component: 'your-component',   // e.g. 'azure-blob-backend', 'filesystem-backend'
  level: 'error',                // 'error' for failures, 'warn' for expected-but-notable (e.g. 404)
  message: `Operation failed: ${context}`,
  error: {
    name: (err as Error).name ?? 'Error',
    message: String(err),
    stack: (err as Error).stack,  // REQUIRED — stack traces are essential for diagnosis
  },
});
```

### Rules

1. **Record before throwing** — call `getGlobalRecorder()?.record()` THEN throw the ActionableError. The recorder captures the event even if the throw is caught higher up.
2. **Record expected errors too** — 404/ENOENT that return `null` or `[]` should still record at `level: 'warn'`. These are invisible without the recorder and are critical for debugging "why isn't my data showing up?" issues.
3. **Always include `stack`** — `(err as Error).stack` preserves the original call site. Without it, the recorder entry points at the catch block, not the origin.
4. **Always pass `innerError`** — when wrapping in ActionableError, pass `innerError: err` to preserve the original Error object for programmatic access.
5. **Reference implementation** — `filesystemBackend.ts` is the canonical pattern for StorageBackend implementations. New backends must match its recording behavior.

### Only two exceptions (must have explicit comment)

1. `fileExists()` returning `false` on any error — `/* telemetry — silent by design */`
2. Test-only code (`.test.ts` / `.spec.ts` files) — no flight recorder needed

## Audit Checklist

When reviewing or modifying code, verify:

- [ ] Every `try/catch` produces an actionable error (not bare `throw` or `console.error`)
- [ ] Every `catch` block calls `getGlobalRecorder()?.record()` with `type`, `component`, `level`, `message`, and `error` (including `stack`)
- [ ] ActionableError includes `innerError: err` when wrapping a caught error
- [ ] External calls (API, file I/O, IPC, subprocess) have error handling
- [ ] Transient failures have retry logic
- [ ] Error messages include all four fields (goal, problem, location, next steps)
- [ ] Next steps are specific and actionable (commands to run, settings to check)
- [ ] Recovery is attempted before failure (retry, fallback, partial results)
- [ ] Errors are not silently swallowed (no empty catch blocks)
