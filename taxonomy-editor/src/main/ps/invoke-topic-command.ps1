# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3192: the app's one way to run a topic setup command. The main process (topicSetup/psRunner.ts) chooses the command
# from its own table and writes the request file; nothing a person typed is ever part of a command line. This script
# prints exactly one '##result {json}' line, last, and exits 0 when it did.

[CmdletBinding()]
param([Parameter(Mandatory)][string]$Request)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

# System.Text.Json, not ConvertFrom-Json: that one turns a string that looks like a date into a DateTime.
function ConvertFrom-RequestElement {
    param([System.Text.Json.JsonElement]$Element)
    switch ($Element.ValueKind) {
        'Object' {
            $Map = [ordered]@{}
            foreach ($Property in $Element.EnumerateObject()) { $Map[$Property.Name] = ConvertFrom-RequestElement $Property.Value }
            return $Map
        }
        'Array' {
            $List = @(foreach ($Item in $Element.EnumerateArray()) { ConvertFrom-RequestElement $Item })
            return , $List
        }
        'String' { return $Element.GetString() }
        'Number' {
            $Whole = [long]0
            if ($Element.TryGetInt64([ref]$Whole)) { return $Whole }
            return $Element.GetDouble()
        }
        'True' { return $true }
        'False' { return $false }
        default { return $null }
    }
}

function Write-TopicRefusal {
    param([string]$Command, [string]$Code, [string]$Problem, [string[]]$NextSteps)
    $Line = [ordered]@{
        command = $Command; status = 'Failed'; calls = 0; costUsd = 0; done = @(); remaining = @()
        error = [ordered]@{ code = $Code; goal = 'Set up a new topic'; problem = $Problem; location = 'invoke-topic-command.ps1'; nextSteps = @($NextSteps) }
    }
    [Console]::Out.WriteLine("##result $(ConvertTo-Json -InputObject $Line -Compress -Depth 10)")
}

$Document = [System.Text.Json.JsonDocument]::Parse([System.IO.File]::ReadAllText($Request))
$Data = ConvertFrom-RequestElement $Document.RootElement

# The main process has its own table; this is the second check. A name outside this set throws.
[ValidateSet('Test-TopicIssue', 'Find-TopicSubtopic', 'Find-TopicCamp', 'New-TopicSeed', 'New-CampPersona', 'Test-CampPersona',
    'New-TopicPack', 'Use-TopicPack', 'Get-TopicStatus', 'Set-TopicIssue', 'Set-TopicSubtopic', 'Set-TopicCamp', 'Set-CampPersona',
    'Save-TopicDraft', 'Resolve-TopicFlag', 'Get-TopicCoverage', 'Test-TopicPack', 'Approve-TaxonomyProposal')][string]$Command = $Data['command']

try {
    foreach ($Manifest in $Data['modules']) { Import-Module -Name $Manifest -Force -DisableNameChecking }

    # t/3477: with RosettaStone loaded alone, AITriad's status wrapper is not there; its command is. Only reads run so.
    $Run = if ($Data['alone'] -and $Command -eq 'Get-TopicStatus') { 'Get-RSTopicStatus' } else { $Command }
    $Target = Get-Command -Name $Run -Module AITriad, RosettaStone -ErrorAction Ignore | Select-Object -First 1
    $Opener = Get-Command -Name 'Use-TopicPack' -Module AITriad, RosettaStone -ErrorAction Ignore | Select-Object -First 1
    if (-not $Target -or (-not $Opener -and -not $Data['alone'])) {
        Write-TopicRefusal $Command 'MissingTool' 'This copy of the app does not have the command for this step yet.' @('Update the app.')
        exit 0
    }

    # An existing pack is opened through Use-TopicPack, which checks both repositories and the linked folders. A status
    # of the AI topic names its data folder with -Path instead: that folder is not a pack (t/3465).
    $ByPath = $Command -in 'Get-TopicStatus', 'Get-TopicCoverage' -and -not $Data['pack']
    if ($Command -notin 'New-TopicPack', 'Use-TopicPack' -and -not $ByPath) { $null = & $Opener -Path $Data['pack'] }

    $Parameters = $Data['params']
    $Out = @(& $Target @Parameters)
    $Value = if ($Out.Count -eq 1) { $Out[0] } else { $Out }

    # A command that calls a model returns its own step result, or its call plan under -WhatIf. The rest are wrapped.
    $Line = if ($Data['callsModel']) { $Value }
    else { [ordered]@{ command = $Command; status = 'Completed'; calls = 0; costUsd = 0; done = @(); remaining = @(); result = $Value } }
    [Console]::Out.WriteLine("##result $(ConvertTo-Json -InputObject $Line -Compress -Depth 30)")
}
catch {
    if (Get-Command -Name New-RSTopicError -ErrorAction Ignore) {
        $Info = New-RSTopicError -ErrorRecord $_
        $Line = [ordered]@{ command = $Command; status = 'Failed'; calls = 0; costUsd = 0; done = @(); remaining = @(); error = $Info }
        [Console]::Out.WriteLine("##result $(ConvertTo-Json -InputObject $Line -Compress -Depth 10)")
    }
    else {
        # The exception's own text goes to stderr only, where the app redacts and records it.
        [Console]::Error.WriteLine("invoke-topic-command: $($_.Exception.Message)")
        Write-TopicRefusal $Command 'Internal' 'The command failed unexpectedly.' @('Try again.')
    }
}
finally {
    # Anything the command started and left running would hold the app's pipes, and the key in its environment.
    # Windows is asked for this process's children alone: .Parent on every process takes seconds. It reuses ids, so a
    # child must also be newer than this process.
    # A look-up that fails must not turn a finished step into one with no result: the app ends what is left after 3 s.
    $Children = @()
    try {
        $Started = (Get-Process -Id $PID).StartTime
        $Children = if ($IsWindows) {
            Get-CimInstance -ClassName Win32_Process -Filter "ParentProcessId=$PID" |
                Where-Object { $_.Name -ne 'conhost.exe' -and $_.CreationDate -ge $Started } |
                ForEach-Object { Get-Process -Id $_.ProcessId -ErrorAction Ignore }
        }
        else { Get-Process | Where-Object { $_.Parent -and $_.Parent.Id -eq $PID -and $_.StartTime -ge $Started } }
    }
    catch { [Console]::Error.WriteLine("invoke-topic-command: the processes the command started could not be listed: $($_.Exception.Message)") }
    foreach ($Left in @($Children)) {
        try { $Left.Kill($true) }
        catch { [Console]::Error.WriteLine("invoke-topic-command: a process the command started could not be ended: $($_.Exception.Message)") }
    }
}
exit 0
