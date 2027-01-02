# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Version 5.1
<#
.SYNOPSIS
    Multi-backend AI API helper functions for AI Triad document enrichment.
.DESCRIPTION
    Supports Gemini (Google), Claude (Anthropic), and Groq backends with a
    unified Invoke-AIApi dispatcher.  Separated into a module to avoid AMSI
    false-positive detections triggered by REST API calls and safety-category
    strings.
#>

# ─────────────────────────────────────────────────────────────────────────────
# Model Registry — loaded from ai-models.json (single source of truth)
# Falls back to hardcoded defaults if the file is missing.
# ─────────────────────────────────────────────────────────────────────────────
$script:ModelRegistry = @{}
$script:ModelPricing  = $null   # USD per 1M tokens by model id, for the spending limit (t/3905)
$script:RetiredModels = @{}   # t/3872: old id -> replacement, applied when the call is made
$script:FallbackChains = @{}
$script:ContextWindows = @{ gemini = 1048576; claude = 200000; groq = 131072; openai = 131072; zai = 1000000; moonshot = 1000000; xai = 500000; deepseek = 65536 }
$script:DebateTiers = @{ basic = @{}; advanced = @{} }
$script:LastApiKeySource = ''
$script:AIApiLoggedThisSession = $false
$script:AIApiLastModel = ''
# Correlation token for log attribution. In a parallel batch (ForEach-Object
# -Parallel) each worker runspace re-imports this module, so this $script: var
# is runspace-local — set it per-doc via Set-AIApiCorrelationId and every
# downstream Invoke-AIApi log line in that runspace carries the doc's id. This
# is what lets interleaved [AI] Backend lines be attributed to a document
# (t/1647).
$script:AIApiCorrelationId = ''
$script:AIApiLastCorrelationId = ''
# t/4164 (mirrors lib/ai-client/providers/claude.ts, t/3942): current Claude models (Opus 4.7+,
# Sonnet 5+, Fable, Haiku 5.5) return 400 "`temperature` is deprecated for this model" for ANY
# temperature. Per-process, per-ApiModelId memo: the first rejection is WARNed once and recorded
# here (Invoke-AIApiRequest); New-AIClaudeRequestBody then omits temperature for that model.
# Deliberately NOT an ai-models.json field: that is a config-schema change (T2).
$script:ClaudeSamplingRejected = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)

# t/3884 (ruling t/3875#3): Azure upgrades some deployments in place to reasoning models, which refuse max_tokens and temperature.
# Per-process memo of the deployments that did; New-AIApiRequest then sends them the newer form.
$script:AzureNewFormDeployments = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)

function Set-AIApiCorrelationId {
    <#
    .SYNOPSIS
        Sets (or clears) the correlation token prefixed to Invoke-AIApi log lines.
    .DESCRIPTION
        The token — typically a document id — is prepended to every subsequent
        "[AI] Backend: ..." log line emitted by Invoke-AIApi in the current
        runspace, so that in a parallel batch (ForEach-Object -Parallel, one
        runspace per doc) an interleaved backend line can be attributed to the
        document that produced it (t/1647). Pass an empty string to clear it.

        Runspace scope: each -Parallel worker re-imports this module, so the
        underlying $script: var is worker-local and never bleeds across docs.
    .PARAMETER Id
        The correlation token to prefix. Empty/whitespace clears it.
    .EXAMPLE
        Set-AIApiCorrelationId $Doc.DocId
        # subsequent AI calls log: [AI] my-doc-slug | Backend: gemini | ...
    #>
    [CmdletBinding()]
    param([AllowEmptyString()][string]$Id)
    if ($null -eq $Id) { $Id = '' }
    $script:AIApiCorrelationId = $Id
}

function Get-AIApiCorrelationPrefix {
    <#
    .SYNOPSIS
        Returns the log-line prefix for the current correlation token.
    .DESCRIPTION
        Central formatter for the "[AI] <doc> | " prefix used by Invoke-AIApi log
        lines (t/1647). Returns "<token> | " when a token is set via
        Set-AIApiCorrelationId, or '' when none is set. The log block calls this
        so the exact production prefix logic is unit-testable without a real AI
        call.
    #>
    [CmdletBinding()]
    param()
    if (-not [string]::IsNullOrWhiteSpace($script:AIApiCorrelationId)) {
        return "$($script:AIApiCorrelationId) | "
    }
    return ''
}

# t/3923: the data marking shared with AITriad (dev layout: scripts/AITriad/Private/; packaged: Private/).
$_priceFactorPath = Join-Path $PSScriptRoot 'AITriad' 'Private' 'AIInputPriceFactor.ps1'
if (-not (Test-Path -LiteralPath $_priceFactorPath)) { $_priceFactorPath = Join-Path $PSScriptRoot 'Private' 'AIInputPriceFactor.ps1' }
. $_priceFactorPath
$_documentDataPath = Join-Path $PSScriptRoot 'AITriad' 'Private' 'DocumentData.ps1'
if (-not (Test-Path -LiteralPath $_documentDataPath)) { $_documentDataPath = Join-Path $PSScriptRoot 'Private' 'DocumentData.ps1' }
# A copy of this module without it can still load; Get-AIMetadata then fails at the call, so nothing is sent unmarked.
if (Test-Path -LiteralPath $_documentDataPath) { . $_documentDataPath }

$_aiModelsPath = Join-Path (Split-Path $PSScriptRoot -Parent) 'ai-models.json'
if (-not (Test-Path $_aiModelsPath)) {
    $_aiModelsPath = Join-Path $PSScriptRoot 'ai-models.json'
}
# Also try repo root (two levels up from scripts/)
if (-not (Test-Path $_aiModelsPath)) {
    $_aiModelsPath = Join-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) 'ai-models.json'
}

if (Test-Path $_aiModelsPath) {
    try {
        $_aiConfig = Get-Content -Raw -Path $_aiModelsPath | ConvertFrom-Json
        if ($_aiConfig.PSObject.Properties['pricing']) { $script:ModelPricing = $_aiConfig.pricing }
        foreach ($_m in $_aiConfig.models) {
            $script:ModelRegistry[$_m.id] = @{
                Backend    = $_m.backend
                ApiModelId = if ($_m.PSObject.Properties['apiModelId']) { $_m.apiModelId } else { $_m.id }
            }
            # t/3693: some providers accept only one temperature; keep the registry's value for the request builder.
            if ($_m.PSObject.Properties['fixedTemperature']) { $script:ModelRegistry[$_m.id].FixedTemperature = [double]$_m.fixedTemperature }
        }
        if ($_aiConfig.PSObject.Properties['retiredModels'] -and $_aiConfig.retiredModels) {
            foreach ($_prop in $_aiConfig.retiredModels.PSObject.Properties) {
                $script:RetiredModels[$_prop.Name] = [string]$_prop.Value
            }
        }
        if ($_aiConfig.PSObject.Properties['fallbackChains'] -and $_aiConfig.fallbackChains) {
            foreach ($_prop in $_aiConfig.fallbackChains.PSObject.Properties) {
                $script:FallbackChains[$_prop.Name] = @($_prop.Value)
            }
        }
        if ($_aiConfig.PSObject.Properties['contextWindows'] -and $_aiConfig.contextWindows) {
            foreach ($_prop in $_aiConfig.contextWindows.PSObject.Properties) {
                $script:ContextWindows[$_prop.Name] = [int]$_prop.Value
            }
        }
        if ($_aiConfig.PSObject.Properties['debateTiers'] -and $_aiConfig.debateTiers) {
            foreach ($_tier in @('basic', 'advanced')) {
                $tierObj = $_aiConfig.debateTiers.$_tier
                if ($tierObj) {
                    foreach ($_prop in $tierObj.PSObject.Properties) {
                        $script:DebateTiers[$_tier][$_prop.Name] = $_prop.Value
                    }
                }
            }
        }
        Write-Verbose "AIEnrich: loaded $($script:ModelRegistry.Count) models, $($script:FallbackChains.Count) fallback chains from ai-models.json"
    }
    catch {
        Write-Warning "AIEnrich: failed to load ai-models.json — $($_.Exception.Message). Using hardcoded fallback."
    }
}
else {
    # Fallback-Path Logging (docs/error-handling.md; t/3179 Finding 7): the file-not-found path is
    # as anomalous as a parse failure (which warns above) — warn rather than silently dropping to
    # the hardcoded registry, which may be stale relative to ai-models.json.
    Write-Warning "AIEnrich: ai-models.json not found at any candidate path (last tried: $_aiModelsPath) — using hardcoded fallback model list (may be stale)."
}

# Fallback if ai-models.json missing or empty
if ($script:ModelRegistry.Count -eq 0) {
    $script:ModelRegistry = @{
        'gemini-flash-lite-latest' = @{ Backend = 'gemini';  ApiModelId = 'gemini-flash-lite-latest' }
        'gemini-2.5-flash-lite' = @{ Backend = 'gemini';  ApiModelId = 'gemini-2.5-flash-lite' }
        'claude-opus-4'         = @{ Backend = 'claude';  ApiModelId = 'claude-opus-4-20250514' }
        'claude-haiku-3.5'      = @{ Backend = 'claude';  ApiModelId = 'claude-3-5-haiku-20241022' }
        'groq-openai-gpt-oss-120b' = @{ Backend = 'groq'; ApiModelId = 'openai/gpt-oss-120b' }   # t/4165: llama-3.3-70b and llama-4-scout are retired
    }
}

# ─────────────────────────────────────────────────────────────────────────────
# Protect-SensitiveText — secret redaction for AI error logging (t/2530 L14, t/3140).
# MUST live in THIS module: Invoke-AIApi's all-retries-exhausted error path (below) calls it,
# and AIEnrich is imported as a SEPARATE module (own scope) — a copy in AITriad/Private is NOT
# visible here, so the error path threw 'Protect-SensitiveText not recognized', masking the real
# HTTP error and failing every caller on any AI error (t/3123 smoke-batch finding).
# ─────────────────────────────────────────────────────────────────────────────
function Protect-SensitiveText {
    <#
    .SYNOPSIS
        Redacts secret-looking tokens from text before it is logged.
    .DESCRIPTION
        AI API error bodies and exception messages can echo API keys, bearer
        tokens, or `key=` query parameters straight into warnings and logs.
        This replaces known secret shapes — and any explicitly-supplied literal
        secret values — with [REDACTED], then caps the length, so diagnostics
        never leak credentials.
    .PARAMETER Text
        The text to scrub. Null/empty is returned unchanged.
    .PARAMETER Secret
        Zero or more literal secret values to redact wherever they appear
        (e.g. the resolved API key in scope at the call site).
    .PARAMETER MaxLength
        Cap the returned length (default 1000). 0 disables the cap.
    .EXAMPLE
        Write-Warning "Response body: $(Protect-SensitiveText -Text $ErrBody -Secret $ResolvedKey)"
    #>
    [CmdletBinding()]
    param(
        [Parameter(Position = 0, ValueFromPipeline)]
        [AllowEmptyString()]
        [AllowNull()]
        [string]$Text,

        [string[]]$Secret = @(),

        [int]$MaxLength = 1000
    )

    process {
        if ([string]::IsNullOrEmpty($Text)) { return $Text }

        $out = $Text

        # 1) Explicit literal secrets first, longest-first so a shorter secret
        #    that is a substring of a longer one doesn't leave a partial behind.
        foreach ($s in (@($Secret) | Where-Object { $_ } | Sort-Object { $_.Length } -Descending)) {
            $out = $out.Replace($s, '[REDACTED]')
        }

        # 2) Known secret shapes. Token-shaped patterns run BEFORE the header
        #    key/value pattern: otherwise "Authorization: Bearer <tok>" has only
        #    "Bearer" eaten as the value, leaving the token behind.
        $patterns = @(
            '(?i)\bBearer\s+[A-Za-z0-9._\-]+'
            'AIza[0-9A-Za-z\-_]{20,}'        # Google API key (AIza… classic)
            'AQ\.[0-9A-Za-z\-_\.]{20,}'      # Google API key (AQ.… newer format, t/3140)
            'sk-[A-Za-z0-9\-_]{16,}'         # OpenAI / Anthropic style
            'gsk_[A-Za-z0-9]{16,}'           # Groq
            '(?i)\bkey=[^&\s"'']+'           # ?key= query parameter
            '(?i)(x-goog-api-key|api[_-]?key|authorization)["'']?\s*[:=]\s*["'']?[^\s"'',&}]+'
        )
        foreach ($p in $patterns) {
            $out = [regex]::Replace($out, $p, '[REDACTED]')
        }

        if ($MaxLength -gt 0 -and $out.Length -gt $MaxLength) {
            $out = $out.Substring(0, $MaxLength) + '…[truncated]'
        }

        return $out
    }
}

# ─────────────────────────────────────────────────────────────────────────────
# Resolve-AIApiKey
# Resolves the API key for a given backend using the priority:
#   explicit -ApiKey > backend-specific env var > AI_API_KEY fallback (gemini only, t/4102)
# ─────────────────────────────────────────────────────────────────────────────
<#
.SYNOPSIS
    Resolves the API key for a given AI backend.
.DESCRIPTION
    Determines the API key to use for an AI backend call using the following
    priority chain:

    1. Explicit key passed via -ExplicitKey parameter.
    2. Backend-specific environment variable (GEMINI_API_KEY, ANTHROPIC_API_KEY
       or CLAUDE_API_KEY, GROQ_API_KEY, OPENAI_API_KEY, AZURE_OPENAI_API_KEY).
    3. Gemini only: the generic fallback $env:AI_API_KEY. For any other
       backend, a set AI_API_KEY with no backend variable is refused with an
       error naming that backend's own variable (t/4102).

    Returns $null if no key is found at any level.  The resolved source is
    tracked in $script:LastApiKeySource for diagnostic logging.
.PARAMETER ExplicitKey
    An API key passed directly by the caller.  Takes highest priority.
.PARAMETER Backend
    The AI backend name: 'gemini', 'claude', or 'groq'.  Determines which
    environment variable to check.
.EXAMPLE
    $Key = Resolve-AIApiKey -Backend 'gemini'

    Resolves the Gemini API key from $env:GEMINI_API_KEY or $env:AI_API_KEY.
.EXAMPLE
    $Key = Resolve-AIApiKey -ExplicitKey 'sk-abc123' -Backend 'claude'

    Returns the explicit key, ignoring environment variables.
#>
$script:AIApiKeyEnvVarMap = @{
    'gemini' = @('GEMINI_API_KEY')
    'claude' = @('ANTHROPIC_API_KEY', 'CLAUDE_API_KEY')
    'groq'   = @('GROQ_API_KEY')
    'openai' = @('OPENAI_API_KEY')
    'azure'  = @('AZURE_OPENAI_API_KEY')
    'zai'    = @('ZAI_API_KEY')
    'moonshot' = @('MOONSHOT_API_KEY')
    'xai'    = @('XAI_API_KEY')
    'deepseek' = @('DEEPSEEK_API_KEY')
}
$script:AIApiKeyFallbackWarned = @{}
# FullyQualifiedErrorId of the gemini-only AI_API_KEY refusal (t/4102). Match it with Test-AIApiKeyGeminiOnlyRefusal.
$script:GeminiOnlyRefusalErrorId = 'AIApiKeyGeminiOnlyRefused'
# FullyQualifiedErrorId of the refusal of a key that is another backend's named credential (t/4087). Named in
# parallel with the TS KeyRefusalKind (lib/ai-client/apiKeyFallback.ts) so logs read the same from both tools.
# NO consumer branches on this id: every path surfaces the refusal, nothing softens it. That is why it shipped
# T0 (t/4110). THE EXEMPTION LAPSES the moment a consumer branches on it; that change is T1 or higher.
$script:ForeignCredentialRefusalErrorId = 'AIApiKeyForeignCredentialRefused'

function Test-AIApiKeyGeminiOnlyRefusal {
    <#
    .SYNOPSIS
        True when an ErrorRecord is Resolve-AIApiKey's gemini-only AI_API_KEY refusal (t/4102). Classifies by
        error kind (FullyQualifiedErrorId), so a listing path can soften exactly this refusal and nothing else.
    #>
    [CmdletBinding()]
    [OutputType([bool])]
    param([Parameter(Mandatory)][System.Management.Automation.ErrorRecord]$ErrorRecord)
    return ($ErrorRecord.FullyQualifiedErrorId -like "$script:GeminiOnlyRefusalErrorId*")
}

# The env var (of a backend OTHER than $Backend) that holds exactly $Key, or '' if none. A key equal to
# another backend's named variable IS that backend's credential, whatever route it took to get here.
function Get-AIApiKeyForeignOwner {
    param([string]$Key, [string]$Backend)
    $OwnVars = if ($script:AIApiKeyEnvVarMap.ContainsKey($Backend)) { @($script:AIApiKeyEnvVarMap[$Backend]) } else { @() }
    foreach ($Var in $OwnVars) {
        if ([System.Environment]::GetEnvironmentVariable($Var) -ceq $Key) { return '' }
    }
    foreach ($Other in ($script:AIApiKeyEnvVarMap.Keys | Sort-Object)) {
        if ($Other -eq $Backend) { continue }
        foreach ($Var in $script:AIApiKeyEnvVarMap[$Other]) {
            $Value = [System.Environment]::GetEnvironmentVariable($Var)
            if (-not [string]::IsNullOrWhiteSpace($Value) -and $Value -ceq $Key) { return $Var }
        }
    }
    ''
}

# t/4087: an env-var key may only ever reach the backend it is named for. Refuse, before any send, a key
# that is another backend's named credential. The message names variables, never key material.
function Assert-AIApiKeyBackend {
    param([string]$Key, [string]$Backend, [string]$Route)
    $Owner = Get-AIApiKeyForeignOwner -Key $Key -Backend $Backend
    if (-not $Owner) { return }
    $script:LastApiKeySource = "(refused: $Route matches `$env:$Owner)"
    $Message = @(
        "Goal:     Resolve an API key for the '$Backend' backend"
        "Error:    the $Route key is the value of `$env:$Owner, another backend's credential; it will not be sent to '$Backend' (t/4087)"
        'Location: Resolve-AIApiKey (AIEnrich.psm1)'
        "Resolve:  set the '$Backend' backend's own key variable, or pass -ApiKey with a key issued for '$Backend'"
    ) -join [Environment]::NewLine
    # Typed kind, named in parallel with AIApiKeyGeminiOnlyRefused and identical in the TS client (TL e/284#14).
    # Never softened anywhere: every path surfaces it.
    throw [System.Management.Automation.ErrorRecord]::new(
        [System.InvalidOperationException]::new($Message), $script:ForeignCredentialRefusalErrorId,
        [System.Management.Automation.ErrorCategory]::PermissionDenied, $Backend)
}

function Resolve-AIApiKey {
    [CmdletBinding()]
    param(
        [string]$ExplicitKey,
        [Parameter(Mandatory)][string]$Backend
    )

    if (-not [string]::IsNullOrWhiteSpace($ExplicitKey)) {
        Assert-AIApiKeyBackend -Key $ExplicitKey -Backend $Backend -Route 'explicit -ApiKey'
        $script:LastApiKeySource = 'explicit parameter'
        return $ExplicitKey
    }

    $BackendEnvVars = $script:AIApiKeyEnvVarMap[$Backend]
    foreach ($BackendEnvVar in $BackendEnvVars) {
        $BackendKey = [System.Environment]::GetEnvironmentVariable($BackendEnvVar)
        if (-not [string]::IsNullOrWhiteSpace($BackendKey)) {
            $script:LastApiKeySource = "`$env:$BackendEnvVar"
            return $BackendKey
        }
    }

    # AI_API_KEY is the generic fallback for the gemini backend ONLY (PI decision, t/4102). The fallback
    # can't say which provider's key it holds, so offering it elsewhere sends an unknown credential to that
    # provider. For any other backend a set AI_API_KEY is refused actionably, naming the variable the
    # backend actually reads. The message names variables, never key material.
    $Fallback = $env:AI_API_KEY
    if ($Backend -ne 'gemini' -and -not [string]::IsNullOrWhiteSpace($Fallback)) {
        $OwnVars = if ($script:AIApiKeyEnvVarMap.ContainsKey($Backend)) { @($script:AIApiKeyEnvVarMap[$Backend]) -join ' or ' } else { "the '$Backend' backend's key variable" }
        $script:LastApiKeySource = '(refused: $env:AI_API_KEY is gemini-only)'
        $Message = @(
            "Goal:     Resolve an API key for the '$Backend' backend"
            "Error:    no key for backend '$Backend': `$env:AI_API_KEY is set, but it is the fallback for the gemini backend only and is never sent to '$Backend' (t/4102)"
            'Location: Resolve-AIApiKey (AIEnrich.psm1)'
            "Resolve:  set $OwnVars, or pass -ApiKey with a key issued for '$Backend'"
        ) -join [Environment]::NewLine
        # A typed error kind, so callers classify this refusal by kind, never by message text or check order
        # (SO e/284#12). Only listing/status paths and SECONDARY cascade links may treat it as "not configured";
        # a call's primary backend always surfaces it, and it is never a reason to fail over.
        throw [System.Management.Automation.ErrorRecord]::new(
            [System.InvalidOperationException]::new($Message), $script:GeminiOnlyRefusalErrorId,
            [System.Management.Automation.ErrorCategory]::PermissionDenied, $Backend)
    }
    if (-not [string]::IsNullOrWhiteSpace($Fallback)) {
        Assert-AIApiKeyBackend -Key $Fallback -Backend $Backend -Route '$env:AI_API_KEY fallback'
        if (-not $script:AIApiKeyFallbackWarned.ContainsKey($Backend)) {
            $script:AIApiKeyFallbackWarned[$Backend] = $true
            Write-Warning "No key variable for the '$Backend' backend is set; using the generic `$env:AI_API_KEY fallback for '$Backend' (warned once per backend per session)."
        }
        $script:LastApiKeySource = '$env:AI_API_KEY (fallback)'
        return $Fallback
    }

    $script:LastApiKeySource = '(none found)'
    return $null
}

# ─────────────────────────────────────────────────────────────────────────────
# Get-AIApiKeySource — expose the last-resolved key source for diagnostics
# ─────────────────────────────────────────────────────────────────────────────
<#
.SYNOPSIS
    Returns the source of the most recently resolved API key.
