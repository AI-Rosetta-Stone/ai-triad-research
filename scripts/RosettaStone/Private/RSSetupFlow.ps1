# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3174: the one writer of a topic pack's setup/flow.json (forms: lib/topic/setupSchema.ts; contract: t/3149#9).
# Two locks. setup/flow.lock is held for one write only: re-read, change, raise revision, check against the schema, rename over.
# setup/stage-<n>.lock is held for a whole paid run; it holds the process id and is stale only when that process is gone.

function Stop-RSTopic {
    # An ActionableError that carries the contract's error code (t/3149#9) in Exception.Data['TopicCode'].
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Code, [Parameter(Mandatory)][string]$Goal, [Parameter(Mandatory)][string]$Problem,
        [Parameter(Mandatory)][string]$Location, [Parameter(Mandatory)][string[]]$NextSteps)
    $Record = New-RSActionableError -Goal $Goal -Problem $Problem -Location $Location -NextSteps $NextSteps
    $Record.Exception.Data['TopicCode'] = $Code
    throw $Record
}

function Get-RSSetupFlowPath {
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][string]$Path)
    [System.IO.Path]::Combine([System.IO.Path]::GetFullPath($Path), 'setup', 'flow.json')
}

function ConvertFrom-RSTopicJson {
    # Times stay the strings they are in the file (PowerShell 7.5+; 7.4 reads them as UTC dates, which are written back in ISO form).
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Json)
    $Options = @{ AsHashtable = $true; NoEnumerate = $true; Depth = 100 }
    if ((Get-Command ConvertFrom-Json).Parameters.ContainsKey('DateKind')) { $Options['DateKind'] = 'String' }
    ConvertFrom-Json -InputObject $Json @Options
}

function Get-RSTopicSetupSchema {
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][string]$Name)
    $Candidates = @(
        [System.IO.Path]::Combine($PSScriptRoot, '..', 'schemas', $Name)
        [System.IO.Path]::Combine($script:SchemaSearchRoot, '..', 'taxonomy', 'schemas', $Name)
        [System.IO.Path]::Combine($script:SchemaSearchRoot, 'taxonomy', 'schemas', $Name)
    )
    foreach ($Candidate in $Candidates) { if (Test-Path -LiteralPath $Candidate -PathType Leaf) { return [System.IO.Path]::GetFullPath($Candidate) } }
    Stop-RSTopic -Code 'Internal' -Goal 'Check a setup file' -Problem "The schema '$Name' is missing from this installation." -Location 'Get-RSTopicSetupSchema' -NextSteps @('Reinstall the module')
}

function Get-RSSetupFlowProblem {
    # '' when the flow text is valid, else one sentence.
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][string]$Json)
    $Errors = @()
    $Valid = Test-Json -Json $Json -SchemaFile (Get-RSTopicSetupSchema 'setup-flow.schema.json') -ErrorAction SilentlyContinue -ErrorVariable Errors
    if (-not $Valid) { return "setup/flow.json does not match its schema: $(@($Errors | ForEach-Object { $_.Exception.Message }) -join '; ')" }
    $Flow = ConvertFrom-RSTopicJson -Json $Json
    foreach ($Id in $Flow['stages'].Keys) {
        $Stage = $Flow['stages'][$Id]
        if ($Stage['state'] -ceq 'approved' -and -not $Stage.Contains('approved')) { return "setup/flow.json: stage $Id is approved but does not say who approved it." }
    }
    ''
}

function Read-RSSetupFlow {
    # The flow as a hashtable. $null when the pack has none. An unreadable or invalid file throws (code InvalidPack).
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Path)
    $File = Get-RSSetupFlowPath -Path $Path
    if (-not [System.IO.File]::Exists($File)) { return $null }
    $Json = [System.IO.File]::ReadAllText($File)
    $Problem = try { Get-RSSetupFlowProblem -Json $Json } catch { "setup/flow.json cannot be read: $($_.Exception.Message)" }
    if ($Problem) {
        Stop-RSTopic -Code 'InvalidPack' -Goal "Read the topic's setup progress" -Problem $Problem -Location 'Read-RSSetupFlow' -NextSteps @("Restore $File from the topic's history")
    }
    ConvertFrom-RSTopicJson -Json $Json
}

