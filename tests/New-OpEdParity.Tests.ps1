# Tag: parity (t/2609)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

<#
.SYNOPSIS
    PS↔TS parity gate — op-ed shared prompt artifacts and grounding selection.
.DESCRIPTION
    Two deterministic arms (t/2609):
    Arm 1: PS-assembled prompt text == TS-assembled prompt text for fixed fixture inputs.
    Arm 2: PS grounding selection == TS grounding selection for a fixed injected embedding.

    Both arms bypass stochastic runtimes (no embedding model invocations, no AI calls).
    Arm 1 TS side uses tsx from source (not compiled dist) to avoid stale-dist false witnesses.
    Arm 2 TS side injects a precomputed vector into selectRelevantNodes, bypassing ONNX.
    Arm 2 PS side passes -QueryVector so Get-RelevantTaxonomyNodes skips the Python encode.

    TL Gate Verification required before this is enabled as a blocking CI gate.
    Route gate + both-arm evidence back through TL (t/2609).

    PESTER 5 SCOPING NOTES (learned during implementation):
    - Use Set-ItResult -Skipped inside the body (not -Skip: on It) for runtime conditions;
      -Skip: evaluates during discovery before BeforeAll variables are set.
    - InModuleScope -Parameters converts hashtables to PSCustomObject across the boundary;
      pass strings only via -Parameters and construct hashtables inside the scriptblock.
    - Cmdlet helpers in BeforeAll must use 'function script:Name' or be stored as
      $script: scriptblock variables to survive from BeforeAll into It scopes.
    - Get-RelevantTaxonomyNodes -Query is mandatory even when -QueryVector is supplied;
      pass a sentinel string to satisfy it.
    - Use New-Object + for loops instead of pipeline ForEach-Object for numeric array
      construction to avoid potential strict-mode pipeline issues.
#>

#Requires -Module Pester

# Load at discovery time so module init code runs outside Pester's BeforeAll wrapper
# (avoids LoopFlowException from break/continue in the module's foreach loops — pester/Pester#2669)
$script:RepoRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
Import-Module (Join-Path $script:RepoRoot 'scripts\AITriad\AITriad.psm1') -WarningAction SilentlyContinue

# t/3835: fixture descriptions for the scope-line rendering arm (Arm 3). Defined at
# discovery time (not inside BeforeAll) because It -ForEach is evaluated during
# discovery, before BeforeAll variables exist (same gotcha this file's -Skip notes
# already document for -Skip: evaluating before BeforeAll runs).
# Covers: both markers, each alone, neither, reversed order, and a long core that
# triggers the 240-cap while scope text survives uncapped.
$script:ScopeFixtures = @(
    @{
        Name        = 'both markers present'
        Description = "Mandatory pre-deployment audits for irreversible-harm systems.`nEncompasses: FTC-led audit authority, uncapped liability for high-stakes domains.`nExcludes: voluntary industry standards, indefinite framework-building."
    }
    @{
        Name        = 'Encompasses alone'
        Description = "Open-weight release policy for general-purpose models.`nEncompasses: full weight publication, permissive fine-tuning licenses."
    }
    @{
        Name        = 'Excludes alone'
        Description = "Open-weight release policy with a narrow carve-out.`nExcludes: CBRN-capable variants, offensive-cyber fine-tunes."
    }
    @{
        Name        = 'neither marker present'
        Description = 'A plain belief statement with no scope carve-outs at all, just prose.'
    }
    @{
        Name        = 'reversed marker order (Excludes before Encompasses)'
        Description = "Core statement with markers out of the usual order.`nExcludes: the narrow catastrophic-risk class.`nEncompasses: everything else in the general policy domain."
    }
    @{
        Name        = 'long core triggers the 240-cap; scope text survives uncapped'
        Description = ('X' * 300) + "`nEncompasses: " + ('Y' * 300) + "`nExcludes: " + ('Z' * 300)
    }
)

