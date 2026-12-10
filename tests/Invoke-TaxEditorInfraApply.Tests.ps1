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
    Mock -ModuleName AITriad Invoke-ReleaseCommand { $global:InfGh.Add(($Arguments -join ' ')); [pscustomobject]@{ ExitCode = 0; StdOut = 'https://github.com/AI-Rosetta-Stone/ai-triad-research/actions/runs/777'; StdErr = ''; TimedOut = $false } }
    Mock -ModuleName AITriad Invoke-ReleaseGhApi { [pscustomobject]@{ Status = 200; Body = [pscustomobject]@{ id = 777; status = 'completed'; conclusion = $global:InfTicket.Conclusion; html_url = 'https://github.com/x/actions/runs/777'; created_at = [DateTime]::UtcNow.ToString('o') } } }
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
        @{ Name = 'old (100 h)'; Over = @{ generatedAt = ([DateTime]::UtcNow.AddHours(-100).ToString('yyyy-MM-ddTHH:mm:ssZ')) }; Msg = '*older than*' }
        @{ Name = 'of another kind'; Over = @{ kind = 'something-else' }; Msg = '*not a bicep-whatif-verdict*' }
    ) {
        if ($null -eq $Over) { Remove-Item -LiteralPath (Join-Path $script:Vd "whatif-$($global:InfSha).json") } else { Write-InfVerdict $script:Vd $Over }
        { Invoke-TaxEditorInfraApply -Sha $global:InfSha -Go 't/1726#40' -VerdictDirectory $script:Vd } | Should -Throw $Msg
        $global:InfGh.Count | Should -Be 0
    }
    It '-WhatIf dispatches apply=false only: no go, no verdict needed, no go_ref, no apply=true' {
        $r = Invoke-TaxEditorInfraApply -Sha $global:InfSha -WhatIf -VerdictDirectory (Join-Path $TestDrive 'nothing')
        $r.Mode | Should -Be 'WhatIf'; $r.Applied | Should -BeFalse; $r.Conclusion | Should -Be 'success'
        $global:InfGh.Count | Should -Be 1
        $global:InfGh[0] | Should -BeLike '*apply=false*'
        $global:InfGh[0] | Should -Not -BeLike '*apply=true*'
        $global:InfGh[0] | Should -Not -BeLike '*go_ref*'
    }
    It 'an apply with a valid go and verdict dispatches apply=true once with the go_ref (comment + sha) and reads the conclusion' {
        $r = Invoke-TaxEditorInfraApply -Sha $global:InfSha -Go 't/1726#40' -VerdictDirectory $script:Vd -Confirm:$false
        $r.Applied | Should -BeTrue; $r.Go | Should -Be 't/1726#40'; $r.Conclusion | Should -Be 'success'
        $global:InfGh.Count | Should -Be 1
        $global:InfGh[0] | Should -BeLike '*apply=true*'
        $global:InfGh[0] | Should -BeLike "*go_ref=t/1726#40 infra go $($global:InfSha)*"
    }
    It 'a run that does not conclude success is an error that names the run, after the one dispatch' {
        Set-InfFakes @{ Conclusion = 'failure' }
        { Invoke-TaxEditorInfraApply -Sha $global:InfSha -Go 't/1726#40' -VerdictDirectory $script:Vd -Confirm:$false } | Should -Throw "*concluded 'failure'*"
        $global:InfGh.Count | Should -Be 1
    }
}