.DESCRIPTION
    Resolve-AIApiKey records where it found the key ('explicit parameter',
    '$env:ZAI_API_KEY', '$env:AI_API_KEY (fallback)', '(none found)', etc.) in a
    module-private variable. Cross-module callers (e.g. Test-AIApiKey in the
    AITriad module) cannot read that private reliably via
    `& (Get-Module AIEnrich) { ... }` — that expression throws when Get-Module
    resolves AIEnrich zero or multiple times, and the swallowed error left
    KeySource reporting '(none found)' on genuinely-successful calls (t/1621).
    This accessor reads the value from within the module's own scope, so it is
    deterministic for any caller that reaches the same module instance.
.OUTPUTS
    [string] The last key source, or '' if no key has been resolved this session.
#>
function Get-AIApiKeySource {
    [CmdletBinding()]
    [OutputType([string])]
    param()
    return $script:LastApiKeySource
}

function ConvertTo-AICallLogKeySource {
    <#
    .SYNOPSIS
        Map a Resolve-AIApiKey source label to the AI call log's closed KeySource vocabulary (t/4088).
    .DESCRIPTION
        The vocabulary is defined once, in tests/fixtures/ai-call-log/README.md: explicit,
        env:<VAR> (a known backend key variable), fallback:AI_API_KEY, store, keyvault, none.
        Anything unmappable returns '' with a WARN (TL t/4088#3). The result names WHERE the key came
        from; the key is compared, never returned or logged.

        An 'explicit parameter' key whose value is the backend's own named variable is reported as
        env:<VAR>. That is how the cascade passes a fallback link its env-resolved key, so without
        this every fallback link would be logged as 'explicit'.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param(
        [AllowEmptyString()][string]$SourceLabel,
        [AllowEmptyString()][string]$Backend,
        [AllowEmptyString()][string]$Key
    )
    $OwnVars = if ($script:AIApiKeyEnvVarMap.ContainsKey($Backend)) { @($script:AIApiKeyEnvVarMap[$Backend]) } else { @() }
    $KnownVars = @($script:AIApiKeyEnvVarMap.Values | ForEach-Object { $_ })

    if ($SourceLabel -like '(keyless*') { return 'none' }
    if ($SourceLabel -eq '$env:AI_API_KEY (fallback)') { return 'fallback:AI_API_KEY' }
    if ($SourceLabel -match '^\$env:([A-Z][A-Z0-9_]*)$' -and $Matches[1] -in $KnownVars) { return "env:$($Matches[1])" }
    if ($SourceLabel -eq 'explicit parameter') {
        foreach ($Var in $OwnVars) {
            $Value = [System.Environment]::GetEnvironmentVariable($Var)
            if (-not [string]::IsNullOrEmpty($Value) -and $Value -ceq $Key) { return "env:$Var" }
        }
        if ($Backend -eq 'gemini' -and -not [string]::IsNullOrEmpty($env:AI_API_KEY) -and $env:AI_API_KEY -ceq $Key) {
            return 'fallback:AI_API_KEY'
        }
        return 'explicit'
    }
    Write-Warning "AI call log: key source '$SourceLabel' for backend '$Backend' is not in the KeySource vocabulary; logging '' (t/4088)."
    return ''
}

# ─────────────────────────────────────────────────────────────────────────────
# Measure-PromptTokens — pre-flight token estimation
# ─────────────────────────────────────────────────────────────────────────────
<#
.SYNOPSIS
    Estimates the token count of a prompt text.
.DESCRIPTION
    Uses Gemini's free countTokens API for accurate counts when a Gemini API
    key is available. Falls back to a character-based heuristic (~3.2 chars
    per token for prose, ~2.5 for JSON/code).
.PARAMETER Text
    The prompt text to measure.
.PARAMETER ApiKey
    Optional API key. If omitted, attempts to resolve a Gemini key from env.
.EXAMPLE
    $Tokens = Measure-PromptTokens -Text $MyPrompt
    $Tokens.TokenCount  # 1523
    $Tokens.Accurate    # $true (if Gemini countTokens was used)
#>
function Measure-PromptTokens {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Text,
        [string]$ApiKey = ''
    )

    # countTokens is a Gemini endpoint, so this deliberately resolves the GEMINI key (t/4087: correct
    # key -> backend pairing). A foreign explicit key is refused by Resolve-AIApiKey; degrade to the
    # heuristic rather than fail a pre-flight estimate.
    $GeminiKey = $null
    try { $GeminiKey = Resolve-AIApiKey -ExplicitKey $ApiKey -Backend 'gemini' }
    catch { Write-Warning "Measure-PromptTokens: $($_.Exception.Message.Split([Environment]::NewLine)[1].Trim()) -- using the character heuristic (Accurate=`$false)" }
    if ($GeminiKey) {
        try {
            # Key travels in the x-goog-api-key header, not the URL — a ?key= query
            # param leaks via proxy logs and PS5.1 error-record URIs (t/2530 L1).
            $CountUrl = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:countTokens'
            $CountBody = @{
                contents = @(@{ parts = @(@{ text = $Text }) })
            } | ConvertTo-Json -Depth 5
            $BodyBytes = [System.Text.Encoding]::UTF8.GetBytes($CountBody)
            $CountResponse = Invoke-RestMethod -Uri $CountUrl -Method POST -Headers @{ 'x-goog-api-key' = $GeminiKey } -ContentType 'application/json; charset=utf-8' -Body $BodyBytes -TimeoutSec 10
            return [PSCustomObject]@{
                TokenCount = [int]$CountResponse.totalTokens
                Method     = 'gemini-countTokens'
                Accurate   = $true
            }
        } catch {
            # Fallback-Path Logging (docs/error-handling.md; t/3179 Finding 6): WARN, not Verbose.
            # The pre-flight token-overflow check downstream depends on this count, so a silent
            # heuristic undercount can suppress that warning — surface the degraded accuracy.
            Write-Warning "Measure-PromptTokens: Gemini countTokens failed ($($_.Exception.Message)) — falling back to character heuristic (Accurate=`$false)"
        }
    }

    $JsonLike = $Text -match '^\s*[\[{]' -or ($Text.Length -gt 200 -and (($Text -split '[\{\}\[\]":]').Count * 1.0 / $Text.Length) -gt 0.01)
    $CharsPerToken = if ($JsonLike) { 2.5 } else { 3.2 }
    $EstTokens = [Math]::Ceiling($Text.Length / $CharsPerToken)
    return [PSCustomObject]@{
        TokenCount = $EstTokens
        Method     = "heuristic ($CharsPerToken chars/token)"
        Accurate   = $false
    }
}

# ─────────────────────────────────────────────────────────────────────────────
# Invoke-AIApi — central dispatcher
#
# Accepts a prompt and model name, looks up the backend, builds the
# backend-specific request, calls the API with retry logic, and returns a
# uniform result object.
# ─────────────────────────────────────────────────────────────────────────────

function ConvertTo-GeminiSchema {
    param([hashtable]$Schema)
    $TypeMap = @{
        'string'  = 'STRING'; 'number' = 'NUMBER'; 'integer' = 'INTEGER'
        'boolean' = 'BOOLEAN'; 'array' = 'ARRAY'; 'object' = 'OBJECT'
    }
    $result = @{}
    if ($Schema.ContainsKey('type')) {
        $t = $Schema['type']
        # JSON-Schema type lists (['string','null']) are not Gemini's dialect (HTTP 400 'Proto field is not repeating', t/1412): the one non-null type plus nullable.
        if ($t -is [System.Collections.IEnumerable] -and $t -isnot [string]) {
            $types = @($t | ForEach-Object { [string]$_ })
            if ($types -contains 'null') { $result['nullable'] = $true }
            $nonNull = @($types | Where-Object { $_ -ne 'null' })
            if ($nonNull.Count -ne 1) { throw "ConvertTo-GeminiSchema: a type list must hold exactly one non-null type, got: $($types -join ', ')" }
            $t = $nonNull[0]
        }
        $result['type'] = $TypeMap[$t] ?? $t.ToString().ToUpper()
    }
    if ($Schema.ContainsKey('description')) { $result['description'] = $Schema['description'] }
    if ($Schema.ContainsKey('enum')) { $result['enum'] = $Schema['enum'] }
    if ($Schema.ContainsKey('nullable')) { $result['nullable'] = $Schema['nullable'] }
    if ($Schema.ContainsKey('required')) { $result['required'] = $Schema['required'] }
    if ($Schema.ContainsKey('items') -and $Schema['items'] -is [hashtable]) {
        $result['items'] = ConvertTo-GeminiSchema -Schema $Schema['items']
    }
    if ($Schema.ContainsKey('properties') -and $Schema['properties'] -is [hashtable]) {
        $props = @{}
        foreach ($key in $Schema['properties'].Keys) {
            $val = $Schema['properties'][$key]
            if ($val -is [hashtable]) { $props[$key] = ConvertTo-GeminiSchema -Schema $val }
            else { $props[$key] = $val }
        }
        $result['properties'] = $props
    }
    return $result
}

# ─────────────────────────────────────────────────────────────────────────────
# Get-AIDefaultTimeoutSec (private)
# Returns the default Invoke-AIApi timeout for a model, applying 2x for
# frontier-tier models (mirrors TS getDefaultTimeout in lib/ai-client/registry.ts).
# ─────────────────────────────────────────────────────────────────────────────
function Get-AIDefaultTimeoutSec {
    param([string]$Model)

    $backend = switch -Wildcard ($Model) {
        'claude*'    { 'claude';    break }
        'groq*'      { 'groq';      break }
        'openai*'    { 'openai';    break }
        'azure*'     { 'azure';     break }
        'ollama*'    { 'ollama';    break }
        'deepseek*'  { 'deepseek';  break }
        'zai*'       { 'zai';       break }
        'moonshot*'  { 'moonshot';  break }
        'xai*'       { 'xai';       break }
        default      { 'gemini' }
    }

    $base = switch ($backend) {
        'ollama'    { 300 }
        'deepseek'  { 180 }
        'openai'    { 180 }
        'azure'     { 180 }
        'claude'    { 180 }
        'groq'      { 120 }
        'zai'       { 300 }
        'moonshot'  { 240 }
        'xai'       { 240 }
        'gemini'    { 120 }
        default     { 120 }
    }

    $advanced = $script:DebateTiers['advanced'][$backend]
    $basic    = $script:DebateTiers['basic'][$backend]
    if ($advanced -and ($advanced -eq $Model) -and ($advanced -ne $basic)) {
        return $base * 2
    }
    return $base
}

# ─────────────────────────────────────────────────────────────────────────────
# Backend request profiles (t/4135 B1) — one row per backend in ai-models.json.
# Everything Invoke-AIApi needs to BUILD a request for a backend lives in its row;
# tests/AIBackendProfiles.Completeness.Tests.ps1 fails if a registry backend has no
# row or a row names no registry backend. Row fields:
#   DisplayName  — human label (matches ai-models.json backends[].label)
#   RequestShape — body builder: gemini | claude | chat (OpenAI-compatible
#                  /chat/completions) | openai-responses
#   UriTemplate  — {model} = ApiModelId; {azure-endpoint} = $env:AZURE_OPENAI_ENDPOINT
#                  (required); {ollama-host} = $env:OLLAMA_HOST or http://localhost:11434
#   AuthStyle    — x-goog-api-key | x-api-key+anthropic-version | bearer | api-key | none
#   ModelInBody  — the body carries "model" (azure addresses it by deployment URI and
#                  gemini by URI path; only the chat builder branches on it)
#   EnvHint      — the "Set ..." text of the missing-key warning (pinned by tests)
#   ResponseShape    — envelope parser (t/4135 B2): gemini | claude | chat | openai-responses
#   ParseDisplayName — the name in the parser's "unexpected response shape" WARN (pinned by
#                      the characterization tests; it predates, and differs from, DisplayName)
# ─────────────────────────────────────────────────────────────────────────────
$script:AIBackendProfiles = @{
    'gemini'   = @{ DisplayName = 'Google Gemini'; RequestShape = 'gemini'; ResponseShape = 'gemini'; ParseDisplayName = 'Gemini'; AuthStyle = 'x-goog-api-key'; ModelInBody = $false
                    UriTemplate = 'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent'
                    EnvHint = 'GEMINI_API_KEY or AI_API_KEY' }   # the AI_API_KEY fallback is gemini-only (t/4102)
    'claude'   = @{ DisplayName = 'Anthropic Claude'; RequestShape = 'claude'; ResponseShape = 'claude'; ParseDisplayName = 'Claude'; AuthStyle = 'x-api-key+anthropic-version'; ModelInBody = $true
                    UriTemplate = 'https://api.anthropic.com/v1/messages'; EnvHint = 'ANTHROPIC_API_KEY / CLAUDE_API_KEY' }
    'groq'     = @{ DisplayName = 'Groq'; RequestShape = 'chat'; ResponseShape = 'chat'; ParseDisplayName = 'Groq'; AuthStyle = 'bearer'; ModelInBody = $true
                    UriTemplate = 'https://api.groq.com/openai/v1/chat/completions'; EnvHint = 'GROQ_API_KEY' }
    'openai'   = @{ DisplayName = 'OpenAI'; RequestShape = 'openai-responses'; ResponseShape = 'openai-responses'; ParseDisplayName = 'OpenAI'; AuthStyle = 'bearer'; ModelInBody = $true
                    UriTemplate = 'https://api.openai.com/v1/responses'; EnvHint = 'OPENAI_API_KEY' }
    'azure'    = @{ DisplayName = 'Azure OpenAI'; RequestShape = 'chat'; ResponseShape = 'chat'; ParseDisplayName = 'Azure OpenAI'; AuthStyle = 'api-key'; ModelInBody = $false
                    UriTemplate = '{azure-endpoint}/openai/deployments/{model}/chat/completions?api-version=2024-10-21'
                    EnvHint = 'AZURE_OPENAI_API_KEY + AZURE_OPENAI_ENDPOINT' }
    # t/1409 — local and keyless: no Authorization header.
    'ollama'   = @{ DisplayName = 'Ollama (Local)'; RequestShape = 'chat'; ResponseShape = 'chat'; ParseDisplayName = 'Ollama'; AuthStyle = 'none'; ModelInBody = $true
                    UriTemplate = '{ollama-host}/v1/chat/completions'; EnvHint = '(no env var — local, keyless)' }
    'zai'      = @{ DisplayName = 'Z.AI (GLM)'; RequestShape = 'chat'; ResponseShape = 'chat'; ParseDisplayName = 'z.ai'; AuthStyle = 'bearer'; ModelInBody = $true   # t/1437
                    UriTemplate = 'https://api.z.ai/api/paas/v4/chat/completions'; EnvHint = 'ZAI_API_KEY' }
    'moonshot' = @{ DisplayName = 'Moonshot (Kimi)'; RequestShape = 'chat'; ResponseShape = 'chat'; ParseDisplayName = 'Moonshot'; AuthStyle = 'bearer'; ModelInBody = $true   # t/1936
                    UriTemplate = 'https://api.moonshot.ai/v1/chat/completions'; EnvHint = 'MOONSHOT_API_KEY' }
    'xai'      = @{ DisplayName = 'xAI (Grok)'; RequestShape = 'chat'; ResponseShape = 'chat'; ParseDisplayName = 'xAI'; AuthStyle = 'bearer'; ModelInBody = $true   # t/2583
                    UriTemplate = 'https://api.x.ai/v1/chat/completions'; EnvHint = 'XAI_API_KEY' }
    'deepseek' = @{ DisplayName = 'DeepSeek'; RequestShape = 'chat'; ResponseShape = 'chat'; ParseDisplayName = 'DeepSeek'; AuthStyle = 'bearer'; ModelInBody = $true   # t/1938
                    UriTemplate = 'https://api.deepseek.com/v1/chat/completions'; EnvHint = 'DEEPSEEK_API_KEY' }
}

function New-AIEnrichActionableError {
    <#
    .SYNOPSIS
        AIEnrich's own actionable-error builder (t/4078). Returns an ErrorRecord to throw.
    .DESCRIPTION
        AITriad's New-ActionableError lives in AITriad/Private and is NOT visible from this separately
        imported module, so calling it here threw CommandNotFoundException instead of the real error
        (the same class as t/3123 Protect-SensitiveText, fixed the same way: a copy in THIS module).
        The message is rendered exactly as New-ActionableError renders it (Goal: / Error: / Location: /
        Resolve: with numbered steps), and the ErrorRecord mirrors its -AsErrorRecord shape: error id
        'ActionableError' and TargetObject {ErrorType; Goal; Problem; Location; NextSteps}.
    #>
    [CmdletBinding()]
    [OutputType([System.Management.Automation.ErrorRecord])]
    param([Parameter(Mandatory)][string]$Goal, [Parameter(Mandatory)][string]$Problem,
          [Parameter(Mandatory)][string]$Location, [Parameter(Mandatory)][string[]]$NextSteps)
    $StepList = @(for ($i = 0; $i -lt $NextSteps.Count; $i++) { "   $($i + 1). $($NextSteps[$i])" }) -join "`n"
    $Message = "`n  Goal:     $Goal`n  Error:    $Problem`n  Location: $Location`n  Resolve:`n$StepList"
    $Target = [ordered]@{ ErrorType = $null; Goal = $Goal; Problem = $Problem; Location = $Location; NextSteps = @($NextSteps) }
    [System.Management.Automation.ErrorRecord]::new([System.Exception]::new($Message), 'ActionableError',
        [System.Management.Automation.ErrorCategory]::NotSpecified, $Target)
}

function Get-AIBackendEnvHint {
    <#
    .SYNOPSIS
        The env-var hint for the missing-key warning: the backend's profile EnvHint, or the
        unknown-backend text when $script:AIBackendProfiles has no row for it (t/4135).
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param([string]$Backend)
    if ($script:AIBackendProfiles.ContainsKey($Backend)) { return $script:AIBackendProfiles[$Backend].EnvHint }
    "(unknown backend '$Backend' — expected gemini/claude/groq/openai/azure/ollama/zai/moonshot/xai/deepseek)"
}

function Get-AIRequestUri {
    <#
    .SYNOPSIS
        Expands a backend profile's UriTemplate (t/4135): {azure-endpoint} from
        $env:AZURE_OPENAI_ENDPOINT (throws when unset), {ollama-host} from $env:OLLAMA_HOST,
        and {model} from the ApiModelId. Trailing slashes on both env values are trimmed.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][hashtable]$BackendProfile, [string]$ApiModelId)
    $Uri = $BackendProfile.UriTemplate
    if ($Uri.Contains('{azure-endpoint}')) {
        $AzureEndpoint = $env:AZURE_OPENAI_ENDPOINT
        if ([string]::IsNullOrWhiteSpace($AzureEndpoint)) {
            # t/4078: AIEnrich's own builder; AITriad's New-ActionableError is not visible from this
            # module (the t/3123 Protect-SensitiveText class) and surfaced as CommandNotFoundException.
            throw (New-AIEnrichActionableError `
                -Goal 'Call Azure OpenAI API' `
                -Problem 'AZURE_OPENAI_ENDPOINT environment variable is not set' `
                -Location 'Invoke-AIApi (azure)' `
                -NextSteps @(
                    'Set $env:AZURE_OPENAI_ENDPOINT to your Azure OpenAI resource URL',
                    'Example: https://my-resource.openai.azure.com'
                ))
        }
        $Uri = $Uri.Replace('{azure-endpoint}', $AzureEndpoint.TrimEnd('/'))
    }
    if ($Uri.Contains('{ollama-host}')) {
        # t/1516 (TL #6548): the one resolver, so the call goes where the listing looked; an unusable value is refused, never sent (the old raw read sent credentials and bare hosts as they were)
        $OllamaHost = Get-OllamaBaseUrl -Warn
        if (-not $OllamaHost) {
            throw (New-AIEnrichActionableError `
                -Goal 'Call the Ollama server' `
                -Problem 'OLLAMA_HOST is not a usable Ollama URL (the warning above says why; the value is not repeated here because it may carry credentials)' `
                -Location 'Invoke-AIApi (ollama)' `
                -NextSteps @('Set OLLAMA_HOST to an http:// or https:// URL without a user name or password, for example http://192.168.1.20:11434', 'Register-AIBackend writes it'))
        }
        $Uri = $Uri.Replace('{ollama-host}', $OllamaHost)
    }
    $Uri.Replace('{model}', $ApiModelId)
}

# ── Live Ollama models (t/1516, HLD remote-ollama §2.1/§2.3/§2.4) ─────────────────────────────────────────
# ONE setting, OLLAMA_HOST (the Register-AIBackend form writes it too). A server found there lists its models at /api/tags; a model it lists is usable as the overlay id
# 'ollama:<8 hex host hash>:<name>' (the same id lib/ai-client/registry.ts dynamicModelId makes: FNV-1a of the normalized URL), whose backend is ollama and whose wire name is
# <name>. Registry first: a static ai-models.json id always wins; an overlay id resolves ONLY when its host hash is the current server's and the server lists the name, else it
# is unknown (fail closed). The list is cached per session (a failure is cached too, for 30 s) and a failure is silent: a completer must never hang or print.
$script:OllamaLiveCache = @{}

function Get-OllamaBaseUrl {
    <#
    .SYNOPSIS
        The Ollama server URL: OLLAMA_HOST, else (a WARN once per session, migration) the old OLLAMA_BASE_URL, else http://localhost:11434. Normalised like
        lib/ai-client/ollamaUrl.ts: http or https only, no credentials, no query or fragment, no trailing slash. Returns $null for an unusable value (silent).
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param([switch]$Warn)
    $raw = $env:OLLAMA_HOST
    if ([string]::IsNullOrWhiteSpace($raw) -and -not [string]::IsNullOrWhiteSpace($env:OLLAMA_BASE_URL)) {
        if (-not $script:OllamaBaseUrlWarned) { Write-Warning 'OLLAMA_BASE_URL is no longer used; it is read here as OLLAMA_HOST this once. Set OLLAMA_HOST (Register-AIBackend writes it).'; $script:OllamaBaseUrlWarned = $true }
        $raw = $env:OLLAMA_BASE_URL
    }
    if ([string]::IsNullOrWhiteSpace($raw)) { $raw = 'http://localhost:11434' }
    # -Warn (the resolve and call paths): say why a value was refused and show it; the completer keeps the default quiet. Credentials are never echoed.
    $refuse = { param($why) if ($Warn) { Write-Warning "Ollama: OLLAMA_HOST is not usable ($why); no Ollama server will be asked. Set it to an http:// or https:// URL such as http://192.168.1.20:11434." }; return $null }
    $u = $null
    $shown = if ($raw.Contains('@')) { '(value hidden: it contains an @)' } else { "'$($raw.Trim())'" }
    if (-not [uri]::TryCreate($raw.Trim(), [System.UriKind]::Absolute, [ref]$u)) { return (& $refuse "$shown is not an absolute URL; a host and port alone need the http:// in front") }
    if ($u.Scheme -notin 'http', 'https') { return (& $refuse "$shown has scheme '$($u.Scheme)', not http or https; a bare host:port needs http:// in front") }
    if ($u.UserInfo) { return (& $refuse 'the URL carries a user name or password, which is not supported') }
    $path = $u.AbsolutePath.TrimEnd('/')
    "$($u.Scheme)://$($u.Authority)$path"
}

