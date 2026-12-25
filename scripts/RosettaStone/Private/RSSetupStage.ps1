# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3177 (contract t/3149#9): what approving a setup stage shares across stages 1 to 3: the refusals, the approver's name, the
# stage files, the flags a change raises on what was drafted from the older text, and the commit.

function Assert-RSStageEditable {
    # A Set- command: refused while a run holds the stage, or when the draft was saved after the one the caller opened.
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Pack, [Parameter(Mandatory)][int]$Stage, [AllowNull()][object]$DraftUpdatedAt, [Parameter(Mandatory)][string]$Command)
    if ($null -eq (Read-RSSetupFlow -Path $Pack)) {
        Stop-RSTopic -Code 'InvalidPack' -Goal "Save stage $Stage" -Problem "'$Pack' has no setup/flow.json, so it is not a topic being set up." -Location $Command -NextSteps @('Create the topic with New-TopicPack')
    }
    if (Test-RSStageRunning -Path $Pack -Stage $Stage) {
        Stop-RSTopic -Code 'Busy' -Goal "Save stage $Stage" -Problem "Stage $Stage is running, so it can't be saved now." -Location $Command -NextSteps @('Wait for the run to finish')
    }
    if ($null -eq $DraftUpdatedAt) { return }
    $Entry = Get-RSSetupStage -Flow (Read-RSSetupFlow -Path $Pack) -Stage $Stage
    if (-not $Entry.Contains('draftUpdatedAt')) { return }
    $Instant = { param($Value) if ($Value -is [datetime]) { $Value.ToUniversalTime() } else { [datetimeoffset]::Parse("$Value", [cultureinfo]::InvariantCulture).UtcDateTime } }
    if (-not $DraftUpdatedAt -or (& $Instant $Entry['draftUpdatedAt']) -ne (& $Instant $DraftUpdatedAt)) {
        Stop-RSTopic -Code 'Changed' -Goal "Save stage $Stage" -Problem 'This stage was saved from somewhere else after you opened it, so yours was not saved over it.' -Location $Command -NextSteps @('Open the stage again and redo your change')
    }
}

function Get-RSApproverName {
    # git's user.name; if unset or containing '@', the OS account name. Never an email address (the pack may become public).
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][string]$Pack)
    $Git = Invoke-RSPackGit -Path $Pack -Arguments @('config', '--get', 'user.name')
    $Name = if ($Git.ExitCode -eq 0) { $Git.Output.Trim() } else { '' }
    if (-not $Name -or $Name.Contains('@')) { $Name = ([Environment]::UserName -split '@')[0] }
    if (-not $Name) { $Name = 'unknown' }
    Format-RSSetupText -Text $Name -Length 80 -Remove '@'
}

function Read-RSStageFile {
    # A setup file as a hashtable, or $null when the pack has none.
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Pack, [Parameter(Mandatory)][string]$Relative)
    $File = [System.IO.Path]::Combine($Pack, $Relative)
    if (-not [System.IO.File]::Exists($File)) { return $null }
    try { ConvertFrom-RSTopicJson -Json ([System.IO.File]::ReadAllText($File)) }
    catch {
        Stop-RSTopic -Code 'InvalidPack' -Goal "Read the topic's $Relative" -Problem "The file cannot be read: $($_.Exception.Message)" -Location 'Read-RSStageFile' -NextSteps @("Restore $File from the topic's history")
    }
}

function ConvertTo-RSStageJson {
    # The JSON a setup file is saved as, checked against its schema first, so nothing invalid is ever written.
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)]$Data, [Parameter(Mandatory)][string]$Schema, [Parameter(Mandatory)][string]$Goal)
    $Json = (ConvertTo-Json -InputObject $Data -Depth 100) -replace "`r`n", "`n"
    $Errors = @()
    if (-not (Test-Json -Json $Json -SchemaFile (Get-RSTopicSetupSchema $Schema) -ErrorAction SilentlyContinue -ErrorVariable Errors)) {
        Stop-RSTopic -Code 'InvalidInput' -Goal $Goal -Problem "These values cannot be saved: $(@($Errors | ForEach-Object { $_.Exception.Message } | Select-Object -First 3) -join '; ')" `
            -Location 'ConvertTo-RSStageJson' -NextSteps @('Shorten or correct the text and save again')
    }
    $Json + "`n"
}

