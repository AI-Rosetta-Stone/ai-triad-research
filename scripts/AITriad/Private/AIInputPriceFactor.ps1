# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3922: Google charges extra to store a prompt and its replies don't report how many tokens were stored, so from a
# row's cacheWriteFrom all non-cached input is priced at uncountedCacheWriteMultiplier times inputPer1M (never
# under-count). The TypeScript rule is cacheWriteFactor in lib/ai-client/registry.ts. Dot-sourced by AITriad and by
# AIEnrich.psm1.

function Get-AIInputPriceFactor {
    <#
    .SYNOPSIS
        The factor on a pricing row's inputPer1M for non-cached input at a given time; 1 when the row charges nothing extra.
    .PARAMETER Row
        A 'pricing' row from ai-models.json, as an object or a dictionary.
    .PARAMETER At
        When the tokens were spent; now when omitted. A time with no zone is read as UTC.
    #>
    [CmdletBinding()]
    [OutputType([double])]
    param($Row, $At)
    $Read = { param($Name)
        if ($Row -is [System.Collections.IDictionary]) { $Row[$Name] }
        elseif ($null -ne $Row -and $Row.PSObject.Properties[$Name]) { $Row.$Name }
    }
    $Factor = & $Read 'uncountedCacheWriteMultiplier'
    if ($null -eq $Factor) { return 1.0 }

    $ToUtc = { param($Value)
        if ($Value -is [datetimeoffset]) { return $Value.UtcDateTime }
        if ($Value -is [datetime]) {
            if ($Value.Kind -eq [System.DateTimeKind]::Unspecified) { return [datetime]::SpecifyKind($Value, [System.DateTimeKind]::Utc) }
            return $Value.ToUniversalTime()
        }
        $Parsed = [datetimeoffset]::MinValue
        $Styles = [System.Globalization.DateTimeStyles]::AssumeUniversal
        if ([datetimeoffset]::TryParse([string]$Value, [cultureinfo]::InvariantCulture, $Styles, [ref]$Parsed)) { return $Parsed.UtcDateTime }
    }
    $From = & $ToUtc (& $Read 'cacheWriteFrom')
    if ($null -eq $From) {
        Write-Warning "AI cost: a pricing row has uncountedCacheWriteMultiplier but no readable cacheWriteFrom; the extra charge is counted."
        return [double]$Factor
    }
    $When = if ($null -ne $At) { & $ToUtc $At }
    if ($null -eq $When) { $When = [datetime]::UtcNow }
    if ($When -ge $From) { [double]$Factor } else { 1.0 }
}
