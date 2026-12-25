# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3177 (contract t/3149#9, AI steps t/3150#10): runs a setup step's model calls through lib/debate/newTopic/cli.ts, with the
# call plan, the budget, cancel, progress and the spend record. The person's text goes to node in a file, never on a command line.

function Invoke-TopicStepCli {
    # One run of the CLI. -PlanOnly lists the calls and makes none. Returns the reply object (PlanOnly: the planned calls).
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Step, [string]$Part, [Parameter(Mandatory)][System.Collections.IDictionary]$InputData,
        [Parameter(Mandatory)][string]$Model, [switch]$PlanOnly, [string]$CancelFile = '', [ValidateRange(1, 3600)][int]$TimeoutSec = 600
    )
    Set-StrictMode -Version Latest
    $Lib = Join-Path $script:RepoRoot 'lib'
    $Cli = Join-Path $Lib 'debate' 'newTopic' 'cli.ts'
    $Npx = Get-Command -Name $(if ($IsWindows) { 'npx.cmd' } else { 'npx' }) -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $Npx -or -not (Test-Path -LiteralPath $Cli -PathType Leaf)) {
        Stop-TopicStep -Code 'MissingTool' -Problem 'These steps need Node.js and the platform checkout; one of them was not found.' -NextSteps @('Install Node.js and run from a checkout of the platform')
    }
    $Work = Join-Path ([System.IO.Path]::GetTempPath()) "topic-step-$([guid]::NewGuid().ToString('N'))"
    # .NET calls, not cmdlets: the caller's -WhatIf is inherited here and would skip the folder and its removal.
    $null = [System.IO.Directory]::CreateDirectory($Work)
    try {
        $InFile = Join-Path $Work 'input.json'
        $OutFile = Join-Path $Work 'reply.json'
        [System.IO.File]::WriteAllText($InFile, (ConvertTo-Json -InputObject $InputData -Depth 30), [System.Text.UTF8Encoding]::new($false))
        $Info = [System.Diagnostics.ProcessStartInfo]::new()
        $Info.FileName = $Npx.Source
        $Info.WorkingDirectory = $Lib
        $Info.RedirectStandardOutput = $true; $Info.RedirectStandardError = $true; $Info.UseShellExecute = $false; $Info.CreateNoWindow = $true
        $Info.StandardOutputEncoding = [System.Text.Encoding]::UTF8; $Info.StandardErrorEncoding = [System.Text.Encoding]::UTF8
        $Arguments = @('tsx', $Cli, '--step', $Step, '--input', $InFile, '--model', $Model)
        if ($Part) { $Arguments += '--part', $Part }
        $Arguments += if ($PlanOnly) { '--plan' } else { '--out', $OutFile }
        foreach ($Argument in $Arguments) { $Info.ArgumentList.Add($Argument) }
        $Process = [System.Diagnostics.Process]::Start($Info)
        $Out = $Process.StandardOutput.ReadToEndAsync()
        $ErrText = $Process.StandardError.ReadToEndAsync()
        $Ended = Wait-TopicStepProcess -Process $Process -TimeoutSec $TimeoutSec -CancelFile $CancelFile
        if ($Ended -ne 'Exited') {
            $Stopped = if ($Ended -eq 'Cancelled') { @{ Code = 'Internal'; Problem = 'The run was cancelled while the AI was answering.'; Next = 'Start the step again when ready' } }
            else { @{ Code = 'Offline'; Problem = "The AI did not answer within $TimeoutSec seconds, so the call was stopped."; Next = 'Check your connection and run the step again' } }
            try { Stop-TopicStep -Code $Stopped.Code -Problem $Stopped.Problem -NextSteps @($Stopped.Next) }
            catch {
                if ($Ended -eq 'Cancelled') { $_.Exception.Data['TopicStatus'] = 'Cancelled'; $_.Exception.Data['TopicCalled'] = $true }
                throw
            }
        }
        if ($PlanOnly -and $Process.ExitCode -eq 0) { return @(($Out.Result.Trim() | ConvertFrom-Json).calls) }
        if (-not $PlanOnly -and (Test-Path -LiteralPath $OutFile)) { return Get-Content -Raw -LiteralPath $OutFile | ConvertFrom-Json -Depth 30 }
        Write-Verbose "cli.ts stderr: $($ErrText.Result)"
        Stop-TopicStep -Code 'Internal' -Problem "The step program ended without an answer (exit code $($Process.ExitCode))." -NextSteps @('Run again with -Verbose to see its message')
    }
    finally {
        try { [System.IO.Directory]::Delete($Work, $true) }
        catch { Write-Warning "TopicSetupStep: the temporary folder '$Work' could not be removed: $($_.Exception.Message)" }
    }
}

