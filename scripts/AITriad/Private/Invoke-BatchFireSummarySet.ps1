# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Invoke-BatchFireSummarySet {
    <#
    .SYNOPSIS
        Invoke-BatchSummary's FIRE path (t/3910): each doc through Invoke-POVSummary
        (-IterativeExtraction or -AutoFire), sequentially, with stats read back from the
        written summary. Adds one result per doc to -Results; a throwing doc is recorded
        as a failure, not rethrown.
    #>
    [CmdletBinding()]
    param(
        [AllowEmptyCollection()][System.Collections.Generic.List[hashtable]]$Doc,
        [Parameter(Mandatory)][hashtable]$SharedParams,
        [Parameter(Mandatory)][System.Collections.Concurrent.ConcurrentBag[object]]$Results,
        [switch]$IterativeExtraction,
        [switch]$AutoFire
    )

    if ($IterativeExtraction) { $FireMode = '-IterativeExtraction' } else { $FireMode = '-AutoFire' }
    Write-Info "Using Invoke-POVSummary path ($FireMode) for each document"

    foreach ($Item in $Doc) {
        $StartTime = Get-Date
        try {
            $PovParams = @{
                DocId       = $Item.DocId
                Model       = $SharedParams.Model
                ApiKey      = $SharedParams.ApiKey
                Temperature = $SharedParams.Temperature
                Force       = $true
            }
            if ($IterativeExtraction) { $PovParams['IterativeExtraction'] = $true }
            if ($AutoFire)            { $PovParams['AutoFire'] = $true }

            $callPlan = if (Get-RSTopicFlow -Path (Get-DataRoot)) {
                New-TopicBatchSummaryPlan -Doc @($Item) -Model $SharedParams.Model -FireMode $(if ($IterativeExtraction) { 'Fire' } else { 'AutoFire' }) `
                    -SystemPrompt $SharedParams.SystemPromptTemplate -OutputSchema $SharedParams.OutputSchema -TaxonomyJson $SharedParams.TaxonomyJson
            } else { $null }
            $Stats = if ($null -eq $callPlan -or $callPlan.Parts.Count -eq 0) {
                Invoke-POVSummary @PovParams | Out-Null
                Get-BatchSummaryFileStat -SummaryPath (Join-Path $SharedParams.SummariesDir "$($Item.DocId).json")
            } else {
                & (Get-Module AITriad) { param($Plan, $PovParams, $SummaryPath)
                    Invoke-TopicBudgetedCall -Plan $Plan -Part $Plan.Parts[0] -Command 'Invoke-BatchSummary' -StageAlreadyLocked -Caller {
                        Invoke-POVSummary @PovParams | Out-Null
                        Get-BatchSummaryFileStat -SummaryPath $SummaryPath
                    }
                } $callPlan $PovParams (Join-Path $SharedParams.SummariesDir "$($Item.DocId).json")
            }

            $Elapsed = (Get-Date) - $StartTime
            $MetaFile = if ($Item.ContainsKey('MetaFile')) { $Item['MetaFile'] } else { $null }
            $Results.Add([PSCustomObject]@{
                EmptyNotice   = Get-EmptySummaryNotice -SummaryPath (Join-Path $SharedParams.SummariesDir "$($Item.DocId).json") -DocId $Item.DocId -MetaFile $MetaFile
                Success       = $true
                DocId         = $Item.DocId
                TotalPoints   = $Stats.TotalPoints
                NullNodes     = 0
                FactualCount  = $Stats.FactualCount
                UnmappedCount = $Stats.UnmappedCount
                ElapsedSecs   = [int]$Elapsed.TotalSeconds
                ChunkCount    = 0
            })
        }
        catch {
            $Results.Add([PSCustomObject]@{
                Success = $false
                DocId   = $Item.DocId
                Error   = $_.Exception.Message
            })
        }
    }
}