function Get-OllamaHostHash {
    <# 8 hex characters: FNV-1a (32 bit) over the UTF-16 code units of the normalized URL, as lib/ai-client/ollamaUrl.ts ollamaHostHash. #>
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][string]$BaseUrl)
    [uint64]$h = 2166136261
    foreach ($c in $BaseUrl.ToCharArray()) { $h = (($h -bxor [uint64][int]$c) * 16777619) % 4294967296 }
    $h.ToString('x8')
}

function Get-OllamaLiveModel {
    <#
    .SYNOPSIS
        The models the Ollama server at OLLAMA_HOST lists at /api/tags, as { Name; Id; BaseUrl } (Id = the overlay id). Empty and silent when the server is unreachable.
    .PARAMETER Refresh
        Ignore the session cache.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject[]])]
    param([switch]$Refresh, [switch]$Warn)
    $base = Get-OllamaBaseUrl -Warn:$Warn
    if (-not $base) { return @() }
    $hit = $script:OllamaLiveCache[$base]
    if (-not $Refresh -and $hit -and (($hit.Ok) -or ((Get-Date) - $hit.At).TotalSeconds -lt 30)) { return @($hit.Models) }
    $models = @(); $ok = $false; $why = ''
    try {
        $r = Invoke-RestMethod -Uri "$base/api/tags" -Method Get -TimeoutSec 2 -ErrorAction Stop   # fetch-allowlist: the user's own Ollama server (OLLAMA_HOST), model names only
        $hash = Get-OllamaHostHash -BaseUrl $base
        $models = @(@($r.models) | Where-Object { $_ -and $_.PSObject.Properties['name'] -and $_.name } | ForEach-Object { [pscustomobject]@{ Name = [string]$_.name; Id = "ollama:${hash}:$($_.name)"; BaseUrl = $base } })
        # a 200 that lists no models (or has no 'models' at all) is not an Ollama server we can use: a failure for the cache, retried after 30 s, not a session-long success
        if ($models.Count -gt 0) { $ok = $true } else { $why = 'it answered /api/tags but lists no models (is it an Ollama server?)' }
    }
    catch { $models = @(); $why = "it did not answer /api/tags ($($_.Exception.Message))" }
    if (-not $ok -and $Warn) { Write-Warning "Ollama: $base - $why. No live Ollama models are offered." }
    $script:OllamaLiveCache[$base] = @{ At = Get-Date; Ok = $ok; Models = $models }
    $models
}

function Resolve-AIModelId {
    <#
    .SYNOPSIS
        The model that will run for a model id (t/3872): the ai-models.json retiredModels
        replacement for a retired id, otherwise the id itself. Quiet; Invoke-AIApi WARNs.
        Throws if the map would send the call to another backend (another company).
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][AllowEmptyString()][AllowNull()][string]$Model)
    if ([string]::IsNullOrEmpty($Model) -or -not $script:RetiredModels.ContainsKey($Model)) { return $Model }
    $New = $script:RetiredModels[$Model]
    $From = if ($script:ModelRegistry.ContainsKey($Model)) { $script:ModelRegistry[$Model].Backend } else { $null }
    $To = if ($script:ModelRegistry.ContainsKey($New)) { $script:ModelRegistry[$New].Backend } else { $null }
    if (-not $To -or ($From -and $From -ne $To)) {
        throw (New-AIEnrichActionableError -Goal "Replace the retired model '$Model'" `
            -Problem "ai-models.json retiredModels sends '$Model' ($From) to '$New' ($(if ($To) { $To } else { 'not registered' })). A retired model is only ever replaced by a registered model of the same backend." `
            -Location 'Resolve-AIModelId (AIEnrich.psm1)' `
            -NextSteps @('Fix the retiredModels entry in ai-models.json', 'Or name a current model with -Model'))
    }
    $New
}

function Get-AIModelInfo {
    <#
    .SYNOPSIS
        { Backend; ApiModelId } for a model id: the static registry first, then (only for 'ollama:<hash>:<name>') the live Ollama overlay; $null when neither knows it.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Model)
    $Model = Resolve-AIModelId -Model $Model
    if ($script:ModelRegistry.ContainsKey($Model)) { return $script:ModelRegistry[$Model] }
    if ($Model -match '^ollama:([0-9a-f]{8}):(.+)$') {
        $hash = $Matches[1]; $name = $Matches[2]
        $base = Get-OllamaBaseUrl -Warn
        if ($base -and (Get-OllamaHostHash -BaseUrl $base) -eq $hash) {
            $live = @(Get-OllamaLiveModel -Warn | Where-Object { $_.Name -ceq $name })
            if ($live.Count -gt 0) { return @{ Backend = 'ollama'; ApiModelId = $name; Dynamic = $true } }
        }
    }
    $null
}

function Get-AIRequestHeaderTable {
    <#
    .SYNOPSIS
        The request headers for a profile AuthStyle (t/4135). 'none' (and an unknown style)
        gives an empty table, which Invoke-AIApi sends as no Headers at all.
    #>
    [CmdletBinding()]
    [OutputType([hashtable])]
    param([string]$AuthStyle, [string]$ResolvedKey)
    switch ($AuthStyle) {
        # Gemini's key travels in a header, not the URL: a ?key= query param leaks via proxy
        # logs and PS5.1 error-record URIs (t/2530 L1).
        'x-goog-api-key'              { return @{ 'x-goog-api-key' = $ResolvedKey } }
        'x-api-key+anthropic-version' { return @{ 'x-api-key' = $ResolvedKey; 'anthropic-version' = '2023-06-01' } }
        'bearer'                      { return @{ 'Authorization' = "Bearer $ResolvedKey" } }
        'api-key'                     { return @{ 'api-key' = $ResolvedKey } }
    }
    return @{}
}

function Get-AIResponseFormat {
    <#
    .SYNOPSIS
        The OpenAI-style structured-output format (t/4135): json_schema (strict) when a
        ResponseSchema is given, else json_object. Used by the chat and Responses builders.
    #>
    [CmdletBinding()]
    [OutputType([hashtable])]
    param([hashtable]$ResponseSchema)
    if ($ResponseSchema) {
        return @{
            type        = 'json_schema'
            json_schema = @{
                name   = 'response'
                schema = $ResponseSchema
                strict = $true
            }
        }
    }
    return @{ type = 'json_object' }
}

function New-AIChatRequestBody {
    <#
    .SYNOPSIS
        Pure: the OpenAI-compatible /chat/completions body (groq, zai, moonshot, xai, deepseek,
        ollama, azure). -IncludeModel:$false omits "model" (azure). JsonMode adds response_format.
    #>
    [CmdletBinding()]
    [OutputType([hashtable])]
    param([string]$ApiModelId, [switch]$IncludeModel, [string]$Prompt, [string]$SystemInstruction,
          [double]$Temperature, [int]$MaxTokens, [switch]$JsonMode, [hashtable]$ResponseSchema)
    $Messages = [System.Collections.Generic.List[object]]::new()
    if ($SystemInstruction) {
        $Messages.Add(@{ role = 'system'; content = $SystemInstruction })
    }
    $Messages.Add(@{ role = 'user'; content = $Prompt })

    if ($IncludeModel) {
        $ChatBody = @{
            model       = $ApiModelId
            messages    = @($Messages)
            temperature = $Temperature
            max_tokens  = $MaxTokens
        }
    } else {
        $ChatBody = @{
            messages    = @($Messages)
            temperature = $Temperature
            max_tokens  = $MaxTokens
        }
    }
    if ($JsonMode) { $ChatBody['response_format'] = Get-AIResponseFormat -ResponseSchema $ResponseSchema }
    return $ChatBody
}

function New-AIGeminiRequestBody {
    <#
    .SYNOPSIS
        Pure: the Gemini generateContent body, with all four safety categories at BLOCK_NONE.
        JsonMode sets responseMimeType; a ResponseSchema is converted by ConvertTo-GeminiSchema.
    #>
    [CmdletBinding()]
    [OutputType([hashtable])]
    param([string]$Prompt, [string]$SystemInstruction, [double]$Temperature, [int]$MaxTokens,
          [switch]$JsonMode, [hashtable]$ResponseSchema)
    $Categories = @('HARASSMENT', 'HATE_SPEECH', 'SEXUALLY_EXPLICIT', 'DANGEROUS_CONTENT')
    $SafetyList = $Categories | ForEach-Object {
        @{ category = "HARM_CATEGORY_$_"; threshold = 'BLOCK_NONE' }
    }

    $GenConfig = @{
        temperature     = $Temperature
        maxOutputTokens = $MaxTokens
    }
    if ($JsonMode) {
        $GenConfig['responseMimeType'] = 'application/json'
        if ($ResponseSchema) {
            $GenConfig['responseSchema'] = ConvertTo-GeminiSchema -Schema $ResponseSchema
        }
    }

    $GeminiBody = @{
        contents         = @(@{ parts = @(@{ text = $Prompt }) })
        generationConfig = $GenConfig
        safetySettings   = $SafetyList
    }
    if ($SystemInstruction) {
        $GeminiBody['systemInstruction'] = @{ parts = @(@{ text = $SystemInstruction }) }
    }
    return $GeminiBody
}

function ConvertTo-ClaudeJsonSchema {
    <#
    .SYNOPSIS
        A copy of a response schema in the subset the Anthropic structured-outputs API accepts (t/1771#7; platform docs "structured-outputs").
    .DESCRIPTION
        Never changes the caller's schema. Translates the OpenAPI-ism `nullable: true` to a type union (`type: [<t>, 'null']`, and `null` joins an enum),
        sets `additionalProperties: false` on every object (the API requires it), and drops the keywords the API does not take (minimum, maximum,
        exclusiveMinimum, exclusiveMaximum, multipleOf, minLength, maxLength, maxItems, and a minItems other than 0 or 1); a caller that needs a
        bound checks it on the parsed answer. Everything else (description, enum, required, items, anyOf, $defs) is kept.
    #>
    [CmdletBinding()]
    param($Node)
    $isMap = { param($x) $x -is [System.Collections.IDictionary] -or $x -is [pscustomobject] }
    $keysOf = { param($x) if ($x -is [System.Collections.IDictionary]) { @($x.Keys) } else { @($x.PSObject.Properties.Name) } }
    # the leading comma keeps a one-element array an array (the pipeline would unroll it to a scalar, and `required: "note"` is not a schema)
    $get = { param($x, $k) if ($x -is [System.Collections.IDictionary]) { , $x[$k] } else { , $x.PSObject.Properties[$k].Value } }
    if (-not (& $isMap $Node)) {
        if ($Node -is [System.Collections.IEnumerable] -and $Node -isnot [string]) { return , @(foreach ($e in $Node) { ConvertTo-ClaudeJsonSchema -Node $e }) }
        return $Node
    }
    $drop = @('minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'minLength', 'maxLength', 'maxItems')
    $out = [ordered]@{}
    $nullable = $false
    foreach ($k in (& $keysOf $Node)) {
        $v = & $get $Node $k
        if ($k -ceq 'nullable') { $nullable = ($v -eq $true); continue }
        if ($k -in $drop) { continue }
        if ($k -ceq 'minItems') { if ($v -in 0, 1) { $out[$k] = $v }; continue }
        if ($k -in 'properties', '$defs', 'definitions') {
            $map = [ordered]@{}
            if (& $isMap $v) { foreach ($pk in (& $keysOf $v)) { $map[$pk] = ConvertTo-ClaudeJsonSchema -Node (& $get $v $pk) } }
            $out[$k] = $map
            continue
        }
        if ($k -in 'items', 'anyOf', 'allOf', 'not') { $out[$k] = ConvertTo-ClaudeJsonSchema -Node $v; continue }
        $out[$k] = $v
    }
    if ($nullable -and $out.Contains('type')) {
        $t = @($out['type'])
        if ('null' -notin $t) { $t = @($t) + @('null') }
        $out['type'] = $t
        if ($out.Contains('enum') -and $null -notin @($out['enum'])) { $out['enum'] = @($out['enum']) + @($null) }
    }
    $types = if ($out.Contains('type')) { @($out['type']) } else { @() }
    if ('object' -in $types -or $out.Contains('properties')) { $out['additionalProperties'] = $false }
    $out
}

function New-AIClaudeRequestBody {
    <#
    .SYNOPSIS
        The Anthropic Messages body. Claude has no JSON mode: a ResponseSchema is enforced at the API with structured outputs
        (output_config.format = { type: 'json_schema', schema }; t/1771#7), and is also appended to the prompt as an instruction.
        Forced tool use is NOT used: tool_choice type 'tool' or 'any' is removed on claude-opus-5-5, claude-sonnet-5-5 and Fable 5.1/5.2 (HTTP 400).
        The schema is sent through ConvertTo-ClaudeJsonSchema (nullable becomes a type union, objects get additionalProperties false). The answer
        comes back as the text content. The schema root must be an object; anything else is refused. Temperature is left out for a model
        in $script:ClaudeSamplingRejected (t/4164); that memo read is its only module state.
    #>
    [CmdletBinding()]
    [OutputType([hashtable])]
    param([string]$ApiModelId, [string]$Prompt, [string]$SystemInstruction, [double]$Temperature,
          [int]$MaxTokens, [hashtable]$ResponseSchema)
    $ClaudePrompt = $Prompt
    if ($ResponseSchema) {
        if ([string]$ResponseSchema['type'] -cne 'object') {
            throw (New-AIEnrichActionableError -Goal 'Send a schema-bearing request to Claude' -Problem "The response schema's root type is '$($ResponseSchema['type'])'; the Anthropic structured-output schema must be an object." -Location 'AIEnrich.psm1 New-AIClaudeRequestBody' `
                -NextSteps @('Wrap the schema in an object with one property (for example { claims: [...] })'))
        }
        $SchemaJson = $ResponseSchema | ConvertTo-Json -Depth 40
        $ClaudePrompt = $Prompt + "`n`nYou MUST respond with a JSON object conforming to this schema:`n$SchemaJson"
    }

    $ClaudeBody = @{
        model      = $ApiModelId
        max_tokens = $MaxTokens
        messages   = @(@{
            role    = 'user'
            content = $ClaudePrompt
        })
    }
    if (-not $script:ClaudeSamplingRejected.Contains([string]$ApiModelId)) {
        $ClaudeBody['temperature'] = $Temperature
    }
    if ($SystemInstruction) {
        $ClaudeBody['system'] = $SystemInstruction
    }
    $OutputConfig = @{}
    # t/3702: Haiku 5.5 thinks at 'medium' unless told otherwise, and thinking is counted against max_tokens, so summaries were cut off.
    # ai-models.json has no effort field, so the model is named here.
    if ($ApiModelId -ceq 'claude-haiku-5-5') { $OutputConfig['effort'] = 'low' }
    if ($ResponseSchema) {
        $OutputConfig['format'] = @{ type = 'json_schema'; schema = (ConvertTo-ClaudeJsonSchema -Node $ResponseSchema) }
    }
    if ($OutputConfig.Count -gt 0) { $ClaudeBody['output_config'] = $OutputConfig }
    return $ClaudeBody
}

function New-AIOpenAIResponsesRequestBody {
    <#
    .SYNOPSIS
        Pure: the OpenAI Responses API (/v1/responses) body. No temperature is sent; JsonMode
        puts the response format under text.format.
    #>
    [CmdletBinding()]
    [OutputType([hashtable])]
    param([string]$ApiModelId, [string]$Prompt, [string]$SystemInstruction, [int]$MaxTokens,
          [switch]$JsonMode, [hashtable]$ResponseSchema)
    # t/3879: reasoning tokens count against max_output_tokens, so a small limit can return no text.
    $OpenAIBody = @{
        model             = $ApiModelId
        max_output_tokens = [Math]::Max($MaxTokens, 16384)
    }
    if ($SystemInstruction) {
        $OpenAIBody['instructions'] = $SystemInstruction
    }
    $OpenAIBody['input'] = $Prompt
    if ($JsonMode) { $OpenAIBody['text'] = @{ format = Get-AIResponseFormat -ResponseSchema $ResponseSchema } }
    return $OpenAIBody
}

function New-AIApiRequest {
    <#
    .SYNOPSIS
        Builds Invoke-AIApi's request {Uri; Headers; Body} from the backend's row in
        $script:AIBackendProfiles (t/4135). Body is the builder's table as ConvertTo-Json
        -Depth 10. A backend with no row gets Uri '', Headers @{} and Body ''.
    #>
    [CmdletBinding()]
    [OutputType([hashtable])]
    param([string]$Backend, [string]$ApiModelId, [string]$ResolvedKey, [string]$Prompt,
          [string]$SystemInstruction, [double]$Temperature, [int]$MaxTokens,
          [switch]$JsonMode, [hashtable]$ResponseSchema)
    $Request = @{ Uri = ''; Headers = @{}; Body = '' }
    if (-not $script:AIBackendProfiles.ContainsKey($Backend)) { return $Request }
    $BackendProfile = $script:AIBackendProfiles[$Backend]

    $Request.Uri     = Get-AIRequestUri -BackendProfile $BackendProfile -ApiModelId $ApiModelId
    $Request.Headers = Get-AIRequestHeaderTable -AuthStyle $BackendProfile.AuthStyle -ResolvedKey $ResolvedKey
    $Common = @{ Prompt = $Prompt; SystemInstruction = $SystemInstruction; MaxTokens = $MaxTokens; ResponseSchema = $ResponseSchema }
    $BodyObject = switch ($BackendProfile.RequestShape) {
        'gemini'           { New-AIGeminiRequestBody @Common -Temperature $Temperature -JsonMode:$JsonMode }
        'claude'           { New-AIClaudeRequestBody @Common -Temperature $Temperature -ApiModelId $ApiModelId }
        'openai-responses' { New-AIOpenAIResponsesRequestBody @Common -ApiModelId $ApiModelId -JsonMode:$JsonMode }
        'chat'             { New-AIChatRequestBody @Common -Temperature $Temperature -ApiModelId $ApiModelId -JsonMode:$JsonMode -IncludeModel:([bool]$BackendProfile.ModelInBody) }
    }
    # t/3693 (mirrors lib/ai-client/providers/moonshot.ts): Kimi always reasons and defaults to the highest effort, which is
    # slow and billed. Ask for 'low', send the registry's fixed temperature, and leave room for the reasoning, which is
    # counted against max_tokens: a smaller caller cap can come back with no text at all.
    if ($Backend -eq 'moonshot') {
        $Fixed = @($script:ModelRegistry.Values | Where-Object { $_.Backend -eq 'moonshot' -and $_.ApiModelId -eq $ApiModelId -and $_.ContainsKey('FixedTemperature') })
        if ($Fixed.Count -eq 0) { Write-Warning "ai-models.json gives no fixedTemperature for Moonshot model '$ApiModelId'; sending 1, the only value Kimi accepts." }
        $BodyObject['temperature']      = if ($Fixed.Count -gt 0) { $Fixed[0].FixedTemperature } else { 1 }
        $BodyObject['max_tokens']       = [Math]::Max($MaxTokens, 32000)
        $BodyObject['reasoning_effort'] = 'low'
    }
    # t/3884: a deployment that refused the older form gets max_completion_tokens (reasoning counts against it) and no temperature.
    if ($Backend -eq 'azure' -and $script:AzureNewFormDeployments.Contains($ApiModelId)) {
        $BodyObject.Remove('temperature')
        $BodyObject.Remove('max_tokens')
        $BodyObject['max_completion_tokens'] = [Math]::Max($MaxTokens, 16384)
    }
    $Request.Body = $BodyObject | ConvertTo-Json -Depth 40   # body/output_config/format/schema nests a schema 3+ levels down; a shallower depth writes inner tables as 'System.Collections.Hashtable' (400 from the API)
    return $Request
}

function Write-AIApiConfigLog {
    <#
    .SYNOPSIS
        Invoke-AIApi's [AI] configuration log (t/4135 B2, moved verbatim): the Verbose line on
        every call, and the coloured host line on the first call of a session, a model change
        or a correlation-id change. Updates the module's last-model / last-correlation state.
    #>
    [CmdletBinding()]
    param([string]$Backend, [string]$Model, [string]$ApiModelId)
    # Correlation prefix: when a per-doc token is set (Set-AIApiCorrelationId,
    # e.g. the doc id from Invoke-DocumentSummary), every log line names the doc
    # it belongs to. In a parallel batch this is the only reliable way to
    # attribute an interleaved [AI] line to a document (t/1647).
    $corrPrefix = Get-AIApiCorrelationPrefix
    Write-Verbose "[AI] ${corrPrefix}Backend: $Backend | Model: $Model (API: $ApiModelId) | Key source: $($script:LastApiKeySource)"
    $modelChanged = $script:AIApiLastModel -and ($script:AIApiLastModel -ne $Model)
    # Re-announce the colored line whenever the doc changes too, so each document
    # in a sequential worker gets one visible attributed [AI] line — not just the
    # first document the worker happens to process.
    $corrChanged = $script:AIApiLastCorrelationId -ne $script:AIApiCorrelationId
    if (-not $script:AIApiLoggedThisSession -or $modelChanged -or $corrChanged) {
        if ($modelChanged) {
            Write-Host "[AI] ${corrPrefix}Model changed: $($script:AIApiLastModel) → $Model | Backend: $Backend | Key source: $($script:LastApiKeySource)" -ForegroundColor Yellow
        } else {
            Write-Host "[AI] ${corrPrefix}Backend: $Backend | Model: $Model | Key source: $($script:LastApiKeySource)" -ForegroundColor DarkCyan
        }
        $script:AIApiLoggedThisSession = $true
    }
    $script:AIApiLastModel = $Model
    $script:AIApiLastCorrelationId = $script:AIApiCorrelationId
}