function Format-RSSetupText {
    # One line of plain text the schema accepts: no control character, no '<' or '>', at most $Length characters.
    [CmdletBinding()]
    [OutputType([string])]
    param([AllowNull()][AllowEmptyString()][string]$Text, [Parameter(Mandatory)][int]$Length, [string]$Remove = '')
    $Clean = [regex]::Replace([string]$Text, '[\x00-\x1f\x7f-\x9f\u2028\u2029]+', ' ').Replace('<', '(').Replace('>', ')')
    if ($Remove) { $Clean = [regex]::Replace($Clean, $Remove, '') }
    $Clean = $Clean.Trim()
    if ($Clean.Length -gt $Length) {
        $Cut = $Length
        if ([char]::IsHighSurrogate($Clean[$Cut - 1])) { $Cut-- }
        $Clean = $Clean.Substring(0, $Cut).TrimEnd()
    }
    $Clean
}

function Open-RSFileLock {
    # Creates the lock file (exclusive) and returns $true; $false when another holder has it.
    [CmdletBinding()]
    [OutputType([bool])]
    param([Parameter(Mandatory)][string]$File)
    $null = [System.IO.Directory]::CreateDirectory([System.IO.Path]::GetDirectoryName($File))
    try {
        $Stream = [System.IO.FileStream]::new($File, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
        try {
            $Started = [System.Diagnostics.Process]::GetCurrentProcess().StartTime.ToUniversalTime().Ticks
            $Bytes = [System.Text.Encoding]::ASCII.GetBytes("$PID $Started")
            $Stream.Write($Bytes, 0, $Bytes.Length)
        }
        finally { $Stream.Dispose() }
        $true
    }
    catch [System.IO.IOException] { $false }
    # Windows refuses the create this way while the last holder's file is still being deleted. A lasting refusal (permissions)
    # looks the same here, so the reason is kept for Lock-RSFile to say if it gives up.
    catch [System.UnauthorizedAccessException] { $script:RSLockDenied = $_.Exception.Message; $false }
}

function Test-RSLockStale {
    # A lock is stale when the process that wrote it is gone. A lock whose text is not yet readable is stale only after a minute.
    [CmdletBinding()]
    [OutputType([bool])]
    param([Parameter(Mandatory)][string]$File)
    # Shared for delete: with File.ReadAllText, a waiting reader stops the owner from removing its lock (t/3441).
    $Text = try {
        $Stream = [System.IO.FileStream]::new($File, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]'ReadWrite, Delete')
        try { [System.IO.StreamReader]::new($Stream).ReadToEnd() } finally { $Stream.Dispose() }
    }
    catch { return $false }
    if ($Text -notmatch '^(\d+) (\d+)$') { return ([datetime]::UtcNow - [System.IO.File]::GetLastWriteTimeUtc($File)).TotalSeconds -gt 60 }
    $Owner = [int]$Matches[1]
    $Started = [long]$Matches[2]
    $Process = Get-Process -Id $Owner -ErrorAction SilentlyContinue
    if (-not $Process) { return $true }
    # The id may have been reused by a later process.
    try { $Process.StartTime.ToUniversalTime().Ticks -ne $Started } catch { $false }
}

function Remove-RSFileLock {
    # Deletes a lock this process holds. Another program (a virus scanner, a reader without delete sharing) can hold the file for a
    # moment, so it tries for two seconds. A lock that stays is warned about, not thrown: the work it guarded is already saved.
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$File)
    $Until = [datetime]::UtcNow.AddSeconds(2)
    while ($true) {
        try { [System.IO.File]::Delete($File); return }
        catch {
            if ([datetime]::UtcNow -ge $Until) {
                Write-Warning "RosettaStone: the lock '$File' could not be removed, so others must wait until this PowerShell session ($PID) closes: $($_.Exception.Message)"
                return
            }
            Start-Sleep -Milliseconds 50
        }
    }
}

function Lock-RSFile {
    # Waits up to $WaitSeconds for the lock; a stale one is taken over. $false when it stays held.
    [CmdletBinding()]
    [OutputType([bool])]
    param([Parameter(Mandatory)][string]$File, [int]$WaitSeconds = 0)
    $Until = [datetime]::UtcNow.AddSeconds($WaitSeconds)
    $script:RSLockDenied = $null
    while ($true) {
        if (Open-RSFileLock -File $File) { return $true }
        if (Test-RSLockStale -File $File) {
            Write-Warning "RosettaStone: taking over the lock '$File' left by a process that is gone."
            try { [System.IO.File]::Delete($File) } catch { Write-Warning "RosettaStone: the stale lock '$File' could not be removed: $($_.Exception.Message)" }
            if (Open-RSFileLock -File $File) { return $true }
        }
        if ([datetime]::UtcNow -ge $Until) {
            if ($script:RSLockDenied) { Write-Warning "WARN: RosettaStone: the lock '$File' could not be created; check the folder's permissions if this repeats: $($script:RSLockDenied)" }
            return $false
        }
        Start-Sleep -Milliseconds 100
    }
}

