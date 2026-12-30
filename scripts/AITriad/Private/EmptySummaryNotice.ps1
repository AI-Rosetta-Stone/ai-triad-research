# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3710: a summary can be saved with no key points (the camp-bridge filter removes them all) or no factual
# claims (the claim checks remove them all). It stays saved; these functions make sure whoever ran it is told.

function Get-EmptySummaryNotice {
    <#
    .SYNOPSIS
        For a summary just written (-Summary, or -SummaryPath to read it): $null when it has key points and factual
        claims, else { DocId; Title; NoKeyPoints; NoClaims; Reason }. Never throws: a file that cannot be read is a WARN.
    #>
    [CmdletBinding(DefaultParameterSetName = 'File')]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory, ParameterSetName = 'File')][string]$SummaryPath,
        [Parameter(Mandatory, ParameterSetName = 'Object')][object]$Summary,
        [Parameter(Mandatory)][string]$DocId,
        [AllowNull()][AllowEmptyString()][string]$MetaFile
    )
    try {
        if ($PSCmdlet.ParameterSetName -eq 'File') {
            $Summary = Get-Content -LiteralPath $SummaryPath -Raw -Encoding utf8 -ErrorAction Stop | ConvertFrom-Json
        }
        else { $Summary = $Summary | ConvertTo-Json -Depth 20 | ConvertFrom-Json }   # read it as it was written
        $Count = Get-SummaryContentCount -Summary $Summary
    }
    catch {
        Write-Warning "Get-EmptySummaryNotice: cannot read the summary of '$DocId' ($($_.Exception.Message)); it is not checked for missing key points or claims (t/3710)."
        return $null
    }
    if ($Count.KeyPoints -gt 0 -and $Count.Claims -gt 0) { return $null }

    $Title = $DocId
    $Tags = @()
    try {
        # Test first: a caught Get-Content error still lands in the caller's error records.
        if (-not $MetaFile -or -not (Test-Path -LiteralPath $MetaFile -PathType Leaf)) { throw 'no metadata file' }
        $Meta =Get-Content -LiteralPath $MetaFile -Raw -Encoding utf8 | ConvertFrom-Json
        if (Get-SummaryField $Meta 'title') { $Title = [string](Get-SummaryField $Meta 'title') }
        # Assign first: Get-SummaryField hands an array back whole, which a pipeline would see as one tag.
        $TagList = Get-SummaryField $Meta 'pov_tags'
        $Tags = @($TagList | Where-Object { $_ })
    }
    catch {
        Write-Warning "Get-EmptySummaryNotice: cannot read the metadata of '$DocId' ($($_.Exception.Message)); it is listed by its id and its tags are not checked (t/3710)."
    }

    # Older summaries carry no model_info, and only a FIRE run carries fire_stats.
    $Filtered = 0
    $Removed = 0
    $Info = Get-SummaryField $Summary 'model_info'
    if ($null -ne $Info) {
        $Filtered = [int](Get-SummaryField $Info 'camp_bridge_dropped')
        $Removed = [int](Get-SummaryField $Info 'numeric_ungrounded_dropped')
        $Fire = Get-SummaryField $Info 'fire_stats'
        if ($null -ne $Fire) { $Removed += [int](Get-SummaryField $Fire 'claims_dropped_verification') }
    }
    $Why = @(
        if ($Count.KeyPoints -eq 0) {
            if ($Filtered -gt 0) { "No key points: the filter removed $Filtered and none are left." }
            else { 'No key points: none were returned.' }
        }
        if ($Count.Claims -eq 0) {
            if ($Removed -gt 0) { "No factual claims: the claim check removed $Removed and none are left." }
            else { 'No factual claims: none were returned.' }
        }
        if ($Count.KeyPoints -eq 0 -and $Tags.Count -eq 1 -and $Tags[0] -eq 'situations') {
            "Tagged only 'situations'. If it does argue for a camp, correct the tag and summarise it again."
        }
    )
    [pscustomobject]@{
        DocId       = $DocId
        Title       = $Title
        NoKeyPoints = $Count.KeyPoints -eq 0
        NoClaims    = $Count.Claims -eq 0
        Reason      = $Why -join ' '
    }
}

function Write-EmptySummaryNotice {
    <#
    .SYNOPSIS
        Prints the saved-but-empty documents by title, with why. Prints nothing for an empty list.
    #>
    [CmdletBinding()]
    param([AllowNull()][AllowEmptyCollection()][object[]]$Notice)
    $List = @($Notice | Where-Object { $_ })
    if ($List.Count -eq 0) { return }
    Write-Host "`n  SAVED WITHOUT KEY POINTS OR FACTUAL CLAIMS ($($List.Count)):" -ForegroundColor Yellow
    foreach ($Item in $List) {
        Write-Host "    ! $($Item.Title)  [$($Item.DocId)]" -ForegroundColor Yellow
        Write-Host "      $($Item.Reason)" -ForegroundColor DarkYellow
    }
}