# t/4078 retry policy (TL sign-off t/4078#3). HTTP codes retried on the RetryDelays schedule, up to
# MaxRetries attempts. Other 4xx (400/401/403/404) are never retried: a retry cannot fix a bad request,
# model id or key.
$script:AIRetryableHttpStatus = @(429, 500, 502, 503, 504, 529)
# A failure with no HTTP response (a timeout or a connection failure) is retried at most this many times
# per call, whatever MaxRetries is: each attempt can burn the whole TimeoutSec, and a provider that did
# finish the request bills it again (t/4078#3 billing note).
$script:AINoResponseMaxRetries = 1

function Get-AIErrorHttpStatus {
    <#
    .SYNOPSIS
        The HTTP status code carried by an exception's Response (HttpResponseMessage, or the old
        WebRequest shape), or $null when it has none. Safe under Set-StrictMode (t/4078).
    #>
    [CmdletBinding()]
    param($Exception)
    if ($null -eq $Exception -or -not $Exception.PSObject.Properties['Response']) { return $null }
    $Resp = $Exception.Response
    if ($null -eq $Resp -or -not $Resp.PSObject.Properties['StatusCode']) { return $null }
    return $Resp.StatusCode.value__
}

function Get-AIRestFailureClass {
    <#
    .SYNOPSIS
        Classifies an Invoke-RestMethod failure (t/4078) as [pscustomobject]{ Kind; StatusCode; Reason }.
    .DESCRIPTION
        Kind is 'http' (the error carries an HTTP response), 'timeout' (no response; a TimeoutException or
        a cancellation anywhere in the exception chain: PS7 surfaces -TimeoutSec expiry as a
        TaskCanceledException wrapping a TimeoutException, FQID ConnectionTimeoutReached), 'connection'
        (no response; an HttpRequestException, SocketException or WebException, e.g. refused or DNS),
        'other' (anything else) or 'none' (no error record). Reason is the text the retry WARN names:
        'HTTP 502', 'timeout', 'connection failure', or ''.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param($ErrorRecord)
    if (-not $ErrorRecord) { return [pscustomobject]@{ Kind = 'none'; StatusCode = $null; Reason = '' } }
    $Status = Get-AIErrorHttpStatus -Exception $ErrorRecord.Exception
    if ($null -ne $Status) { return [pscustomobject]@{ Kind = 'http'; StatusCode = [int]$Status; Reason = "HTTP $Status" } }
    $Kind = 'other'
    for ($e = $ErrorRecord.Exception; $null -ne $e; $e = $e.InnerException) {
        if ($e -is [System.TimeoutException] -or $e -is [System.OperationCanceledException]) { $Kind = 'timeout'; break }
        if ($e -is [System.Net.Http.HttpRequestException] -or $e -is [System.Net.Sockets.SocketException] -or $e -is [System.Net.WebException]) { $Kind = 'connection' }
    }
    $Reason = switch ($Kind) { 'timeout' { 'timeout' } 'connection' { 'connection failure' } default { '' } }
    [pscustomobject]@{ Kind = $Kind; StatusCode = $null; Reason = $Reason }
}

function Test-AIRestFailureRetryable {
    <#
    .SYNOPSIS
        True when a classified failure may be retried (t/4078): an HTTP code in
        $script:AIRetryableHttpStatus, or a timeout/connection failure while fewer than
        $script:AINoResponseMaxRetries no-response retries have been made. The caller still
        stops at the last attempt.
    #>
    [CmdletBinding()]
    [OutputType([bool])]
    param([Parameter(Mandatory)]$Failure, [int]$NoResponseRetries)
    switch ($Failure.Kind) {
        'http'       { return ($Failure.StatusCode -in $script:AIRetryableHttpStatus) }
        'timeout'    { return ($NoResponseRetries -lt $script:AINoResponseMaxRetries) }
        'connection' { return ($NoResponseRetries -lt $script:AINoResponseMaxRetries) }
    }
    return $false
}

# -- Spending limit (t/3905) ---------------------------------------------------
# With AITRIAD_AI_SPEND_FILE naming a JSON file { "limitUsd": n, "spentUsd": n }, no provider request is sent that could take
# spentUsd past limitUsd. An environment variable, so parallel runspaces, jobs and child PowerShell processes inherit it.
# The most a request can cost is added before it is sent and corrected from the reported tokens after. It fails closed: a
# file that can't be read or written, an unpriced model or a request with no output limit means no request is sent.
# Unset: nothing changes. Child processes that are not PowerShell (the TypeScript AI clients) do not pass through here.