function Write-RSSetupFile {
    # Replaces a file whole: a temporary file beside it, then a rename over it.
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$File, [Parameter(Mandatory)][string]$Text)
    $Temp = "$File.$PID.tmp"
    [System.IO.File]::WriteAllText($Temp, $Text, [System.Text.UTF8Encoding]::new($false))
    [System.IO.File]::Move($Temp, $File, $true)
}

function Update-RSSetupFlow {
    <#
    .SYNOPSIS
        Changes setup/flow.json under its lock. -Change receives the flow just read and edits only its own part.
    .DESCRIPTION
        The writer raises revision, stamps updatedAt, cleans lastRun.message and approved.by, and checks the result against the schema
        before the rename: a result that fails leaves the old file and throws (code Internal). -Create writes a pack's first flow.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Path, [Parameter(Mandatory)][scriptblock]$Change, [switch]$Create)
    $File = Get-RSSetupFlowPath -Path $Path
    $Lock = [System.IO.Path]::Combine([System.IO.Path]::GetDirectoryName($File), 'flow.lock')
    if (-not (Lock-RSFile -File $Lock -WaitSeconds 10)) {
        Stop-RSTopic -Code 'Busy' -Goal "Save the topic's setup progress" -Problem 'Another window is saving this topic.' -Location 'Update-RSSetupFlow' -NextSteps @('Try again in a moment')
    }
    try {
        $Flow = if ($Create) { [ordered]@{ schemaVersion = 1; revision = -1; stages = [ordered]@{}; flagged = @() } } else { Read-RSSetupFlow -Path $Path }
        if ($null -eq $Flow) {
            Stop-RSTopic -Code 'InvalidPack' -Goal "Save the topic's setup progress" -Problem "The folder has no setup/flow.json." -Location 'Update-RSSetupFlow' -NextSteps @('Create the topic with New-TopicPack')
        }
        $null = & $Change $Flow
        $Flow['revision'] = [long]$Flow['revision'] + 1
        $Flow['updatedAt'] = [datetime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
        foreach ($Stage in @($Flow['stages'].Values)) {
            if ($Stage.Contains('lastRun')) { $Stage['lastRun']['message'] = (Format-RSSetupText -Text $Stage['lastRun']['message'] -Length 300) }
            if ($Stage.Contains('approved')) { $Stage['approved']['by'] = (Format-RSSetupText -Text $Stage['approved']['by'] -Length 80 -Remove '@') }
        }
        $Json = (ConvertTo-Json -InputObject $Flow -Depth 100) -replace "`r`n", "`n"
        $Problem = Get-RSSetupFlowProblem -Json $Json
        if ($Problem) {
            Stop-RSTopic -Code 'Internal' -Goal "Save the topic's setup progress" -Problem "The change would have made the file unreadable, so it was not saved. $Problem" -Location 'Update-RSSetupFlow' -NextSteps @('Report this error')
        }
        Write-RSSetupFile -File $File -Text ($Json + "`n")
        $Flow
    }
    finally { Remove-RSFileLock -File $Lock }
}

function Get-RSSetupStage {
    # The stage's entry in a flow hashtable, created as not_started when it is missing.
    [CmdletBinding()]
    param([Parameter(Mandatory)][System.Collections.IDictionary]$Flow, [Parameter(Mandatory)][ValidateRange(1, 9)][int]$Stage)
    $Id = [string]$Stage
    if (-not $Flow['stages'].Contains($Id)) { $Flow['stages'][$Id] = [ordered]@{ state = 'not_started'; calls = 0; costUsd = 0 } }
    $Flow['stages'][$Id]
}

function Get-RSStageLockPath {
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][string]$Path, [Parameter(Mandatory)][ValidateRange(1, 9)][int]$Stage)
    [System.IO.Path]::Combine([System.IO.Path]::GetFullPath($Path), 'setup', "stage-$Stage.lock")
}

function Test-RSStageRunning {
    [CmdletBinding()]
    [OutputType([bool])]
    param([Parameter(Mandatory)][string]$Path, [Parameter(Mandatory)][int]$Stage)
    $File = Get-RSStageLockPath -Path $Path -Stage $Stage
    [System.IO.File]::Exists($File) -and -not (Test-RSLockStale -File $File)
}
