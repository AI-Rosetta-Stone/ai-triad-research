# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# Where a topic's conflicts live (t/3185, ruling t/3144#29). A new topic keeps them all in conflicts/conflicts.json,
# which the site and the debates read. The AI topic keeps one file per conflict for now.

function Test-AITriadOneConflictFile {
    # True for every topic but the AI one. A topic still being set up has setup/flow.json and no topic.json yet; a data root with neither is the AI topic.
    [CmdletBinding()]
    [OutputType([bool])]
    param()
    Set-StrictMode -Version Latest
    if (Test-Path -LiteralPath (Join-Path (Get-DataRoot) 'setup' 'flow.json') -PathType Leaf) { return $true }
    # With no topic.json this is the AI topic; asking for the context would add its fallback warning to every command.
    if (-not (Test-Path -LiteralPath (Join-Path (Get-DataRoot) 'topic.json') -PathType Leaf)) { return $false }
    # The manifest, not the topic context: building the context can warn about folders, which no conflict command needs.
    [string](Get-AITriadTopicManifestForRead -DataRoot (Get-DataRoot))['topic']['id'] -cne 'ai-policy'
}

function Read-AITriadConflictStore {
    # The conflicts.json wrapper as ordered hashtables, or $null when there is no file. A file that does not parse throws:
    # the writer must never replace it with an empty list.
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$ConflictsDir)
    Set-StrictMode -Version Latest
    $File = Join-Path $ConflictsDir 'conflicts.json'
    if (-not (Test-Path -LiteralPath $File -PathType Leaf)) { return $null }
    try {
        $Store = ConvertFrom-JsonPreserveShape -Json ([System.IO.File]::ReadAllText($File)) -AsDeepHashtable
        if ($Store -isnot [System.Collections.IDictionary] -or -not $Store.Contains('conflicts')) { throw [System.FormatException]::new("it has no 'conflicts' list") }
    }
    catch {
        New-ActionableError -Goal 'Read the topic''s conflicts' -Problem "'$File' could not be read: $($_.Exception.Message)" `
            -Location 'Read-AITriadConflictStore' -NextSteps @('Restore the file from git, then run the command again') -Throw
    }
    $Store
}

function Get-AITriadConflictRecord {
    <#
    .SYNOPSIS
        Every conflict of the open topic, however it is stored: one object each, with Name and Data.
    .DESCRIPTION
        For the AI topic each *.json file in the folder is one record; a file that does not parse gives Data = $null,
        so a caller that counts failures still can. For any other topic the records are the entries of conflicts.json.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([Parameter(Mandatory)][string]$ConflictsDir)
    Set-StrictMode -Version Latest
    if (-not (Test-Path -LiteralPath $ConflictsDir)) { return }
    if (Test-AITriadOneConflictFile) {
        $Store = Read-AITriadConflictStore -ConflictsDir $ConflictsDir
        if ($null -eq $Store) { return }
        foreach ($Entry in @($Store['conflicts'])) {
            $Data = $Entry | ConvertTo-Json -Depth 20 | ConvertFrom-Json
            [pscustomobject]@{ Name = [string]$Data.claim_id; Data = $Data }
        }
        return
    }
    foreach ($File in Get-ChildItem -LiteralPath $ConflictsDir -Filter '*.json' -File) {
        $Data = $null
        try { $Data = Get-Content -Raw -LiteralPath $File.FullName | ConvertFrom-Json }
        catch { Write-Warning "Conflicts: '$($File.Name)' could not be read and is left out: $($_.Exception.Message)" }
        [pscustomobject]@{ Name = $File.BaseName; Data = $Data }
    }
}

function Invoke-BatchConflictDetection {
    # After the batch, one document at a time: log each written summary's factual claims (no model call).
    [CmdletBinding()]
    param([Parameter(Mandatory)][AllowEmptyCollection()]$Result, [Parameter(Mandatory)][string]$SummariesDir, [Parameter(Mandatory)][string]$ConflictsDir)
    Set-StrictMode -Version Latest
    foreach ($R in @($Result | Where-Object { $_.Success })) {
        $File = Join-Path $SummariesDir "$($R.DocId).json"
        try {
            if (-not (Test-Path -LiteralPath $File -PathType Leaf)) { Write-Warning "Conflicts: no summary file for '$($R.DocId)'; its claims are not logged."; continue }
            $Summary = Get-Content -Raw -LiteralPath $File | ConvertFrom-Json
            $Count = if ($Summary.PSObject.Properties['factual_claims']) { @($Summary.factual_claims).Count } else { 0 }
            if ($Count -gt 0) { Invoke-POVSummaryConflictDetection -SummaryObject $Summary -FactualClaimCount $Count -DocId $R.DocId -ConflictsDir $ConflictsDir }
        }
        catch { Write-Warning "Conflicts: the claims of '$($R.DocId)' could not be logged: $($_.Exception.Message)" }
    }
}

function Update-AITriadConflictStore {
    # Changes conflicts.json under a lock that covers read, change and write, so two writers lose nothing.
    # -Change receives the list of conflicts and returns $true when it changed it.
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$ConflictsDir, [Parameter(Mandatory)][scriptblock]$Change)
    Set-StrictMode -Version Latest
    $null = [System.IO.Directory]::CreateDirectory($ConflictsDir)
    $Lock = Join-Path $ConflictsDir 'conflicts.lock'
    $RS = Get-Module RosettaStone
    if (-not (& $RS { param($F) Lock-RSFile -File $F -WaitSeconds 60 } $Lock)) {
        New-ActionableError -Goal 'Save a conflict' -Problem "Another run has held '$Lock' for over a minute." `
            -Location 'Update-AITriadConflictStore' -NextSteps @('Run the command again when the other run has finished') -Throw
    }
    try {
        $Store = Read-AITriadConflictStore -ConflictsDir $ConflictsDir
        if ($null -eq $Store) {
            $Store = [ordered]@{ _schema_version = '2.0'; _doc = 'All conflict entries. Per-entry schema unchanged from conflict.schema.json.'; last_modified = ''; conflict_count = 0; conflicts = @() }
        }
        $List = [System.Collections.Generic.List[object]]::new()
        foreach ($Entry in @($Store['conflicts'])) { $List.Add($Entry) }
        if (-not (& $Change $List)) { return }
        $Store['last_modified'] = [datetime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
        $Store['conflict_count'] = $List.Count
        $Store['conflicts'] = @($List)
        $File = Join-Path $ConflictsDir 'conflicts.json'
        $Temp = "$File.$PID.tmp"
        Write-Utf8NoBom -Path $Temp -Value (($Store | ConvertTo-Json -Depth 20) + "`n")
        [System.IO.File]::Move($Temp, $File, $true)
    }
    finally {
        & $RS { param($F) Remove-RSFileLock -File $F } $Lock
    }
}