function Wait-TopicStepProcess {
    # Waits for the step program. On the time limit or the cancel file it stops the program and everything it started.
    [CmdletBinding()]
    [OutputType([string])]
    param(
        [Parameter(Mandatory)][System.Diagnostics.Process]$Process, [Parameter(Mandatory)][int]$TimeoutSec, [string]$CancelFile = ''
    )
    $Clock = [System.Diagnostics.Stopwatch]::StartNew()
    while (-not $Process.WaitForExit(250)) {
        $Why = if (RosettaStone\Test-RSTopicCancel -CancelFile $CancelFile) { 'Cancelled' } elseif ($Clock.Elapsed.TotalSeconds -ge $TimeoutSec) { 'TimedOut' }
        if ($Why) {
            $Process.Kill($true)
            $Process.WaitForExit()
            return $Why
        }
    }
    $Process.WaitForExit()
    'Exited'
}

function Complete-TopicSeedDecision {
    # t/3178: after a decision on a new topic's first ideas. Each one is committed; the last one waiting rebuilds the embeddings
    # and, the first time, approves stage 4. A later batch is committed and indexed the same way.
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Path)
    Set-StrictMode -Version Latest
    $State = RosettaStone\Get-RSTopicSeedState -Path $Path
    if ($null -eq $State -or -not $State.Files.Count) { return }
    $Approved = $State.StageState -eq 'approved'
    $Ready = $false
    if ($State.Pending -eq 0 -and $State.Approved -gt 0) {
        try { Update-TaxEmbeddings; $Ready = $true }
        catch {
            $Not = if ($Approved) { '' } else { ', and the first ideas are not marked done' }
            $Then = if ($Approved) { 'Update-TaxEmbeddings' } else { 'Approve-TaxonomyProposal' }
            Write-Warning "Your decisions are saved, but the embeddings could not be built$($Not): $($_.Exception.Message) Install Python with sentence-transformers, then run $Then again."
        }
    }
    RosettaStone\Lock-RSTopicStage -Path $Path -Stage 4
    try { $null = RosettaStone\Complete-RSTopicSeedReview -Path $Path -EmbeddingsReady:($Ready -and -not $Approved) }
    finally { RosettaStone\Unlock-RSTopicStage -Path $Path -Stage 4 }
}

function ConvertFrom-TopicCliOutput {
    # t/3392: cli.ts prints progress lines on the same stream as its result. The result is the last JSON object that starts
    # at the beginning of a line: one line, or pretty-printed up to the next '}' at the beginning of a line.
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([AllowEmptyString()][string]$Text)
    Set-StrictMode -Version Latest
    $Lines = @($Text -split '\r?\n')
    for ($Start = $Lines.Count - 1; $Start -ge 0; $Start--) {
        if (-not $Lines[$Start].StartsWith('{')) { continue }
        $End = $Start
        if ($Lines[$Start].TrimEnd() -eq '{') { while ($End -lt $Lines.Count - 1 -and $Lines[$End].TrimEnd() -ne '}') { $End++ } }
        try {
            $Candidate = ($Lines[$Start..$End] -join "`n") | ConvertFrom-Json -Depth 30 -ErrorAction Stop
            if ($Candidate.PSObject.Properties['stats'] -or $Candidate.PSObject.Properties['success']) { return $Candidate }
            Write-Verbose 'TopicSetupStep: a JSON line after the result is only a log line; keeping the earlier result.'
        }
        catch { Write-Verbose "TopicSetupStep: line $Start of the debate output is not the result: $($_.Exception.Message)" }
    }
    return $null
}