function New-AISpendRefusal {
    [CmdletBinding()]
    [OutputType([System.Management.Automation.ErrorRecord])]
    param([Parameter(Mandatory)][string]$Problem)
    $Record = [System.Management.Automation.ErrorRecord]::new(
        [System.InvalidOperationException]::new((New-AIEnrichActionableError -Goal 'Send an AI request within the spending limit' -Problem $Problem `
            -Location 'AIEnrich spending limit' -NextSteps @('Check the file named by AITRIAD_AI_SPEND_FILE', 'Raise its limitUsd, or remove the variable to run without a limit'))),
        'AISpendRefused', [System.Management.Automation.ErrorCategory]::LimitsExceeded, $null)
    $Record.Exception.Data['AISpendRefused'] = $true
    $Record
}

function Update-AISpendFile {
    # Reads, changes and rewrites the spend file while holding it exclusively, so concurrent callers take turns.
    [CmdletBinding()]
    [OutputType([void])]
    param([Parameter(Mandatory)][string]$Path, [Parameter(Mandatory)][scriptblock]$Change, [int]$WaitSeconds = 30)
    $Until = [datetime]::UtcNow.AddSeconds($WaitSeconds)
    while ($true) {
        try { $Stream = [System.IO.File]::Open($Path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None); break }
        catch [System.IO.FileNotFoundException], [System.IO.DirectoryNotFoundException] { throw }
        catch [System.IO.IOException] {
            if ([datetime]::UtcNow -ge $Until) { throw }
            Start-Sleep -Milliseconds 50   # another caller holds it
        }
    }
    try {
        $Reader = [System.IO.StreamReader]::new($Stream, [System.Text.UTF8Encoding]::new($false), $true, 4096, $true)
        $State = $Reader.ReadToEnd() | ConvertFrom-Json -ErrorAction Stop
        foreach ($Name in 'limitUsd', 'spentUsd') {
            if ($null -eq $State -or -not $State.PSObject.Properties[$Name] -or $null -eq $State.$Name) { throw [System.IO.InvalidDataException]::new("it has no $Name") }
            $State.$Name = [double]$State.$Name
        }
        & $Change $State
        $Bytes = [System.Text.UTF8Encoding]::new($false).GetBytes(($State | ConvertTo-Json -Depth 5))
        $Stream.Position = 0
        $Stream.Write($Bytes, 0, $Bytes.Length)
        $Stream.SetLength($Bytes.Length)
        $Stream.Flush($true)
    }
    finally { $Stream.Dispose() }
}

function Get-AIServedPriceOverride {
    <#
    .SYNOPSIS
        The price to use when an Azure reply was answered by another model than the one invoked; $null when the invoked price holds.
    .DESCRIPTION
        t/3916, ruling t/3875#10. An Azure model id is the customer's deployment, and Azure can move it to a newer model. A
        trailing release date is the same model. A model with no Azure price gives the highest Azure price, Known = $false
        and a WARN, never $0. Other backends price by the invoked id.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([string]$Model, [AllowEmptyString()][string]$Served)
    if (-not $Served -or -not $Model -or -not $script:ModelRegistry.ContainsKey($Model) -or $script:ModelRegistry[$Model].Backend -ne 'azure') { return $null }
    $Undated = { param($n) [string]$n -replace '-\d{4}-\d{2}-\d{2}$', '' }
    if ((& $Undated $Served) -eq (& $Undated $script:ModelRegistry[$Model].ApiModelId)) { return $null }
    $Priced = @(foreach ($Id in $script:ModelRegistry.Keys) {
        if ($script:ModelRegistry[$Id].Backend -ne 'azure' -or -not $script:ModelPricing -or -not $script:ModelPricing.PSObject.Properties[$Id]) { continue }
        $Row = $script:ModelPricing.$Id
        if (-not $Row.PSObject.Properties['inputPer1M'] -or -not $Row.PSObject.Properties['outputPer1M']) { continue }
        [pscustomobject]@{
            ApiModelId = & $Undated $script:ModelRegistry[$Id].ApiModelId; InputPer1M = [double]$Row.inputPer1M; OutputPer1M = [double]$Row.outputPer1M
            CachedInputPer1M = [double]$(if ($Row.PSObject.Properties['cachedInputPer1M']) { $Row.cachedInputPer1M } else { $Row.inputPer1M }); Known = $true
        }
    })
    $Match = $Priced | Where-Object ApiModelId -eq (& $Undated $Served) | Select-Object -First 1
    if ($Match) { return $Match }
    if ($Priced.Count -eq 0) {
        Write-Warning "AI cost: no Azure model has a price in ai-models.json; '$Served' is counted at the price of '$Model'."
        return $null
    }
    $Highest = $Priced | Sort-Object { $_.InputPer1M + $_.OutputPer1M } -Descending | Select-Object -First 1
    Write-Warning "AI cost: '$Model' was answered by '$Served', which has no Azure price; its cost is unknown and the highest Azure price is counted."
    [pscustomobject]@{ ApiModelId = ''; InputPer1M = $Highest.InputPer1M; OutputPer1M = $Highest.OutputPer1M; CachedInputPer1M = $Highest.CachedInputPer1M; Known = $false }
}

function Request-AISpend {
    # Before a send: $null when there is no limit; otherwise the reservation, or a refusal is thrown and nothing is sent.
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([string]$Backend, [string]$Model, [string]$Body)
    $Path = $env:AITRIAD_AI_SPEND_FILE
    if ([string]::IsNullOrWhiteSpace($Path)) { return $null }
    $In = 0.0; $Out = 0.0; $Highest = 0.0; $Factor = 1.0
    if ($Backend -ne 'ollama') {   # a local model costs nothing
        $Price = if ($Model -and $script:ModelPricing -and $script:ModelPricing.PSObject.Properties[$Model]) { $script:ModelPricing.$Model } else { $null }
        if (-not $Price -or -not $Price.PSObject.Properties['inputPer1M'] -or -not $Price.PSObject.Properties['outputPer1M']) {
            throw (New-AISpendRefusal -Problem "Model '$Model' has no price in ai-models.json, so its cost can't be bounded.")
        }
        $In = [double]$Price.inputPer1M; $Out = [double]$Price.outputPer1M
        $Factor = Get-AIInputPriceFactor -Row $Price
        $ReserveIn = $In; $ReserveOut = $Out
        if ($Backend -eq 'azure') {
            # t/3916: the reply may come from any Azure model, so the dearest one is reserved.
            $Dearest = Get-AIServedPriceOverride -Model $Model -Served 'unlisted' 3>$null
            if ($Dearest) { $ReserveIn = [math]::Max($In, $Dearest.InputPer1M); $ReserveOut = [math]::Max($Out, $Dearest.OutputPer1M) }
        }
        $Limit = [regex]::Match($Body, '"(?:maxOutputTokens|max_output_tokens|max_completion_tokens|max_tokens)"\s*:\s*(\d+)')
        if (-not $Limit.Success) { throw (New-AISpendRefusal -Problem "The request to '$Model' states no output limit, so its cost can't be bounded.") }
        # A token is at least one byte, so the body's bytes bound the input. 1.25: a Claude cache write costs that much more,
        # and so does a Gemini 4 stored prompt (t/3922).
        $Highest = ([System.Text.Encoding]::UTF8.GetByteCount($Body) * $ReserveIn * [math]::Max(1.25, $Factor) + [double]$Limit.Groups[1].Value * $ReserveOut) / 1e6
    }
    $Seen = @{ Refused = $false; Spent = 0.0; Cap = 0.0 }
    try {
        Update-AISpendFile -Path $Path -Change {
            param($State)
            $Seen.Spent = $State.spentUsd; $Seen.Cap = $State.limitUsd
            if ($State.spentUsd + $Highest -gt $State.limitUsd) { $Seen.Refused = $true } else { $State.spentUsd += $Highest }
        }
    }
    catch { throw (New-AISpendRefusal -Problem "The spend file '$Path' can't be used: $($_.Exception.Message)") }
    if ($Seen.Refused) {
        throw (New-AISpendRefusal -Problem ([string]::Format([cultureinfo]::InvariantCulture,
            "The next request to '{0}' could cost {1:F4} USD; {2:F4} of the {3:F2} USD limit is already spent or reserved.", $Model, $Highest, $Seen.Spent, $Seen.Cap)))
    }
    [pscustomobject]@{ Path = $Path; Highest = $Highest; InputPer1M = $In; OutputPer1M = $Out; InputFactor = $Factor; Model = $Model }
}

function Get-AISpendActual {
    # The cost the provider's token counts give, or $null when it reported none.
    [CmdletBinding()]
    [OutputType([double])]
    param($Response, [double]$InputPer1M, [double]$OutputPer1M, [double]$InputFactor = 1.0)
    $Read = { param($o, $n) if ($null -ne $o -and $o.PSObject.Properties[$n] -and $null -ne $o.$n) { [double]$o.$n } }
    $Usage = if ($Response -and $Response.PSObject.Properties['usage']) { $Response.usage }
    $Gemini = if ($Response -and $Response.PSObject.Properties['usageMetadata']) { $Response.usageMetadata }
    $In = @((& $Read $Gemini 'promptTokenCount'), (& $Read $Usage 'input_tokens'), (& $Read $Usage 'prompt_tokens')) | Where-Object { $null -ne $_ } | Select-Object -First 1
    $Out = @((& $Read $Gemini 'candidatesTokenCount'), (& $Read $Usage 'output_tokens'), (& $Read $Usage 'completion_tokens')) | Where-Object { $null -ne $_ } | Select-Object -First 1
    if ($null -eq $In -or $null -eq $Out) { return $null }
    $Out += [double](& $Read $Gemini 'thoughtsTokenCount')
    $In += [double](& $Read $Usage 'cache_read_input_tokens') + 1.25 * [double](& $Read $Usage 'cache_creation_input_tokens')
    # t/3922: the extra charge for stored text is on the input that was not read from the store.
    $Extra = [math]::Max(0.0, $In - [double](& $Read $Gemini 'cachedContentTokenCount')) * ($InputFactor - 1.0)
    (($In + $Extra) * $InputPer1M + $Out * $OutputPer1M) / 1e6
}

function Complete-AISpend {
    # After a send: -Response replaces the reservation with the reported cost; -NotBilled releases it. Otherwise it stays.
    [CmdletBinding()]
    [OutputType([void])]
    param($Reservation, $Response, [switch]$NotBilled)
    if ($null -eq $Reservation) { return }
    $Actual = 0.0
    if (-not $NotBilled) {
        $Served = Get-AIServedPriceOverride -Model $Reservation.Model -Served (Get-AIReportedModel -Response $Response)
        $Price = if ($Served) { $Served } else { $Reservation }
        $Actual = Get-AISpendActual -Response $Response -InputPer1M $Price.InputPer1M -OutputPer1M $Price.OutputPer1M -InputFactor $(if ($Served) { 1.0 } else { $Reservation.InputFactor })
    }
    if ($null -eq $Actual) {
        if ($Reservation.Highest -gt 0) { Write-Warning "AI spending limit: the reply reported no token counts; the highest price ($($Reservation.Highest) USD) stays counted." }
        return
    }
    try { Update-AISpendFile -Path $Reservation.Path -Change { param($State) $State.spentUsd += $Actual - $Reservation.Highest } }
    catch { Write-Warning "AI spending limit: '$($Reservation.Path)' could not be updated, so the highest price stays counted: $($_.Exception.Message)" }
}

function Invoke-AIRestWithRetry {
    <#
    .SYNOPSIS
        Invoke-AIApi's retry loop (t/4135 B2; policy t/4078): POSTs the same UTF-8 body bytes up to
        MaxRetries times and returns [pscustomobject]{ Response; LastError; Attempt }.
    .DESCRIPTION
        HTTP 429, 500, 502, 503, 504 and 529 are retried; a timeout or connection failure (no HTTP
        response) is retried at most once per call; anything else (400/401/403/404, ...) stops the loop
        at once. Nothing is retried after the last attempt. The delay is RetryDelays[Attempt], clamped
        to the last entry; a 429 waits at least 120s. Each retry WARNs with its reason ('HTTP 502',
        'timeout', 'connection failure') and calls Start-Sleep. Attempt is the zero-based index of the
        last attempt made. The whole loop finishes before Invoke-AIApi's cascade moves to another link.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([string]$Backend, [string]$Uri, [hashtable]$Headers, [string]$Body, [int]$TimeoutSec,
          [int]$MaxRetries, [int[]]$RetryDelays, [string]$Model)
    $ContentType = 'application/json; charset=utf-8'
    $Response  = $null
    $LastError = $null
    $NoResponseRetries = 0

    for ($Attempt = 0; $Attempt -lt $MaxRetries; $Attempt++) {
        # t/3905: every attempt is a request the provider may bill, so each is checked. Outside the try: a refusal is not retried.
        $Reservation = Request-AISpend -Backend $Backend -Model $Model -Body $Body
        try {
            # Encode body as UTF-8 bytes — PS 5.1's Invoke-RestMethod defaults to
            # Windows-1252, which mangles non-ASCII chars and produces invalid JSON.
            $BodyBytes = [System.Text.Encoding]::UTF8.GetBytes($Body)

            $SplatParams = @{
                Uri         = $Uri
                Method      = 'POST'
                ContentType = $ContentType
                Body        = $BodyBytes
                TimeoutSec  = $TimeoutSec
                ErrorAction = 'Stop'
            }
            if ($Headers.Count -gt 0) {
                $SplatParams['Headers'] = $Headers
            }

            $Response  = Invoke-RestMethod @SplatParams
            Complete-AISpend -Reservation $Reservation -Response $Response
            $LastError = $null
            break
        } catch {
            $LastError = $_
            $Failure   = Get-AIRestFailureClass -ErrorRecord $_
            # A 4xx is refused before any work. A 5xx (a 504 above all), a timeout or a lost connection may come after the
            # model did the work, so those stay counted.
            if ($Failure.Kind -eq 'http' -and $Failure.StatusCode -ge 400 -and $Failure.StatusCode -lt 500) { Complete-AISpend -Reservation $Reservation -NotBilled }
            $Retryable = Test-AIRestFailureRetryable -Failure $Failure -NoResponseRetries $NoResponseRetries
            if (-not $Retryable -or $Attempt -ge ($MaxRetries - 1)) { break }
            if ($Failure.Kind -ne 'http') { $NoResponseRetries++ }

            if ($Attempt -lt $RetryDelays.Count) { $Delay = $RetryDelays[$Attempt] } else { $Delay = $RetryDelays[-1] }
            # Server-side rate limiting (429) needs a longer wait than transient errors
            if ($Failure.StatusCode -eq 429) { $Delay = [Math]::Max($Delay, 120) }
            Write-Warning "$($Backend): $($Failure.Reason) — retrying in ${Delay}s (attempt $($Attempt + 1)/$MaxRetries)"
            Start-Sleep -Seconds $Delay
        }
    }
    [pscustomobject]@{ Response = $Response; LastError = $LastError; Attempt = $Attempt }
}

# t/4164: the 400 body that marks a Claude model's temperature rejection ("`temperature` is
# deprecated for this model"; "temperature ... not supported"). Narrower than the TS check (any 400
# body naming temperature), so an unrelated 400 that merely mentions it still fails as a 400.
$script:ClaudeSamplingRejectionPattern = '(?i)temperature[\s\S]{0,80}?(deprecated|unsupported|not supported)'

function Test-AIClaudeSamplingRejection {
    <#
    .SYNOPSIS
        True when a failed call is a Claude temperature rejection the t/4164 re-send handles: the
        backend's RequestShape is 'claude', the model is not memoized yet (so the body carried
        temperature), the status is 400 and the error body matches $script:ClaudeSamplingRejectionPattern.
        Reads only ErrorDetails.Message (the PS7 HttpClient shape), never the response stream, so
        Write-AIApiFailure can still read a WebRequest-shape body afterwards.
    #>
    [CmdletBinding()]
    [OutputType([bool])]
    param([string]$Backend, [string]$ApiModelId, $LastError)
    if (-not $LastError -or -not $script:AIBackendProfiles.ContainsKey($Backend)) { return $false }
    if ($script:AIBackendProfiles[$Backend].RequestShape -ne 'claude') { return $false }
    if ($script:ClaudeSamplingRejected.Contains($ApiModelId)) { return $false }
    if ((Get-AIErrorHttpStatus -Exception $LastError.Exception) -ne 400) { return $false }
    if (-not ($LastError.PSObject.Properties['ErrorDetails'] -and $LastError.ErrorDetails)) { return $false }
    return ([string]$LastError.ErrorDetails.Message -match $script:ClaudeSamplingRejectionPattern)
}

function Test-AIAzureParameterRejection {
    <#
    .SYNOPSIS
        True when an Azure call failed with a 400 saying max_tokens or temperature is unsupported, for a deployment
        not yet sent the newer form (t/3884). Reads error.code and error.param; the message text only when those are absent.
    #>
    [CmdletBinding()]
    [OutputType([bool])]
    param([string]$Backend, [string]$ApiModelId, $LastError)
    if ($Backend -ne 'azure' -or -not $LastError -or $script:AzureNewFormDeployments.Contains($ApiModelId)) { return $false }
    if ((Get-AIErrorHttpStatus -Exception $LastError.Exception) -ne 400) { return $false }
    if (-not ($LastError.PSObject.Properties['ErrorDetails'] -and $LastError.ErrorDetails)) { return $false }
    $Body = [string]$LastError.ErrorDetails.Message
    $Detail = $null
    try { $Detail = ($Body | ConvertFrom-Json -ErrorAction Stop).error }
    catch { Write-Warning "Azure deployment '$ApiModelId': the 400 error body is not JSON; matching on its text. $($_.Exception.Message)" }
    $Code  = if ($Detail -and $Detail.PSObject.Properties['code'])  { [string]$Detail.code }  else { '' }
    $Param = if ($Detail -and $Detail.PSObject.Properties['param']) { [string]$Detail.param } else { '' }
    if ($Code -and $Param) {
        return ($Code -in 'unsupported_parameter', 'unsupported_value' -and $Param -in 'max_tokens', 'temperature')
    }
    $Text = if ($Detail -and $Detail.PSObject.Properties['message']) { [string]$Detail.message } else { $Body }
    return ($Text -match "(?i)unsupported (parameter|value)\W+(max_tokens|temperature)\b|\b(max_tokens|temperature)\b\W+(is not supported|does not support)")
}

function Invoke-AIApiRequest {
    <#
    .SYNOPSIS
        Builds Invoke-AIApi's request (New-AIApiRequest @RequestArgs) and sends it through
        Invoke-AIRestWithRetry; returns that call's { Response; LastError; Attempt }.
    .DESCRIPTION
        t/4164 (mirrors claude.ts, t/3942): when a Claude model rejects temperature with a 400
        (Test-AIClaudeSamplingRejection), the model is added to $script:ClaudeSamplingRejected, one
        WARN names it, and the request is rebuilt (New-AIClaudeRequestBody now omits temperature) and
        re-sent ONCE through a fresh Invoke-AIRestWithRetry, so the re-send does not count against
        MaxRetries. Later calls to that model omit temperature from the start. The re-send can happen
        at most once per call: the model is memoized before it, so a second 400 fails normally.

        CallLogger: Invoke-AIApi still logs ONE entry per call. When the re-send happened, the entry
        carries the re-send's outcome (its status and its own zero-based Attempt index); the rejected
        first request is not logged separately and is not counted as a retry.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([Parameter(Mandatory)][hashtable]$RequestArgs, [int]$TimeoutSec, [int]$MaxRetries, [int[]]$RetryDelays, [string]$Model)
    $Send = @{ Model = $Model; Backend = $RequestArgs.Backend; TimeoutSec = $TimeoutSec; MaxRetries = $MaxRetries; RetryDelays = $RetryDelays }
    $Request = New-AIApiRequest @RequestArgs
    $Call = Invoke-AIRestWithRetry @Send -Uri $Request.Uri -Headers $Request.Headers -Body $Request.Body
    $ApiModelId = [string]$RequestArgs.ApiModelId
    if (Test-AIAzureParameterRejection -Backend $RequestArgs.Backend -ApiModelId $ApiModelId -LastError $Call.LastError) {
        # Remembered before the re-send, so there is at most one. Both settings change at once: the 400 may name only one.
        [void]$script:AzureNewFormDeployments.Add($ApiModelId)
        $Request = New-AIApiRequest @RequestArgs
        $Call = Invoke-AIRestWithRetry @Send -Uri $Request.Uri -Headers $Request.Headers -Body $Request.Body
        $Served = Get-AIReportedModel -Response $Call.Response
        Write-Warning "Azure deployment '$ApiModelId' refused max_tokens or temperature; re-sent with max_completion_tokens and no temperature, and later calls in this process start that way. Model Azure says it served: $(if ($Served) { $Served } else { 'not reported' })."
        return $Call
    }
    if (-not (Test-AIClaudeSamplingRejection -Backend $RequestArgs.Backend -ApiModelId $ApiModelId -LastError $Call.LastError)) {
        return $Call
    }

    [void]$script:ClaudeSamplingRejected.Add($ApiModelId)
    $SafeBody = Protect-SensitiveText -Text ([string]$Call.LastError.ErrorDetails.Message) -Secret $RequestArgs.ResolvedKey
    if ($SafeBody.Length -gt 200) { $SafeBody = $SafeBody.Substring(0, 200) }
    $Dropped = ([double]$RequestArgs.Temperature).ToString([cultureinfo]::InvariantCulture)
    Write-Warning "Claude model `"$ApiModelId`" rejected temperature=$Dropped; retrying without it. Later calls to this model omit temperature for the rest of the process. API: $SafeBody"

    $Request = New-AIApiRequest @RequestArgs
    return Invoke-AIRestWithRetry @Send -Uri $Request.Uri -Headers $Request.Headers -Body $Request.Body
}

# t/107: the logger Invoke-AIApi uses when its caller passes no -CallLogger. AITriad registers one at
# import (AITriad.psm1, after this module loads), so EVERY Invoke-AIApi caller is logged at this one
# choke point -- the summary pipeline and the ~60 other direct callers, plus any future one -- not
# just Invoke-AIByUsage. A caller that passes its own -CallLogger (Invoke-AIByUsage) replaces the
# default for that call, so nothing is logged twice. $null when AIEnrich is imported on its own.
$script:AIDefaultCallLogger = $null

function Set-AIDefaultCallLogger {
    <#
    .SYNOPSIS
        Registers (or, with $null, clears) the AI Call Log hook Invoke-AIApi uses when its caller
        passes no -CallLogger (t/107).
    .DESCRIPTION
        The scriptblock is called like any -CallLogger: ($RetryCount, $Status, $Context). Define it
        in the registering module's own scope (no GetNewClosure) so it keeps that module's session
        state and can reach its private writer.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][AllowNull()][scriptblock]$Logger)
    $script:AIDefaultCallLogger = $Logger
}

function Invoke-AICallLogHook {
    <#
    .SYNOPSIS
        Fires Invoke-AIApi's injected AI Call Log hook once per call (t/3242; moved by t/4135 B2).
    .DESCRIPTION
        A failed call fires it before the failure return, so a failure is logged too; a successful
        HTTP call fires it after the envelope parse, so the entry can carry the call's token usage
        (t/107). The status is 200 on success, else the HTTP code, else 'error' (a failure with no
        HTTP response), else '?' (no attempt made). The third argument is the context
        { Model; Backend; KeySource; PromptStart } of the link ACTUALLY called (t/4088), plus
        InputTokens / OutputTokens (and CachedInputTokens, when the provider reports it) only when
        -Usage carries them (t/107): a call with no usage has NO token members, never 0s. Fail-safe:
        anything the hook (or building its context) throws is a WARN, never a failed AI call.
        Whatever the hook writes to the pipeline is passed through to the caller, as before.
    #>
    [CmdletBinding()]
    param([scriptblock]$CallLogger, $Response, $LastError, [int]$Attempt,
          [string]$Model, [string]$Backend, [string]$KeySourceLabel, [string]$ResolvedKey,
          [string]$Prompt, $Usage)
    if (-not $CallLogger) { return }
    if ($null -ne $Response -and $null -eq $LastError) { $LogStatus = 200 }
    elseif ($LastError -and $LastError.Exception.Response) { $LogStatus = $LastError.Exception.Response.StatusCode.value__ }
    elseif ($LastError) { $LogStatus = 'error' }
    else { $LogStatus = '?' }
    # t/4088: Backend is the registry value Invoke-AIApi resolved, never a prefix guess. A
    # two-argument logger still works; it just ignores the third argument.
    try {
        $PromptStart = [string]$Prompt
        if ($PromptStart.Length -gt 160) { $PromptStart = $PromptStart.Substring(0, 160) }
        $LogContext = [ordered]@{
            Model       = $Model
            Backend     = $Backend
            KeySource   = ConvertTo-AICallLogKeySource -SourceLabel $KeySourceLabel -Backend $Backend -Key $ResolvedKey
            PromptStart = $PromptStart
        }
        if ($null -ne $Usage -and $Usage.PSObject.Properties['InputTokens'] -and $Usage.PSObject.Properties['OutputTokens']) {
            # The log is a budget guard (TL p/37#10): every BILLED token class must be counted, in one
            # convention across backends. InputTokens is ALL input, INCLUDING cached reads and cache
            # writes; CachedInputTokens / CacheCreationInputTokens are the subsets billed at other rates.
            $Num = { param($n) if ($Usage.PSObject.Properties[$n]) { [int]$Usage.$n } else { 0 } }
            $CacheRead  = & $Num 'CacheReadTokens'       # Claude: reported outside input_tokens
            $CacheWrite = & $Num 'CacheCreationTokens'   # Claude: reported outside input_tokens
            $LogContext.InputTokens  = [int]$Usage.InputTokens + $CacheRead + $CacheWrite
            # OutputTokens is BILLED output: Gemini's thinking tokens are billed at the output rate but
            # reported apart from candidatesTokenCount (Quality, t/107). Omitting them under-reads spend.
            $LogContext.OutputTokens = [int]$Usage.OutputTokens + (& $Num 'ThoughtsTokens')
            if ($Usage.PSObject.Properties['CachedTokens']) { $LogContext.CachedInputTokens = [int]$Usage.CachedTokens }   # Gemini (already inside promptTokenCount)
            elseif ($Usage.PSObject.Properties['CacheReadTokens']) { $LogContext.CachedInputTokens = $CacheRead }
            if ($Usage.PSObject.Properties['CacheCreationTokens']) { $LogContext.CacheCreationInputTokens = $CacheWrite }
        }
        & $CallLogger $Attempt ([string]$LogStatus) ([pscustomobject]$LogContext)
    }
    catch { Write-Warning "Invoke-AIApi: call-logger threw ($($_.Exception.Message)); continuing (audit log is non-fatal)." }
}

function Get-AIApiFailureStatusCode {
    <#
    .SYNOPSIS
        The status of a failed Invoke-AIApi call (t/4135 B2): the HTTP code of LastError's
        response ($null when it has none), or '?' when there is no LastError at all.
    #>
    [CmdletBinding()]
    param($LastError)
    if ($LastError) { return Get-AIErrorHttpStatus -Exception $LastError.Exception }
    return '?'
}

function Get-AIApiFailureLabel {
    <#
    .SYNOPSIS
        The parenthesised status in Invoke-AIApi's failure line (t/4078): "timeout after <N>s" for a
        timeout, "connection failure" for a failure with no HTTP response, else "HTTP <code>" (which
        stays "HTTP " / "HTTP ?" for an unclassified error / no error record, as before).
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param($LastError, $StatusCode, [int]$TimeoutSec)
    switch ((Get-AIRestFailureClass -ErrorRecord $LastError).Kind) {
        'timeout'    { return "timeout after ${TimeoutSec}s" }
        'connection' { return 'connection failure' }
    }
    return "HTTP $StatusCode"
}

function Write-AIApiFailure {
    <#
    .SYNOPSIS
        Invoke-AIApi's failure WARNs (t/4135 B2): the failure line, a hint for 401/403/429/5xx,
        and the HTTP error body. The message and the body are scrubbed of the key (t/2530 L14).
    .DESCRIPTION
        t/3196: Invoke-RestMethod (HttpClient) surfaces the response body on
        $_.ErrorDetails.Message, NOT on Exception.Response.GetResponseStream() (the old
        WebRequest shape), so ErrorDetails.Message is read first and the stream is the fallback
        for any caller still on that path. A blank body is not logged; reading it never throws.
    #>
    [CmdletBinding()]
    param([string]$Backend, $LastError, $StatusCode, [string]$ResolvedKey, [int]$TimeoutSec)
    $Hint = switch ($StatusCode) {
        401     { 'Check your API key — it may be invalid or expired.' }
        403     { 'Access denied — verify your API key has the required permissions.' }
        429     { 'Rate limit exceeded — wait a moment and try again.' }
        { $_ -in 500, 502, 503 } { 'Server error — the API may be temporarily unavailable.' }
        default { '' }
    }
    $SafeMsg = Protect-SensitiveText -Text $LastError.Exception.Message -Secret $ResolvedKey
    $StatusLabel = Get-AIApiFailureLabel -LastError $LastError -StatusCode $StatusCode -TimeoutSec $TimeoutSec
    Write-Warning "$($Backend): API call failed ($StatusLabel) — $SafeMsg"
    if ($Hint) { Write-Warning "$($Backend): $Hint" }
    try {
        $ErrBody = $null
        if ($LastError.PSObject.Properties['ErrorDetails'] -and $LastError.ErrorDetails -and $LastError.ErrorDetails.Message) {
            $ErrBody = [string]$LastError.ErrorDetails.Message
        }
        elseif ($LastError.Exception.Response -and ($LastError.Exception.Response | Get-Member -Name GetResponseStream -MemberType Method -ErrorAction SilentlyContinue)) {
            $ErrStream = $LastError.Exception.Response.GetResponseStream()
            $ErrReader = [System.IO.StreamReader]::new($ErrStream)
            $ErrBody   = $ErrReader.ReadToEnd()
            $ErrReader.Close()
        }
        if (-not [string]::IsNullOrWhiteSpace($ErrBody)) {
            $SafeBody = Protect-SensitiveText -Text $ErrBody -Secret $ResolvedKey
            Write-Warning "$($Backend): Response body: $SafeBody"
        }
    } catch { }
}

function Invoke-AIModelCascade {
    <#
    .SYNOPSIS
        Invoke-AIApi's model cascade (t/4135 B2): after the primary call fails, tries each
        fallback link in order and returns the first non-null result, or $null.
    .DESCRIPTION
        Links are FallbackModels, else the primary's $script:FallbackChains entry; an empty
        FallbackModels (@()) disables the cascade. A link is skipped when it is not a registered
        model, when the primary failed 401/403 and the link is on the same backend, or when no
        key resolves for it. Each link is a recursive Invoke-AIApi (New-AICascadeLinkParams) with
        MaxRetries 2, RetryDelays 5/15, no further fallback, no token check and the CallLogger
        forwarded. A link exhausts its own retries before the next link is tried.

        t/4078 §2: TimeoutSec is the caller's EXPLICIT -TimeoutSec (Invoke-AIApi passes 0 when the
        caller gave none); 0 means each link uses its own model's Get-AIDefaultTimeoutSec, never
        the primary's resolved default.

        t/4102: a link whose only key is the gemini-only $env:AI_API_KEY is "not configured"
        here, not an error: it is skipped with a WARN (SO e/284#2 cond. 1). Every other refusal,
        including AIApiKeyForeignCredentialRefused, propagates. The primary backend's refusal
        never reaches this cascade: Invoke-AIApi throws it at key resolution, before any
        request, so no link further down the chain can serve it (SO e/284#10).
    #>
    [CmdletBinding()]
    param($FallbackModels, [string]$Model, [string]$Backend, $StatusCode,
          [string]$Prompt, [string]$SystemInstruction, [double]$Temperature, [int]$MaxTokens,
          [int]$TimeoutSec, [switch]$JsonMode, [hashtable]$ResponseSchema, [scriptblock]$CallLogger)
    $CascadeModels = $FallbackModels
    if ($null -eq $CascadeModels -and $script:FallbackChains.ContainsKey($Model)) {
        $CascadeModels = $script:FallbackChains[$Model]
    }
    if (-not ($CascadeModels -and $CascadeModels.Count -gt 0)) { return $null }
    foreach ($FbModel in $CascadeModels) {
        $FbInfo = $script:ModelRegistry[$FbModel]
        if (-not $FbInfo) { continue }
        if ($StatusCode -in @(401, 403) -and $FbInfo.Backend -eq $Backend) { continue }
        try { $FbKey = Resolve-AIApiKey -ExplicitKey '' -Backend $FbInfo.Backend }
        catch {
            if (-not (Test-AIApiKeyGeminiOnlyRefusal -ErrorRecord $_)) { throw }
            Write-Warning "Cascade: skipping $FbModel ($($FbInfo.Backend)): `$env:AI_API_KEY applies to gemini only and no key for '$($FbInfo.Backend)' is set"
            continue
        }
        if ([string]::IsNullOrWhiteSpace($FbKey)) { continue }

        Write-Warning "Cascade: falling back to $FbModel ($($FbInfo.Backend))"
        $FbParams = New-AICascadeLinkParams -FbModel $FbModel -FbKey $FbKey -Prompt $Prompt `
            -SystemInstruction $SystemInstruction -Temperature $Temperature -MaxTokens $MaxTokens `
            -TimeoutSec $TimeoutSec -JsonMode:$JsonMode -ResponseSchema $ResponseSchema -CallLogger $CallLogger

        $FbResult = Invoke-AIApi @FbParams
        if ($null -ne $FbResult) {
            # t/1771#7: a result served by another model says so: ServedModel is the link, RequestedModel is what the caller named
            $FbResult | Add-Member -NotePropertyName RequestedModel -NotePropertyValue $Model -Force
            $FbResult | Add-Member -NotePropertyName FallbackUsed -NotePropertyValue $true -Force
            return $FbResult
        }
    }
    return $null
}

function New-AICascadeLinkParams {
    <#
    .SYNOPSIS
        The splat for one cascade link's recursive Invoke-AIApi call (t/4135 B2; split out by t/4078).
    .DESCRIPTION
        MaxRetries 2, RetryDelays 5/15, FallbackModels @() (no further cascade), SkipTokenCheck and the
        CallLogger forwarded (t/3242 cond.1). SystemInstruction, JsonMode and ResponseSchema are passed
        only when set. TimeoutSec is the caller's explicit value when > 0, else the LINK model's own
        Get-AIDefaultTimeoutSec (t/4078 §2), so a slow fallback is not cut off at a fast primary's default.
    #>
    [CmdletBinding()]
    [OutputType([hashtable])]
    param([string]$FbModel, [string]$FbKey, [string]$Prompt, [string]$SystemInstruction,
          [double]$Temperature, [int]$MaxTokens, [int]$TimeoutSec, [switch]$JsonMode,
          [hashtable]$ResponseSchema, [scriptblock]$CallLogger)
    $LinkTimeoutSec = if ($TimeoutSec -gt 0) { $TimeoutSec } else { Get-AIDefaultTimeoutSec -Model $FbModel }
    $FbParams = @{
        Prompt         = $Prompt
        Model          = $FbModel
        ApiKey         = $FbKey
        Temperature    = $Temperature
        MaxTokens      = $MaxTokens
        TimeoutSec     = $LinkTimeoutSec
        MaxRetries     = 2
        RetryDelays    = @(5, 15)
        FallbackModels = @()
        SkipTokenCheck = $true
        CallLogger     = $CallLogger   # t/3242 cond.1: forward the logger through the cascade
    }
    if ($SystemInstruction) { $FbParams['SystemInstruction'] = $SystemInstruction }
    if ($JsonMode)          { $FbParams['JsonMode'] = $true }
    if ($ResponseSchema)    { $FbParams['ResponseSchema'] = $ResponseSchema }
    return $FbParams
}

function Write-AIEnvelopeShapeWarning {
    <#
    .SYNOPSIS
        The "unexpected response shape" WARN an envelope parser emits before it returns $null
        (t/4135 B2): the parser's display name, the response's first five top-level keys, and
        the path the parser expected.
    #>
    [CmdletBinding()]
    param([string]$DisplayName, $Response, [string]$Expected)
    $TopKeys = ($Response.PSObject.Properties.Name | Select-Object -First 5) -join ', '
    Write-Warning "$($DisplayName): unexpected response shape (top-level keys: $TopKeys). Expected $Expected"
}

function ConvertFrom-AIGeminiEnvelope {
    <#
    .SYNOPSIS
        Parses a Gemini generateContent response (t/4135 B2) into { Text; Truncated; Usage },
        or WARNs and returns $null when generation was blocked or the shape is unexpected.
        Truncated is finishReason MAX_TOKENS; Usage carries CachedTokens and ThoughtsTokens
        (each 0 when absent; t/107).
    #>
    [CmdletBinding()]
    param($Response)
    try {
        $Usage = $null
        $Candidate = $Response.candidates[0]
        $FinishReason = $Candidate.finishReason
        if ($FinishReason -and $FinishReason -notin @('STOP', 'MAX_TOKENS')) {
            Write-Warning "Gemini: generation stopped with finishReason=$FinishReason (content may have been blocked)"
            return $null
        }
        $Truncated = ($FinishReason -eq 'MAX_TOKENS')
        # t/4270: a candidate with no content.parts (a thinking model that spent maxOutputTokens before
        # any text, finishReason MAX_TOKENS) has no text; it is not an unexpected shape. Text stays $null
        # so ConvertFrom-AIResponseEnvelope WARNs "response had no text" with the finish reason.
        $Content = if ($Candidate.PSObject.Properties['content']) { $Candidate.content } else { $null }
        $Parts = if ($Content -and $Content.PSObject.Properties['parts']) { @($Content.parts) } else { @() }
        $Text = if ($Parts.Count -gt 0) { $Parts[0].text } else { $null }
        $um = $Response.usageMetadata
        if ($um) {
            $CachedCount = if ($um.PSObject.Properties['cachedContentTokenCount']) { [int]($um.cachedContentTokenCount) } else { 0 }
            # t/107: thinking tokens are billed at the output rate but are NOT in candidatesTokenCount.
            # Kept separate (OutputTokens keeps its meaning for existing readers); the AI call log adds them.
            $ThoughtsCount = if ($um.PSObject.Properties['thoughtsTokenCount']) { [int]($um.thoughtsTokenCount) } else { 0 }
            $Usage = [PSCustomObject]@{
                InputTokens    = [int]($um.promptTokenCount)
                OutputTokens   = [int]($um.candidatesTokenCount)
                CachedTokens   = $CachedCount
                TotalTokens    = [int]($um.totalTokenCount)
                ThoughtsTokens = $ThoughtsCount
            }
        }
    } catch {
        Write-AIEnvelopeShapeWarning -DisplayName 'Gemini' -Response $Response -Expected 'candidates[].content.parts[].text'
        return $null
    }
    @{ Text = $Text; Truncated = $Truncated; Usage = $Usage }
}

function ConvertFrom-AIClaudeEnvelope {
    <#
    .SYNOPSIS
        Parses an Anthropic Messages response (t/4135 B2) into { Text; Truncated; Usage }: the
        first text block, stop_reason max_tokens, input+output usage. WARNs and returns $null
        on an unexpected shape.
    #>
    [CmdletBinding()]
    param($Response, [switch]$SchemaSent)
    $SchemaStop = ''
    try {
        $Usage = $null
        $Text = ($Response.content | Where-Object { $_.type -eq 'text' } | Select-Object -First 1).text
        $Truncated = ($Response.stop_reason -eq 'max_tokens')
        # t/1771#7: with a schema sent (output_config.format) the answer is the text content. A reply that stopped at max_tokens or refused is NOT
        # schema-valid (the API says so), so it is never returned as an answer; the throw is below, outside this try.
        if ($SchemaSent -and ($Truncated -or $Response.stop_reason -eq 'refusal')) { $SchemaStop = [string]$Response.stop_reason }
        $u = $Response.usage
        if ($u) {
            $Usage = [PSCustomObject]@{
                InputTokens  = [int]($u.input_tokens)
                OutputTokens = [int]($u.output_tokens)
                TotalTokens  = [int]($u.input_tokens) + [int]($u.output_tokens)
            }
            # t/107: Anthropic bills cache reads and cache writes at their own rates and reports them
            # OUTSIDE input_tokens. Added only when the response carries them, so the usual shape is unchanged.
            foreach ($Pair in @(@('cache_read_input_tokens', 'CacheReadTokens'), @('cache_creation_input_tokens', 'CacheCreationTokens'))) {
                if ($u.PSObject.Properties[$Pair[0]] -and $null -ne $u.($Pair[0])) {
                    $Usage | Add-Member -NotePropertyName $Pair[1] -NotePropertyValue ([int]$u.($Pair[0]))
                }
            }
        }
    } catch {
        Write-AIEnvelopeShapeWarning -DisplayName 'Claude' -Response $Response -Expected 'content[].text'
        return $null
    }
    if ($SchemaStop) {
        $why = if ($SchemaStop -eq 'refusal') { 'The model refused, and a refusal takes precedence over the schema, so the text (if any) is not a schema-valid answer.' } else { 'The reply stopped at max_tokens, so the JSON is cut off and does not match the schema.' }
        throw (New-AIEnrichActionableError -Goal 'Read a schema-bearing Claude reply' -Problem "stop_reason '$SchemaStop' with a response schema sent. $why" -Location 'AIEnrich.psm1 ConvertFrom-AIClaudeEnvelope' `
            -NextSteps @($(if ($SchemaStop -eq 'refusal') { 'Check the prompt and the content being labelled; do not retry blindly' } else { 'Raise -MaxTokens for this call' }), 'Never use the partial text as an answer'))
    }
    @{ Text = $Text; Truncated = $Truncated; Usage = $Usage }
}

function ConvertFrom-AIChatEnvelope {
    <#
    .SYNOPSIS
        Parses an OpenAI-compatible /chat/completions response (t/4135 B2; groq, azure, ollama,
        zai, moonshot, xai, deepseek) into { Text; Truncated; Usage }: choices[0].message.content,
        finish_reason length. WARNs under DisplayName and returns $null on an unexpected shape.
    #>
    [CmdletBinding()]
    param($Response, [string]$DisplayName)
    try {
        $Usage = $null
        $Choice = $Response.choices[0]
        $Text = $Choice.message.content
        $Truncated = ($Choice.finish_reason -eq 'length')
        $u = $Response.usage
        if ($u) {
            $Usage = [PSCustomObject]@{
                InputTokens  = [int]($u.prompt_tokens)
                OutputTokens = [int]($u.completion_tokens)
                TotalTokens  = [int]($u.total_tokens)
            }
        }
    } catch {
        Write-AIEnvelopeShapeWarning -DisplayName $DisplayName -Response $Response -Expected 'choices[].message.content'
        return $null
    }
    @{ Text = $Text; Truncated = $Truncated; Usage = $Usage }
}

function ConvertFrom-AIOpenAIResponsesEnvelope {
    <#
    .SYNOPSIS
        Parses an OpenAI Responses API response (t/4135 B2) into { Text; Truncated; Usage }: the
        first output_text of the first message output, status incomplete. WARNs and returns
        $null on an unexpected shape.
    #>
    [CmdletBinding()]
    param($Response)
    try {
        $Usage = $null
        $MsgOutput = $Response.output | Where-Object { $_.type -eq 'message' } | Select-Object -First 1
        $Text = ($MsgOutput.content | Where-Object { $_.type -eq 'output_text' } | Select-Object -First 1).text
        $Truncated = ($Response.status -eq 'incomplete')
        $u = $Response.usage
        if ($u) {
            $Usage = [PSCustomObject]@{
                InputTokens  = [int]($u.input_tokens)
                OutputTokens = [int]($u.output_tokens)
                TotalTokens  = [int]($u.total_tokens)
            }
        }
    } catch {
        Write-AIEnvelopeShapeWarning -DisplayName 'OpenAI' -Response $Response -Expected 'output[].content[].text'
        return $null
    }
    @{ Text = $Text; Truncated = $Truncated; Usage = $Usage }
}

function Get-AIEnvelopeStopReason {
    <#
    .SYNOPSIS
        The stop/finish reason a response envelope carries, as "<field>=<value>" text for a WARN, or ''
        when it has none (t/4078 §3): gemini candidates[0].finishReason, claude stop_reason, chat
        choices[0].finish_reason, openai-responses status (+ incomplete_details.reason). Never throws:
        a malformed or non-object body (an HTML page) simply has no reason.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param([string]$ResponseShape, $Response)
    try {
        switch ($ResponseShape) {
            'gemini' { $v = $Response.candidates[0].finishReason; if ($v) { return "finishReason=$v" } }
            'claude' { $v = $Response.stop_reason; if ($v) { return "stop_reason=$v" } }
            'chat'   { $v = $Response.choices[0].finish_reason; if ($v) { return "finish_reason=$v" } }
            'openai-responses' {
                $v = $Response.status
                $Detail = $Response.incomplete_details.reason
                if ($v -and $Detail) { return "status=$v, incomplete_details.reason=$Detail" }
                if ($v) { return "status=$v" }
            }
        }
    } catch { Write-Verbose "Get-AIEnvelopeStopReason: no readable stop reason ($($_.Exception.Message))" }
    return ''
}

function Write-AIEmptyTextWarning {
    <#
    .SYNOPSIS
        The WARN for a 200 response that yielded no text (t/4078 §3): the backend's display name, the
        backend id and model, and the envelope's stop/finish reason when it has one, so "the provider
        stopped" (max_tokens, safety, tool_use) is told apart from "the parser missed the shape".
    #>
    [CmdletBinding()]
    param([string]$Backend, [string]$Model, [hashtable]$BackendProfile, $Response)
    $Name   = if ($BackendProfile) { $BackendProfile.DisplayName } else { $Backend }
    $Shape  = if ($BackendProfile) { $BackendProfile.ResponseShape } else { '' }
    $Reason = Get-AIEnvelopeStopReason -ResponseShape $Shape -Response $Response
    if (-not $Reason) { $Reason = 'no stop reason in the response' }
    Write-Warning "$($Name): response had no text (backend $Backend, model $Model, $Reason). Returning `$null so a fallback can be tried."
}

function Get-AIReportedModel {
    <# The model name the API reply itself carries (Gemini modelVersion; Claude, chat and Responses 'model'), or '' when it has none. Recorded, not compared: providers add version suffixes. #>
    [CmdletBinding()]
    [OutputType([string])]
    param($Response)
    if ($null -eq $Response) { return '' }
    foreach ($n in 'modelVersion', 'model') {
        $p = $Response.PSObject.Properties[$n]
        if ($p -and -not [string]::IsNullOrWhiteSpace([string]$p.Value)) { return [string]$p.Value }
    }
    return ''
}

function ConvertFrom-AIResponseEnvelope {
    <#
    .SYNOPSIS
        Dispatches a backend's response to its envelope parser by the profile's ResponseShape
        (t/4135 B2). Returns { Text; Truncated; Usage }, or $null when the parser rejected the
        response or the response had no text.
    .DESCRIPTION
        t/4078 §3: a parsed response whose Text is null, empty or whitespace (a well-formed envelope
        with no text part, or a malformed / HTML body the claude and openai parsers read as no text)
        WARNs via Write-AIEmptyTextWarning and returns $null, like any failed call, so a cascade link
        that gets it moves on to the next link. A backend with no profile row has no parser, so it
        takes the same path.
    #>
    [CmdletBinding()]
    param([string]$Backend, [string]$Model, $Response, [switch]$SchemaSent)
    $BackendProfile = if ($script:AIBackendProfiles.ContainsKey($Backend)) { $script:AIBackendProfiles[$Backend] } else { $null }
    $Shape = if ($BackendProfile) { $BackendProfile.ResponseShape } else { '' }
    $Parsed = switch ($Shape) {
        'gemini'           { ConvertFrom-AIGeminiEnvelope -Response $Response }
        'claude'           { ConvertFrom-AIClaudeEnvelope -Response $Response -SchemaSent:$SchemaSent }
        'chat'             { ConvertFrom-AIChatEnvelope -Response $Response -DisplayName $BackendProfile.ParseDisplayName }
        'openai-responses' { ConvertFrom-AIOpenAIResponsesEnvelope -Response $Response }
        default            { @{ Text = $null; Truncated = $false; Usage = $null } }
    }
    if ($null -eq $Parsed) { return $null }
    if ([string]::IsNullOrWhiteSpace([string]$Parsed.Text)) {
        Write-AIEmptyTextWarning -Backend $Backend -Model $Model -BackendProfile $BackendProfile -Response $Response
        return $null
    }
    return $Parsed
}

<#
.SYNOPSIS
    Calls an AI backend with a prompt and returns the generated text.
.DESCRIPTION
    Central dispatcher for all AI API calls in the AITriad module.  Accepts a
    prompt and model name, looks up the backend (Gemini, Claude, or Groq) from
    the model registry (ai-models.json), builds the backend-specific HTTP
    request, executes it with automatic retry on transient errors (HTTP 429,
    500, 502, 503, 504, 529 on the RetryDelays schedule; a timeout or connection
    failure at most once; never another 4xx), and returns a uniform result object.

    The result object has six properties:
      Text        — the generated text content
      Backend     — 'gemini', 'claude', 'groq', or 'openai'
      Model       — the model ID that was used
      Truncated   — $true if the response was cut short by max_tokens
      Usage       — token counts (InputTokens, OutputTokens, TotalTokens) or $null
      RawResponse — the full deserialized API response

    Returns $null on failure (with warnings explaining the issue), including a
    200 response with no text (t/4078).
.PARAMETER Prompt
    The prompt text to send to the AI model.
.PARAMETER Model
    Model identifier from ai-models.json (e.g., 'gemini-3.5-flash-lite',
    'claude-sonnet-4-6', 'groq-openai-gpt-oss-120b').  Defaults to 'gemini-3.5-flash-lite'.
.PARAMETER ApiKey
    Optional explicit API key.  If empty, resolved via Resolve-AIApiKey.
.PARAMETER Temperature
    Sampling temperature (0.0–2.0).  Lower = more deterministic.  Defaults to 0.1.
.PARAMETER MaxTokens
    Maximum tokens in the response.  Defaults to 1024.
.PARAMETER JsonMode
    When specified, requests JSON-formatted output from the backend.
.PARAMETER ResponseSchema
    Optional JSON Schema hashtable for structured output enforcement.
    When provided, implies -JsonMode. Gemini and Groq enforce the schema
    via constrained decoding; Claude uses structured outputs (output_config.format)
    and also gets the schema in the prompt.
.PARAMETER TimeoutSec
    HTTP request timeout in seconds.  Defaults to the model's Get-AIDefaultTimeoutSec.
    When given, it also applies to every fallback link; when omitted, each link
    uses its own model's default.
.PARAMETER MaxRetries
    Maximum number of attempts (1-10, so 1 means no retry).  Defaults to 5.
.PARAMETER RetryDelays
    Array of delay durations (seconds) between retries.  Defaults to @(15, 45, 90, 120).
.PARAMETER FallbackModels
    Ordered list of models to try if the primary model fails permanently. Naming a
    non-empty list is itself the opt-in. If omitted, the fallback chain from
    ai-models.json (if defined for the primary model) is used ONLY with
    -AllowModelFallback. Pass an empty array @() to disable fallback.
.PARAMETER AllowModelFallback
    t/1771#7: opt in to the ai-models.json default fallback chain. Without it (and
    without a named -FallbackModels list) a model that fails returns $null with the
    warnings; no other model is ever asked. A result served by a fallback carries
    ServedModel (the model that answered), RequestedModel (the one named) and
    FallbackUsed, and the cascade WARNs. Research and labelling callers
    (Invoke-ClaimModelCall) never opt in.
.PARAMETER SkipTokenCheck
    Skip the pre-flight token count check that warns when a prompt exceeds
    80% of the model's context window.
.EXAMPLE
    $Result = Invoke-AIApi -Prompt 'Summarize this document...' -Model 'gemini-3.5-flash-lite'
    $Result.Text  # The generated summary

.EXAMPLE
    $Result = Invoke-AIApi -Prompt $Prompt -Model 'claude-sonnet-4-6' -JsonMode -MaxTokens 4096
    $Parsed = $Result.Text | ConvertFrom-Json

    Requests JSON output from Claude and parses it.
.EXAMPLE
    Invoke-AIApi -Prompt 'Hello' -Model 'groq-openai-gpt-oss-120b' -Temperature 0.7

    Calls the Groq backend with higher creativity.
.EXAMPLE
    Invoke-AIApi -Prompt $P -Model 'gemini-3.5-flash-lite' -FallbackModels @('groq-openai-gpt-oss-120b')

    Falls back to Groq if Gemini fails.
#>
function Invoke-AIApi {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Prompt,
        [string]$SystemInstruction = '',
        [ArgumentCompleter({ param($cmd, $param, $word) @($script:ModelRegistry.Keys) + @(Get-OllamaLiveModel | ForEach-Object { $_.Id }) | Where-Object { $_ -like "$word*" } | Sort-Object })]
        [string]$Model       = 'gemini-3.5-flash-lite',
        [string]$ApiKey      = '',
        [double]$Temperature = 0.1,
        [int]   $MaxTokens   = 1024,
        [switch]$JsonMode,
        [hashtable]$ResponseSchema,
        [int]   $TimeoutSec  = 0,
        # t/4078: at least one attempt. 0 used to send no request at all and fail with "(HTTP ?) — ".
        [ValidateRange(1, 10)]
        [int]   $MaxRetries  = 5,
        [int[]] $RetryDelays = @(15, 45, 90, 120),
        [string[]]$FallbackModels,
        # t/1771#7: a named model that fails is a failure, not a different model's answer. The model cascade (an explicit non-empty -FallbackModels, or
        # the ai-models.json default chain) runs only when the caller opts in here or names the list; the result then carries ServedModel and the WARN.
        [switch]$AllowModelFallback,
        [switch]$SkipTokenCheck,
        # t/3242 — optional AI Call Log hook (IoC). A scriptblock invoked once per call with
        # ($RetryCount, $Status, $Context). Omitted → the logger registered with
        # Set-AIDefaultCallLogger (t/107), if any; passing one replaces the default for this call.
        [scriptblock]$CallLogger
    )

    # t/107, t/150: no caller logger → this module's default, so every call is logged once whatever the
    # import order. Only the HOOK uses the default; the cascade still forwards the caller's own
    # -CallLogger (or none), and each fallback link resolves the same default itself.
    $LogHook = if ($CallLogger) { $CallLogger } else { $script:AIDefaultCallLogger }
    if (-not $LogHook) {
        throw (New-AIEnrichActionableError -Goal 'Call an AI model' `
            -Problem 'No call logger is registered and none was passed, so the call is refused: this module has no default log destination, and an unlogged call could land in the wrong topic''s log (t/2088, t/2095).' `
            -Location 'Invoke-AIApi' `
            -NextSteps @('Load the application that binds your topic AFTER this module (for the AI topic, AITriad), or register a logger with Set-AIDefaultCallLogger, or pass -CallLogger', 'A caller that makes no real call (a test) may register a logger that does nothing, with Set-AIDefaultCallLogger (test code only)'))
    }

    # t/3872: a retired id runs its replacement. From here $Model is the model that runs (timeout,
    # call log, result); the result's RequestedModel keeps the id the caller named.
    $RequestedModel = $Model
    $Model = Resolve-AIModelId -Model $Model
    if ($Model -cne $RequestedModel) {
        Write-Warning "Model '$RequestedModel' is retired (ai-models.json retiredModels); using '$Model' instead."
    }

    # -- Resolve model info from registry -------------------------------------
    $ModelInfo = Get-AIModelInfo -Model $Model
    if (-not $ModelInfo) {
        Write-Warning "Unknown model '$Model'. Valid models: $($script:ModelRegistry.Keys -join ', ')"
        return $null
    }

    $Backend    = $ModelInfo.Backend
    $ApiModelId = $ModelInfo.ApiModelId

    # t/4078 §2: the cascade gets only the caller's EXPLICIT -TimeoutSec ($null -> 0 when it was not
    # passed), so each fallback link resolves its own model's default instead of inheriting this one's.
    $ExplicitTimeoutSec = [int]$PSBoundParameters['TimeoutSec']
    if ($TimeoutSec -le 0) { $TimeoutSec = Get-AIDefaultTimeoutSec -Model $Model }

    # -- Resolve API key ------------------------------------------------------
    # t/1409: Ollama runs models locally and has no auth surface — skip both the
    # key resolution and the missing-key gate. The key-required backends still
    # gate as before; every backend's EnvHint comes from its $script:AIBackendProfiles
    # row, which the completeness test keeps exhaustive, so no future backend
    # produces the blank-token warning (AC#1).
    $ResolvedKey = ''
    $KeySourceLabel = ''
    if ($Backend -eq 'ollama') {
        $script:LastApiKeySource = '(keyless — local Ollama)'
        $KeySourceLabel = $script:LastApiKeySource
    }
    else {
        $ResolvedKey = Resolve-AIApiKey -ExplicitKey $ApiKey -Backend $Backend
        $KeySourceLabel = $script:LastApiKeySource   # captured now, so nothing later in the call can overwrite it (t/4088)
        if ([string]::IsNullOrWhiteSpace($ResolvedKey)) {
            $EnvHint = Get-AIBackendEnvHint -Backend $Backend
            Write-Warning "No API key found for $Backend backend. Set $EnvHint."
            return $null
        }
    }

    # -- Log AI configuration --------------------------------------------------
    Write-AIApiConfigLog -Backend $Backend -Model $Model -ApiModelId $ApiModelId

    # -- Pre-flight token check ---------------------------------------------------
    if (-not $SkipTokenCheck) {
        $PromptLength = $Prompt.Length + $SystemInstruction.Length
        $EstTokens = [Math]::Ceiling($PromptLength / 3.2)
        $ContextLimit = if ($script:ContextWindows.ContainsKey($Backend)) { $script:ContextWindows[$Backend] } else { 131072 }
        if ($EstTokens -gt ($ContextLimit * 0.8)) {
            Write-Warning "$Model`: prompt is ~$EstTokens tokens (est.), which exceeds 80% of the $ContextLimit-token context window. Consider chunking or using a model with a larger context."
        }
    }

    # -- ResponseSchema implies JsonMode ----------------------------------------
    if ($ResponseSchema) { $JsonMode = [switch]::Present }

    # -- Build backend-specific request ---------------------------------------
    # t/4135 B1: the per-backend facts live in $script:AIBackendProfiles; New-AIApiRequest builds
    # the URI, headers and JSON body from the backend's row (an unknown backend gets '' / @{} / '').
    $RequestArgs = @{
        Backend = $Backend; ApiModelId = $ApiModelId; ResolvedKey = $ResolvedKey; Prompt = $Prompt
        SystemInstruction = $SystemInstruction; Temperature = $Temperature; MaxTokens = $MaxTokens
        JsonMode = [bool]$JsonMode; ResponseSchema = $ResponseSchema
    }

    # -- Call API with retry logic (t/4135 B2: Invoke-AIRestWithRetry) ---------
    # t/4164: Invoke-AIApiRequest builds the request and, for a Claude model that rejects temperature,
    # re-sends it once without temperature (memoized per model; not counted against MaxRetries).
    $Call = Invoke-AIApiRequest -Model $Model -RequestArgs $RequestArgs -TimeoutSec $TimeoutSec -MaxRetries $MaxRetries -RetryDelays $RetryDelays
    $Response  = $Call.Response
    $LastError = $Call.LastError

    # t/3242 — AI Call Log capture (IoC), fired ONCE per call: here for a failed call, before the
    # failure $null-return, so a failure is logged too (TL C, cond.3); after the envelope parse below
    # for a successful one, so the entry carries its token usage (t/107). Fail-safe (cond.2).
    $HookArgs = @{
        CallLogger = $LogHook; Model = $Model; Backend = $Backend
        KeySourceLabel = $KeySourceLabel; ResolvedKey = $ResolvedKey; Prompt = $Prompt
    }

    if ($null -ne $LastError -or $null -eq $Response) {
        Invoke-AICallLogHook @HookArgs -Response $Response -LastError $LastError -Attempt $Call.Attempt
        $StatusCode = Get-AIApiFailureStatusCode -LastError $LastError
        Write-AIApiFailure -Backend $Backend -LastError $LastError -StatusCode $StatusCode -ResolvedKey $ResolvedKey -TimeoutSec $TimeoutSec

        # -- Model cascade: try fallback models, only when the caller opted in (t/1771#7) --
        $NamedFallback = $PSBoundParameters.ContainsKey('FallbackModels') -and @($FallbackModels).Count -gt 0
        if (-not ($AllowModelFallback -or $NamedFallback)) { return $null }
        $FbResult = Invoke-AIModelCascade -FallbackModels $FallbackModels -Model $Model -Backend $Backend `
            -StatusCode $StatusCode -Prompt $Prompt -SystemInstruction $SystemInstruction -Temperature $Temperature `
            -MaxTokens $MaxTokens -TimeoutSec $ExplicitTimeoutSec -JsonMode:$JsonMode -ResponseSchema $ResponseSchema `
            -CallLogger $CallLogger
        return $FbResult
    }

    # -- Extract text from backend-specific response envelope -----------------
    # t/4135 B2: dispatched by the profile's ResponseShape; $null means the parser WARNed, or (t/4078 §3)
    # the response had no text.
    $BuildAIResult = {
        param($ParsedEnvelope, $RawResp)
        if ($ParsedEnvelope.Truncated) {
            Write-Warning "$($Backend): response was truncated (max_tokens reached). Output may be incomplete."
        }
        [PSCustomObject]@{
            Text        = $ParsedEnvelope.Text
            Backend     = $Backend
            Model       = $Model
            ServedModel = $Model
            RequestedModel = $RequestedModel
            FallbackUsed = $false
            ReportedModel = (Get-AIReportedModel -Response $RawResp)
            Truncated   = $ParsedEnvelope.Truncated
            Usage       = $ParsedEnvelope.Usage
            RawResponse = $RawResp
        }
    }
    $Parsed = ConvertFrom-AIResponseEnvelope -Backend $Backend -Model $Model -Response $Response -SchemaSent:([bool]$ResponseSchema)
    $ParsedUsage = if ($null -ne $Parsed) { $Parsed.Usage } else { $null }
    Invoke-AICallLogHook @HookArgs -Response $Response -LastError $null -Attempt $Call.Attempt -Usage $ParsedUsage
    if ($null -ne $Parsed) { return & $BuildAIResult $Parsed $Response }

    # t/3884: a reasoning model can spend the whole output budget thinking and answer with nothing. That is an error, not an empty answer.
    if ($Backend -eq 'azure' -and $script:AzureNewFormDeployments.Contains([string]$ApiModelId) -and $Response -and
        $Response.PSObject.Properties['choices'] -and @($Response.choices).Count -gt 0 -and
        $Response.choices[0].PSObject.Properties['finish_reason'] -and $Response.choices[0].finish_reason -eq 'length') {
        throw (New-AIEnrichActionableError -Goal "Get an answer from Azure deployment '$ApiModelId'" `
            -Problem "The model spent its whole output budget ($([Math]::Max($MaxTokens, 16384)) tokens) on reasoning and returned no text (finish_reason=length)." `
            -Location 'Invoke-AIApi (azure)' `
            -NextSteps @('Call again with a larger -MaxTokens', 'Or send less text', 'Or use a deployment of a model that does not reason'))
    }

    # t/4854: Gemini content-block (finishReason not STOP/MAX_TOKENS, e.g. RECITATION) is a
    # SUCCESSFUL HTTP call the transport-failure branch above never sees -- it used to return
    # $null here immediately, with no retry and no fallback (CL report: intermittent on
    # identical input, 2 of 3 runs blocked one day, 0 of 3 the run before). One retry of the
    # SAME model/backend has a real chance of succeeding, then the existing fallback cascade.
    # Scoped to exactly this one condition -- every other "no text"/malformed-envelope path
    # (any backend) keeps its existing pinned single-$null-return behavior (t/4078 §3)
    # unchanged; this never touches those.
    $BlockedReason = $null
    if ($Backend -eq 'gemini' -and $Response -and $Response.PSObject.Properties['candidates']) {
        $Cand0 = @($Response.candidates)[0]
        if ($Cand0 -and $Cand0.PSObject.Properties['finishReason'] -and $Cand0.finishReason -and $Cand0.finishReason -notin @('STOP', 'MAX_TOKENS')) {
            $BlockedReason = $Cand0.finishReason
        }
    }
    if (-not $BlockedReason) { return $null }

    Write-Warning "$($Backend): retrying $Model once after finishReason=$BlockedReason (content may have been blocked)"
    $RetryCall = Invoke-AIApiRequest -Model $Model -RequestArgs $RequestArgs -TimeoutSec $TimeoutSec -MaxRetries 1 -RetryDelays @(2)
    if ($null -eq $RetryCall.LastError -and $null -ne $RetryCall.Response) {
        $RetryParsed = ConvertFrom-AIResponseEnvelope -Backend $Backend -Model $Model -Response $RetryCall.Response -SchemaSent:([bool]$ResponseSchema)
        $RetryUsage = if ($null -ne $RetryParsed) { $RetryParsed.Usage } else { $null }
        Invoke-AICallLogHook @HookArgs -Response $RetryCall.Response -LastError $null -Attempt $RetryCall.Attempt -Usage $RetryUsage
        if ($null -ne $RetryParsed) { return & $BuildAIResult $RetryParsed $RetryCall.Response }
    }

    if (-not ($AllowModelFallback -or ($PSBoundParameters.ContainsKey('FallbackModels') -and @($FallbackModels).Count -gt 0))) {
        Write-Warning "$($Backend): retry also blocked ($BlockedReason) for $Model; no fallback model was asked for (-AllowModelFallback), so there is no answer"
        return $null
    }
    Write-Warning "$($Backend): retry also blocked ($BlockedReason) for $Model — falling back"
    $FbResult = Invoke-AIModelCascade -FallbackModels $FallbackModels -Model $Model -Backend $Backend `
        -StatusCode $null -Prompt $Prompt -SystemInstruction $SystemInstruction -Temperature $Temperature `
        -MaxTokens $MaxTokens -TimeoutSec $ExplicitTimeoutSec -JsonMode:$JsonMode -ResponseSchema $ResponseSchema `
        -CallLogger $CallLogger
    return $FbResult
}

# ─────────────────────────────────────────────────────────────────────────────
# Get-AIMetadata — generalized metadata enrichment
#
# Sends up to ~6,000 words of the document -- sampled across the whole document
# for a document longer than that, not just its opening (t/4655) -- to an AI
# backend and asks it to extract structured metadata. Returns a hashtable with:
#   title, authors, date_published, pov_tags, topic_tags, one_liner
# On any failure returns $null.
# ─────────────────────────────────────────────────────────────────────────────

# t/4655: local copies of AITriad's Split-RagQueryWindows (t/4468) and
# Get-PovClassificationSample (t/4477), so Get-AIMetadata can sample across the whole
# document instead of a flat word-count prefix. Duplicated rather than imported: both are
# Private, module-session-scoped functions in AITriad and not visible via Get-Command from
# another module, and AIEnrich.psm1 is the lower-level module AITriad depends on, not the
# reverse -- exporting them from AITriad just for this caller would invert that dependency.
# Keep these two in sync with their AITriad originals if either changes.
$script:AIEnrichRagBackMatterHeading = '^\s{0,3}#{1,6}\s*(references|bibliography|works cited|literature cited|acknowledge?ments?)\b'

function Split-RagQueryWindowsLocal {
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param(
        [AllowEmptyString()][string]$Text,
        [ValidateRange(200, 4000)][int]$MaxChars = 900,
        [switch]$KeepBackMatter
    )
    Set-StrictMode -Version Latest
    $result = { param([string[]]$w, [int]$s) [pscustomobject]@{ Windows = [string[]]$w; SkippedSections = $s } }
    if ([string]::IsNullOrWhiteSpace($Text)) { return (& $result @() 0) }
    $norm = $Text -replace "`r`n", "`n"

    $sections = [System.Collections.Generic.List[string]]::new()
    $cur = [System.Text.StringBuilder]::new()
    foreach ($line in $norm -split "`n") {
        if ($line -match '^\s{0,3}#{1,6}\s' -and $cur.Length -gt 0) { $sections.Add($cur.ToString()); [void]$cur.Clear() }
        [void]$cur.Append($line).Append("`n")
    }
    if ($cur.Length -gt 0) { $sections.Add($cur.ToString()) }

    $skipped = 0
    if (-not $KeepBackMatter) {
        $kept = [System.Collections.Generic.List[string]]::new()
        foreach ($sec in $sections) {
            $first = ($sec -split "`n", 2)[0]
            if ($first -match $script:AIEnrichRagBackMatterHeading) { $skipped++ } else { $kept.Add($sec) }
        }
        $sections = $kept
    }

    $pieces = [System.Collections.Generic.List[string]]::new()
    $addPiece = {
        param([string]$s)
        $t = $s.Trim()
        if (-not $t) { return }
        if ($t.Length -le $MaxChars) { $pieces.Add($t); return }
        $sentences = [regex]::Split($t, '(?<=[.!?])\s+')
        $buf = [System.Text.StringBuilder]::new()
        foreach ($sn in $sentences) {
            if (-not $sn) { continue }
            if ($sn.Length -gt $MaxChars) {
                if ($buf.Length -gt 0) { $pieces.Add($buf.ToString().Trim()); [void]$buf.Clear() }
                for ($o = 0; $o -lt $sn.Length; $o += $MaxChars) { $pieces.Add($sn.Substring($o, [Math]::Min($MaxChars, $sn.Length - $o)).Trim()) }
                continue
            }
            if ($buf.Length -gt 0 -and ($buf.Length + 1 + $sn.Length) -gt $MaxChars) { $pieces.Add($buf.ToString().Trim()); [void]$buf.Clear() }
            if ($buf.Length -gt 0) { [void]$buf.Append(' ') }
            [void]$buf.Append($sn)
        }
        if ($buf.Length -gt 0) { $pieces.Add($buf.ToString().Trim()) }
    }
    foreach ($sec in $sections) {
        if ($sec.Trim().Length -le $MaxChars) { & $addPiece $sec; continue }
        foreach ($para in [regex]::Split($sec, "\n\s*\n")) { & $addPiece $para }
    }

    $windows = [System.Collections.Generic.List[string]]::new()
    $pack = [System.Text.StringBuilder]::new()
    foreach ($p in $pieces) {
        if (-not $p) { continue }
        if ($pack.Length -gt 0 -and ($pack.Length + 2 + $p.Length) -gt $MaxChars) { $windows.Add($pack.ToString()); [void]$pack.Clear() }
        if ($pack.Length -gt 0) { [void]$pack.Append("`n`n") }
        [void]$pack.Append($p)
    }
    if ($pack.Length -gt 0) { $windows.Add($pack.ToString()) }
    & $result $windows.ToArray() $skipped
}

function Get-PovClassificationSampleLocal {
    [CmdletBinding()]
    [OutputType([string])]
    param(
        [Parameter(Mandatory)][AllowEmptyCollection()][string[]]$Windows,
        [ValidateRange(50, 6000)][int]$WordBudget = 500,
        [ValidateRange(1, 200)][int]$MaxWindowsSampled = 40
    )
    Set-StrictMode -Version Latest
    if (@($Windows).Count -eq 0) { return '' }

    function script:Get-AIEnrichEvenIndices([int]$N, [int]$K) {
        if ($K -ge $N) { return @(0..($N - 1)) }
        if ($K -le 1) { return @(0) }
        $Idx = [System.Collections.Generic.List[int]]::new()
        for ($Step = 0; $Step -lt $K; $Step++) {
            $i = [int][Math]::Floor($Step * ($N - 1) / ($K - 1))
            if (-not $Idx.Contains($i)) { [void]$Idx.Add($i) }
        }
        $Idx
    }

    $TotalWindows = @($Windows).Count
    $CandidateCount = [Math]::Min($TotalWindows, $MaxWindowsSampled)
    $CandidateIndices = Get-AIEnrichEvenIndices $TotalWindows $CandidateCount

    $SentencePattern = '.*?[.!?](?:\s|$)'
    $Pieces = [System.Collections.Generic.List[string]]::new()
    foreach ($Idx in $CandidateIndices) {
        $W = $Windows[$Idx]
        $Matches = @([regex]::Matches($W, $SentencePattern) | Select-Object -First 2 | ForEach-Object Value)
        $Piece = if ($Matches.Count -gt 0) { ($Matches -join ' ').Trim() } else { $W.Trim() }
        if ($Piece) { $Pieces.Add($Piece) }
    }
    if ($Pieces.Count -eq 0) { return '' }

    $WordCounts = @($Pieces | ForEach-Object { @($_ -split '\s+').Count })
    $TotalPieceWords = ($WordCounts | Measure-Object -Sum).Sum
    if ($TotalPieceWords -le $WordBudget) {
        $Selected = $Pieces
    }
    else {
        $AvgWords = [Math]::Max(1.0, ($WordCounts | Measure-Object -Average).Average)
        $FitCount = [Math]::Max(1, [Math]::Min($Pieces.Count, [int][Math]::Floor($WordBudget / $AvgWords)))
        $SelIndices = Get-AIEnrichEvenIndices $Pieces.Count $FitCount
        $Selected = @($SelIndices | ForEach-Object { $Pieces[$_] })
    }

    $Words = 0
    $Out = [System.Collections.Generic.List[string]]::new()
    foreach ($P in $Selected) {
        $PWords = @($P -split '\s+').Count
        if ($Out.Count -gt 0 -and ($Words + $PWords) -gt $WordBudget) { break }
        $Out.Add($P)
        $Words += $PWords
    }

    $Out -join ' '
}

<#
.SYNOPSIS
    Extracts structured metadata from a document using AI.
.DESCRIPTION
    Sends the first ~6,000 words of a Markdown document to an AI backend and
    asks it to extract structured metadata including title, authors, publication
    date, POV tags, topic tags, and a one-line summary.

    The metadata-extraction prompt is loaded from Prompts/metadata-extraction.prompt.
    POV tags are validated against the four canonical values (accelerationist,
    safetyist, skeptic, cross-cutting); unrecognized tags are rejected with a
    warning.  Topic tags are normalized to lowercase slugs.

    Returns a hashtable with: title, authors, date_published, pov_tags,
    topic_tags, one_liner.  Returns $null on any AI or parsing failure.
.PARAMETER MarkdownText
    The full Markdown text of the document.  Only the first ~6,000 words are
    sent to keep token costs low.
.PARAMETER SourceUrl
    Original URL for context (helps the AI identify the source).
.PARAMETER FallbackTitle
    A heuristic title extracted from HTML or filename, used if AI extraction
    fails.  Defaults to empty string.
.PARAMETER Model
    AI model to use for extraction.  Defaults to 'gemini-2.5-flash-lite' (fast
    and cheap for metadata tasks).
.PARAMETER ApiKey
    Optional explicit API key.  If empty, resolved via Resolve-AIApiKey.
.PARAMETER PromptText
    The extraction prompt rendered for the topic (AITriad: Get-Prompt -Name 'metadata-extraction'). Required while the prompt
    file holds topic tokens, as it now does: without it the call throws rather than send a token to a model.
.PARAMETER CampKey
    The camp names accepted in pov_tags. This module has no topic context, so the caller passes its topic's camps (t/3359).
    Defaults to the AI topic's three.
.EXAMPLE
    $Meta = Get-AIMetadata -MarkdownText $Snapshot -SourceUrl 'https://example.com/paper' -PromptText $RenderedPrompt
    Write-Host "Title: $($Meta.title), POVs: $($Meta.pov_tags -join ', ')"

.EXAMPLE
    $Meta = Get-AIMetadata -MarkdownText $md -FallbackTitle 'Unknown Paper' -Model 'gemini-3.5-flash-lite' -PromptText $RenderedPrompt

    Uses a faster model with a fallback title.
#>
function Get-AIMetadata {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$MarkdownText,
        [string]$SourceUrl     = '',
        [string]$FallbackTitle = '',
        [string]$Model         = 'gemini-2.5-flash-lite',
        [string]$ApiKey        = '',
        [string]$PromptText    = '',
        [string[]]$CampKey     = @('accelerationist', 'safetyist', 'skeptic')
    )

    $BackendLabel = $Model
    $ModelInfo = Get-AIModelInfo -Model $Model
    if ($ModelInfo) { $BackendLabel = "$($ModelInfo.Backend)/$Model" }

    Write-Host "`n▶  Calling AI for metadata enrichment ($BackendLabel)" -ForegroundColor Cyan

    # t/4655: see the whole document for classification, not just its opening (same class as
    # t/4468/t/4477) -- a document whose relevant content (e.g. the policy recommendation that
    # decides its accelerationist tag) falls past a flat word-count prefix was classified without
    # ever seeing it. Windows the document and takes an evenly-spaced, representative sample up to
    # the same ~6000-word budget, instead of a flat prefix. AITriad's Split-RagQueryWindows/
    # Get-PovClassificationSample are Private (module-session-scoped, not visible via Get-Command
    # from another module), so this uses local, duplicated copies -- see
    # AIEnrich-InvokeOutOfBand-RagWindowSample below -- rather than exporting internal AITriad
    # helpers just to satisfy this one caller.
    $Words = $MarkdownText -split '\s+'
    if ($Words.Count -gt 6000) {
        $DocSplit = Split-RagQueryWindowsLocal -Text $MarkdownText
        $Excerpt = if (@($DocSplit.Windows).Count -gt 0) { Get-PovClassificationSampleLocal -Windows $DocSplit.Windows -WordBudget 6000 -MaxWindowsSampled 150 } else { '' }
        if (-not $Excerpt) { $Excerpt = ($Words[0..5999] -join ' ') + "`n`n[... truncated for metadata extraction ...]" }
        else {
            # t/3945: the slices are about 15 words each, which cut the title page apart, so authors and dates were lost and a
            # title could be invented. The opening goes first, whole and with its line breaks.
            $Head = [regex]::Match($MarkdownText, '\A\s*(?:\S+\s+){300}').Value.TrimEnd()
            if ($Head) { $Excerpt = "OPENING OF THE DOCUMENT:`n$Head`n`nSAMPLE FROM THE WHOLE DOCUMENT:`n$Excerpt" }
            $SampleWords = @($Excerpt -split '\s+').Count
            Write-Warning "Get-AIMetadata: sampled $SampleWords words from a $($Words.Count)-word document across $(@($DocSplit.Windows).Count) windows for classification input (t/4655)."
        }
    } else {
        $Excerpt = $MarkdownText
    }

    # The caller renders the prompt for its topic and passes it (t/2744): this module has no topic context. Without -PromptText the file
    # is read as it is, which is only safe while it holds no platform token.
    $StaticPrompt = $PromptText
    if (-not $StaticPrompt) {
        # Dev layout: scripts/AITriad/Prompts/; PSGallery: Prompts/ (flat)
        $PromptPath = Join-Path (Join-Path (Join-Path $PSScriptRoot 'AITriad') 'Prompts') 'metadata-extraction.prompt'
        if (-not (Test-Path $PromptPath)) {
            $PromptPath = Join-Path (Join-Path $PSScriptRoot 'Prompts') 'metadata-extraction.prompt'
        }
        $StaticPrompt = (Get-Content -Path $PromptPath -Raw).TrimEnd()
        if ($StaticPrompt -cmatch '\{\{(TOPIC_|CAMP_|SLOT|EACH_CAMP)') {
            throw (New-AIEnrichActionableError -Goal 'Extract source metadata' `
                -Problem 'metadata-extraction.prompt holds topic tokens and no -PromptText was given.' -Location 'Get-AIMetadata' `
                -NextSteps @("Render the prompt for the topic (AITriad: Get-Prompt -Name 'metadata-extraction') and pass it as -PromptText"))
        }
    }

    $Prompt = @"
$StaticPrompt

$(Format-AITDocumentData -Text "SOURCE URL (for context): $SourceUrl`nFALLBACK TITLE (from heuristics, improve if possible): $FallbackTitle`n`nDOCUMENT EXCERPT:`n$Excerpt")
"@

    $InitialMaxTokens = 1024
    # t/1261: route through UsageID registry when AITriad is loaded (which owns
    # Invoke-AIByUsage). Falls back to direct Invoke-AIApi when AIEnrich is used
    # standalone (tests, or dev sessions without AITriad).
    if (Get-Command Invoke-AIByUsage -ErrorAction SilentlyContinue) {
        $AIResult = Invoke-AIByUsage -UsageId 'enrichment.metadata-extraction' `
            -Values @{ prompt = $Prompt } `
            -Override @{
                messageTemplate = '{{prompt}}'
                systemMessage   = ''
                model           = $Model
                maxTokens       = $InitialMaxTokens
                temperature     = 0.1
                jsonMode        = $true
            } `
            -ApiKey $ApiKey
    } else {
        $AIResult = Invoke-AIApi -Prompt $Prompt -Model $Model -ApiKey $ApiKey -Temperature 0.1 -MaxTokens $InitialMaxTokens -JsonMode
    }
    if ($null -eq $AIResult) { return $null }

    $RawText = $AIResult.Text

    # Strip markdown fences defensively
    $CleanJson = $RawText `
        -replace '(?s)^```json\s*', '' `
        -replace '(?s)\s*```$',     '' `
        | ForEach-Object { $_.Trim() }

    $Parsed = $null
    try {
        $Parsed = $CleanJson | ConvertFrom-Json -ErrorAction Stop
    } catch {
        if ($AIResult.Truncated) {
            Write-Warning "$($AIResult.Backend): metadata response truncated at $InitialMaxTokens tokens — attempting repair"
            $Repaired = Repair-TruncatedJson -Text $RawText
            if ($Repaired) {
                try {
                    $Parsed = $Repaired | ConvertFrom-Json -ErrorAction Stop
                    Write-Verbose 'Repair-TruncatedJson succeeded'
                } catch { }
            }
            if ($null -eq $Parsed) {
                Write-Warning "$($AIResult.Backend): repair failed — retrying with higher token limit"
                # t/1261: retry path — UsageID when AITriad loaded, fallback otherwise
                if (Get-Command Invoke-AIByUsage -ErrorAction SilentlyContinue) {
                    $RetryResult = Invoke-AIByUsage -UsageId 'enrichment.metadata-extraction' `
                        -Values @{ prompt = $Prompt } `
                        -Override @{
                            messageTemplate = '{{prompt}}'
                            systemMessage   = ''
                            model           = $Model
                            maxTokens       = 2048
                            temperature     = 0.1
                            jsonMode        = $true
                        } `
                        -ApiKey $ApiKey
                } else {
                    $RetryResult = Invoke-AIApi -Prompt $Prompt -Model $Model -ApiKey $ApiKey -Temperature 0.1 -MaxTokens 2048 -JsonMode
                }
                if ($RetryResult) {
                    $RetryJson = $RetryResult.Text `
                        -replace '(?s)^```json\s*', '' `
                        -replace '(?s)\s*```$',     '' `
                        | ForEach-Object { $_.Trim() }
                    try {
                        $Parsed = $RetryJson | ConvertFrom-Json -ErrorAction Stop
                    } catch {
                        Write-Warning "$($RetryResult.Backend): retry also failed — metadata enrichment skipped"
                        Write-Verbose "Raw AI response (retry): $($RetryResult.Text)"
                    }
                }
            }
        } else {
            Write-Warning "$($AIResult.Backend): response was not valid JSON — metadata enrichment skipped"
            Write-Verbose "Raw AI response: $RawText"
        }
    }
    if ($null -eq $Parsed) { return $null }

    # Validate pov_tags
    $ValidPovs    = @($CampKey) + 'cross-cutting', 'situations'
    $FilteredPovs = @()
    if ($Parsed.pov_tags) {
        $FilteredPovs = @($Parsed.pov_tags | Where-Object { $_ -in $ValidPovs })
        $Rejected = @($Parsed.pov_tags | Where-Object { $_ -notin $ValidPovs })
        if ($Rejected.Count -gt 0) {
            Write-Warning "AI returned unrecognised POV tags (ignored): $($Rejected -join ', ')"
        }
    }

    # Normalise topic_tags to lowercase slugs
    $NormTopics = @()
    if ($Parsed.topic_tags) {
        $NormTopics = @($Parsed.topic_tags | ForEach-Object {
            $_.ToLower() -replace '[^\w\-]', '-' -replace '-{2,}', '-' | ForEach-Object { $_.Trim('-') }
        } | Where-Object { $_ })
    }

    # Validate date_published format (gap 2.1): accept YYYY, YYYY-MM, YYYY-MM-DD
    $ValidDate = $null
    if ($Parsed.date_published) {
        $dp = "$($Parsed.date_published)".Trim()
        if ($dp -match '^\d{4}(-\d{2}(-\d{2})?)?$') {
            $ValidDate = $dp
        } else {
            [datetime]$parsedDt = [datetime]::MinValue
            $fmts = @('MMMM yyyy', 'MMM yyyy', 'MMMM d, yyyy', 'MMM d, yyyy',
                       'd MMMM yyyy', 'd MMM yyyy', 'MM/dd/yyyy', 'dd/MM/yyyy',
                       'yyyy/MM/dd', 'MMMM dd, yyyy', 'MMM dd, yyyy')
            foreach ($fmt in $fmts) {
                if ([datetime]::TryParseExact($dp, $fmt,
                        [System.Globalization.CultureInfo]::InvariantCulture,
                        [System.Globalization.DateTimeStyles]::None, [ref]$parsedDt)) {
                    $ValidDate = $parsedDt.ToString('yyyy-MM-dd')
                    Write-Verbose "Normalized date_published '$dp' → '$ValidDate'"
                    break
                }
            }
            if (-not $ValidDate) {
                Write-Warning "AI returned unrecognised date_published format: '$dp' — field cleared"
            }
        }
    }

    # Enforce title/one_liner length limits (gap 2.2)
    $Title = if ($Parsed.title) { "$($Parsed.title)".Trim() } else { '' }
    if ($Title.Length -gt 200) {
        $Title = $Title.Substring(0, 197) + '...'
        Write-Warning "AI returned title exceeding 200 chars — truncated"
    }
    if (-not $Title -and $FallbackTitle) { $Title = $FallbackTitle }

    $OneLiner = if ($Parsed.one_liner) { "$($Parsed.one_liner)".Trim() } else { '' }
    if ($OneLiner.Length -gt 300) {
        $OneLiner = $OneLiner.Substring(0, 297) + '...'
        Write-Warning "AI returned one_liner exceeding 300 chars — truncated"
    }

    # Deduplicate authors on normalized lowercase (gap 2.3)
    $Authors = @()
    if ($Parsed.authors) {
        $seen = @{}
        foreach ($a in $Parsed.authors) {
            $key = "$a".Trim().ToLower()
            if ($key -and -not $seen.ContainsKey($key)) {
                $seen[$key] = $true
                $Authors += "$a".Trim()
            }
        }
        $dupeCount = @($Parsed.authors).Count - $Authors.Count
        if ($dupeCount -gt 0) {
            Write-Warning "AI returned $dupeCount duplicate author(s) — deduplicated"
        }
    }

    Write-Host "   ✓  AI metadata: title='$Title'  povs=[$($FilteredPovs -join ',')]  topics=[$($NormTopics -join ',')]" -ForegroundColor Green

    return @{
        title          = $Title
        authors        = $Authors
        date_published = $ValidDate
        pov_tags       = $FilteredPovs
        topic_tags     = $NormTopics
        one_liner      = $OneLiner
    }
}

# ─────────────────────────────────────────────────────────────────────────────
# Repair-TruncatedJson
#
# Attempts to salvage a JSON string that was truncated mid-output by closing
# any open strings, arrays, and objects.  Returns $null if repair fails.
# ─────────────────────────────────────────────────────────────────────────────
<#
.SYNOPSIS
    Attempts to salvage truncated or malformed JSON from AI responses.
.DESCRIPTION
    AI models sometimes produce JSON that is cut off mid-output due to token
    limits.  This function attempts to repair such output using two strategies:

    Strategy 1 — Close the truncated tail.  If the text is mid-string, closes
    the quote.  Strips trailing commas, colons, and dangling keys.  Rescans for
    open brackets/braces and appends the necessary closing characters.

    Strategy 2 — Truncate back to the last position where the root JSON object
    was fully closed (a complete, valid document).

    Returns the repaired JSON string if either strategy produces valid JSON.
    Returns $null if repair is not possible.
.PARAMETER Text
    The raw (possibly truncated) JSON text to repair.  May include markdown
    code fences, which are stripped automatically.
.EXAMPLE
    $Fixed = Repair-TruncatedJson -Text '{"key": "value", "arr": [1, 2'
    # Returns: '{"key": "value", "arr": [1, 2]}'

.EXAMPLE
    $Fixed = Repair-TruncatedJson -Text $AIResult.Text
    if ($Fixed) { $Obj = $Fixed | ConvertFrom-Json }
#>
function Repair-TruncatedJson {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Text
    )

    $trimmed = $Text.Trim()

    # Already valid?
    try {
        $null = $trimmed | ConvertFrom-Json -ErrorAction Stop
        return $trimmed
    } catch { }

    # Strip markdown fences if present
    $trimmed = $trimmed -replace '(?s)^```json\s*', '' -replace '(?s)\s*```$', ''
    $trimmed = $trimmed.Trim()

    # Fix trailing commas before } or ] (common LLM output issue)
    $commaFixed = $trimmed -replace ',\s*([\]\}])', '$1'
    if ($commaFixed -ne $trimmed) {
        try {
            $null = $commaFixed | ConvertFrom-Json -ErrorAction Stop
            return $commaFixed
        } catch { }
        $trimmed = $commaFixed   # keep the fix for subsequent strategies
    }

    # Walk the string tracking nesting depth
    $inString  = $false
    $escaped   = $false
    $stack     = [System.Collections.Generic.Stack[char]]::new()
    $lastGood  = -1   # index of last position where a value/element ended cleanly

    for ($i = 0; $i -lt $trimmed.Length; $i++) {
        $c = $trimmed[$i]

        if ($inString) {
            if ($escaped)       { $escaped = $false; continue }
            if ($c -eq '\')     { $escaped = $true;  continue }
            if ($c -eq '"')     { $inString = $false; continue }
            continue
        }

        switch ($c) {
            '"'  { $inString = $true }
            '{'  { $stack.Push('}') }
            '['  { $stack.Push(']') }
            '}'  {
                if ($stack.Count -gt 0 -and $stack.Peek() -eq '}') {
                    [void]$stack.Pop()
                    if ($stack.Count -eq 0) { $lastGood = $i }
                }
            }
            ']'  {
                if ($stack.Count -gt 0 -and $stack.Peek() -eq ']') {
                    [void]$stack.Pop()
                    if ($stack.Count -eq 0) { $lastGood = $i }
                }
            }
        }
    }

    # Strategy 1: close truncated tail then close all remaining open structures.
    # Try progressively stripping back to find a valid boundary.
    if ($stack.Count -gt 0) {
        $repaired = $trimmed
        # If truncated mid-string, close the string
        if ($inString) {
            $repaired += '"'
        }
        # Remove trailing whitespace/comma/colon, then dangling key or incomplete value
        $repaired = $repaired -replace '[,:\s]+$', ''
        # Strip dangling key ("key") left after removing colon
        $repaired = $repaired -replace ',\s*"[^"]*"\s*$', ''
        # Strip dangling key at start of an object: { "key" → {
        $repaired = $repaired -replace '(\{)\s*"[^"]*"\s*$', '$1'

        # Re-scan for open structures after trimming
        $reStack = [System.Collections.Generic.Stack[char]]::new()
        $reInStr = $false; $reEsc = $false
        for ($j = 0; $j -lt $repaired.Length; $j++) {
            $rc = $repaired[$j]
            if ($reInStr) {
                if ($reEsc) { $reEsc = $false; continue }
                if ($rc -eq '\') { $reEsc = $true; continue }
                if ($rc -eq '"') { $reInStr = $false }
                continue
            }
            switch ($rc) {
                '"' { $reInStr = $true }
                '{' { $reStack.Push('}') }
                '[' { $reStack.Push(']') }
                '}' { if ($reStack.Count -gt 0 -and $reStack.Peek() -eq '}') { [void]$reStack.Pop() } }
                ']' { if ($reStack.Count -gt 0 -and $reStack.Peek() -eq ']') { [void]$reStack.Pop() } }
            }
        }
        # Close all remaining open brackets/braces
        while ($reStack.Count -gt 0) {
            $repaired += $reStack.Pop()
        }
        try {
            $null = $repaired | ConvertFrom-Json -ErrorAction Stop
            return $repaired
        } catch { }
    }

    # Strategy 2: truncate back to the last position where the root object
    # was fully closed, if we found one
    if ($lastGood -gt 0) {
        $candidate = $trimmed.Substring(0, $lastGood + 1)
        try {
            $null = $candidate | ConvertFrom-Json -ErrorAction Stop
            return $candidate
        } catch { }
    }

    return $null
}

# ─────────────────────────────────────────────────────────────────────────────
# Backward-compatibility aliases
# ─────────────────────────────────────────────────────────────────────────────
Set-Alias -Name 'Invoke-GeminiApi'   -Value 'Invoke-AIApi'
Set-Alias -Name 'Get-GeminiMetadata' -Value 'Get-AIMetadata'

# ─────────────────────────────────────────────────────────────────────────────
# AI Call Log writer, owned by THIS module (t/150, t/2095, TL t/2088#4)
#
# The writer lives here, once: AITriad's logger and its Get/Show/Clear-AICallLog and Get-AICostReport call it with the AI pack's log file.
# This module has NO default destination and does not read the AI data root (no dot-sourcing from scripts/AITriad, no AI_TRIAD_DATA_ROOT,
# no .aitriad.json): whoever binds the topic registers a logger with Set-AIDefaultCallLogger or passes -CallLogger, and an Invoke-AIApi call with
# neither is REFUSED, so a call can never land in another topic's log. A logger that does nothing (an empty script block) is for tests only.
# ─────────────────────────────────────────────────────────────────────────────
# KeySource is a CLOSED vocabulary: a free-form value is where a key fragment could leak in. env:<VAR>
# is allowed only for these known backend key variables. AIModelBackend.Registry tests pin this list
# against AIEnrich's $script:AIApiKeyEnvVarMap, so the two cannot drift.
$script:AICallLogKeyVars = @(
    'GEMINI_API_KEY', 'ANTHROPIC_API_KEY', 'CLAUDE_API_KEY', 'GROQ_API_KEY', 'OPENAI_API_KEY',
    'AZURE_OPENAI_API_KEY', 'ZAI_API_KEY', 'MOONSHOT_API_KEY', 'XAI_API_KEY', 'DEEPSEEK_API_KEY'
)

function Test-AIEnrichCallLogKeySource {
    <#
    .SYNOPSIS
        True when a value is in the closed KeySource vocabulary (t/4088): '' (unknown), explicit,
        fallback:AI_API_KEY, store, keyvault, none, or env:<known key variable>.
    #>
    [CmdletBinding()]
    [OutputType([bool])]
    param([AllowEmptyString()][string]$Value)
    # Case-sensitive: a closed vocabulary means exact values, and the TS writers compare exactly too.
    if ($Value -cin '', 'explicit', 'fallback:AI_API_KEY', 'store', 'keyvault', 'none') { return $true }
    return ($Value -cmatch '^env:([A-Z][A-Z0-9_]*)$' -and $Matches[1] -cin $script:AICallLogKeyVars)
}

function Test-AIEnrichCallLogEnabled {
    <#
    .SYNOPSIS
        Is the AI call log enabled? True iff $env:AI_CALL_LOG_ENABLED is a truthy value.
    .DESCRIPTION
        Default OFF: unset/empty/anything-not-truthy → $false, so the capture hook is a single
        early-return with zero overhead (the AC's "flag off → no perf impact"). Truthy values:
        1 | true | yes | on (case-insensitive).
    #>
    [CmdletBinding()]
    [OutputType([bool])]
    param()
    $v = [Environment]::GetEnvironmentVariable('AI_CALL_LOG_ENABLED')
    return (-not [string]::IsNullOrWhiteSpace($v)) -and ($v -match '^(1|true|yes|on)$')
}

function Get-AIEnrichCallLogNextId {
    <#
    .SYNOPSIS
        Next monotonic record ID for the log file: last record's ID + 1, else 1.
    .DESCRIPTION
        ID is monotonic WITHIN the current file ("a session = the file"); Clear-AICallLog removes
        the file so the next id restarts at 1. Reads only the last line (Get-Content -Tail 1), not
        the whole file. A malformed/absent tail falls back to 1 (fresh session).
    #>
    [CmdletBinding()]
    [OutputType([int])]
    param([Parameter(Mandatory)][string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return 1 }
    $last = Get-Content -LiteralPath $Path -Tail 1 -Encoding utf8 -ErrorAction SilentlyContinue
    if ([string]::IsNullOrWhiteSpace($last)) { return 1 }
    try {
        $prev = $last | ConvertFrom-Json -ErrorAction Stop
        if ($prev.PSObject.Properties['ID']) { return ([int]$prev.ID + 1) }
    }
    catch {
        # Fallback-path logging (docs/error-handling.md): a corrupt tail line shouldn't wedge the
        # counter — restart the id sequence and surface why.
        Write-Warning "Get-AICallLogNextId: could not parse the last log line in '$Path' ($($_.Exception.Message)); restarting ID at 1."
    }
    return 1
}

function Write-AIEnrichCallLogEntry {
    <#
    .SYNOPSIS
        Append one 10-field JSONL record to the AI call log — a no-op when the flag is off.
    .DESCRIPTION
        The single append-writer for the AI Call Log (t/3235#1). Returns immediately with ZERO
        overhead unless AI_CALL_LOG_ENABLED is truthy (the capture hook, t/3242, calls this on every
        AI call). Writes are FAIL-SAFE: an IO error is WARNed and swallowed (fallback-path logging)
        so enabling the audit log can never break the AI call it audits.

        Record fields (schema of record, in order; the three token fields are optional, t/107):
          ID          monotonic within the file (Get-AIEnrichCallLogNextId)
          Datetime    UTC, ISO-8601 round-trip ('o')
          Scenario    caller-supplied tag (e.g. Debate, Chat, Fact Check, Logical Form)
          PromptID    UsageID from ai-usages.json, or '' when absent
          PromptStart first 160 chars of the rendered prompt
          RetryCount  0 first attempt, N for the Nth retry
          Status      HTTP/API status (e.g. 200, 429, 500, timeout)
          Model       registry id actually called (a cascade link logs its own)          (t/4088)
          Backend     ai-models.json backend of that model, never a prefix guess         (t/4088)
          KeySource   WHERE the key came from, closed vocabulary; never the key itself   (t/4088)
          InputTokens / OutputTokens / CachedInputTokens / CacheCreationInputTokens
                      billed usage, written only when reported. InputTokens includes the
                      cached and cache-write subsets; OutputTokens includes thinking   (t/107)
    .PARAMETER KeySource
        Must be in the closed vocabulary (Test-AIEnrichCallLogKeySource). Any other value is written as ''
        with a WARN, never as free-form text (TL t/4088#3).
    .PARAMETER Path
        The log file. Required: AIEnrich has no data root, so whoever binds the topic (AITriad for the AI pack) names it.
    #>
    [CmdletBinding()]
    [OutputType([void])]
    param(
        [Parameter()]
        [AllowEmptyString()]
        [string]$Scenario = '',

        [Parameter()]
        [AllowEmptyString()]
        [string]$PromptID = '',

        [Parameter()]
        [AllowEmptyString()]
        [string]$PromptStart = '',

        [Parameter()]
        [int]$RetryCount = 0,

        [Parameter()]
        [AllowEmptyString()]
        [string]$Status = '',

        [Parameter()]
        [AllowEmptyString()]
        [string]$Model = '',

        [Parameter()]
        [AllowEmptyString()]
        [string]$Backend = '',

        [Parameter()]
        [AllowEmptyString()]
        [string]$KeySource = '',

        # t/107: optional token usage. Omitted (or $null) → the field is not written at all; a
        # missing count must never read as 0 spend.
        [Parameter()]
        [Nullable[int]]$InputTokens,

        [Parameter()]
        [Nullable[int]]$OutputTokens,

        [Parameter()]
        [Nullable[int]]$CachedInputTokens,

        [Parameter()]
        [Nullable[int]]$CacheCreationInputTokens,

        # The log file. The backend has no data root and no default destination (t/2095): the caller names it.
        [Parameter(Mandatory)]
        [string]$Path
    )
    Set-StrictMode -Version Latest

    if (-not (Test-AIEnrichCallLogEnabled)) { return }   # default-off: single early-return, zero overhead

    $logPath = $Path

    try {
        $dir = Split-Path -Parent $logPath
        if ($dir -and -not (Test-Path -LiteralPath $dir)) {
            New-Item -ItemType Directory -Path $dir -Force | Out-Null
        }

        $start = [string]$PromptStart
        if ($start.Length -gt 160) { $start = $start.Substring(0, 160) }

        # Closed vocabulary (TL t/4088#3): an unmappable value is never written as free text.
        if (-not (Test-AIEnrichCallLogKeySource -Value $KeySource)) {
            Write-Warning "Write-AICallLogEntry: KeySource is not in the closed vocabulary (tests/fixtures/ai-call-log/README.md); writing '' instead (t/4088)."
            $KeySource = ''
        }

        # [ordered] so the JSONL field order matches the schema of record.
        $record = [ordered]@{
            ID          = Get-AIEnrichCallLogNextId -Path $logPath
            Datetime    = [DateTime]::UtcNow.ToString('o')
            Scenario    = $Scenario
            PromptID    = $PromptID
            PromptStart = $start
            RetryCount  = $RetryCount
            Status      = $Status
            Model       = $Model
            Backend     = $Backend
            KeySource   = $KeySource
        }
        # t/107: token fields are appended only when both counts are known (Write-AIEnrichCallLogFromContext
        # WARNs on a successful call that reported none: t/106 treats it as "no spend source").
        if ($null -ne $InputTokens -and $null -ne $OutputTokens) {
            $record.InputTokens  = [int]$InputTokens
            $record.OutputTokens = [int]$OutputTokens
            if ($null -ne $CachedInputTokens) { $record.CachedInputTokens = [int]$CachedInputTokens }
            if ($null -ne $CacheCreationInputTokens) { $record.CacheCreationInputTokens = [int]$CacheCreationInputTokens }
        }
        $line = $record | ConvertTo-Json -Compress -Depth 4
        Add-Content -LiteralPath $logPath -Value $line -Encoding utf8NoBOM
    }
    catch {
        # Fail-safe (t/3235#1): audit logging must never break the call it audits.
        Write-Warning "Write-AICallLogEntry: failed to append to '$logPath' ($($_.Exception.Message)); continuing (audit log is non-fatal)."
    }
}

function Write-AIEnrichCallLogFromContext {
    <#
    .SYNOPSIS
        Writes one record from an Invoke-AIApi call-logger invocation ($RetryCount, $Status, $Context).
    .DESCRIPTION
        The one mapping from Invoke-AIApi's hook context (Model, Backend, KeySource, PromptStart and,
        when usage was reported, InputTokens/OutputTokens/CachedInputTokens; t/4088, t/107) to
        Write-AIEnrichCallLogEntry. Used by both loggers: the default one AITriad registers for every
        Invoke-AIApi caller, and Invoke-AIByUsage's (both name the AI pack's log file), which adds its Scenario/PromptID and its own
        PromptStart. A missing context member reads as ''/absent; no context at all is WARNed.
    #>
    [CmdletBinding()]
    [OutputType([void])]
    param(
        [int]$RetryCount = 0,
        [AllowEmptyString()][string]$Status = '',
        [AllowNull()]$Context,
        [AllowEmptyString()][string]$Scenario = '',
        [AllowEmptyString()][string]$PromptID = '',
        # [object], not [string]: $null (use the context's) must stay distinct from ''.
        [AllowNull()][object]$PromptStart = $null,
        # The log file (required, see Write-AIEnrichCallLogEntry).
        [Parameter(Mandatory)][string]$Path
    )
    if (-not (Test-AIEnrichCallLogEnabled)) { return }
    if ($null -eq $Context) {
        Write-Warning "Write-AICallLogFromContext: Invoke-AIApi passed no call context; logging Model/Backend/KeySource as '' (t/4088)."
    }
    $read = { param($n) if ($null -ne $Context -and $Context.PSObject.Properties[$n]) { $Context.$n } else { $null } }
    $entry = @{
        Scenario    = $Scenario
        PromptID    = $PromptID
        PromptStart = if ($null -ne $PromptStart) { [string]$PromptStart } else { [string](& $read 'PromptStart') }
        RetryCount  = $RetryCount
        Status      = $Status
        Model       = [string](& $read 'Model')
        Backend     = [string](& $read 'Backend')
        KeySource   = [string](& $read 'KeySource')
        Path        = $Path
    }
    foreach ($n in 'InputTokens', 'OutputTokens', 'CachedInputTokens', 'CacheCreationInputTokens') {
        $v = & $read $n
        if ($null -ne $v) { $entry[$n] = [int]$v }
    }
    # t/107: a successful call without usage is written WITHOUT token fields (never 0s) — and said so,
    # because t/106's budget stop treats that entry as "no spend source" and fails closed.
    if ($Status -eq '200' -and -not ($entry.ContainsKey('InputTokens') -and $entry.ContainsKey('OutputTokens'))) {
        Write-Warning "AI call log: $($entry.Backend) call to '$($entry.Model)' reported no token usage; writing the entry without InputTokens/OutputTokens, so its spend is unknown (t/107)."
    }
    Write-AIEnrichCallLogEntry @entry
}

function Test-AIDefaultCallLoggerRegistered {
    <#
    .SYNOPSIS
        True when this module instance's Invoke-AIApi has a default call logger (t/150). Used by
        AITriad's Test-AICallLogReady; a caller can't see $script: state across module boundaries.
    #>
    [CmdletBinding()]
    [OutputType([bool])]
    param()
    return ($null -ne $script:AIDefaultCallLogger)
}

Export-ModuleMember -Function Get-OllamaBaseUrl, Get-OllamaHostHash, Get-OllamaLiveModel, Get-AIModelInfo, Resolve-AIModelId, Invoke-AIApi, Get-AIMetadata, Resolve-AIApiKey, Get-AIApiKeySource, Test-AIApiKeyGeminiOnlyRefusal, Repair-TruncatedJson, Measure-PromptTokens, Set-AIApiCorrelationId, Protect-SensitiveText, Set-AIDefaultCallLogger, Test-AIDefaultCallLoggerRegistered, Test-AIEnrichCallLogKeySource, Test-AIEnrichCallLogEnabled, Get-AIEnrichCallLogNextId, Write-AIEnrichCallLogEntry, Write-AIEnrichCallLogFromContext, Get-AIServedPriceOverride `
                    -Alias    Invoke-GeminiApi, Get-GeminiMetadata