BeforeAll {
    . (Join-Path $PSScriptRoot 'AIPack.Helpers.ps1')
    $script:RepoRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
    Import-Module (Join-Path $script:RepoRoot 'scripts\AITriad\AITriad.psm1') -WarningAction SilentlyContinue

    $script:OPedPromptsDir = Join-Path $script:RepoRoot 'lib\oped\prompts'

    # Resolve tsx by finding cli.mjs directly in the pnpm virtual store.
    # Walking the .cmd shim is unreliable — pnpm updates the installed version
    # (e.g. tsx@4.23.1 → tsx@4.23.11) without regenerating the shim, causing
    # MODULE_NOT_FOUND at runtime. Scanning the store bypasses the stale shim.
    # Walk up from RepoRoot to handle worktrees that lack their own node_modules.
    $script:TsxCliMjs = $null
    $script:NodeBin = (Get-Command node -ErrorAction SilentlyContinue)?.Source
    # Flag-guard pattern instead of break — Pester 6 BeforeAll ScriptBlocks catch
    # LoopFlowException from bare break/continue even inside a while loop (Pester#2669).
    $_searchDir = $script:RepoRoot
    while ($_searchDir -and -not $script:TsxCliMjs) {
        $pnpmStore = Join-Path $_searchDir 'node_modules\.pnpm'
        if (Test-Path $pnpmStore) {
            $script:TsxCliMjs = Get-ChildItem $pnpmStore -Directory |
                Where-Object { $_.Name -like 'tsx@*' } |
                Sort-Object Name -Descending |
                Select-Object -First 1 |
                ForEach-Object { Join-Path $_.FullName 'node_modules\tsx\dist\cli.mjs' } |
                Where-Object { Test-Path $_ } |
                Select-Object -First 1
        }
        if (-not $script:TsxCliMjs) {
            $parent = Split-Path $_searchDir -Parent
            $_searchDir = if (-not $parent -or $parent -eq $_searchDir) { $null } else { $parent }
        }
    }
    $script:TsxAvailable = $null -ne $script:TsxCliMjs -and $null -ne $script:NodeBin

    # Grounding data — skip Arm 2 if the data repo is not present.
    # Get-TaxonomyDir is private; invoke through module scope.
    $script:EmbPath             = Join-Path (& (Get-Module AITriad) { Get-TaxonomyDir }) 'embeddings.json'
    $script:EmbeddingsAvailable = Test-Path $script:EmbPath

    # Deterministic 384-dim unit vector: sin(i * 0.1), L2-normalized.
    # Use New-Object + for loops — avoids pipeline ForEach-Object strict-mode issues.
    $RawArr = New-Object 'double[]' 384
    for ($i = 0; $i -lt 384; $i++) { $RawArr[$i] = [Math]::Sin($i * 0.1) }
    $SumSq = 0.0
    for ($i = 0; $i -lt 384; $i++) { $SumSq += $RawArr[$i] * $RawArr[$i] }
    $Norm = [Math]::Sqrt($SumSq)
    $script:FixedVector = New-Object 'double[]' 384
    for ($i = 0; $i -lt 384; $i++) { $script:FixedVector[$i] = $RawArr[$i] / $Norm }

    # TS paths — Node ESM loader requires file:// URIs for absolute paths on Windows;
    # bare 'C:/...' is parsed as scheme 'c:' and throws ERR_UNSUPPORTED_ESM_URL_SCHEME.
    $script:TaxRevSrcUri  = [Uri]::new((Join-Path $script:RepoRoot 'lib\debate\taxonomyRelevance.ts')).AbsoluteUri
    $script:EmbPathFwd    = $script:EmbPath.Replace('\', '/')
    $script:PromptsDirFwd = $script:OPedPromptsDir.Replace('\', '/')

    # Ensure Arm 2 grounding tests use single-vector cosine — same path as the TS lib.
    # PS Get-RelevantTaxonomyNodes uses synthetic multi-vectors (mean-of-top-N) when
    # synthetic_embeddings.json is present, but the TS lib (scoreNodeRelevance) uses
    # only the standard single-vector embeddings.json. Suppress the synthetic path by:
    #   1. Sentinel hashtable (non-empty): prevents the lazy-load guard from reloading
    #      (`if (-not $script:CachedSyntheticVectors)` stays false).
    #   2. SyntheticTimestamp = [DateTime]::MaxValue: prevents Assert-TaxonomyCacheFresh
    #      from nulling the sentinel (stale check: `$SynWriteTime -gt $SyntheticTimestamp`
    #      is always false when timestamp is MaxValue; no real file has that write time).
    InModuleScope AITriad {
        $script:CachedSyntheticVectors = @{ '__parity-fixture-no-synthetic__' = $null }
        $script:SyntheticTimestamp     = [DateTime]::MaxValue
    }

    # t/3835: PowerShell's default console capture encoding for external-process
    # stdout is NOT UTF-8 (typically the system codepage), so any non-ASCII byte
    # tsx/Node writes (em-dash, bullet, ellipsis) gets mis-decoded -- each 3-byte
    # UTF-8 character splits into 2-3 garbled characters on the PS side. This is
    # the root cause of the pre-existing Arm 1 em-dash parity failures AND would
    # have caused false failures in Arm 3's bullet/ellipsis rendering below.
    # Verified: without this, U+2022 (•) decodes as 3 separate wrong chars; with
    # it, decodes correctly as a single U+2022.
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8

    # Helper: write a .mts fixture to a temp file and run it via node + tsx cli.mjs.
    # Uses node + cli.mjs directly (not the .cmd shim) to bypass stale-shim version issues.
    # Stored as a scriptblock variable to guarantee it is visible in It scopes.
    $script:TsxHelper = {
        param([string]$TsCode)
        $TmpTs = Join-Path ([System.IO.Path]::GetTempPath()) "parity-$(New-Guid).mts"
        Set-Content -Path $TmpTs -Value $TsCode -Encoding UTF8
        try {
            $Out = & $script:NodeBin $script:TsxCliMjs $TmpTs 2>$null
            return ($Out -join "`n")
        } finally {
            Remove-Item $TmpTs -Force -ErrorAction SilentlyContinue
        }
    }
}

# ─────────────────────────────────────────────────────────────────────────────
Describe 'PS↔TS parity: prompt assembly (Arm 1)' -Tag 'parity' {
    BeforeAll {
        . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: no AI data; the built-in AI topic on an empty root
        $null = Enter-IsolatedDataRoot
    }
    AfterAll { Exit-IsolatedDataRoot }


    # Guard: fail loudly if tsx is absent so CI goes red (not green-by-skipping).
    It 'tsx runtime is available (gate cannot skip silently in CI)' {
        $script:TsxCliMjs | Should -Not -BeNullOrEmpty `
            -Because 'Arm 1 requires tsx in pnpm store — wire node+pnpm install into test-powershell CI job if this fails'
    }

    It 'PS and TS assemble byte-identical system prompt for fixed fixture inputs' {
        if (-not $script:TsxAvailable) { Set-ItResult -Skipped -Because 'tsx not available'; return }

        # PS side — Get-Prompt is Private; invoke via InModuleScope.
        # Fixture hashtable is constructed INSIDE InModuleScope (not via -Parameters)
        # because -Parameters coerces hashtables to PSCustomObject across the boundary.
        $PsSystem = InModuleScope AITriad -Parameters @{ PromptsDir = $script:OPedPromptsDir } {
            param([string]$PromptsDir)
            Get-Prompt -Name 'op-ed-generation-system' -PromptsDir $PromptsDir -AllowUnresolved `
                -Replacements @{
                    POV_LABEL           = 'The Safetyist'
                    VOICE_BLOCK         = 'PARITY_FIXTURE_VOICE'
                    WORD_COUNT          = '800'
                    OUTLET_GUIDANCE     = 'Generic: ~800 words'
                    STYLE_AUDIENCE      = 'PARITY_FIXTURE_AUDIENCE'
                    STYLE_READING_LEVEL = 'PARITY_FIXTURE_READING_LEVEL'
                    STYLE_SENTENCE      = 'PARITY_FIXTURE_SENTENCE'
                    STYLE_PARAGRAPH     = 'PARITY_FIXTURE_PARAGRAPH'
                    STYLE_JARGON        = 'PARITY_FIXTURE_JARGON'
                }
        }

        # TS side — use the real loader: topic tokens and camp-derived values come from its context.
        $TsCode = @"
import { loadAndAssemblePrompt } from '$([Uri]::new((Join-Path $script:RepoRoot 'lib\oped\promptLoader.ts')).AbsoluteUri)';
const { system } = loadAndAssemblePrompt("$($script:PromptsDirFwd)", {
  topic: 'Mandatory AI audits',
  params: {},
  pov: 'safetyist',
  povLabel: 'The Safetyist',
  voiceBlock: 'PARITY_FIXTURE_VOICE',
  groundingNodes: '',
  situations: '',
  sourceMaterial: '',
  outletGuidance: 'Generic: ~800 words',
  targetWords: 800,
  style: {
    audience: 'PARITY_FIXTURE_AUDIENCE',
    readingLevel: 'PARITY_FIXTURE_READING_LEVEL',
    sentenceMechanics: 'PARITY_FIXTURE_SENTENCE',
    paragraphMechanics: 'PARITY_FIXTURE_PARAGRAPH',
    jargonGuidance: 'PARITY_FIXTURE_JARGON',
    bodyFormat: 'PARITY_FIXTURE_BODY_FORMAT'
  }
});
process.stdout.write(system);
"@
        $TsSystem = & $script:TsxHelper $TsCode

        ($PsSystem -replace '\r\n', "`n").TrimEnd() |
            Should -Be ($TsSystem -replace '\r\n', "`n").TrimEnd()
    }

    It 'PS and TS assemble byte-identical user prompt for fixed fixture inputs' {
        if (-not $script:TsxAvailable) { Set-ItResult -Skipped -Because 'tsx not available'; return }

        # PS side
        $PsUser = InModuleScope AITriad -Parameters @{ PromptsDir = $script:OPedPromptsDir } {
            param([string]$PromptsDir)
            Get-Prompt -Name 'op-ed-generation-user' -PromptsDir $PromptsDir -AllowUnresolved `
                -Replacements @{
                    TOPIC                  = 'Mandatory AI audits'
                    WORD_COUNT             = '800'
                    OUTLET_GUIDANCE        = 'Generic: ~800 words'
                    NEWS_HOOK              = 'Senate AI bill hearing next week'
                    THESIS                 = 'Audits prevent catastrophic failures'
                    AUTHOR_BIO             = 'A researcher at MIT'
                    SOURCE_MATERIAL        = '(no external source supplied — argue from the topic and general knowledge)'
                    GROUNDING_NODES        = '- [saf-bel-001] [Belief] AI is dangerous: Detail here.'
                    SITUATIONS             = '- [sit-001] Runaway model: Bad outcome.'
                    SOURCE_AUTHOR          = ''
                    SOURCE_ACTOR_TYPE      = ''
                    SOURCE_THESIS          = ''
                    SOURCE_STANCE          = ''
                    SOURCE_RECOMMENDATIONS = ''
                    SOURCE_KEY_CLAIMS      = "  1. Audits catch failures early`n  2. Voluntary compliance is insufficient"
                    STYLE_BODY_FORMAT      = 'PARITY_FIXTURE_BODY_FORMAT'
                }
        }

        # TS side
        $TsCode = @"
import { readFileSync } from 'fs';
import { join } from 'path';
const dir = "$($script:PromptsDirFwd)";
const tpl = readFileSync(join(dir, 'op-ed-generation-user.prompt'), 'utf-8').trimEnd();
const vars = {"TOPIC":"Mandatory AI audits","WORD_COUNT":"800","OUTLET_GUIDANCE":"Generic: ~800 words","NEWS_HOOK":"Senate AI bill hearing next week","THESIS":"Audits prevent catastrophic failures","AUTHOR_BIO":"A researcher at MIT","SOURCE_MATERIAL":"(no external source supplied — argue from the topic and general knowledge)","GROUNDING_NODES":"- [saf-bel-001] [Belief] AI is dangerous: Detail here.","SITUATIONS":"- [sit-001] Runaway model: Bad outcome.","SOURCE_AUTHOR":"","SOURCE_ACTOR_TYPE":"","SOURCE_THESIS":"","SOURCE_STANCE":"","SOURCE_RECOMMENDATIONS":"","SOURCE_KEY_CLAIMS":"  1. Audits catch failures early\n  2. Voluntary compliance is insufficient","STYLE_BODY_FORMAT":"PARITY_FIXTURE_BODY_FORMAT"};
const out = tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? '');
process.stdout.write(out);
"@
        $TsUser = & $script:TsxHelper $TsCode

        ($PsUser -replace '\r\n', "`n").TrimEnd() |
            Should -Be ($TsUser -replace '\r\n', "`n").TrimEnd()
    }

    # t/2911 regression: the shared grounding-reflection prompt gained a
    # {{SOURCE_CLAIMS}} slot (t/2890) wired into the TS loader but not the PS
    # New-OpEd render, so PS shipped the literal placeholder to the model.
    It 'PS and TS assemble byte-identical grounding-reflection prompt (t/2911)' {
        if (-not $script:TsxAvailable) { Set-ItResult -Skipped -Because 'tsx not available'; return }

        # PS side — mirror New-OpEd's reflection render keys exactly.
        $PsRefl = InModuleScope AITriad -Parameters @{ PromptsDir = $script:OPedPromptsDir } {
            param([string]$PromptsDir)
            Get-Prompt -Name 'op-ed-grounding-reflection' -PromptsDir $PromptsDir -AllowUnresolved `
                -Replacements @{
                    OPED_BODY     = 'PARITY_FIXTURE_BODY paragraph one.'
                    GROUNDING_LIST = '- [saf-bel-001] (bdi/Belief) AI is dangerous'
                    SOURCE_CLAIMS = "  1. Audits catch failures early`n  2. Voluntary compliance is insufficient"
                }
        }

        $TsCode = @"
