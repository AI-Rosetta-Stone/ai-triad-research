# Tag: unit (t/1784)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Invoke-TaxEditorInfraApply (t/1784): the sanctioned prod infra apply. Every refusal happens BEFORE a dispatch; -WhatIf dispatches apply=false only; an apply
    dispatches apply=true with the go_ref and reads the run's conclusion back. No network: the tickets app, GitHub and the clock are mocked at the module's seams.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    $global:InfSha = '0f861dd37e70889a6699e386aa3387ed221df469'
    $global:InfOther = '1111111111111111111111111111111111111111'
    $global:InfTl = 'ad4e628f-977f-474e-ae78-f0600f1b1066'
    function global:Write-InfVerdict([string]$Dir, [hashtable]$Over = @{}) {
        $v = [ordered]@{ schemaVersion = 1; kind = 'bicep-whatif-verdict'; sha = $global:InfSha; generatedAt = ([DateTime]::UtcNow.AddHours(-1).ToString('yyyy-MM-ddTHH:mm:ssZ')); keyVaultTouched = $false; deletes = @(); unintended = @(); verdict = 'PASS'; ticket = 't/1788' }
        foreach ($k in $Over.Keys) { $v[$k] = $Over[$k] }
        New-Item -ItemType Directory -Force -Path $Dir | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $Dir "whatif-$($global:InfSha).json"), ($v | ConvertTo-Json -Depth 5))
    }
    function global:Set-InfFakes([hashtable]$Ticket = @{}) {
        $global:InfGh = [System.Collections.Generic.List[string]]::new()
        $global:InfTicket = @{ Author = $global:InfTl; UpdatedBy = $global:InfTl; LastKind = 'comment'; LastRef = 't/1726#40'; Body = "infra go $($global:InfSha)"; At = [DateTime]::UtcNow.AddMinutes(-10).ToString('o'); Head = $global:InfSha; Conclusion = 'success' }
        foreach ($k in $Ticket.Keys) { $global:InfTicket[$k] = $Ticket[$k] }
        $global:InfHeadCalls = 0
        $global:InfFake = @{ Exit = 0; Url = $true; TimedOut = $false; ReadThrows = $false; ById = $null; List = @(); Final = $null }
    }
    function global:Use-InfRun([string]$Apply = 'true', [string]$Conclusion = 'success', [string]$Head = $global:InfSha) {
        $global:InfFake.ById = New-InfRun -Apply $Apply -Head $Head -Status 'in_progress' -Conclusion $null
        $global:InfFake.Final = New-InfRun -Apply $Apply -Head $Head -Conclusion $Conclusion
    }
    function global:New-InfRun([string]$Apply = 'true', [string]$Head = $global:InfSha, [string]$Status = 'completed', [string]$Conclusion = 'success', [int]$Id = 777, [int]$SecondsAfter = 2) {
        [pscustomobject]@{ id = $Id; status = $Status; conclusion = $Conclusion; display_title = "Deploy infra (apply=$Apply)"; path = '.github/workflows/deploy-infra.yml'; head_sha = $Head; event = 'workflow_dispatch'; created_at = [DateTime]::UtcNow.AddSeconds($SecondsAfter).ToString('o'); html_url = "https://github.com/AI-Rosetta-Stone/ai-triad-research/actions/runs/$Id" }
    }
    Mock -ModuleName AITriad Get-ReleasePolicyRequired { @($global:InfTl) }
    Mock -ModuleName AITriad Resolve-ReleaseSha { $global:InfTicket.Head }
    Mock -ModuleName AITriad Start-ReleaseSleep { }
    Mock -ModuleName AITriad Write-ReleaseLog { }
    Mock -ModuleName AITriad Invoke-ReleaseTicketsApp {
        $t = $global:InfTicket
        [pscustomobject]@{ id = 't/1726'; updatedBy = [pscustomobject]@{ id = $t.UpdatedBy }; lastChange = [pscustomobject]@{ kind = $t.LastKind; ref = $t.LastRef }
            thread = @([pscustomobject]@{ id = 't/1726#40'; author = [pscustomobject]@{ id = $t.Author }; body = $t.Body; createdAt = $t.At }) }
    }
    Mock -ModuleName AITriad Invoke-ReleaseCommand {
        $global:InfGh.Add(($Arguments -join ' '))
        $f = $global:InfFake
        [pscustomobject]@{ ExitCode = $f.Exit; StdOut = $(if ($f.Url) { 'https://github.com/AI-Rosetta-Stone/ai-triad-research/actions/runs/777' } else { '' }); StdErr = $(if ($f.Exit) { 'HTTP 422 boom' } else { '' }); TimedOut = [bool]$f.TimedOut }
    }
    Mock -ModuleName AITriad Invoke-ReleaseGhApi {
        $f = $global:InfFake
        if ($Path -eq 'rate_limit') { return [pscustomobject]@{ Status = 200; Headers = @{ date = [DateTime]::UtcNow.ToString('R') }; Body = [pscustomobject]@{} } }
        if ($Path -like '*/actions/runs/777') { if ($f.Contains('Reads') -and $f.Reads.Count -gt 0) { $n = $f.Reads.Dequeue(); if ($n -is [string]) { throw $n }; return [pscustomobject]@{ Status = 200; Body = $n } }; if ($f.ById) { return [pscustomobject]@{ Status = 200; Body = $f.ById } } else { return [pscustomobject]@{ Status = 404; Body = $null } } }
        if ($f.Contains('ListThrows')) { throw $f.ListThrows }
        [pscustomobject]@{ Status = 200; Body = [pscustomobject]@{ workflow_runs = @($f.List) } }
    }
    Mock -ModuleName AITriad Get-ReleaseRun { if ($global:InfFake.ReadThrows) { throw 'HTTP 502 from GitHub' }; $global:InfFake.Final }
}

