# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3178 (contract t/3149#9): where a new topic's first ideas are kept until a person decides them, and what closes stage 4.

function Add-RSTopicSeed {
    <#
    .SYNOPSIS
        Adds drafted ideas to a proposal file in a new topic, each with the next free node id, and returns them.
    .DESCRIPTION
        Ids continue after every id in the camp and situation files and in every earlier seed proposal file, so a second run never
        reuses one. The camp's taxonomy file is created, empty, when the topic has none yet.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][string]$Path, [Parameter(Mandatory)][string]$FileName,
        [Parameter(Mandatory)][AllowEmptyCollection()][object[]]$Proposal
    )
    Set-StrictMode -Version Latest
    if ($FileName -cnotmatch '^seed-[0-9-]+\.json\z') { throw "Add-RSTopicSeed: '$FileName' is not a seed proposal file name." }
    $Manifest = Read-RSStageFile -Pack $Path -Relative 'topic.json'
    if ($null -eq $Manifest) { Stop-RSTopic -Code 'InvalidPack' -Goal 'Draft the first ideas' -Problem "'$Path' has no topic.json." -Location 'Add-RSTopicSeed' -NextSteps @('Approve the camps with Set-TopicCamp first') }
    $Taxonomy = Get-RSTaxonomyRelativeDir -Manifest $Manifest
    $Folder = [System.IO.Path]::Combine($Path, $Taxonomy, 'proposals')
    $Documents = @{}
    foreach ($File in @(if ([System.IO.Directory]::Exists($Folder)) { [System.IO.Directory]::EnumerateFiles($Folder, 'seed-*.json') })) {
        $Name = [System.IO.Path]::GetFileName($File)
        $Documents[$Name] = Read-RSStageFile -Pack $Folder -Relative $Name
    }
    $Used = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
    foreach ($Document in $Documents.Values) { foreach ($One in @($Document['proposals'])) { $null = $Used.Add([string]$One['suggested_id']) } }

    $Targets = @{}
    # The app's save check needs _doc on every file, and pov and color_hex on a camp's.
    $TopicName = [string]$Manifest['topic']['name']
    foreach ($Camp in @($Manifest['camps'])) {
        $Targets[[string]$Camp['key']] = @{ Prefix = [string]$Camp['prefix']; File = [string]$Camp['taxonomyFile']; Head = [ordered]@{
                _doc = "Ideas of the $($Camp['key']) camp in the topic $TopicName."; pov = [string]$Camp['key']; color_hex = [string]$Camp['color'] } }
    }
    $Targets['situations'] = @{ Prefix = [string]$Manifest['situations']['prefix']; File = [string]$Manifest['situations']['file']; Head = [ordered]@{ _doc = "Situations of the topic $TopicName." } }
    foreach ($Target in $Targets.Values) {
        $Existing = Read-RSStageFile -Pack ([System.IO.Path]::Combine($Path, $Taxonomy)) -Relative $Target.File
        if ($null -eq $Existing) {
            $New = [ordered]@{ _schema_version = '1.0.0' }
            foreach ($Key in $Target.Head.Keys) { $New[$Key] = $Target.Head[$Key] }
            $New['last_modified'] = [datetime]::UtcNow.ToString('yyyy-MM-dd')
            $New['nodes'] = @()
            Write-RSStageFile -Pack $Path -Relative "$Taxonomy/$($Target.File)" -Json (((ConvertTo-Json -InputObject $New -Depth 5) -replace "`r`n", "`n") + "`n")
        }
        else { foreach ($Node in @($Existing['nodes'])) { $null = $Used.Add([string]$Node['id']) } }
    }

    $Added = foreach ($One in $Proposal) {
        $Item = [ordered]@{}
        foreach ($Property in $One.PSObject.Properties) { $Item[$Property.Name] = $Property.Value }
        $Pov = [string]$Item['pov']
        if (-not $Targets.ContainsKey($Pov)) { Write-Warning "Add-RSTopicSeed: an idea for the unknown camp '$Pov' was left out."; continue }
        $Stem = $Targets[$Pov].Prefix
        if ($Pov -cne 'situations') { $Stem += '-' + ([string]$Item['category']).ToLowerInvariant() }
        $N = 1
        while ($Used.Contains(('{0}-{1:000}' -f $Stem, $N))) { $N++ }
        $Item['suggested_id'] = '{0}-{1:000}' -f $Stem, $N
        $null = $Used.Add($Item['suggested_id'])
        $Item['status'] = 'pending'
        [pscustomobject]$Item
    }
    $Document = $Documents[$FileName]
    if ($null -eq $Document) { $Document = [ordered]@{ topic_id = [string]$Manifest['topic']['id']; generated_at = [datetime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ'); proposals = @() } }
    $Document['proposals'] = @($Document['proposals']) + @($Added)
    Write-RSStageFile -Pack $Path -Relative "$Taxonomy/proposals/$FileName" -Json (((ConvertTo-Json -InputObject $Document -Depth 20) -replace "`r`n", "`n") + "`n")
    $Added
}

function Get-RSTopicSeedState {
    <#
    .SYNOPSIS
        What a new topic's seed proposals still wait on: the files, the count not decided, and whether stage 4 is approved.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([Parameter(Mandatory)][string]$Path)
    Set-StrictMode -Version Latest
    $Manifest = Read-RSStageFile -Pack $Path -Relative 'topic.json'
    $Flow = Get-RSTopicFlow -Path $Path
    if ($null -eq $Manifest -or $null -eq $Flow) { return }
    $Taxonomy = Get-RSTaxonomyRelativeDir -Manifest $Manifest
    $Folder = [System.IO.Path]::Combine($Path, $Taxonomy, 'proposals')
    $Files = [System.Collections.Generic.List[string]]::new()
    $Pending = 0
    $Approved = 0
    foreach ($File in @(if ([System.IO.Directory]::Exists($Folder)) { [System.IO.Directory]::EnumerateFiles($Folder, 'seed-*.json') })) {
        $Name = [System.IO.Path]::GetFileName($File)
        $Files.Add("$Taxonomy/proposals/$Name")
        foreach ($One in @((Read-RSStageFile -Pack $Folder -Relative $Name)['proposals'])) {
            # A failed apply is still waiting for a decision.
            if (-not $One['status'] -or $One['status'] -in 'pending', 'failed') { $Pending++ }
            elseif ($One['status'] -eq 'approved') { $Approved++ }
        }
    }
    $Stage = $Flow['stages']['4']
    [pscustomobject]@{ Files = $Files.ToArray(); Pending = $Pending; Approved = $Approved; StageState = [string]$(if ($Stage) { $Stage['state'] }) }
}

function Complete-RSTopicSeedReview {
    <#
    .SYNOPSIS
        Commits the decided ideas of a new topic and, once none waits and the embeddings are built, approves stage 4.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([Parameter(Mandatory)][string]$Path, [switch]$EmbeddingsReady)
    Set-StrictMode -Version Latest
    $State = Get-RSTopicSeedState -Path $Path
    if ($null -eq $State -or -not $State.Files.Count) { return }
    $Manifest = Read-RSStageFile -Pack $Path -Relative 'topic.json'
    $Taxonomy = Get-RSTaxonomyRelativeDir -Manifest $Manifest
    $Names = @(@($Manifest['camps']) | ForEach-Object { [string]$_['taxonomyFile'] }) + @([string]$Manifest['situations']['file'], 'embeddings.json')
    $Files = @($State.Files) + @(foreach ($Name in $Names) { if ([System.IO.File]::Exists([System.IO.Path]::Combine($Path, $Taxonomy, $Name))) { "$Taxonomy/$Name" } })
    if ($State.Pending -eq 0 -and $State.Approved -gt 0 -and $EmbeddingsReady) {
        return Complete-RSStageApproval -Pack $Path -Stage 4 -Files $Files -Message 'Approve the first ideas' -StageChange { param($Flow) }
    }
    # setup/flow.json too: drafting a batch records its run there.
    $Commit = Save-RSPackCommit -Path $Path -Files (@('setup/flow.json') + $Files) -Message 'Record decisions on the first ideas'
    [pscustomobject]@{ Path = $Path; Stage = 4; State = $State.StageState; Pending = $State.Pending; Commit = $Commit.Commit; Note = $Commit.Note }
}