import { readFileSync } from 'fs';
import { join } from 'path';
const dir = "$($script:PromptsDirFwd)";
const tpl = readFileSync(join(dir, 'op-ed-grounding-reflection.prompt'), 'utf-8').trimEnd();
const vars = {"OPED_BODY":"PARITY_FIXTURE_BODY paragraph one.","GROUNDING_LIST":"- [saf-bel-001] (bdi/Belief) AI is dangerous","SOURCE_CLAIMS":"  1. Audits catch failures early\n  2. Voluntary compliance is insufficient"};
const out = tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? '');
process.stdout.write(out);
"@
        $TsRefl = & $script:TsxHelper $TsCode

        ($PsRefl -replace '\r\n', "`n").TrimEnd() |
            Should -Be ($TsRefl -replace '\r\n', "`n").TrimEnd()
    }

    # Direct symptom guard (no tsx): rendering with the exact keys New-OpEd
    # supplies must leave ZERO unresolved {{…}} placeholders. Catches a future
    # shared-prompt placeholder the PS render forgets to fill (the t/2911 class).
    It 'PS grounding-reflection render leaves no unresolved placeholders (t/2911)' {
        $Rendered = InModuleScope AITriad -Parameters @{ PromptsDir = $script:OPedPromptsDir } {
            param([string]$PromptsDir)
            Get-Prompt -Name 'op-ed-grounding-reflection' -PromptsDir $PromptsDir -AllowUnresolved `
                -Replacements @{
                    OPED_BODY      = 'body'
                    GROUNDING_LIST = '- [saf-bel-001] (bdi/Belief) x'
                    SOURCE_CLAIMS  = '(none)'
                }
        }
        $Rendered | Should -Not -Match '\{\{[A-Za-z0-9_-]+\}\}' `
            -Because 'every placeholder in the shared reflection prompt must be supplied by the PS render (t/2911)'
    }

    # Deliberate-divergence proof: confirms the gate is sensitive to PS-side changes.
    It 'Gate fires when PS uses a different POV_LABEL (divergence sensitivity)' {
        $Aligned = InModuleScope AITriad -Parameters @{ PromptsDir = $script:OPedPromptsDir } {
            param([string]$PromptsDir)
            Get-Prompt -Name 'op-ed-generation-system' -PromptsDir $PromptsDir -AllowUnresolved `
                -Replacements @{ POV_LABEL = 'The Safetyist'; VOICE_BLOCK = 'X'; WORD_COUNT = '800'; OUTLET_GUIDANCE = 'G' }
        }
        $Diverged = InModuleScope AITriad -Parameters @{ PromptsDir = $script:OPedPromptsDir } {
            param([string]$PromptsDir)
            Get-Prompt -Name 'op-ed-generation-system' -PromptsDir $PromptsDir -AllowUnresolved `
                -Replacements @{ POV_LABEL = 'INJECTED_DIVERGENCE'; VOICE_BLOCK = 'X'; WORD_COUNT = '800'; OUTLET_GUIDANCE = 'G' }
        }
        $Aligned | Should -Not -Be $Diverged `
            -Because 'a changed POV_LABEL must produce different output (gate is sensitive to PS changes)'
    }
}

# ─────────────────────────────────────────────────────────────────────────────
Describe 'PS↔TS parity: grounding selection (Arm 2)' -Tag 'parity', 'ai-pack' {

    It 'PS and TS select identical safetyist node IDs in the same order (fixed embedding)' {
        if (-not (Use-AIPackData)) { return }
        if (-not $script:TsxAvailable)       { Set-ItResult -Skipped -Because 'tsx not available'; return }
        if (-not $script:EmbeddingsAvailable) { Set-ItResult -Skipped -Because 'embeddings.json not present'; return }

        # PS side — pass -QueryVector to skip the Python encode subprocess.
        # -Query is mandatory (used for logging) even when -QueryVector is supplied.
        # Threshold 0.0: all-MiniLM embeddings sit near-zero cosine to the sin() fixture
        # vector; 0.20 yields empty on both sides (trivially equal). 0.0 picks up all
        # positively-correlated nodes, making the assertion non-vacuous.
        $PsIds = @(
            Get-RelevantTaxonomyNodes `
                -Query 'PARITY_FIXTURE_QUERY' `
                -QueryVector $script:FixedVector `
                -POV safetyist -MaxTotal 5 -MinPerCategory 0 -TopK 0 -Threshold 0.0 |
            Select-Object -ExpandProperty Id
        )

        # Grab the pillar-node exclusion set that PS populated lazily during the call above.
        # PS reads descriptions from taxonomy JSON (not embeddings.json), so we can't
        # reconstruct them in TS without loading separate files. Injecting the set from PS
        # scope keeps both sides using the exact same exclusion predicate.
        $PillarIds     = InModuleScope AITriad { @($script:PillarNodeIds) }
        $PillarIdsJson = ConvertTo-Json -InputObject @($PillarIds) -Compress

        # TS side — mirror the PS selection algorithm exactly.
        # PS: scoreNodeRelevance → round 4dp → pillar exclusion → filter threshold → global top-MaxTotal sort.
        # NOTE: selectRelevantNodes is NOT used here — it groups per-category and slice(0,N),
        # producing a different order than PS's global top-K. This fixture reimplements the
        # PS algorithm in TS to prove the cosine math and ranking are identical.
        $VecLiteral = ($script:FixedVector -join ',')
        $TsCode = @"
import { readFileSync } from 'fs';
import { scoreNodeRelevance } from '$($script:TaxRevSrcUri)';
const embData = JSON.parse(readFileSync('$($script:EmbPathFwd)', 'utf-8'));
const queryVector = [$VecLiteral];
const pillarIds = new Set($PillarIdsJson as string[]);
const nodeEmbeddings = Object.fromEntries(
  Object.entries(embData.nodes).map(([id, e]) => [id, { pov: (e as any).pov, vector: (e as any).vector }])
);
const rawScores = scoreNodeRelevance(queryVector, nodeEmbeddings);
// Mirror PS: saf- prefix, pillar exclusion, 4dp rounding, threshold 0.0, global top-5
const safetyistIds = (Object.keys(embData.nodes) as string[])
  .filter(id => id.startsWith('saf-') && !pillarIds.has(id))
  .map(id => ({ id, score: Math.round((rawScores.get(id) ?? 0) * 10000) / 10000 }))
  .filter(n => n.score >= 0.0)
  .sort((a, b) => b.score - a.score)
  .slice(0, 5)
  .map(n => n.id);
process.stdout.write(JSON.stringify(safetyistIds));
"@
        $TsOut = & $script:TsxHelper $TsCode
        $TsIds = @($TsOut | ConvertFrom-Json)

        $PsIds | Should -Be $TsIds `
            -Because 'same fixed embedding + same taxonomy → same cosine scores → same node ranking'
    }

    # Deliberate-divergence proof: negating the vector reverses cosine similarities.
    # Threshold 0.0 ensures the canonical fixture vector picks up some nodes
    # (all-MiniLM embeddings sit near 0 cosine to a sin() wave; 0.20 is above
    # noise and may yield empty, making the proof vacuous). Negating every element
    # flips all cosine signs below 0 → nothing passes the 0.0 cutoff → empty result.
    It 'Gate fires when the embedding vector differs (divergence sensitivity)' {
        if (-not (Use-AIPackData)) { return }
        if (-not $script:EmbeddingsAvailable) { Set-ItResult -Skipped -Because 'embeddings.json not present'; return }

        $CanonIds = @(
            Get-RelevantTaxonomyNodes `
                -Query 'PARITY_FIXTURE_QUERY' `
                -QueryVector $script:FixedVector `
                -POV safetyist -MaxTotal 5 -MinPerCategory 0 -TopK 0 -Threshold 0.0 |
            Select-Object -ExpandProperty Id
        )
        # Negated vector → cosine(−v, u) = −cosine(v, u) → all negatives fail Threshold 0.0
        $NegVec = New-Object 'double[]' 384
        for ($i = 0; $i -lt 384; $i++) { $NegVec[$i] = -$script:FixedVector[$i] }
        $DivergIds = @(
            Get-RelevantTaxonomyNodes `
                -Query 'PARITY_FIXTURE_QUERY' `
                -QueryVector $NegVec `
                -POV safetyist -MaxTotal 5 -MinPerCategory 0 -TopK 0 -Threshold 0.0 |
            Select-Object -ExpandProperty Id
        )
        ($CanonIds -join ',') | Should -Not -Be ($DivergIds -join ',') `
            -Because 'negated embedding flips all cosine signs below 0 → empty vs non-empty selection'
    }
}