Describe 'Invoke-TaxEditorInfraApply' -Tag 'unit' {
    BeforeEach { Set-InfFakes; $script:Vd = Join-Path $TestDrive ([guid]::NewGuid().ToString('N')); Write-InfVerdict $script:Vd }

    It 'refuses a sha that is not the head of main, before any dispatch' {
        Set-InfFakes @{ Head = $global:InfOther }
        { Invoke-TaxEditorInfraApply -Sha $global:InfSha -Go 't/1726#40' -VerdictDirectory $script:Vd } | Should -Throw "*not origin/main's head*"
        $global:InfGh.Count | Should -Be 0
    }
    It 'refuses without -Go' {
        { Invoke-TaxEditorInfraApply -Sha $global:InfSha -VerdictDirectory $script:Vd } | Should -Throw '*needs -Go*'
        $global:InfGh.Count | Should -Be 0
    }
    It 'refuses a go: <Name>' -ForEach @(
        @{ Name = 'written by someone else'; T = @{ Author = 'not-the-tl' }; Msg = '*not by the Tech Lead*' }
        @{ Name = 'not the last write of the ticket'; T = @{ LastRef = 't/1726#41' }; Msg = '*not the latest write*' }
        @{ Name = 'the last write by someone else'; T = @{ UpdatedBy = 'someone' }; Msg = '*not the latest write*' }
        @{ Name = 'for another sha'; T = @{ Body = 'infra go 1111111111111111111111111111111111111111' }; Msg = '*does not name the sha*' }
        @{ Name = 'two shas'; T = @{ Body = "infra go 0f861dd37e70889a6699e386aa3387ed221df469 and 1111111111111111111111111111111111111111" }; Msg = '*another full sha*' }
        @{ Name = 'a production go (wrong wording)'; T = @{ Body = "production go 0f861dd37e70889a6699e386aa3387ed221df469" }; Msg = "*does not say 'infra go*" }
        @{ Name = 'withdrawn'; T = @{ Body = "infra go 0f861dd37e70889a6699e386aa3387ed221df469 - no-go, on hold" }; Msg = '*withholds the go*' }
        @{ Name = 'stale (30 h)'; T = @{ At = ([DateTime]::UtcNow.AddHours(-30).ToString('o')) }; Msg = '*30*h old*' }
    ) {
        Set-InfFakes $T
        { Invoke-TaxEditorInfraApply -Sha $global:InfSha -Go 't/1726#40' -VerdictDirectory $script:Vd } | Should -Throw $Msg
        $global:InfGh.Count | Should -Be 0
    }
    It 'refuses a go for a missing comment and an unreachable tickets app' {
        { Invoke-TaxEditorInfraApply -Sha $global:InfSha -Go 't/1726#99' -VerdictDirectory $script:Vd } | Should -Throw '*does not exist*'
        Mock -ModuleName AITriad Invoke-ReleaseTicketsApp { throw 'daemon down' }
        { Invoke-TaxEditorInfraApply -Sha $global:InfSha -Go 't/1726#40' -VerdictDirectory $script:Vd } | Should -Throw '*could not be read*'
        $global:InfGh.Count | Should -Be 0
    }
    It 'refuses a verdict: <Name>' -ForEach @(
        @{ Name = 'missing'; Over = $null; Msg = '*No what-if verdict file*' }
        @{ Name = 'for another sha'; Over = @{ sha = '1111111111111111111111111111111111111111' }; Msg = '*is for sha*' }
        @{ Name = 'FAIL'; Over = @{ verdict = 'FAIL' }; Msg = "*not PASS*" }
        @{ Name = 'with a delete'; Over = @{ deletes = @('x') }; Msg = '*lists deletes*' }
        @{ Name = 'with an unintended change'; Over = @{ unintended = @('x') }; Msg = '*unintended*' }
        @{ Name = 'touching the key vault'; Over = @{ keyVaultTouched = $true }; Msg = '*key vault*' }
        @{ Name = 'old (30 h, the same limit as the go)'; Over = @{ generatedAt = ([DateTime]::UtcNow.AddHours(-30).ToString('yyyy-MM-ddTHH:mm:ssZ')) }; Msg = '*older than 24 h*' }
        @{ Name = 'old (100 h)'; Over = @{ generatedAt = ([DateTime]::UtcNow.AddHours(-100).ToString('yyyy-MM-ddTHH:mm:ssZ')) }; Msg = '*older than*' }
        @{ Name = 'of another kind'; Over = @{ kind = 'something-else' }; Msg = '*not a bicep-whatif-verdict*' }
    ) {
        if ($null -eq $Over) { Remove-Item -LiteralPath (Join-Path $script:Vd "whatif-$($global:InfSha).json") } else { Write-InfVerdict $script:Vd $Over }
        { Invoke-TaxEditorInfraApply -Sha $global:InfSha -Go 't/1726#40' -VerdictDirectory $script:Vd } | Should -Throw $Msg
        $global:InfGh.Count | Should -Be 0
    }
    It '-WhatIf dispatches apply=false only: no go, no verdict needed, no go_ref, no apply=true' {
        Use-InfRun -Apply 'false'
        $r = Invoke-TaxEditorInfraApply -Sha $global:InfSha -WhatIf -VerdictDirectory (Join-Path $TestDrive 'nothing')
        $r.Mode | Should -Be 'WhatIf'; $r.Applied | Should -BeFalse; $r.Conclusion | Should -Be 'success'
        $global:InfGh.Count | Should -Be 1
        $global:InfGh[0] | Should -BeLike '*apply=false*'
        $global:InfGh[0] | Should -Not -BeLike '*apply=true*'
        $global:InfGh[0] | Should -Not -BeLike '*go_ref*'
    }
    It '-WhatIf: a failed or cancelled what-if run is a stop, not a result' {
        Use-InfRun -Apply 'false' -Conclusion 'cancelled'
        { Invoke-TaxEditorInfraApply -Sha $global:InfSha -WhatIf } | Should -Throw "*concluded 'cancelled'*"
    }
    It 'an apply with a valid go and verdict dispatches apply=true once with the go_ref (comment + sha) and reads the conclusion' {
        Use-InfRun -Apply 'true'
        $r = Invoke-TaxEditorInfraApply -Sha $global:InfSha -Go 't/1726#40' -VerdictDirectory $script:Vd -Confirm:$false
        $r.Applied | Should -BeTrue; $r.Go | Should -Be 't/1726#40'; $r.Conclusion | Should -Be 'success'; $r.RunId | Should -Be '777'
        $global:InfGh.Count | Should -Be 1
        $global:InfGh[0] | Should -BeLike '*apply=true*'
        $global:InfGh[0] | Should -BeLike "*go_ref=t/1726#40 infra go $($global:InfSha)*"
    }
    It 'a run that does not conclude success is an error that names the run, after the one dispatch' {
        Use-InfRun -Apply 'true' -Conclusion 'failure'
        { Invoke-TaxEditorInfraApply -Sha $global:InfSha -Go 't/1726#40' -VerdictDirectory $script:Vd -Confirm:$false } | Should -Throw "*concluded 'failure'*"
        $global:InfGh.Count | Should -Be 1
    }
    It 'identification: a concurrent apply=false what-if is NEVER returned as the apply (no URL from gh, the list holds only that run): a stop that says it may have landed' {
        $global:InfFake.Url = $false
        $global:InfFake.List = @(New-InfRun -Apply 'false' -Id 900)
        { Invoke-TaxEditorInfraApply -Sha $global:InfSha -Go 't/1726#40' -VerdictDirectory $script:Vd -Confirm:$false } | Should -Throw '*may have landed*'
        $global:InfGh.Count | Should -Be 1
    }
    It 'identification: a run created before the dispatch (an older apply=true run in the list) is not ours' {
        $global:InfFake.Url = $false
        $global:InfFake.List = @(New-InfRun -Apply 'true' -Id 901 -SecondsAfter -60)
        { Invoke-TaxEditorInfraApply -Sha $global:InfSha -Go 't/1726#40' -VerdictDirectory $script:Vd -Confirm:$false } | Should -Throw '*may have landed*'
    }
    It 'identification: no URL from gh, one matching run in the list: it is found by the list, with the fallback logged as a WARN' {
        $global:InfFake.Url = $false
        $global:InfFake.List = @(New-InfRun -Apply 'false' -Id 900; New-InfRun -Apply 'true' -Id 777)
        $global:InfFake.Final = New-InfRun -Apply 'true'
        $r = Invoke-TaxEditorInfraApply -Sha $global:InfSha -Go 't/1726#40' -VerdictDirectory $script:Vd -Confirm:$false
        $r.RunId | Should -Be '777'
    }
    It 'identification: two matching runs are an ambiguous-run stop' {
        $global:InfFake.Url = $false
        $global:InfFake.List = @(New-InfRun -Apply 'true' -Id 777; New-InfRun -Apply 'true' -Id 778)
        { Invoke-TaxEditorInfraApply -Sha $global:InfSha -Go 't/1726#40' -VerdictDirectory $script:Vd -Confirm:$false } | Should -Throw '*Ambiguous run*'
    }
    It 'a gh exit 1 with no run URL is final: the dispatch did not land, and the list is not searched for a run to adopt' {
        $global:InfFake.Exit = 1; $global:InfFake.Url = $false
        $global:InfFake.List = @(New-InfRun -Apply 'true' -Id 777)
        { Invoke-TaxEditorInfraApply -Sha $global:InfSha -Go 't/1726#40' -VerdictDirectory $script:Vd -Confirm:$false } | Should -Throw '*did not land*'
        Should -Invoke -ModuleName AITriad Get-ReleaseRun -Times 0 -Exactly
    }
    It 'a gh timeout with no run says the dispatch may have landed and gives the Actions URL' {
        $global:InfFake.Exit = 1; $global:InfFake.Url = $false; $global:InfFake.TimedOut = $true
        { Invoke-TaxEditorInfraApply -Sha $global:InfSha -Go 't/1726#40' -VerdictDirectory $script:Vd -Confirm:$false } | Should -Throw '*may have landed*actions/workflows/deploy-infra.yml*'
    }
    It 'main moving before the dispatch (re-resolved after the checks) stops with nothing dispatched' {
        Mock -ModuleName AITriad Resolve-ReleaseSha { $global:InfHeadCalls++; if ($global:InfHeadCalls -ge 2) { '2222222222222222222222222222222222222222' } else { $global:InfSha } }
        { Invoke-TaxEditorInfraApply -Sha $global:InfSha -Go 't/1726#40' -VerdictDirectory $script:Vd -Confirm:$false } | Should -Throw '*main moved to*'
        $global:InfGh.Count | Should -Be 0
    }
    It 'a found run for another head says main moved, as a precondition, not a workflow bug' {
        Use-InfRun -Apply 'true' -Head '3333333333333333333333333333333333333333'
        { Invoke-TaxEditorInfraApply -Sha $global:InfSha -Go 't/1726#40' -VerdictDirectory $script:Vd -Confirm:$false } | Should -Throw '*main moved between the check and the dispatch*'
    }
    It 'a lost run read during the wait is a stop that names the run, says an apply was dispatched and keeps the inner error' {
        Use-InfRun -Apply 'true'
        $global:InfFake.ReadThrows = $true
        { Invoke-TaxEditorInfraApply -Sha $global:InfSha -Go 't/1726#40' -VerdictDirectory $script:Vd -Confirm:$false } | Should -Throw '*run 777*HTTP 502*APPLY was dispatched*'
    }
}

