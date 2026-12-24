# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# One WARN per wording file and process.
$script:RSWordingWarned = [System.Collections.Generic.HashSet[string]]::new()
$script:RSPromptRegistry = $null
$script:RSFallbackWarned = $false

function Add-RSFallbackWording {
    # The pack's wording with the caller's fallback filled into what it lacks. Warns once per process, and only when the template reads a filled slot.
    [CmdletBinding()]
    [OutputType([System.Collections.IDictionary])]
    param([System.Collections.IDictionary]$Wording, [System.Collections.IDictionary]$Fallback, [string]$Text, [string]$TopicId, [string]$PromptName)
    if (-not $Fallback -or $Fallback.Count -eq 0) { return $Wording }
    $Merged = @{}
    if ($Wording) { foreach ($Id in $Wording.Keys) { $Merged[$Id] = $Wording[$Id] } }
    $Used = [System.Collections.Generic.List[string]]::new()
    foreach ($Id in $Fallback.Keys) {
        $Read = $Text -cmatch ('\{\{(SLOT|CAMP:slot):' + [regex]::Escape($Id) + '[:}]')
        $Have = if ($Merged.ContainsKey($Id)) { $Merged[$Id] } else { $null }
        if ($Fallback[$Id] -is [System.Collections.IDictionary]) {
            $ByKey = @{}
            if ($Have -is [System.Collections.IDictionary]) { foreach ($K in $Have.Keys) { $ByKey[$K] = $Have[$K] } }
            foreach ($K in $Fallback[$Id].Keys) {
                if ($ByKey.ContainsKey($K) -and $ByKey[$K] -is [string]) { continue }
                $ByKey[$K] = $Fallback[$Id][$K]
                if ($Read -and -not $Used.Contains($Id)) { $Used.Add($Id) }
            }
            $Merged[$Id] = $ByKey
        }
        elseif ($Have -isnot [string]) {
            $Merged[$Id] = $Fallback[$Id]
            if ($Read) { $Used.Add($Id) }
        }
    }
    if ($Used.Count -gt 0 -and -not $script:RSFallbackWarned) {
        $script:RSFallbackWarned = $true
        Write-Warning "Prompt wording: topic '$TopicId' has no wording of its own for $($Used -join ', ') (first seen in '$PromptName'); the platform's built-in text is used."
    }
    $Merged
}

function Get-RSPromptRegistry {
    # The renderer's slot registry from wording.slots.json (generated from lib/topic's WORDING_SLOTS): the module's own schemas folder first
    # (a package carries it there), then the code checkout. A missing or unreadable file is a broken install: it throws.
    [CmdletBinding()]
    [OutputType([hashtable])]
    param()
    if ($script:RSPromptRegistry) { return $script:RSPromptRegistry }
    $Candidates = @(
        [System.IO.Path]::Combine($PSScriptRoot, '..', 'schemas', 'wording.slots.json')
        [System.IO.Path]::Combine($script:SchemaSearchRoot, 'taxonomy', 'schemas', 'wording.slots.json')
        [System.IO.Path]::Combine($script:SchemaSearchRoot, '..', 'taxonomy', 'schemas', 'wording.slots.json')
    )
    $Path = @($Candidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf }) | Select-Object -First 1
    if (-not $Path) {
        throw (New-RSActionableError -Goal 'Load the prompt slot registry' -Problem "wording.slots.json was not found (looked in: $($Candidates -join ', '))." `
            -Location 'Get-RSPromptRegistry' -NextSteps @('Restore taxonomy/schemas/wording.slots.json, or reinstall the AITriad package'))
    }
    $Registry = @{}
    foreach ($Slot in @((Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json -AsHashtable)['slots'])) {
        $Registry[[string]$Slot['id']] = $Slot
    }
    $script:RSPromptRegistry = $Registry
    $Registry
}

function Read-RSTopicWording {
    # { slotId = value } from the pack's wording file, or an empty table. Tolerant (PA t/2740#9): it never throws; a slot of the wrong
    # shape is treated as absent by the renderer, an unknown slot is never read.
    [CmdletBinding()]
    [OutputType([System.Collections.IDictionary])]
    param([Parameter(Mandatory)][psobject]$TopicContext)
    $Topic = $TopicContext.Manifest['topic']
    $Relative = if ($Topic.Contains('framing') -and $Topic['framing'] -and $Topic['framing'].Contains('examples')) { [string]$Topic['framing']['examples'] } else { '' }
    if (-not $Relative -or -not $TopicContext.PackRoot) { return @{} }
    $Path = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($TopicContext.PackRoot, $Relative))
    $Root = [System.IO.Path]::GetFullPath($TopicContext.PackRoot).TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
    $Why = $null
    if (-not $Path.StartsWith($Root, [System.StringComparison]::OrdinalIgnoreCase)) { $Why = 'it is outside the pack root' }
    elseif (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { $Why = 'it does not exist' }
    else {
        try {
            $Json = Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json -AsHashtable
            if ($Json -is [System.Collections.IDictionary] -and $Json.Contains('wordingFormat') -and $Json['wordingFormat'] -eq 1 -and $Json.Contains('slots') -and $Json['slots'] -is [System.Collections.IDictionary]) {
                return $Json['slots']
            }
            $Why = 'it is not a wordingFormat 1 file with a slots object'
        }
        catch { $Why = "it could not be read: $($_.Exception.Message)" }
    }
    if ($script:RSWordingWarned.Add($Path)) { Write-Warning "Read-RSTopicWording: the wording file '$Path' of topic '$($TopicContext.TopicId)' is not used ($Why); every slot is absent." }
    @{}
}
