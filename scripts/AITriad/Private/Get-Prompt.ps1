# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Get-Prompt {
    <#
    .SYNOPSIS
        Loads a .prompt file from the Prompts/ directory with optional placeholder replacement.
    .DESCRIPTION
        Reads a prompt template from a Prompts directory, caches the raw text in
        $script:PromptCache, and optionally substitutes {{KEY}} placeholders with
        values from the -Replacements hashtable. By default loads from
        scripts/AITriad/Prompts/; pass -PromptsDir to override (e.g. lib/oped/prompts/).
    .PARAMETER Name
        Base name of the prompt file (without .prompt extension).
    .PARAMETER Replacements
        Hashtable of placeholder replacements. Keys are matched as {{KEY}} in the
        prompt text (case-sensitive).
    .PARAMETER PromptsDir
        Absolute path to the directory containing .prompt files. Defaults to the
        module's own Prompts/ folder. Override for shared artifacts in other locations
        (e.g. lib/oped/prompts/). Cache is keyed per-directory so two callers
        targeting different directories do not collide.
    .PARAMETER TopicContext
        The topic a template's platform tokens ({{TOPIC_NAME}}, {{CAMP_LIST:...}}, {{SLOT:...}}, t/2744) render for. Default: the active
        topic. A template with no token and no unfilled placeholder never resolves a topic.
    .EXAMPLE
        Get-Prompt -Name 'pov-summary-system'
    .EXAMPLE
        Get-Prompt -Name 'triad-dialogue-system' -Replacements @{ AGENT_NAME = 'Accelerationist'; POV_LABEL = 'Accelerationist' }
    .EXAMPLE
        Get-Prompt -Name 'op-ed-generation-system' -PromptsDir $OPedPromptsDir -Replacements @{ POV_LABEL = 'Safetyist' }
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory, Position = 0)]
        [string]$Name,

        [hashtable]$Replacements = @{},

        [switch]$AllowUnresolved,

        [string]$PromptsDir = (Join-Path $script:ModuleRoot 'Prompts'),

        [psobject]$TopicContext
    )

    if (-not (Get-Variable -Name 'PromptCache' -Scope Script -ErrorAction SilentlyContinue)) {
        $script:PromptCache = @{}
    }

    $CacheKey = "$PromptsDir::$Name"
    if (-not $script:PromptCache.ContainsKey($CacheKey)) {
        $PromptPath = Join-Path $PromptsDir "$Name.prompt"
        if (-not (Test-Path $PromptPath)) {
            throw "Prompt file not found: $PromptPath"
        }
        $script:PromptCache[$CacheKey] = (Get-Content -Path $PromptPath -Raw -Encoding UTF8).TrimEnd()
    }

    $Template = $script:PromptCache[$CacheKey]

    # t/2744: an escaped double brace is literal text. It is held as U+E001 through rendering, fragments and the leftover check, then restored.
    $Literal = [string][char]0xE001
    $Template = $Template.Replace('\{{', $Literal)

    # t/2744: a template with platform tokens renders for the topic (the renderer also inserts the caller's values, literally). Any other
    # template goes the way it always did, so its bytes do not change.
    if (Test-PromptPlatformToken -Text $Template) {
        # The committed prompts are LF and so is the pack's slot text; a stale CRLF working copy must not mix the two (t/2752#16).
        $Template = $Template.Replace("`r`n", "`n")
        if (-not $TopicContext) { $TopicContext = Get-AITriadTopicContext }
        $Text = Expand-AITriadPrompt -Text $Template -TopicContext $TopicContext -Replacements $Replacements -PromptName $Name
    }
    else {
        $Text = $Template
        foreach ($Key in $Replacements.Keys) {
            $Text = $Text -replace [regex]::Escape("{{$Key}}"), $Replacements[$Key]
        }
    }

    # t/1334 — fragment injection: for any {{name}} placeholder that had no caller
    # value, check for Prompts/<name>.fragment.prompt and inline its contents.
    # Single-pass / non-recursive: fragments are NOT re-scanned for nested placeholders.
    # Caller replacements above have already run, so they take precedence.
    if (-not (Get-Variable -Name 'PromptFragmentCache' -Scope Script -ErrorAction SilentlyContinue)) {
        $script:PromptFragmentCache = @{}
    }
    $FragmentMatches = [regex]::Matches($Text, '\{\{([A-Za-z0-9_-]+)\}\}')
    $FragmentReplacements = @{}
    foreach ($M in $FragmentMatches) {
        $FragName = $M.Groups[1].Value
        if ($FragmentReplacements.ContainsKey($FragName)) { continue }
        # Caller-supplied wins (redundant guard — the replacement above already ran, but
        # this documents intent explicitly)
        if ($Replacements.ContainsKey($FragName)) { continue }
        $FragCacheKey = "$PromptsDir::$FragName"
        if (-not $script:PromptFragmentCache.ContainsKey($FragCacheKey)) {
            $FragPath = Join-Path $PromptsDir "$FragName.fragment.prompt"
            if (Test-Path $FragPath) {
                $script:PromptFragmentCache[$FragCacheKey] = (Get-Content -Path $FragPath -Raw -Encoding UTF8).TrimEnd()
            } else {
                # Cache a $null sentinel so we don't stat the disk again for missing fragments
                $script:PromptFragmentCache[$FragCacheKey] = $null
            }
        }
        $FragContent = $script:PromptFragmentCache[$FragCacheKey]
        if ($null -ne $FragContent) {
            # t/2744: fragments go in after the topic rendering, so a token in one would reach the model as it stands.
            if (Test-PromptPlatformToken -Text $FragContent.Replace('\{{', '')) {
                throw (New-ActionableError -AsErrorRecord -Goal "Render the prompt '$Name'" `
                    -Problem "The fragment '$FragName.fragment.prompt' holds a topic token; fragments are not rendered for the topic." -Location 'Get-Prompt' `
                    -NextSteps @('Move the token into the prompt file that includes the fragment'))
            }
            $FragmentReplacements[$FragName] = $FragContent
        }
    }
    foreach ($FragName in $FragmentReplacements.Keys) {
        $Text = $Text -replace [regex]::Escape("{{$FragName}}"), $FragmentReplacements[$FragName]
    }

    # Warn if any placeholders remain unresolved (unless caller expects to substitute later)
    if (-not $AllowUnresolved -and $Text -match '\{\{[A-Za-z0-9_-]+\}\}') {
        $Remaining = @([regex]::Matches($Text, '\{\{[A-Za-z0-9_-]+\}\}') | ForEach-Object { $_.Value } | Select-Object -Unique)
        # For a topic other than the built-in AI one, a placeholder of the TEMPLATE that nothing filled is an error (t/2744). Braces that
        # arrived inside a caller's value are not the template's and stay a warning.
        $Unfilled = @($Remaining | Where-Object { $Template.Contains($_) -and -not $Replacements.ContainsKey($_.Trim('{', '}')) })
        if ($Unfilled.Count -gt 0) {
            if (-not $TopicContext) {
                try { $TopicContext = Get-AITriadTopicContext }
                catch { Write-Warning "Get-Prompt: the active topic could not be resolved ($($_.Exception.Message)); '$Name' is treated as the AI topic's." }
            }
            if ($TopicContext -and $TopicContext.TopicId -cne 'ai-policy') {
                throw (New-ActionableError -AsErrorRecord -Goal "Render the prompt '$Name' for topic '$($TopicContext.TopicId)'" `
                    -Problem "Unresolved placeholders: $($Unfilled -join ', ')." -Location 'Get-Prompt' `
                    -NextSteps @('Pass the values in -Replacements', 'Or pass -AllowUnresolved when the caller substitutes them later'))
            }
        }
        Write-Warning "Unresolved placeholders in prompt '$Name': $($Remaining -join ', '). These will appear as literal text in the AI prompt."
    }

    return $Text.Replace($Literal, '{{')
}

function Test-PromptPlatformToken {
    # True when a template carries a platform token of the t/2744 grammar, or the escaped double brace.
    [CmdletBinding()]
    [OutputType([bool])]
    param([AllowEmptyString()][string]$Text)
    $Text -cmatch '\{\{(TOPIC_NAME|TOPIC_DOMAIN|CAMP_COUNT|CAMP_KEYS|CAMP_PREFIXES|CAMP_LABELS|CAMP_LIST|CAMP_AT|SLOT|SLOT_ELSE|EACH_CAMP)(:|\}\})|\\\{\{'
}