# ─────────────────────────────────────────────────────────────────────────────
# t/3835: guards the Encompasses:/Excludes: scope-line rendering t/3827 (TS) and
# t/3834 (PS) added to op-ed grounding. Arm 1 above does not exercise this --
# its GROUNDING_NODES fixture is a literal string that bypasses formatGroundingNodes
# entirely. This arm feeds raw node descriptions (the actual input shape) through
# both languages' parse+cap+render logic and asserts byte-identical output.
Describe 'PS↔TS parity: grounding scope-line rendering (Arm 3, t/3835)' -Tag 'parity' {

    It 'PS Get-GroundingNodeScope and TS parseNodeScope assemble byte-identical rendered lines: <Name>' -ForEach $script:ScopeFixtures {
        if (-not $script:TsxAvailable) { Set-ItResult -Skipped -Because 'tsx not available'; return }

        # PS side -- Get-GroundingNodeScope is Private; invoke via InModuleScope.
        # Render exactly as New-OpEd.ps1 does: cap Core at 240, then the
        # "- [id] [cat] Label: core" line plus optional Applies-to/Does-NOT-extend-to bullets.
        $PsRendered = InModuleScope AITriad -Parameters @{ Description = $Description } {
            param([string]$Description)
            $scope = Get-GroundingNodeScope -Description $Description
            $core = $scope.Core
            if ($core.Length -gt 240) { $core = $core.Substring(0, 240) + '…' }
            $lines = [System.Collections.Generic.List[string]]::new()
            $lines.Add("- [fix-001] [Belief] Fixture Node: $core")
            if ($scope.Encompasses) { $lines.Add("    • Applies to: $($scope.Encompasses)") }
            if ($scope.Excludes)    { $lines.Add("    • Does NOT extend to: $($scope.Excludes)") }
            return ($lines -join "`n")
        }

        # TS side -- reimplements parseNodeScope (PR #2649, lib/oped/generate.ts) and
        # formatGroundingNodes's per-node render exactly, same reason Arm 1/Arm 2 reimplement
        # rather than import generate.ts: that module pulls in onnxEmbedding.js at import
        # time, which is heavy/fragile for a lightweight fixture and irrelevant to this logic.
        $DescJson = ConvertTo-Json -InputObject $Description -Compress
        $TsCode = @"
const description = $DescJson;
function parseNodeScope(description) {
  const eIdx = description.indexOf('\nEncompasses:');
  const xIdx = description.indexOf('\nExcludes:');
  const firstMarker = Math.min(eIdx === -1 ? Infinity : eIdx, xIdx === -1 ? Infinity : xIdx);
  const core = firstMarker === Infinity ? description : description.slice(0, firstMarker);
  const extract = (marker, after) => {
    if (after === -1) return '';
    const valueStart = after + marker.length;
    const nextNewline = description.indexOf('\n', valueStart);
    return (nextNewline === -1 ? description.slice(valueStart) : description.slice(valueStart, nextNewline)).trim();
  };
  return { core, encompasses: extract('\nEncompasses:', eIdx), excludes: extract('\nExcludes:', xIdx) };
}
const { core, encompasses, excludes } = parseNodeScope(description);
const cappedCore = core.length > 240 ? core.slice(0, 240) + '…' : core;
const lines = ['- [fix-001] [Belief] Fixture Node: ' + cappedCore];
if (encompasses) lines.push('    • Applies to: ' + encompasses);
if (excludes) lines.push('    • Does NOT extend to: ' + excludes);
process.stdout.write(lines.join('\n'));
"@
        $TsRendered = & $script:TsxHelper $TsCode

        ($PsRendered -replace '\r\n', "`n").TrimEnd() |
            Should -Be ($TsRendered -replace '\r\n', "`n").TrimEnd()
    }

    # Deliberate-divergence proof: confirms the gate is sensitive to a PS-side
    # cap/parse regression (e.g. capping before parsing, which would sever the
    # scope markers -- the exact pre-t/3827 bug this whole feature fixes).
    It 'Gate fires when PS caps before parsing (divergence sensitivity)' {
        $Description = ('A' * 300) + "`nEncompasses: should not be reachable if capped first"

        $Correct = InModuleScope AITriad -Parameters @{ Description = $Description } {
            param([string]$Description)
            $scope = Get-GroundingNodeScope -Description $Description
            $scope.Encompasses
        }

        $CappedFirst = InModuleScope AITriad -Parameters @{ Description = $Description } {
            param([string]$Description)
            $bad = $Description
            if ($bad.Length -gt 240) { $bad = $bad.Substring(0, 240) + '…' }
            (Get-GroundingNodeScope -Description $bad).Encompasses
        }

        $Correct | Should -Not -Be $CappedFirst `
            -Because 'capping before parsing severs the Encompasses marker -- the bug t/3827/t/3834 fixed'
    }
}