function Write-RSStageFile {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Pack, [Parameter(Mandatory)][string]$Relative, [Parameter(Mandatory)][string]$Json)
    $File = [System.IO.Path]::Combine($Pack, $Relative)
    $null = [System.IO.Directory]::CreateDirectory([System.IO.Path]::GetDirectoryName($File))
    Write-RSSetupFile -File $File -Text $Json
}

function Get-RSCampFlagItem {
    # What was drafted from one camp's older text: its persona and, unless -PersonaOnly, its starting points that no document
    # backs yet and its interpretation in the starting situations. A node with a source is never flagged.
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Pack, [Parameter(Mandatory)][string]$Camp, [switch]$PersonaOnly)
    if ([System.IO.File]::Exists([System.IO.Path]::Combine($Pack, 'personas', "$Camp.soul.json"))) { @{ kind = 'persona'; id = $Camp; camp = $Camp } }
    if ($PersonaOnly) { return }
    $Manifest = Read-RSStageFile -Pack $Pack -Relative 'topic.json'
    if ($null -eq $Manifest) { return }
    $Taxonomy = [System.IO.Path]::Combine($Pack, (Get-RSTaxonomyRelativeDir -Manifest $Manifest))
    $Index = Read-RSStageFile -Pack $Taxonomy -Relative 'source_index.json'
    $Sourced = if ($Index -and $Index.Contains('index')) { $Index['index'] } else { @{} }
    $Entry = @($Manifest['camps']) | Where-Object { $_['key'] -ceq $Camp } | Select-Object -First 1
    if ($Entry) {
        $Doc = Read-RSStageFile -Pack $Taxonomy -Relative ([string]$Entry['taxonomyFile'])
        foreach ($Node in @(if ($Doc) { $Doc['nodes'] })) {
            if ($Node['origin'] -ceq 'seed' -and -not $Sourced.Contains([string]$Node['id'])) { @{ kind = 'node'; id = [string]$Node['id']; camp = $Camp } }
        }
    }
    $Situations = Read-RSStageFile -Pack $Taxonomy -Relative ([string]$Manifest['situations']['file'])
    foreach ($Node in @(if ($Situations) { $Situations['nodes'] })) {
        if ($Node['origin'] -ceq 'seed' -and -not $Sourced.Contains([string]$Node['id']) -and $Node['interpretations'] -and $Node['interpretations'].Contains($Camp)) {
            @{ kind = 'interpretation'; id = [string]$Node['id']; camp = $Camp }
        }
    }
}

function Get-RSCampKey {
    # The camps the pack has drafted, from their profile files (they exist from stage 3 on).
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Pack)
    $Folder = [System.IO.Path]::Combine($Pack, 'camps')
    if (-not [System.IO.Directory]::Exists($Folder)) { return }
    foreach ($File in [System.IO.Directory]::EnumerateFiles($Folder, '*.profile.json')) { [System.IO.Path]::GetFileName($File) -replace '\.profile\.json$', '' }
}