Describe 'Invoke-TaxEditorInfraApply says what it dispatched when a GitHub read then fails (t/2945)' -Tag 'unit' {
    BeforeEach {
        Set-InfFakes; $script:Vd = Join-Path $TestDrive ([guid]::NewGuid().ToString('N')); Write-InfVerdict $script:Vd
        Use-InfRun
        $script:Bare = New-InfRun -Status 'in_progress' -Conclusion $null; $script:Bare.display_title = 'Deploy infra'
    }
    It '<Case>: the stop says the apply was dispatched and may be live, and keeps the read error' -ForEach @(
        @{ Case = 'the first read of the run gh printed'; Before = 0 }
        @{ Case = 'a read while waiting for the run name'; Before = 1 }
    ) {
        $global:InfFake.Reads = [System.Collections.Generic.Queue[object]]::new()
        for ($i = 0; $i -lt $Before; $i++) { $global:InfFake.Reads.Enqueue($script:Bare) }
        $global:InfFake.Reads.Enqueue('HTTP 502 from GitHub')
        { Invoke-TaxEditorInfraApply -Sha $global:InfSha -Go 't/1726#40' -VerdictDirectory $script:Vd -Confirm:$false } | Should -Throw '*APPLY was dispatched and may be live*HTTP 502*'
        $global:InfGh.Count | Should -Be 1
    }
    It 'the run list failing says the same' {
        $global:InfFake.Url = $false
        $global:InfFake.ListThrows = 'HTTP 503 from GitHub'
        { Invoke-TaxEditorInfraApply -Sha $global:InfSha -Go 't/1726#40' -VerdictDirectory $script:Vd -Confirm:$false } | Should -Throw '*APPLY was dispatched and may be live*HTTP 503*'
    }
}