function Invoke-TopicDebateCli {
    # t/3179: one run of lib/debate/cli.ts on a topic pack. -PlanOnly lists the calls and makes none.
    [CmdletBinding()]
    param([Parameter(Mandatory)][System.Collections.IDictionary]$Config, [Parameter(Mandatory)][string]$DataRoot, [switch]$PlanOnly)
    Set-StrictMode -Version Latest
    $Lib = Join-Path $script:RepoRoot 'lib'
    $Cli = Join-Path $Lib 'debate' 'cli.ts'
    $Npx = Get-Command -Name $(if ($IsWindows) { 'npx.cmd' } else { 'npx' }) -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $Npx -or -not (Test-Path -LiteralPath $Cli -PathType Leaf)) {
        Stop-TopicStep -Code 'MissingTool' -Problem 'The test debate needs Node.js and the platform checkout; one of them was not found.' -NextSteps @('Install Node.js and run from a checkout of the platform')
    }
    $Work = Join-Path ([System.IO.Path]::GetTempPath()) "topic-debate-$([guid]::NewGuid().ToString('N'))"
    $null = [System.IO.Directory]::CreateDirectory($Work)
    try {
        $File = Join-Path $Work 'config.json'
        [System.IO.File]::WriteAllText($File, (ConvertTo-Json -InputObject $Config -Depth 10), [System.Text.UTF8Encoding]::new($false))
        $Info = [System.Diagnostics.ProcessStartInfo]::new()
        $Info.FileName = $Npx.Source
        $Info.WorkingDirectory = $Lib
        $Info.RedirectStandardOutput = $true; $Info.RedirectStandardError = $true; $Info.UseShellExecute = $false; $Info.CreateNoWindow = $true
        $Info.StandardOutputEncoding = [System.Text.Encoding]::UTF8; $Info.StandardErrorEncoding = [System.Text.Encoding]::UTF8
        $Info.Environment['AI_TRIAD_DATA_ROOT'] = $DataRoot
        $Arguments = @('tsx', $Cli, '--config', $File)
        if ($PlanOnly) { $Arguments += '--plan' }
        foreach ($Argument in $Arguments) { $Info.ArgumentList.Add($Argument) }
        $Process = [System.Diagnostics.Process]::Start($Info)
        $Out = $Process.StandardOutput.ReadToEndAsync()
        $ErrText = $Process.StandardError.ReadToEndAsync()
        $Ended = Wait-TopicStepProcess -Process $Process -TimeoutSec 3600
        if ($Ended -ne 'Exited') { Stop-TopicStep -Code 'Offline' -Problem 'The test debate did not finish within an hour, so it was stopped.' -NextSteps @('Check your connection and run it again') }
        $Debate = Join-Path $Config['outputDir'] "$($Config['slug'])-debate.json"
        $Reply = $null
        if (-not $PlanOnly -and -not [string]::IsNullOrWhiteSpace($Out.Result)) {
            $Reply = ConvertFrom-TopicCliOutput -Text $Out.Result
            if ($null -eq $Reply) { Write-Warning 'TopicSetupStep: the debate printed no readable result, so its real usage is unknown and the plan ceiling is charged.' }
        }
        if ($Process.ExitCode -eq 0 -and $PlanOnly) { return @(($Out.Result.Trim() | ConvertFrom-Json).calls) }
        if ($Process.ExitCode -eq 0 -and (Test-Path -LiteralPath $Debate -PathType Leaf)) {
            return [pscustomobject]@{ debatePath = $Debate; stats = $(if ($Reply -and $Reply.PSObject.Properties['stats']) { $Reply.stats } else { $null }) }
        }
        if ($Reply) {
            $rec = New-ActionableError -AsErrorRecord -Goal 'Run the topic voice test debate' `
                -Problem "The debate ended without a result (exit code $($Process.ExitCode))." `
                -Location 'Invoke-TopicDebateCli' `
                -NextSteps @('Review the debate error and run it again when the cause is fixed')
            if ($Reply.PSObject.Properties['stats']) {
                $rec.Exception.Data['Usage'] = $Reply.stats
                $rec.Exception.Data['total_api_calls'] = Get-TopicCallCount -Result $Reply
            }
            throw $rec
        }
        Write-Verbose "cli.ts stderr: $($ErrText.Result)"
        Stop-TopicStep -Code 'Internal' -Problem "The debate ended without a result (exit code $($Process.ExitCode))." -NextSteps @('Run again with -Verbose to see its message')
    }
    finally {
        try { [System.IO.Directory]::Delete($Work, $true) }
        catch { Write-Warning "TopicSetupStep: the temporary folder '$Work' could not be removed: $($_.Exception.Message)" }
    }
}

function Stop-TopicStep {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Code, [Parameter(Mandatory)][string]$Problem, [Parameter(Mandatory)][string[]]$NextSteps)
    $Record = New-ActionableError -AsErrorRecord -Goal 'Run a topic setup step' -Problem $Problem -Location 'TopicSetupStep' -NextSteps $NextSteps
    $Record.Exception.Data['TopicCode'] = $Code
    throw $Record
}

function ConvertTo-TopicSortedValue {
    # The same value with every object's keys in one order. A hashtable's own order differs from one PowerShell process to the next.
    [CmdletBinding()]
    param([AllowNull()]$Value)
    if ($Value -is [System.Collections.IDictionary]) {
        $Sorted = [ordered]@{}
        $Keys = [string[]]@($Value.Keys)
        [array]::Sort($Keys, [System.StringComparer]::Ordinal)
        foreach ($Key in $Keys) { $Sorted[$Key] = ConvertTo-TopicSortedValue -Value $Value[$Key] }
        return $Sorted
    }
    if ($Value -is [System.Collections.IEnumerable] -and $Value -isnot [string]) {
        return , @(foreach ($Item in $Value) { ConvertTo-TopicSortedValue -Value $Item })
    }
    $Value
}

function Get-TopicStepInputHash {
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][System.Collections.IDictionary]$InputData)
    $Json = ConvertTo-Json -InputObject (ConvertTo-TopicSortedValue -Value $InputData) -Depth 30 -Compress
    [System.Convert]::ToHexString([System.Security.Cryptography.SHA256]::HashData([System.Text.Encoding]::UTF8.GetBytes($Json))).ToLowerInvariant()
}

function Read-TopicStepPack {
    # What the earlier stages approved, as the steps' inputs name it.
    [CmdletBinding()]
    [OutputType([System.Collections.IDictionary])]
    param([Parameter(Mandatory)][string]$Pack)
    $Flow = RosettaStone\Get-RSTopicFlow -Path $Pack
    if ($null -eq $Flow) { Stop-TopicStep -Code 'InvalidPack' -Problem "'$Pack' is not a topic being set up." -NextSteps @('Open the topic with Use-TopicPack, or create one with New-TopicPack') }
    $Read = { param($Name) $File = Join-Path $Pack $Name; if (Test-Path -LiteralPath $File -PathType Leaf) { Get-Content -Raw -LiteralPath $File | ConvertFrom-Json -AsHashtable -Depth 30 } }
    $Manifest = & $Read 'topic.json'
    $Scope = & $Read 'setup/scope.json'
    $Subtopics = & $Read 'setup/subtopics.json'
    $Pending = if ($Flow.Contains('pending')) { $Flow['pending'] } else { @{} }
    @{
        Flow = $Flow; Manifest = $Manifest; Scope = $Scope
        Issue = if ($Manifest) { [string]$Manifest['topic']['issue'] } else { [string]$Pending['issue'] }
        Subtopics = @(if ($Subtopics) { $Subtopics['subtopics'] })
    }
}

function Invoke-TopicStepRun {
    <#
    .SYNOPSIS
        Runs the calls of one setup command and returns its TopicStepResult. -WhatIf returns the TopicCallPlan instead.
    .DESCRIPTION
        Calls is an ordered list of @{ Part; Input (a scriptblock of the earlier results); Skip (an already stored result) }.
        The stage is held for the whole run. Before each call: cancel, then the budget. Spend is recorded after every call.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Pack, [Parameter(Mandatory)][string]$Command, [Parameter(Mandatory)][int]$Stage,
        [Parameter(Mandatory)][string]$Step, [Parameter(Mandatory)][object[]]$Calls, [Parameter(Mandatory)][string]$Model,
        [Parameter(Mandatory)][scriptblock]$Save, [string]$CancelFile = '', [switch]$ProgressJson, [switch]$PlanOnly
    )
    Set-StrictMode -Version Latest
    $Todo = @($Calls | Where-Object { $null -eq $_.Skip })
    $State = Get-TopicBudgetState -DataRoot $Pack
    if ($PlanOnly) {
        $Planned = foreach ($Call in $Todo) {
            foreach ($P in @(Invoke-TopicStepCli -Step $Step -Part $Call.Part -InputData (& $Call.Input @{}) -Model $Model -PlanOnly)) {
                @{ Part = $P.part; Model = $P.model; InputTokens = $P.inputTokens; ExpectedOutputTokens = $P.expectedOutputTokens; MaxOutputTokens = $P.maxOutputTokens }
            }
        }
        return New-TopicCallPlan -Part @($Planned) -BudgetUsd $State.BudgetUsd -SpentUsd $State.SpentUsd
    }

    RosettaStone\Lock-RSTopicStage -Path $Pack -Stage $Stage
    $Results = @{}
    $Done = [System.Collections.Generic.List[string]]::new()
    $Count = 0
    $Cost = 0.0
    $Status = 'Completed'
    $Failure = $null
    $Money = @{}
    try {
        foreach ($Call in $Calls) { if ($null -ne $Call.Skip) { $Results[$Call.Part] = $Call.Skip; $Done.Add($Call.Part) } }
        if ($ProgressJson) { RosettaStone\Write-RSTopicProgress -Event 'start' -Data @{ command = $Command; stage = $Stage; totalCalls = $Todo.Count } }
        $N = 0
        foreach ($Call in $Todo) {
            $N++
            if (RosettaStone\Test-RSTopicCancel -CancelFile $CancelFile) { $Status = 'Cancelled'; break }
            $InputData = & $Call.Input $Results
            $Planned = @(Invoke-TopicStepCli -Step $Step -Part $Call.Part -InputData $InputData -Model $Model -PlanOnly)[0]
            if ($ProgressJson) { RosettaStone\Write-RSTopicProgress -Event 'call' -Data @{ n = $N; of = $Todo.Count; part = $Call.Part } }
            $Before = (Get-TopicBudgetState -DataRoot $Pack).SpentUsd
            $PartName = $Call.Part
            try {
                $Reply = Invoke-TopicBudgetedCall -Command $Command -Stage $Stage -DataRoot $Pack -StageAlreadyLocked -CancelFile $CancelFile -Part @{
                    Part = $PartName; Model = $Model; InputTokens = $Planned.inputTokens; ExpectedOutputTokens = $Planned.expectedOutputTokens; MaxOutputTokens = $Planned.maxOutputTokens
                } -Caller {
                    $R = Invoke-TopicStepCli -Step $Step -Part $PartName -InputData $InputData -Model $Model -CancelFile $CancelFile
                    $Used = @($R.calls)
                    # The provider's own counts, so the recorded spend is what was used.
                    $R | Add-Member -NotePropertyName total_api_calls -NotePropertyValue $Used.Count -Force
                    if ($Used.Count) {
                        $R | Add-Member -NotePropertyName Usage -Force -NotePropertyValue ([pscustomobject]@{
                                InputTokens = [long]($Used | Measure-Object -Property inputTokens -Sum).Sum; OutputTokens = [long]($Used | Measure-Object -Property outputTokens -Sum).Sum })
                    }
                    $R
                }
            }
            catch {
                $Why = [string]$_.Exception.Data['TopicStatus']
                if ($Why -eq 'Cancelled') {
                    $Status = 'Cancelled'
                    # A call stopped part way may still be billed; its high estimate is already recorded.
                    if ($_.Exception.Data['TopicCalled']) { $Count++; $Cost += (Get-TopicBudgetState -DataRoot $Pack).SpentUsd - $Before }
                    break
                }
                if ($Why -ne 'BudgetStop') { throw }
                $Status = 'BudgetStop'
                $Money = @{ BudgetUsd = $_.Exception.Data['BudgetUsd']; SpentUsd = $_.Exception.Data['SpentUsd']; ProjectedUsd = $_.Exception.Data['ProjectedUsd'] }
                break
            }
            $Spent = (Get-TopicBudgetState -DataRoot $Pack).SpentUsd - $Before
            $Cost += $Spent
            $Count += @($Reply.calls).Count
            if ($ProgressJson) { RosettaStone\Write-RSTopicProgress -Event 'callDone' -Data @{ n = $N; costUsd = $Spent } }
            if (-not $Reply.ok) {
                $Code = @{ input_invalid = 'InvalidInput'; no_key = 'NoKey'; offline = 'Offline'; provider_refused = 'ProviderRefused'; bad_answer = 'BadReply' }[[string]$Reply.error.code]
                if (-not $Code) { $Code = 'Internal' }
                # A refused answer can hold a real person's name beside a camp, so none of it is shown or stored (t/3257).
                $Problem = if ($Code -eq 'BadReply') { "The AI's answer did not pass the checks, so it was not used." } else { [string]$Reply.error.problem }
                $Status = if ($Done.Count) { 'Partial' } else { 'Failed' }
                $Failure = [pscustomobject]@{ code = $Code; goal = [string]$Reply.error.goal; problem = $Problem; location = $Command; nextSteps = @($Reply.error.nextSteps) }
                break
            }
            $Results[$PartName] = $Reply.result
            & $Save $PartName $Reply.result
            # Done only once it is stored, so a failed save is run again.
            $Done.Add($PartName)
        }
    }
    catch {
        # Any other failure: the run did not complete, and the caller still gets a result that says so.
        $Status = if ($Done.Count) { 'Partial' } else { 'Failed' }
        $Failure = RosettaStone\New-RSTopicError -ErrorRecord $_
        Write-Warning "$Command did not complete: $($_.Exception.Message)"
        $Cost = (Get-TopicBudgetState -DataRoot $Pack).SpentUsd - $State.SpentUsd
    }
    finally {
        $Remaining = @($Calls | ForEach-Object { $_.Part } | Where-Object { -not $Done.Contains($_) })
        if ($Status -ne 'Completed') {
            $Outcome = @{ Cancelled = 'cancelled'; BudgetStop = 'budget' }[$Status]
            if (-not $Outcome) { $Outcome = 'failed' }
            $Why = if ($Failure) { $Failure.problem } elseif ($Status -eq 'BudgetStop') { 'The next call could pass the budget for this topic.' } else { 'You cancelled the run.' }
            RosettaStone\Set-RSTopicStepRecord -Path $Pack -Stage $Stage -Outcome $Outcome -Message $Why
        }
        if ($ProgressJson) { RosettaStone\Write-RSTopicProgress -Event 'end' -Data @{ status = $Status } }
        RosettaStone\Unlock-RSTopicStage -Path $Pack -Stage $Stage
    }
    $Out = RosettaStone\New-RSTopicStepResult -Command $Command -Stage $Stage -Status $Status -Calls $Count -CostUsd $Cost `
        -Done $Done.ToArray() -Remaining $Remaining -ErrorInfo $Failure @Money
    $Out.result = $Results
    $Out
}