function Add-RSFlag {
    # Records items drafted from older text. An item already flagged keeps its first flag.
    [CmdletBinding()]
    param([Parameter(Mandatory)][System.Collections.IDictionary]$Flow, [Parameter(Mandatory)][int]$Stage, [AllowEmptyCollection()][object[]]$Item = @())
    $Now = [datetime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
    $List = [System.Collections.Generic.List[object]]::new()
    foreach ($Old in @(if ($Flow.Contains('flagged')) { $Flow['flagged'] })) { $List.Add($Old) }
    $Seen = [System.Collections.Generic.HashSet[string]]::new([string[]]@($List | ForEach-Object { "$($_['kind'])|$($_['id'])|$($_['camp'])" }))
    foreach ($New in $Item) {
        if (-not $Seen.Add("$($New['kind'])|$($New['id'])|$($New['camp'])")) { continue }
        $Flag = [ordered]@{ kind = $New['kind']; id = $New['id']; stage = [string]$Stage; at = $Now }
        if ($New['camp']) { $Flag['camp'] = $New['camp'] }
        $List.Add($Flag)
    }
    $Flow['flagged'] = $List.ToArray()
}

function Get-RSFlagPreview {
    # What -WhatIf shows: how many items of each kind would be flagged.
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([Parameter(Mandatory)][string]$Pack, [Parameter(Mandatory)][int]$Stage, [AllowEmptyCollection()][object[]]$Item = @())
    $Counts = [ordered]@{}
    foreach ($One in $Item) { $Counts[$One['kind']] = 1 + [int]$Counts[$One['kind']] }
    [pscustomobject]@{
        PSTypeName = 'RosettaStone.TopicFlagPreview'; Path = $Pack; Stage = $Stage
        WouldFlag = @($Counts.Keys | ForEach-Object { [pscustomobject]@{ Kind = $_; Count = $Counts[$_] } })
    }
}

function Complete-RSStageApproval {
    # Writes the flow (approved, flags, the caller's own change), then commits the stage's files. The draft is now applied.
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][string]$Pack, [Parameter(Mandatory)][int]$Stage, [Parameter(Mandatory)][scriptblock]$StageChange,
        [AllowEmptyCollection()][object[]]$Flag = @(), [AllowEmptyCollection()][string[]]$Files = @(), [Parameter(Mandatory)][string]$Message
    )
    $By = Get-RSApproverName -Pack $Pack
    # Not $Change: inside Update-RSSetupFlow's block that name is its own parameter.
    $Flow = Update-RSSetupFlow -Path $Pack -Change {
        param($Flow)
        $Entry = Get-RSSetupStage -Flow $Flow -Stage $Stage
        $Entry['state'] = 'approved'
        $Entry['approved'] = [ordered]@{ by = $By; at = [datetime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ') }
        foreach ($Gone in 'draft', 'draftUpdatedAt', 'lastRun') { $Entry.Remove($Gone) }
        Add-RSFlag -Flow $Flow -Stage $Stage -Item $Flag
        & $StageChange $Flow
    }
    $Commit = Save-RSPackCommit -Path $Pack -Files (@('setup/flow.json') + $Files) -Message $Message
    $Out = [pscustomobject]@{
        PSTypeName = 'RosettaStone.TopicStageSaved'; Path = $Pack; Stage = $Stage; State = 'approved'; ApprovedBy = $By
        Revision = [long]$Flow['revision']; Flagged = $Flag.Count; Commit = $Commit.Commit; Note = $Commit.Note
    }
    $Out
}

function Test-RSTopicId {
    # lib/topic/topicId.ts isTopicId, pinned by the module's tests.
    [CmdletBinding()]
    [OutputType([bool])]
    param([AllowEmptyString()][string]$TopicId)
    $TopicId -cmatch '^[a-z][a-z0-9-]{1,38}[a-z0-9]\z' -and
        $TopicId -cnotin @('t', 'api', 'share', 'public', 'auth', 'health', 'readyz', 'assets', 'static', 'constructor', 'prototype') -and
        $TopicId -notmatch '^(con|prn|aux|nul|com[0-9]|lpt[0-9])$'
}

function Save-RSTopicManifestFile {
    # Writes topic.json only when the pack's own rules accept it.
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Pack, [Parameter(Mandatory)][System.Collections.IDictionary]$Manifest)
    $Check = Test-RSTopicManifest -Manifest $Manifest
    if (-not $Check.Ok) {
        Stop-RSTopic -Code 'InvalidInput' -Goal "Save the topic's manifest" -Problem "topic.json would not be valid: $(@($Check.Issues | Select-Object -First 3 | ForEach-Object { $_.Message }) -join '; ')" `
            -Location 'Save-RSTopicManifestFile' -NextSteps @('Correct the values and save again')
    }
    Write-RSStageFile -Pack $Pack -Relative 'topic.json' -Json (((ConvertTo-Json -InputObject $Manifest -Depth 100) -replace "`r`n", "`n") + "`n")
}