Describe 'Invoke-TaxEditorInfraApply waits for an unsettled run name (t/2929)' -Tag 'unit' {
    BeforeEach {
        Set-InfFakes; $script:Vd = Join-Path $TestDrive ([guid]::NewGuid().ToString('N')); Write-InfVerdict $script:Vd
        Use-InfRun
        $script:Bare = New-InfRun -Status 'in_progress' -Conclusion $null; $script:Bare.display_title = 'Deploy infra'
    }
    It 'attaches a run that is first read with its bare workflow name' {
        $global:InfFake.Reads = [System.Collections.Generic.Queue[object]]::new(); $global:InfFake.Reads.Enqueue($script:Bare); $global:InfFake.Reads.Enqueue($script:Bare)
        { Invoke-TaxEditorInfraApply -Sha $global:InfSha -Go 't/1726#40' -VerdictDirectory $script:Vd } | Should -Not -Throw
        $global:InfGh.Count | Should -Be 1
    }
    It 'refuses a name that settles to the other apply value' {
        $global:InfFake.Reads = [System.Collections.Generic.Queue[object]]::new(); $global:InfFake.Reads.Enqueue($script:Bare)
        $global:InfFake.ById = New-InfRun -Apply 'false'
        { Invoke-TaxEditorInfraApply -Sha $global:InfSha -Go 't/1726#40' -VerdictDirectory $script:Vd } | Should -Throw "*name 'Deploy infra (apply=false)'*"
    }
    It 'refuses a bare-named run for another commit at once' {
        $script:Bare.head_sha = $global:InfOther; $global:InfFake.ById = $script:Bare
        { Invoke-TaxEditorInfraApply -Sha $global:InfSha -Go 't/1726#40' -VerdictDirectory $script:Vd } | Should -Throw '*is not deploy-infra.yml named*'
        Should -Invoke -ModuleName AITriad Start-ReleaseSleep -Times 0 -Exactly
    }
    It 'stops on a name that never settles and says the run may be live' {
        $global:InfFake.ById = $script:Bare
        { Invoke-TaxEditorInfraApply -Sha $global:InfSha -Go 't/1726#40' -VerdictDirectory $script:Vd } | Should -Throw '*may be live*'
    }
}
