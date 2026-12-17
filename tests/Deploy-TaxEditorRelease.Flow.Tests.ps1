# Tag: unit (Deploy-TaxEditorRelease)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Deploy-TaxEditorRelease flows against a fake GitHub/Azure behind the two seams (Invoke-External and
    Invoke-ReleaseHttp), with an injected clock (Get-ReleaseUtcNow / Start-ReleaseSleep), so stall tests run
    in milliseconds. Covers idempotency (adoption, D2, D5, -Resume), stalls S1-S4 and L5, rate limits G1/G4,
    pagination G5, registry B3, CI C1/C2, the production go, P9, P13, L2, progress, and -WhatIf making no
    write. Runs under Set-StrictMode -Version Latest (lesson #426).
#>

BeforeAll {
    Set-StrictMode -Version Latest
    $ModulePath = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1'
    Import-Module $ModulePath -Force -WarningAction SilentlyContinue
    $script:Fx = Join-Path $PSScriptRoot 'fixtures' 'release'
    $global:RelSha = '8545f57e53d1ec49e731accf0f51d6abb0ee4a83'
    $global:RelOld = '76cbe5f68e8cf7d0dc44110f27aad0113b4e6a3a'
    $global:RelRepo = 'AI-Rosetta-Stone/ai-triad-research'
    $global:RelRateLimitBody = Get-Content -Raw (Join-Path $script:Fx 'rate_limit.ok.json') | ConvertFrom-Json

    function global:New-RelOut {
        param([int]$Exit = 0, [string]$Out = '', [string]$Err = '', [switch]$TimedOut)
        [pscustomobject]@{ Name = 'fake'; Arguments = @(); ExitCode = $Exit; StdOut = $Out; StdErr = $Err; DurationMs = 1; TimedOut = [bool]$TimedOut; NotFound = $false; Idempotent = $true }
    }
    function global:New-RelApi {
        param([int]$Status = 200, $Body = @{}, [hashtable]$Headers = @{})
        $h = (@($Headers.GetEnumerator() | ForEach-Object { "$($_.Key): $($_.Value)" }) -join "`n")
        if ($h) { $h += "`n" }
        $json = ConvertTo-Json -InputObject $Body -Depth 12 -Compress
        New-RelOut -Exit $(if ($Status -ge 400) { 1 } else { 0 }) -Out "HTTP/2.0 $Status X`n$h`n$json"
    }
    function global:New-RelRun {
        param([long]$Id, [string]$Workflow, [string]$Title, [string]$Status = 'in_progress', [string]$Conclusion = $null, [string]$Event = 'workflow_dispatch', [object[]]$Jobs = @(), [datetime]$Created)
        if (-not $Created) { $Created = $global:RelFake.Now }
        $global:RelFake.Runs["$Id"] = @{
            Workflow = $Workflow
            Run = [pscustomobject]@{ id = $Id; display_title = $Title; status = $Status; conclusion = $Conclusion; event = $Event; run_attempt = 1
                created_at = $Created.ToString('o'); updated_at = $Created.ToString('o'); html_url = "https://github.com/$global:RelRepo/actions/runs/$Id"; head_branch = 'main'; head_sha = $global:RelOld
                actor = [pscustomobject]@{ login = 'shared-fleet-login' } }
            Jobs = @($Jobs)
        }
    }
    function global:New-RelJob {
        param([long]$Id, [string]$Name, [string]$Status = 'completed', [string]$Conclusion = 'success', [string[]]$Steps = @('Set up job', 'Work'), [int]$Current = -1, [datetime]$Started)
        if (-not $Started) { $Started = $global:RelFake.Now }
        $i = 0
        $st = @(foreach ($s in $Steps) {
                $done = ($Status -eq 'completed') -or ($Current -ge 0 -and $i -lt $Current)
                [pscustomobject]@{ name = $s; number = $i + 1; status = $(if ($done) { 'completed' } elseif ($i -eq $Current) { 'in_progress' } else { 'queued' }); conclusion = $(if ($done) { 'success' } else { $null }); started_at = $Started.ToString('o'); completed_at = $null }
                $i++
            })
        [pscustomobject]@{ id = $Id; name = $Name; status = $Status; conclusion = $(if ($Status -eq 'completed') { $Conclusion } else { $null }); started_at = $Started.ToString('o'); completed_at = $(if ($Status -eq 'completed') { $Started.ToString('o') } else { $null }); steps = $st }
    }

    function global:Invoke-RelFakeExternal {
        param([string]$Name, [string[]]$Arguments)
        $W = $global:RelFake
        $a = ($Arguments -join ' ')
        $W.Calls.Add([pscustomobject]@{ Name = $Name; Args = $a })
        foreach ($h in $W.Handlers) {
            if ($Name -eq $h.Name -and $a -match $h.Pattern) {
                $r = & $h.Do $Arguments $Matches
                if ($null -ne $r) { return $r }
            }
        }
        $R = $global:RelRepo
        switch -Regex ("$Name $a") {
            '^gh --version' { return (New-RelOut -Out 'gh version 2.92.0 (2026-04-28)') }
            '^git --version' { return (New-RelOut -Out 'git version 2.50.0') }
            '^git -C \S+ fetch origin main' { return (New-RelOut -Exit $W.ToolingFetchExit -Err $(if ($W.ToolingFetchExit) { 'fatal: unable to access' } else { '' })) }
            '^git -C \S+ fetch origin [0-9a-f]{40} [0-9a-f]{40} --quiet' { if ($null -ne $W.LocalDiffFiles -and -not $W.LocalFetchFails) { return (New-RelOut) } return (New-RelOut -Exit 128 -Err 'fatal: unable to access') }   # t/1687: the local-git listing of a compare the API capped; unset = it fails, so the safety checks fail closed
            '^git -C \S+ diff --name-only --no-renames [0-9a-f]{40} [0-9a-f]{40}$' { if ($null -ne $W.LocalDiffFiles) { return (New-RelOut -Out ((@($W.LocalDiffFiles)) -join "`n")) } return (New-RelOut -Exit 128 -Err 'fatal: bad revision') }
            '^git -C \S+ rev-parse HEAD$' { return (New-RelOut -Out $W.ToolingHead) }
            '^git -C \S+ rev-parse origin/main$' { return (New-RelOut -Out $W.ToolingTip) }
            '^git -C \S+ status --porcelain$' { return (New-RelOut -Out $W.ToolingDirty) }
            '^git -C \S+ rev-parse --show-toplevel$' { if ($W.VerdictInRepo) { return (New-RelOut -Out 'C:/repo') } return (New-RelOut -Exit 128 -Err 'fatal: not a git repository') }
            '^az version' { return (New-RelOut -Out '{"azure-cli":"2.87.0"}') }
            '^az account get-access-token' { return (New-RelOut -Out $W.AzExpiry.ToString('yyyy-MM-dd HH:mm:ss.ffffff')) }
            '^az account show' { return (New-RelOut -Out '{"name":"sub"}') }
            '^az containerapp show .* --query name' { return (New-RelOut -Out '"taxonomy-editor"') }
            '^az containerapp show' { return (New-RelOut -Out '{"properties":{"template":{"containers":[{"image":"img@sha256:1","resources":{"cpu":1.0,"memory":"2Gi"}}]}}}') }
            '^az containerapp revision list' { return (New-RelOut -Out (ConvertTo-Json -Depth 8 -InputObject @($W.Revisions))) }
            '^gh api -i user$' { return (New-RelApi -Body @{ login = 'shared-fleet-login' } -Headers @{ 'X-Oauth-Scopes' = $W.Scopes }) }
            '^gh api rate_limit$' { return (New-RelOut -Out (ConvertTo-Json -Depth 8 -InputObject $W.RateLimit)) }
            "^gh api -i repos/$([regex]::Escape($R))$" { return (New-RelApi -Body @{ full_name = $R }) }
            "^gh api -i repos/[^ ]+/actions/runs/(\d+)$" {
                $id = $Matches[1]; return (New-RelApi -Body $W.Runs[$id].Run)
            }
            "^gh api -i repos/[^ ]+/actions/runs/(\d+)/jobs" {
                $id = $Matches[1]; return (New-RelApi -Body @{ jobs = @($W.Runs[$id].Jobs) })
            }
            "^gh api -i repos/[^ ]+/actions/workflows/([^/]+)/runs\?(.*)$" {
                $wf = $Matches[1]; $q = $Matches[2]
                $list = @($W.Runs.Values | Where-Object { $_.Workflow -eq $wf } | ForEach-Object { $_.Run })
                if ($q -match 'status=(\w+)') { $s = $Matches[1]; $list = @($list | Where-Object { $_.status -eq $s -or ($s -eq 'success' -and $_.conclusion -eq 'success') }) }
                if ($q -match 'event=(\w+)') { $e = $Matches[1]; $list = @($list | Where-Object { $_.event -eq $e }) }
                if ($q -match 'created=%3E%3D(\S+?)(&|$)') { $c0 = [datetime]::Parse([uri]::UnescapeDataString($Matches[1]), [cultureinfo]::InvariantCulture, [Globalization.DateTimeStyles]::AdjustToUniversal -bor [Globalization.DateTimeStyles]::AssumeUniversal); $list = @($list | Where-Object { $_.PSObject.Properties['created_at'] -and [datetime]::Parse([string]$_.created_at, [cultureinfo]::InvariantCulture, [Globalization.DateTimeStyles]::AdjustToUniversal -bor [Globalization.DateTimeStyles]::AssumeUniversal) -ge $c0 }) }
                $list = @($list | Sort-Object { [datetime]$_.created_at } -Descending)
                return (New-RelApi -Body @{ workflow_runs = $list })
            }
            '^gh workflow run (\S+)' {
                $wf = $Matches[1]
                $W.Dispatches.Add($a)
                if ($W.OnDispatch) { return (& $W.OnDispatch $wf $Arguments) }
                return (New-RelOut)
            }
            '^gh run cancel (\d+)' {
                $id = $Matches[1]; $W.Cancels.Add($id)
                $W.Runs[$id].Run.status = 'completed'; $W.Runs[$id].Run.conclusion = 'cancelled'
                return (New-RelOut)
            }
            '^gh run rerun (\d+)' {
                $id = $Matches[1]; $W.Reruns.Add($id)
                $W.Runs[$id].Run.status = 'in_progress'; $W.Runs[$id].Run.conclusion = $null; $W.Runs[$id].Run.run_attempt++
                if ($W.OnRerun) { & $W.OnRerun $id }
                return (New-RelOut)
            }
            "^gh api -i orgs/[^/]+/repos" { return (New-RelApi -Body @(@{ full_name = $R; name = 'ai-triad-research' })) }
            "^gh api -i repos/[^ ]+/actions/runs\?status=in_progress" { return (New-RelApi -Body @{ total_count = $W.OrgRunning }) }
            "^gh api -i repos/[^ ]+/issues\?labels=prod-soak-alert" { return (New-RelApi -Body @($W.SoakIssues)) }
            "^gh api -i repos/[^ ]+/issues/(\d+)/comments" { return (New-RelApi -Body @($W.SoakComments)) }
            '^gh run view \d+ .*--log-failed' { return (New-RelOut -Out $W.FailedLog) }
            '^gh run view \d+ .*--log --job' { return (New-RelOut -Out '') }
            "^gh api repos/[^ ]+/actions/jobs/(\d+)/logs" { return (New-RelOut -Out $W.JobLogs["$($Matches[1])"]) }
        }
        throw "Unhandled fake call: $Name $a"
    }

    function global:Invoke-RelFakeHttp {
        param([string]$Uri, [string]$Method)
        $W = $global:RelFake
        $W.Http.Add("$Method $Uri")
        foreach ($h in $W.HttpHandlers) { if ($Uri -match $h.Pattern) { $r = & $h.Do $Uri $Method; if ($null -ne $r) { return $r } } }
        if ($Uri -match 'ghcr\.io/token') { return [pscustomobject]@{ StatusCode = 200; Headers = @{}; Content = '{"token":"anon"}'; Error = ''; DurationMs = 1 } }
        if ($Uri -match '/manifests/(.+)$') {
            $tag = $Matches[1]
            if ($W.Tags.ContainsKey($tag)) { return [pscustomobject]@{ StatusCode = 200; Headers = @{ 'docker-content-digest' = $W.Tags[$tag] }; Content = ''; Error = ''; DurationMs = 1 } }
            return [pscustomobject]@{ StatusCode = 404; Headers = @{}; Content = ''; Error = ''; DurationMs = 1 }
        }
        if ($Uri -match 'staging.*/health$') { return [pscustomobject]@{ StatusCode = 200; Headers = @{}; Content = (@{ status = 'ok'; buildSha = $W.StagingSha } | ConvertTo-Json); Error = ''; DurationMs = 1 } }
        if ($Uri -match '/health$') { return [pscustomobject]@{ StatusCode = 200; Headers = @{}; Content = (@{ status = 'ok'; buildSha = $W.ProdSha } | ConvertTo-Json); Error = ''; DurationMs = 1 } }
        if ($Uri -match '/healthz$') { return [pscustomobject]@{ StatusCode = 200; Headers = @{}; Content = '{}'; Error = ''; DurationMs = 1 } }
        if ($Uri -match '/readyz$') { return [pscustomobject]@{ StatusCode = 200; Headers = @{}; Content = '{"status":"ready"}'; Error = ''; DurationMs = 1 } }
        throw "Unhandled fake HTTP: $Method $Uri"
    }

    function global:New-RelWorld {
        $global:RelFake = [pscustomobject]@{
            Now = [datetime]::new(2026, 12, 1, 12, 0, 0, [DateTimeKind]::Utc)
            Calls = [System.Collections.Generic.List[object]]::new()
            Http = [System.Collections.Generic.List[string]]::new()
            Handlers = [System.Collections.Generic.List[object]]::new()
            HttpHandlers = [System.Collections.Generic.List[object]]::new()
            Runs = @{}
            Dispatches = [System.Collections.Generic.List[string]]::new()
            Cancels = [System.Collections.Generic.List[string]]::new()
            Reruns = [System.Collections.Generic.List[string]]::new()
            OnDispatch = $null; OnRerun = $null; OnSleep = $null
            Tags = @{}; StagingSha = $global:RelOld; ProdSha = $global:RelOld
            Scopes = 'gist, read:org, repo, workflow'
            RateLimit = $global:RelRateLimitBody
            OrgRunning = 3; SoakIssues = @(); SoakComments = @(); FailedLog = ''; JobLogs = @{}
            Revisions = @(@{ name = 'taxonomy-editor--deploy-76cbe5f-1'; properties = @{ trafficWeight = 100; active = $true; runningState = 'Running'; provisioningState = 'Provisioned'; createdTime = '2026-11-30T00:00:00Z' } })
            AzExpiry = [datetime]::new(2026, 12, 1, 15, 0, 0)
            ShouldProcess = $true; ShouldContinue = $true; Sleeps = 0
            ToolingHead = ('c' * 40); ToolingTip = ('c' * 40); ToolingDirty = ''; ToolingFetchExit = 0; VerdictInRepo = $false; LocalDiffFiles = $null; LocalFetchFails = $false
        }
    }
    function global:New-RelCmdlet {
        $c = [pscustomobject]@{}
        $c | Add-Member -MemberType ScriptMethod -Name ShouldProcess -Value { $global:RelFake.ShouldProcess }
        $c | Add-Member -MemberType ScriptMethod -Name ShouldContinue -Value { $global:RelFake.ShouldContinue }
        return $c
    }
}

AfterAll {
    foreach ($n in 'New-RelOut', 'New-RelApi', 'New-RelRun', 'New-RelJob', 'Invoke-RelFakeExternal', 'Invoke-RelFakeHttp', 'New-RelWorld', 'New-RelCmdlet') { Remove-Item "function:global:$n" -ErrorAction SilentlyContinue }
    Remove-Variable -Name RelFake, RelSha, RelOld, RelRepo, RelRateLimitBody -Scope Global -ErrorAction SilentlyContinue
}

Describe 'Deploy-TaxEditorRelease flows' -Tag 'unit' {
    BeforeEach {
        New-RelWorld
        Mock Invoke-External -ModuleName AITriad { Invoke-RelFakeExternal -Name $Name -Arguments $Arguments }
        Mock Invoke-ReleaseHttp -ModuleName AITriad { Invoke-RelFakeHttp -Uri $Uri -Method $(if ($PSBoundParameters.ContainsKey('Method')) { $PSBoundParameters['Method'] } else { 'GET' }) }
        Mock Get-ReleaseUtcNow -ModuleName AITriad { $global:RelFake.Now }
        Mock Start-ReleaseSleep -ModuleName AITriad {
            $global:RelFake.Now = $global:RelFake.Now.AddSeconds($Seconds)
            $global:RelFake.Sleeps++
            if ($global:RelFake.OnSleep) { & $global:RelFake.OnSleep }
        }
        Mock Write-ReleaseProgressRecord -ModuleName AITriad { }
        # t/1727: the tickets app. By default every t/N#M names a fresh production go on the release sha written by the Tech Lead; the go-comment tests override it.
        $global:RelTl = 'ad4e628f-977f-474e-ae78-f0600f1b1066'
        $global:RelTickets = { param($Arguments) @{ id = $Arguments.id; thread = @(1..99 | ForEach-Object { @{ id = "$($Arguments.id)#$_"; kind = 'comment'; author = @{ id = $global:RelTl }; body = "$($Arguments.id)#$_ production go $($global:RelSha), approved by TL (PI delegation D-92)"; createdAt = $global:RelFake.Now.AddHours(-1).ToString('o') } }) } }
        $global:RelLastN = 9      # the comment number that is the ticket's last write (the go's t/N#M); the go-comment Context sets 5
        Mock Invoke-ReleaseTicketsApp -ModuleName AITriad {
            $t = & $global:RelTickets $Arguments
            # a real ticket carries updatedBy and lastChange (the last write, which the writer cannot set); tests that do not set them get a Tech Lead write of comment RelLastN
            if ($t -is [hashtable]) {
                if (-not $t.ContainsKey('updatedBy')) { $t.updatedBy = @{ id = $global:RelTl } }
                if (-not $t.ContainsKey('lastChange')) { $t.lastChange = @{ kind = 'comment'; ref = "$($t.id)#$($global:RelLastN)" } }
            }
            $t | ConvertTo-Json -Depth 8 | ConvertFrom-Json      # objects, as the real app's parsed JSON
        }
        $script:TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) "relflow-$([guid]::NewGuid())"
        $null = New-Item -ItemType Directory -Path $script:TmpDir
        $global:RelTmp = $script:TmpDir
        InModuleScope AITriad {
            $root = Get-CodeRoot
            $script:TestCtx = New-ReleaseContext -RepoRoot $root -Sha $global:RelSha -Cmdlet (New-RelCmdlet) -StateDirectory $global:RelTmp -LogPath (Join-Path $global:RelTmp 'log.jsonl') `
                -Facts (Get-ReleaseDeploymentFacts -Path (Join-Path $root 'deploy' 'azure' 'runbooks' 'deployment-facts.md')) `
                -Durations (Get-ReleaseDurationData -Path (Join-Path $root 'scripts' 'AITriad' 'Data' 'release-step-durations.json'))
            $script:TestCtx.StatePath = Join-Path $global:RelTmp "$($global:RelSha).json"
            $script:TestCtx.Plan = @([pscustomobject]@{ Key = 'image'; Label = 'Container image' }); $script:TestCtx.StepCount = 1; $script:TestCtx.CurrentStep = 'image'; $script:TestCtx.CurrentStepIndex = 1
        }
    }
    AfterEach { Remove-Item -Recurse -Force $script:TmpDir -ErrorAction SilentlyContinue }

    Context 'Dispatch and run identification (D1-D5)' {
        It 'D1: an in-flight build for the same SHA is adopted; nothing is dispatched' {
            New-RelRun -Id 100 -Workflow 'container.yml' -Title "Container Image (sha-$global:RelSha) (push=true)" -Status 'completed' -Conclusion 'success' `
                -Jobs @((New-RelJob -Id 1 -Name 'ci-gate'), (New-RelJob -Id 2 -Name 'build-and-push'), (New-RelJob -Id 3 -Name 'smoke-published' -Conclusion 'skipped'))
            $global:RelFake.Runs['100'].Run.status = 'in_progress'
            $global:RelFake.OnSleep = { $global:RelFake.Runs['100'].Run.status = 'completed'; $global:RelFake.Tags["sha-$global:RelSha"] = 'sha256:abc' }
            InModuleScope AITriad {
                $st = Get-ReleaseStepState -Ctx $script:TestCtx -Key 'image'
                $r = Invoke-ReleaseImageStep -Ctx $script:TestCtx -Sha $global:RelSha -StepState $st
                $r['BuildRunId'] | Should -Be '100'
                $r['Digest'] | Should -Be 'sha256:abc'
            }
            $global:RelFake.Dispatches.Count | Should -Be 0
        }
        It 'D1 clean arm / B4-style skip: an image that already exists is not built' {
            $global:RelFake.Tags["sha-$global:RelSha"] = 'sha256:abc'
            InModuleScope AITriad {
                (Invoke-ReleaseImageStep -Ctx $script:TestCtx -Sha $global:RelSha -StepState (Get-ReleaseStepState -Ctx $script:TestCtx -Key 'image'))['Skipped'] | Should -BeTrue
            }
            $global:RelFake.Dispatches.Count | Should -Be 0
        }
        It 'D2/D3/D4: dispatches once with --ref main and a full SHA, and identifies the run by name, ignoring another fleet''s newer run' {
            $global:RelFake.OnDispatch = {
                param($wf, $args2)
                New-RelRun -Id 201 -Workflow 'container.yml' -Title "Container Image (sha-$global:RelSha) (push=true)" -Status 'queued' -Created $global:RelFake.Now
                New-RelRun -Id 202 -Workflow 'container.yml' -Title 'Container Image (sha-1111111111111111111111111111111111111111) (push=true)' -Status 'queued' -Created $global:RelFake.Now.AddSeconds(5)
                New-RelOut -Out ''
            }
            InModuleScope AITriad {
                $st = Get-ReleaseStepState -Ctx $script:TestCtx -Key 'image'
                $run = Invoke-ReleaseDispatch -Ctx $script:TestCtx -Workflow 'container.yml' -Sha $global:RelSha -Inputs @("sha=$global:RelSha", 'push=true') -StepState $st
                $run.id | Should -Be 201
                $st['dispatchedAt'] | Should -Not -BeNullOrEmpty
            }
            $global:RelFake.Dispatches.Count | Should -Be 1
            $global:RelFake.Dispatches[0] | Should -Match '--ref main'
            $global:RelFake.Dispatches[0] | Should -Match "sha=$global:RelSha"
            @($global:RelFake.Calls | Where-Object { $_.Args -match 'per_page=1(&|$)' -and $_.Args -match 'container.yml' }).Count | Should -Be 0
        }
        It 'a non-interactive host: the build dispatch never calls ShouldProcess unless -Confirm was passed (live regression)' {
            $global:RelFake.OnDispatch = {
                param($wf, $args2)
                New-RelRun -Id 250 -Workflow 'container.yml' -Title "Container Image (sha-$global:RelSha) (push=true)" -Status 'completed' -Conclusion 'success' `
                    -Jobs @((New-RelJob -Id 1 -Name 'ci-gate'), (New-RelJob -Id 2 -Name 'build-and-push'))
                $global:RelFake.Tags["sha-$global:RelSha"] = 'sha256:new'
                New-RelOut
            }
            InModuleScope AITriad {
                $c = [pscustomobject]@{}
                $c | Add-Member -MemberType ScriptMethod -Name ShouldProcess -Value { throw 'Object reference not set to an instance of an object.' }
                $script:TestCtx.Cmdlet = $c
                $st = Get-ReleaseStepState -Ctx $script:TestCtx -Key 'image'
                (Invoke-ReleaseImageStep -Ctx $script:TestCtx -Sha $global:RelSha -StepState $st 3>$null)['BuildRunId'] | Should -Be '250'
            }
            $global:RelFake.Dispatches.Count | Should -Be 1
        }
        It 'the prod dispatch is refused when no go was recorded, and is not prompted twice after one' {
            InModuleScope AITriad {
                Test-ReleaseShouldDispatch -Ctx $script:TestCtx -Target 't' -Action 'a' -Production | Should -BeFalse
                $script:TestCtx.Go = [pscustomobject]@{ ApprovedBy = 'PI' }
                $c = [pscustomobject]@{}
                $c | Add-Member -MemberType ScriptMethod -Name ShouldProcess -Value { throw 'must not prompt' }
                $script:TestCtx.Cmdlet = $c
                Test-ReleaseShouldDispatch -Ctx $script:TestCtx -Target 't' -Action 'a' -Production | Should -BeTrue
                $script:TestCtx.BoundConfirm = $true
                { Test-ReleaseShouldDispatch -Ctx $script:TestCtx -Target 't' -Action 'a' } | Should -Throw '*must not prompt*'   # explicit -Confirm does prompt
            }
        }
        It 'D2: a run URL printed by gh that 404s for a moment (eventual consistency) is retried, not a failure (live regression)' {
            $global:RelFake.OnDispatch = {
                param($wf, $args2)
                New-RelRun -Id 260 -Workflow 'container.yml' -Title "Container Image (sha-$global:RelSha) (push=true)" -Status 'queued'
                New-RelOut -Out "https://github.com/$global:RelRepo/actions/runs/260"
            }
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'actions/runs/260$'; Do = {
                        if ($global:RelFake.Sleeps -lt 1) { return (New-RelApi -Status 404 -Body @{ message = 'Not Found' }) }
                        $null } })
            InModuleScope AITriad {
                (Invoke-ReleaseDispatch -Ctx $script:TestCtx -Workflow 'container.yml' -Sha $global:RelSha -Inputs @("sha=$global:RelSha", 'push=true') -StepState (Get-ReleaseStepState -Ctx $script:TestCtx -Key 'image')).id | Should -Be 260
            }
            $global:RelFake.Dispatches.Count | Should -Be 1
        }
        It 't/974 item 3: a run URL that 404s on every read warns before the name search is used; one that settles within the retries does not' {
            New-RelRun -Id 262 -Workflow 'container.yml' -Title "Container Image (sha-$global:RelSha) (push=true)" -Status 'queued'
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'actions/runs/262$'; Do = { New-RelApi -Status 404 -Body @{ message = 'Not Found' } } })
            InModuleScope AITriad {
                $w = @(Find-ReleaseDispatchedRun -Ctx $script:TestCtx -Workflow 'container.yml' -Sha $global:RelSha -DispatchedAt $global:RelFake.Now -RunIdHint '262' 3>&1 | Where-Object { $_ -is [System.Management.Automation.WarningRecord] })
                ($w.Message -join ' ') | Should -Match 'still returned 404 after 4 reads; searching by name'
            }
            # clean arm: readable on the second read, so there is no fallback and no such warning
            $global:RelFake.Handlers.Clear()
            $global:RelFake.Sleeps = 0
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'actions/runs/262$'; Do = {
                        if ($global:RelFake.Sleeps -lt 1) { return (New-RelApi -Status 404 -Body @{ message = 'Not Found' }) }
                        $null } })
            InModuleScope AITriad {
                $out = @(Find-ReleaseDispatchedRun -Ctx $script:TestCtx -Workflow 'container.yml' -Sha $global:RelSha -DispatchedAt $global:RelFake.Now -RunIdHint '262' 3>&1)
                @($out | Where-Object { $_ -is [System.Management.Automation.WarningRecord] }).Count | Should -Be 0
                @($out | Where-Object { $_ -isnot [System.Management.Automation.WarningRecord] })[0].id | Should -Be 262
            }
        }
        It 'D3: refuses to dispatch without a full 40-character SHA' {
            InModuleScope AITriad {
                { Invoke-ReleaseDispatch -Ctx $script:TestCtx -Workflow 'container.yml' -Sha 'abc1234' -Inputs @('sha=abc1234') -StepState (Get-ReleaseStepState -Ctx $script:TestCtx -Key 'image') } | Should -Throw '*40-character*'
            }
            $global:RelFake.Dispatches.Count | Should -Be 0
        }
        It 'D5: a dispatch that times out but landed is found, never dispatched again' {
            $global:RelFake.OnDispatch = {
                param($wf, $args2)
                New-RelRun -Id 301 -Workflow 'container.yml' -Title "Container Image (sha-$global:RelSha) (push=true)" -Status 'queued'
                New-RelOut -Exit -1 -TimedOut
            }
            InModuleScope AITriad {
                $run = Invoke-ReleaseDispatch -Ctx $script:TestCtx -Workflow 'container.yml' -Sha $global:RelSha -Inputs @("sha=$global:RelSha", 'push=true') -StepState (Get-ReleaseStepState -Ctx $script:TestCtx -Key 'image')
                $run.id | Should -Be 301
            }
            $global:RelFake.Dispatches.Count | Should -Be 1
        }
        It 'D2: no run at all after a confirmed dispatch re-attaches, then stops as Transient (not Unknown) and never re-dispatches blind (t/946#36)' {
            InModuleScope AITriad {
                $err = $null
                try { Invoke-ReleaseDispatch -Ctx $script:TestCtx -Workflow 'container.yml' -Sha $global:RelSha -Inputs @("sha=$global:RelSha") -StepState (Get-ReleaseStepState -Ctx $script:TestCtx -Key 'image') 3>$null } catch { $err = $_ }
                $err | Should -Not -BeNullOrEmpty
                "$err" | Should -Match 'could be attached'
                "$err" | Should -Match 'Transient'
                "$err" | Should -Not -Match 'Unknown'
            }
            $global:RelFake.Dispatches.Count | Should -Be 1
        }
        It 'D2 (t/946#36): the run gh printed, still named with the bare workflow name, is attached by dispatch time; one dispatch' {
            $global:RelFake.OnDispatch = {
                param($wf, $args2)
                New-RelRun -Id 270 -Workflow 'container.yml' -Title 'Container Image' -Status 'queued'
                New-RelOut -Out "https://github.com/$global:RelRepo/actions/runs/270"
            }
            InModuleScope AITriad {
                (Invoke-ReleaseDispatch -Ctx $script:TestCtx -Workflow 'container.yml' -Sha $global:RelSha -Inputs @("sha=$global:RelSha", 'push=true') -StepState (Get-ReleaseStepState -Ctx $script:TestCtx -Key 'image') 3>$null).id | Should -Be 270
            }
            $global:RelFake.Dispatches.Count | Should -Be 1
        }
        It 'D2 (t/946#36) other arm: the printed run is named for ANOTHER commit, so it is not ours and is not attached' {
            $global:RelFake.OnDispatch = {
                param($wf, $args2)
                New-RelRun -Id 271 -Workflow 'container.yml' -Title 'Container Image (sha-1111111111111111111111111111111111111111) (push=true)' -Status 'queued'
                New-RelOut -Out "https://github.com/$global:RelRepo/actions/runs/271"
            }
            InModuleScope AITriad {
                { Invoke-ReleaseDispatch -Ctx $script:TestCtx -Workflow 'container.yml' -Sha $global:RelSha -Inputs @("sha=$global:RelSha", 'push=true') -StepState (Get-ReleaseStepState -Ctx $script:TestCtx -Key 'image') 3>$null } | Should -Throw '*could be attached*'
            }
            $global:RelFake.Dispatches.Count | Should -Be 1
        }
        It 'D2 (t/946#36): a run whose name changes after creation (no run URL) is found once the name settles, within the re-attach window' {
            $global:RelFake.OnDispatch = {
                param($wf, $args2)
                New-RelRun -Id 272 -Workflow 'container.yml' -Title 'Container Image' -Status 'queued'
                New-RelRun -Id 273 -Workflow 'container.yml' -Title 'Container Image' -Status 'queued'
                New-RelOut -Out ''
            }
            # two unnamed dispatches are ambiguous (not attached by time); the name of ours settles late
            $global:RelFake.OnSleep = { if ($global:RelFake.Sleeps -ge 20) { $global:RelFake.Runs['272'].Run.display_title = "Container Image (sha-$global:RelSha) (push=true)" } }
            InModuleScope AITriad {
                (Invoke-ReleaseDispatch -Ctx $script:TestCtx -Workflow 'container.yml' -Sha $global:RelSha -Inputs @("sha=$global:RelSha", 'push=true') -StepState (Get-ReleaseStepState -Ctx $script:TestCtx -Key 'image') 3>$null).id | Should -Be 272
            }
            $global:RelFake.Dispatches.Count | Should -Be 1
        }
        # Wrong-run guards (t/974, Quality p/43#218): each unnamed run below must NOT be attached, so the dispatch stops as Transient.
        It 'D2 (t/946#36) wrong-run guard: the printed run is not attached when its event is not workflow_dispatch' {
            $global:RelFake.OnDispatch = {
                param($wf, $args2)
                New-RelRun -Id 280 -Workflow 'container.yml' -Title 'Container Image' -Status 'queued' -Event 'push'
                New-RelOut -Out "https://github.com/$global:RelRepo/actions/runs/280"
            }
            InModuleScope AITriad {
                { Invoke-ReleaseDispatch -Ctx $script:TestCtx -Workflow 'container.yml' -Sha $global:RelSha -Inputs @("sha=$global:RelSha", 'push=true') -StepState (Get-ReleaseStepState -Ctx $script:TestCtx -Key 'image') 3>$null } | Should -Throw '*could be attached*'
            }
            $global:RelFake.Dispatches.Count | Should -Be 1
        }
        It 'D2 (t/946#36) wrong-run guard: the printed run is not attached when another actor created it' {
            $global:RelFake.OnDispatch = {
                param($wf, $args2)
                New-RelRun -Id 281 -Workflow 'container.yml' -Title 'Container Image' -Status 'queued'
                $global:RelFake.Runs['281'].Run.actor.login = 'someone-else'
                New-RelOut -Out "https://github.com/$global:RelRepo/actions/runs/281"
            }
            InModuleScope AITriad {
                $script:TestCtx.Login = 'shared-fleet-login'
                { Invoke-ReleaseDispatch -Ctx $script:TestCtx -Workflow 'container.yml' -Sha $global:RelSha -Inputs @("sha=$global:RelSha", 'push=true') -StepState (Get-ReleaseStepState -Ctx $script:TestCtx -Key 'image') 3>$null } | Should -Throw '*could be attached*'
            }
            $global:RelFake.Dispatches.Count | Should -Be 1
        }
        It 'D2 (t/946#36) wrong-run guard: the printed run is not attached when it was created before the dispatch' {
            $global:RelFake.OnDispatch = {
                param($wf, $args2)
                New-RelRun -Id 282 -Workflow 'container.yml' -Title 'Container Image' -Status 'queued' -Created $global:RelFake.Now.AddMinutes(-10)
                New-RelOut -Out "https://github.com/$global:RelRepo/actions/runs/282"
            }
            InModuleScope AITriad {
                { Invoke-ReleaseDispatch -Ctx $script:TestCtx -Workflow 'container.yml' -Sha $global:RelSha -Inputs @("sha=$global:RelSha", 'push=true') -StepState (Get-ReleaseStepState -Ctx $script:TestCtx -Key 'image') 3>$null } | Should -Throw '*could be attached*'
            }
            $global:RelFake.Dispatches.Count | Should -Be 1
        }
        It 'D2 (t/946#36) wrong-run guard: the printed run is not attached when it has no created_at' {
            $global:RelFake.OnDispatch = {
                param($wf, $args2)
                New-RelRun -Id 283 -Workflow 'container.yml' -Title 'Container Image' -Status 'queued'
                $global:RelFake.Runs['283'].Run.PSObject.Properties.Remove('created_at')
                New-RelOut -Out "https://github.com/$global:RelRepo/actions/runs/283"
            }
            InModuleScope AITriad {
                { Invoke-ReleaseDispatch -Ctx $script:TestCtx -Workflow 'container.yml' -Sha $global:RelSha -Inputs @("sha=$global:RelSha", 'push=true') -StepState (Get-ReleaseStepState -Ctx $script:TestCtx -Key 'image') 3>$null } | Should -Throw '*could be attached*'
            }
            $global:RelFake.Dispatches.Count | Should -Be 1
        }
        It 'D2 (t/946#36) wrong-run guard: with no run URL, one unnamed run is not attached while another fresh dispatch is named for a different commit' {
            $global:RelFake.OnDispatch = {
                param($wf, $args2)
                New-RelRun -Id 284 -Workflow 'container.yml' -Title 'Container Image' -Status 'queued'
                New-RelRun -Id 285 -Workflow 'container.yml' -Title 'Container Image (sha-1111111111111111111111111111111111111111) (push=true)' -Status 'queued'
                New-RelOut -Out ''
            }
            InModuleScope AITriad {
                { Invoke-ReleaseDispatch -Ctx $script:TestCtx -Workflow 'container.yml' -Sha $global:RelSha -Inputs @("sha=$global:RelSha", 'push=true') -StepState (Get-ReleaseStepState -Ctx $script:TestCtx -Key 'image') 3>$null } | Should -Throw '*could be attached*'
            }
            $global:RelFake.Dispatches.Count | Should -Be 1
        }
        It 'D2 (t/946#36) wrong-run guard: with no run URL, two unnamed runs are ambiguous and neither is attached' {
            $global:RelFake.OnDispatch = {
                param($wf, $args2)
                New-RelRun -Id 286 -Workflow 'container.yml' -Title 'Container Image' -Status 'queued'
                New-RelRun -Id 287 -Workflow 'container.yml' -Title 'Container Image' -Status 'queued'
                New-RelOut -Out ''
            }
            InModuleScope AITriad {
                { Invoke-ReleaseDispatch -Ctx $script:TestCtx -Workflow 'container.yml' -Sha $global:RelSha -Inputs @("sha=$global:RelSha", 'push=true') -StepState (Get-ReleaseStepState -Ctx $script:TestCtx -Key 'image') 3>$null } | Should -Throw '*could be attached*'
            }
            $global:RelFake.Dispatches.Count | Should -Be 1
        }
        It 'D2 (t/946#36) wrong-run guard: re-attach does not adopt an older run of the same commit that predates the dispatch' {
            New-RelRun -Id 288 -Workflow 'container.yml' -Title "Container Image (sha-$global:RelSha) (push=true)" -Status 'completed' -Conclusion 'success' -Created $global:RelFake.Now.AddMinutes(-20)
            $global:RelFake.OnDispatch = { param($wf, $args2) New-RelOut -Out '' }
            InModuleScope AITriad {
                { Invoke-ReleaseDispatch -Ctx $script:TestCtx -Workflow 'container.yml' -Sha $global:RelSha -Inputs @("sha=$global:RelSha", 'push=true') -StepState (Get-ReleaseStepState -Ctx $script:TestCtx -Key 'image') 3>$null } | Should -Throw '*could be attached*'
            }
            $global:RelFake.Dispatches.Count | Should -Be 1
        }
        It 'D2 (t/946#36): one unnamed dispatch and no run URL is attached by dispatch time at the end of the window; two are not' {
            $global:RelFake.OnDispatch = {
                param($wf, $args2)
                New-RelRun -Id 274 -Workflow 'container.yml' -Title 'Container Image' -Status 'queued'
                New-RelOut -Out ''
            }
            InModuleScope AITriad {
                (Invoke-ReleaseDispatch -Ctx $script:TestCtx -Workflow 'container.yml' -Sha $global:RelSha -Inputs @("sha=$global:RelSha", 'push=true') -StepState (Get-ReleaseStepState -Ctx $script:TestCtx -Key 'image') 3>$null).id | Should -Be 274
            }
            $global:RelFake.Dispatches.Count | Should -Be 1
        }
    }

    Context '-Resume after a crash never dispatches twice' {
        It 'a recorded dispatch with no run ID is re-identified, not re-dispatched' {
            New-RelRun -Id 401 -Workflow 'container.yml' -Title "Container Image (sha-$global:RelSha) (push=true)" -Status 'completed' -Conclusion 'success' `
                -Jobs @((New-RelJob -Id 1 -Name 'ci-gate'), (New-RelJob -Id 2 -Name 'build-and-push'))
            $global:RelFake.OnSleep = { $global:RelFake.Tags["sha-$global:RelSha"] = 'sha256:def' }
            InModuleScope AITriad {
                $st = Get-ReleaseStepState -Ctx $script:TestCtx -Key 'image'
                $st['dispatchedAt'] = $global:RelFake.Now.AddMinutes(-1).ToString('o')
                $global:RelFake.Tags.Remove("sha-$global:RelSha")
                $st['runId'] = $null
                # The tag shows up once the run is re-attached (registry check after the run).
                $r = Invoke-ReleaseImageStep -Ctx $script:TestCtx -Sha $global:RelSha -StepState $st
                $r['BuildRunId'] | Should -Be '401'
            }
            $global:RelFake.Dispatches.Count | Should -Be 0
        }
        It 'a recorded run ID is re-attached' {
            New-RelRun -Id 402 -Workflow 'container.yml' -Title "Container Image (sha-$global:RelSha) (push=true)" -Status 'completed' -Conclusion 'success' `
                -Jobs @((New-RelJob -Id 1 -Name 'ci-gate'), (New-RelJob -Id 2 -Name 'build-and-push'))
            $global:RelFake.Tags["sha-$global:RelSha"] = 'sha256:abc'
            InModuleScope AITriad {
                $st = Get-ReleaseStepState -Ctx $script:TestCtx -Key 'image'
                $st['runId'] = '402'
                (Invoke-ReleaseImageStep -Ctx $script:TestCtx -Sha $global:RelSha -StepState $st)['BuildRunId'] | Should -Be '402'
            }
            $global:RelFake.Dispatches.Count | Should -Be 0
        }
        It 'a prod step with a recorded dispatch and no findable run stops instead of dispatching again' {
            InModuleScope AITriad {
                $st = Get-ReleaseStepState -Ctx $script:TestCtx -Key 'prod'
                $st['dispatchedAt'] = $global:RelFake.Now.AddMinutes(-3).ToString('o')
                { Invoke-ReleaseProdStep -Ctx $script:TestCtx -Sha $global:RelSha -PreflightData $null -StepState $st } | Should -Throw '*Never dispatch again blind*'
            }
            $global:RelFake.Dispatches.Count | Should -Be 0
        }
        It 'Get-ReleaseRunNameSha reads the real deploy-azure run name (comma before sha-), and only that shape (Deploy H and I root cause)' {
            InModuleScope AITriad {
                Get-ReleaseRunNameSha -Ctx $script:TestCtx -RunName 'Deploy to Azure (production, sha-E02DC99B2EEB4F3974C218158A6FC05F8BF4519E)' | Should -BeExactly 'e02dc99b2eeb4f3974c218158a6fc05f8bf4519e'
                # one anchor at a time, and no other environment name (Quality p/43#224)
                Get-ReleaseRunNameSha -Ctx $script:TestCtx -RunName 'X Deploy to Azure (production, sha-e02dc99b2eeb4f3974c218158a6fc05f8bf4519e)' | Should -BeNullOrEmpty -Because 'text before the name'
                Get-ReleaseRunNameSha -Ctx $script:TestCtx -RunName 'Deploy to Azure (production, sha-e02dc99b2eeb4f3974c218158a6fc05f8bf4519e) later' | Should -BeNullOrEmpty -Because 'text after the name'
                Get-ReleaseRunNameSha -Ctx $script:TestCtx -RunName 'Deploy to Azure (canary, sha-e02dc99b2eeb4f3974c218158a6fc05f8bf4519e)' | Should -BeNullOrEmpty -Because 'only production and staging are known environments'
                Test-ReleaseRunNameMatches -Ctx $script:TestCtx -RunName 'Deploy to Azure (production, sha-e02dc99b2eeb4f3974c218158a6fc05f8bf4519e)' -Sha 'e02dc99b2eeb4f3974c218158a6fc05f8bf4519e' -Workflow 'deploy-azure.yml' | Should -BeTrue
                # other arms: bare name, another commit, an unrelated title that merely contains the text, container form still works
                Get-ReleaseRunNameSha -Ctx $script:TestCtx -RunName 'Deploy to Azure' | Should -BeNullOrEmpty
                Get-ReleaseRunNameSha -Ctx $script:TestCtx -RunName 'Notes: Deploy to Azure (production, sha-e02dc99b2eeb4f3974c218158a6fc05f8bf4519e) later' | Should -BeNullOrEmpty
                Test-ReleaseRunNameMatches -Ctx $script:TestCtx -RunName 'Deploy to Azure (production, sha-1111111111111111111111111111111111111111)' -Sha 'e02dc99b2eeb4f3974c218158a6fc05f8bf4519e' -Workflow 'deploy-azure.yml' | Should -BeFalse
                Test-ReleaseRunNameMatches -Ctx $script:TestCtx -RunName 'Deploy to Azure (staging, sha-e02dc99b2eeb4f3974c218158a6fc05f8bf4519e)' -Sha 'e02dc99b2eeb4f3974c218158a6fc05f8bf4519e' -Workflow 'deploy-azure.yml' | Should -BeFalse -Because 'a staging run is not the production deploy'
                Get-ReleaseRunNameSha -Ctx $script:TestCtx -RunName 'Container Image (sha-e02dc99b2eeb4f3974c218158a6fc05f8bf4519e) (push=true)' | Should -Be 'e02dc99b2eeb4f3974c218158a6fc05f8bf4519e'
            }
        }
        It 'every run name GitHub really reports (captured with gh, tests/fixtures/release/run-names.json) parses to its commit, or to nothing when it carries none' {
            $fx = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'fixtures' 'release' 'run-names.json') | ConvertFrom-Json
            $checked = 0
            foreach ($wf in 'deploy-azure.yml', 'container.yml', 'deploy-staging.yml') {
                foreach ($row in $fx.$wf) {
                    $expected = if ($row.displayTitle -match 'sha-([0-9a-fA-F]{7,40})') { $Matches[1].ToLowerInvariant() } else { $null }
                    $got = InModuleScope AITriad -Parameters @{ T = $row.displayTitle } { param($T) Get-ReleaseRunNameSha -Ctx $script:TestCtx -RunName $T }
                    $got | Should -Be $expected -Because "$wf run name '$($row.displayTitle)'"
                    $checked++
                }
            }
            $checked | Should -BeGreaterThan 6
        }
        It 'the parser reads the run-name: template of each workflow as it is committed, so a template change fails here' {
            $root = Split-Path $PSScriptRoot -Parent
            $sha = 'e02dc99b2eeb4f3974c218158a6fc05f8bf4519e'
            $subst = @{ '${{ inputs.environment }}' = 'production'; '${{ inputs.sha }}' = $sha; '${{ inputs.sha || github.sha }}' = $sha
                '${{ github.event_name == ''push'' || format(''{0}'', inputs.push) == ''true'' }}' = 'true' }
            foreach ($wf in 'deploy-azure.yml', 'container.yml') {
                $line = @(Get-Content -LiteralPath (Join-Path $root '.github' 'workflows' $wf) | Where-Object { $_ -match '^run-name:' })
                $line.Count | Should -Be 1 -Because "$wf has one run-name:"
                $name = ($line[0] -replace '^run-name:\s*', '')
                foreach ($e in @([regex]::Matches($name, '\$\{\{.*?\}\}') | ForEach-Object Value)) {
                    $subst.ContainsKey($e) | Should -BeTrue -Because "$wf run-name uses an expression this test does not know: $e (update the parser and this map together)"
                    $name = $name.Replace($e, $subst[$e])
                }
                $got = InModuleScope AITriad -Parameters @{ T = $name } { param($T) Get-ReleaseRunNameSha -Ctx $script:TestCtx -RunName $T }
                $got | Should -Be $sha -Because "$wf renders '$name'"
            }
        }
        # Deploy H and Deploy I (t/946): a run attached by dispatch time is still named 'Deploy to Azure' when the prod step judges its name.
        It 'prod step: a run still named with the bare workflow name that settles to the RIGHT commit passes the name check' {
            New-RelRun -Id 600 -Workflow 'deploy-azure.yml' -Title 'Deploy to Azure' -Status 'queued'
            $global:RelFake.OnSleep = { if ($global:RelFake.Sleeps -ge 3) { $global:RelFake.Runs['600'].Run.display_title = "Deploy to Azure (production, sha-$global:RelSha)" } }
            Mock Wait-ReleaseRun -ModuleName AITriad { throw 'REACHED_WAIT' }
            InModuleScope AITriad {
                $st = Get-ReleaseStepState -Ctx $script:TestCtx -Key 'prod'; $st['runId'] = '600'
                { Invoke-ReleaseProdStep -Ctx $script:TestCtx -Sha $global:RelSha -PreflightData $null -StepState $st 3>$null } | Should -Throw '*REACHED_WAIT*'
            }
            $global:RelFake.Dispatches.Count | Should -Be 0
        }
        It 'prod step: a run that settles to a DIFFERENT commit stops (Unknown) before anything waits on it' {
            New-RelRun -Id 601 -Workflow 'deploy-azure.yml' -Title 'Deploy to Azure' -Status 'queued'
            $global:RelFake.OnSleep = { if ($global:RelFake.Sleeps -ge 3) { $global:RelFake.Runs['601'].Run.display_title = 'Deploy to Azure (production, sha-1111111111111111111111111111111111111111)' } }
            Mock Wait-ReleaseRun -ModuleName AITriad { throw 'REACHED_WAIT' }
            InModuleScope AITriad {
                $st = Get-ReleaseStepState -Ctx $script:TestCtx -Key 'prod'; $st['runId'] = '601'
                { Invoke-ReleaseProdStep -Ctx $script:TestCtx -Sha $global:RelSha -PreflightData $null -StepState $st 3>$null } | Should -Throw '*does not show sha-*'
            }
        }
        It 'prod step: a name that never settles within the bounded window stops (Unknown), after waiting, not at once' {
            New-RelRun -Id 602 -Workflow 'deploy-azure.yml' -Title 'Deploy to Azure' -Status 'queued'
            Mock Wait-ReleaseRun -ModuleName AITriad { throw 'REACHED_WAIT' }
            InModuleScope AITriad {
                $st = Get-ReleaseStepState -Ctx $script:TestCtx -Key 'prod'; $st['runId'] = '602'
                { Invoke-ReleaseProdStep -Ctx $script:TestCtx -Sha $global:RelSha -PreflightData $null -StepState $st 3>$null } | Should -Throw '*does not show sha-*'
            }
            $global:RelFake.Sleeps | Should -BeGreaterThan 5
        }
        It 'prod step (Deploy I path): dispatch attaches an unnamed run by time, its name settles later, and the step goes on to wait for it' {
            $global:RelFake.OnDispatch = {
                param($wf, $args2)
                New-RelRun -Id 603 -Workflow 'deploy-azure.yml' -Title 'Deploy to Azure' -Status 'queued'
                New-RelOut -Out "https://github.com/$global:RelRepo/actions/runs/603"
            }
            $global:RelFake.OnSleep = { if ($global:RelFake.Sleeps -ge 4 -and $global:RelFake.Runs.ContainsKey('603')) { $global:RelFake.Runs['603'].Run.display_title = "Deploy to Azure (production, sha-$global:RelSha)" } }
            Mock Wait-ReleaseRun -ModuleName AITriad { throw 'REACHED_WAIT' }
            InModuleScope AITriad {
                $script:TestCtx.Go = [pscustomobject]@{ ApprovedBy = 'PI'; Ref = "t/946#9 go sha $global:RelSha" }
                $st = Get-ReleaseStepState -Ctx $script:TestCtx -Key 'prod'
                { Invoke-ReleaseProdStep -Ctx $script:TestCtx -Sha $global:RelSha -PreflightData $null -StepState $st 3>$null } | Should -Throw '*REACHED_WAIT*'
            }
            $global:RelFake.Dispatches.Count | Should -Be 1
            # t/949: the production dispatch carries go_ref (the recorded go), which deploy-azure.yml's preflight now requires.
            $global:RelFake.Dispatches[0] | Should -Match "go_ref=t/946#9 go sha $global:RelSha"
        }
        It 'prod step (t/949#10 item 3): falling back to Ctx.Go.Ref logs a WARN saying it was taken and why' {
            $global:RelFake.OnDispatch = {
                param($wf, $args2)
                New-RelRun -Id 605 -Workflow 'deploy-azure.yml' -Title "Deploy to Azure (production, sha-$global:RelSha)" -Status 'queued'
                New-RelOut -Out "https://github.com/$global:RelRepo/actions/runs/605"
            }
            Mock Wait-ReleaseRun -ModuleName AITriad { throw 'REACHED_WAIT' }
            InModuleScope AITriad {
                $script:TestCtx.Go = [pscustomobject]@{ ApprovedBy = 'PI'; Ref = "t/946#9 go sha $global:RelSha" }
                $st = Get-ReleaseStepState -Ctx $script:TestCtx -Key 'prod'
                try { Invoke-ReleaseProdStep -Ctx $script:TestCtx -Sha $global:RelSha -PreflightData $null -StepState $st 3>$null } catch { }
                $w = @(Get-Content -LiteralPath $script:TestCtx.LogPath | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object { $_.event -eq 'go-ref-fallback' } | ForEach-Object { $_.detail })
                ($w -join ' ') | Should -Match 'no -GoRef was passed.*Ctx\.Go\.Ref.*Taken because'
            }
        }
        It 'prod step (t/949): the go to send comes from -GoRef when given, and with NO recorded go nothing is dispatched' {
            $global:RelFake.OnDispatch = {
                param($wf, $args2)
                New-RelRun -Id 604 -Workflow 'deploy-azure.yml' -Title "Deploy to Azure (production, sha-$global:RelSha)" -Status 'queued'
                New-RelOut -Out "https://github.com/$global:RelRepo/actions/runs/604"
            }
            Mock Wait-ReleaseRun -ModuleName AITriad { throw 'REACHED_WAIT' }
            $global:RelLastN = 1      # the go t/949#1 is the ticket's last write
            InModuleScope AITriad {
                $script:TestCtx.Go = [pscustomobject]@{ ApprovedBy = 'PI' }
                $st = Get-ReleaseStepState -Ctx $script:TestCtx -Key 'prod'
                { Invoke-ReleaseProdStep -Ctx $script:TestCtx -Sha $global:RelSha -PreflightData $null -StepState $st 3>$null } | Should -Throw '*no recorded go*'
            }
            $global:RelFake.Dispatches.Count | Should -Be 0 -Because 'a production dispatch the workflow would refuse is never sent'
            InModuleScope AITriad {
                $st = Get-ReleaseStepState -Ctx $script:TestCtx -Key 'prod'
                { Invoke-ReleaseProdStep -Ctx $script:TestCtx -Sha $global:RelSha -PreflightData $null -StepState $st -GoRef "t/949#1 sha $global:RelSha" 3>$null } | Should -Throw '*REACHED_WAIT*'
            }
            $global:RelFake.Dispatches.Count | Should -Be 1
            $global:RelFake.Dispatches[0] | Should -Match "go_ref=t/949#1 sha $global:RelSha"
        }
        It 'the state file is written after a transition and survives a reload' {
            InModuleScope AITriad {
                $st = Get-ReleaseStepState -Ctx $script:TestCtx -Key 'image'
                $st['runId'] = '999'
                Save-ReleaseState -Ctx $script:TestCtx
                (Read-ReleaseState -Path $script:TestCtx.StatePath)['steps']['image']['runId'] | Should -Be '999'
            }
        }
    }

    Context 'Stalls (§5) with an injected clock' {
        It 'S2/C6/B5: a hung build is cancelled, confirmed cancelled and re-run, at most twice, then Stalled' {
            New-RelRun -Id 500 -Workflow 'container.yml' -Title "Container Image (sha-$global:RelSha) (push=true)" -Status 'in_progress' `
                -Jobs @((New-RelJob -Id 1 -Name 'ci-gate'), (New-RelJob -Id 2 -Name 'build-and-push' -Status 'in_progress' -Steps @('Set up job', 'Build and push') -Current 1))
            $global:RelFake.OnRerun = { param($id) $global:RelFake.Runs[$id].Run.status = 'in_progress' }
            InModuleScope AITriad {
                $script:TestCtx.BudgetScale = 1
                $st = Get-ReleaseStepState -Ctx $script:TestCtx -Key 'image'
                { Wait-ReleaseRun -Ctx $script:TestCtx -RunId '500' -Workflow 'container.yml' -StepKey 'image' -Policy Idempotent -StepState $st } | Should -Throw '*hung*again*'
                $st['stallAttempts'] | Should -Be 2
            }
            $global:RelFake.Cancels.Count | Should -Be 2
            $global:RelFake.Reruns.Count | Should -Be 2
        }
        It 'S2 clean arm: a run that keeps making progress is never cancelled' {
            New-RelRun -Id 501 -Workflow 'container.yml' -Title 't' -Status 'in_progress' -Jobs @((New-RelJob -Id 1 -Name 'build-and-push' -Status 'in_progress' -Steps @('a', 'b', 'c', 'd') -Current 0))
            $global:RelFake.OnSleep = {
                $j = $global:RelFake.Runs['501'].Jobs[0]
                $next = @($j.steps | Where-Object status -ne 'completed') | Select-Object -First 1
                if ($next) { $next.status = 'completed'; $next.conclusion = 'success' }
                else { $global:RelFake.Runs['501'].Run.status = 'completed'; $global:RelFake.Runs['501'].Run.conclusion = 'success' }
            }
            InModuleScope AITriad {
                (Wait-ReleaseRun -Ctx $script:TestCtx -RunId '501' -Workflow 'container.yml' -StepKey 'image' -Policy Idempotent).Run.conclusion | Should -Be 'success'
            }
            $global:RelFake.Cancels.Count | Should -Be 0
        }
        It 'S3: a staging deploy hung DURING the traffic steps is never cancelled; it waits for the job timeout, then Stalled' {
            New-RelRun -Id 510 -Workflow 'deploy-staging.yml' -Title 'Auto-Deploy to Staging' -Status 'in_progress' -Event 'workflow_run' `
                -Jobs @((New-RelJob -Id 1 -Name 'deploy-staging' -Status 'in_progress' -Steps @('Smoke test new revision (pre-traffic gate)', 'Promote traffic to new revision', 'Post-deploy verification') -Current 1))
            InModuleScope AITriad {
                { Wait-ReleaseRun -Ctx $script:TestCtx -RunId '510' -Workflow 'deploy-staging.yml' -StepKey 'staging' -Policy Staging -StepState (Get-ReleaseStepState -Ctx $script:TestCtx -Key 'staging') } | Should -Throw '*hard budget*'
            }
            $global:RelFake.Cancels.Count | Should -Be 0
        }
        It 'S3: a staging deploy hung BEFORE the traffic steps is cancelled and re-run once' {
            New-RelRun -Id 511 -Workflow 'deploy-staging.yml' -Title 'Auto-Deploy to Staging' -Status 'in_progress' -Event 'workflow_run' `
                -Jobs @((New-RelJob -Id 1 -Name 'deploy-staging' -Status 'in_progress' -Steps @('Smoke test new revision (pre-traffic gate)', 'Promote traffic to new revision') -Current 0))
            InModuleScope AITriad {
                { Wait-ReleaseRun -Ctx $script:TestCtx -RunId '511' -Workflow 'deploy-staging.yml' -StepKey 'staging' -Policy Staging -StepState (Get-ReleaseStepState -Ctx $script:TestCtx -Key 'staging') } | Should -Throw
            }
            $global:RelFake.Cancels.Count | Should -Be 1
            $global:RelFake.Reruns.Count | Should -Be 1
        }
        It 'S4: a hung prod deploy is NEVER cancelled, whatever the step' {
            New-RelRun -Id 520 -Workflow 'deploy-azure.yml' -Title "Deploy to Azure (production, sha-$global:RelSha)" -Status 'in_progress' `
                -Jobs @((New-RelJob -Id 1 -Name 'deploy' -Status 'in_progress' -Steps @('Deploy Bicep template', 'Shift traffic to new revision') -Current 0))
            InModuleScope AITriad {
                { Wait-ReleaseRun -Ctx $script:TestCtx -RunId '520' -Workflow 'deploy-azure.yml' -StepKey 'prod' -Policy Production -StepState (Get-ReleaseStepState -Ctx $script:TestCtx -Key 'prod') 3>$null } | Should -Throw '*hard budget*'
            }
            $global:RelFake.Cancels.Count | Should -Be 0
            $global:RelFake.Reruns.Count | Should -Be 0
        }
        It 'S1: queued with zero jobs running org-wide extends once, then fails Stalled naming the outage' {
            New-RelRun -Id 530 -Workflow 'container.yml' -Title 't' -Status 'queued'
            $global:RelFake.OrgRunning = 0
            InModuleScope AITriad {
                { Wait-ReleaseRun -Ctx $script:TestCtx -RunId '530' -Workflow 'container.yml' -StepKey 'image' -Policy Idempotent 3>$null } | Should -Throw '*0 jobs are running anywhere in the org*'
            }
            $global:RelFake.Cancels.Count | Should -Be 0
        }
        It 'S1: queued while others run is a concurrency wait (kept waiting), not an outage' {
            New-RelRun -Id 531 -Workflow 'container.yml' -Title 't' -Status 'queued'
            $global:RelFake.OrgRunning = 5
            $global:RelFake.OnSleep = { if ($global:RelFake.Sleeps -gt 20) { $global:RelFake.Runs['531'].Run.status = 'completed'; $global:RelFake.Runs['531'].Run.conclusion = 'success' } }
            InModuleScope AITriad {
                (Wait-ReleaseRun -Ctx $script:TestCtx -RunId '531' -Workflow 'container.yml' -StepKey 'image' -Policy Idempotent).Run.conclusion | Should -Be 'success'
            }
        }
        It 'L5: a long gap between polls (laptop asleep) is not counted as no progress' {
            New-RelRun -Id 540 -Workflow 'container.yml' -Title 't' -Status 'in_progress' -Jobs @((New-RelJob -Id 1 -Name 'build-and-push' -Status 'in_progress' -Steps @('a', 'b') -Current 0))
            $global:RelFake.OnSleep = {
                if ($global:RelFake.Sleeps -eq 1) { $global:RelFake.Now = $global:RelFake.Now.AddMinutes(40) }   # the machine slept
                if ($global:RelFake.Sleeps -eq 3) { $global:RelFake.Runs['540'].Run.status = 'completed'; $global:RelFake.Runs['540'].Run.conclusion = 'success' }
            }
            InModuleScope AITriad {
                (Wait-ReleaseRun -Ctx $script:TestCtx -RunId '540' -Workflow 'container.yml' -StepKey 'image' -Policy Idempotent 3>$null).Run.conclusion | Should -Be 'success'
            }
            $global:RelFake.Cancels.Count | Should -Be 0
        }
        It 'T3: the staging step waiting for a prod deploy is a known long step, polled slowly and not cancelled' {
            InModuleScope AITriad {
                Test-ReleaseLongStep -Ctx $script:TestCtx -StepName 'Wait for a concurrent prod deploy to finish (t/4194 SO C1)' | Should -BeTrue
                Get-ReleaseStepNoProgressSec -Ctx $script:TestCtx -Workflow 'deploy-staging.yml' -Job 'deploy-staging' -StepName 'Wait for a concurrent prod deploy to finish (t/4194 SO C1)' -DefaultSec 60 | Should -BeGreaterOrEqual 2700
            }
        }
    }

    Context 'Rate limits and transient failures (G1, G4, G5, G7)' {
        It 'G1: a rate-limited read waits for a reset inside the budget, then succeeds' {
            $reset = [DateTimeOffset]::new($global:RelFake.Now).AddMinutes(5).ToUnixTimeSeconds()
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'api -i repos/.*/commits/main$'; Do = {
                        if (-not $global:RelFake.PSObject.Properties['Hit']) { $global:RelFake | Add-Member Hit 1; return (New-RelApi -Status 403 -Body @{ message = 'API rate limit exceeded' } -Headers @{ 'X-Ratelimit-Remaining' = '0'; 'X-Ratelimit-Reset' = "$reset" }) }
                        New-RelApi -Body @{ sha = $global:RelSha } } })
            $global:RelFake.RateLimit = [pscustomobject]@{ rate = @{ limit = 5000; used = 5000; remaining = 0; reset = $reset }; resources = @{ graphql = @{ limit = 5000; used = 0; remaining = 5000; reset = $reset } } }
            InModuleScope AITriad { Resolve-ReleaseSha -Ctx $script:TestCtx -Ref 'main' | Should -Be $global:RelSha }
            $global:RelFake.Sleeps | Should -Be 1
        }
        It 'G1: a reset beyond the budget stops RateLimited with the retry-after time' {
            $reset = [DateTimeOffset]::new($global:RelFake.Now).AddMinutes(50).ToUnixTimeSeconds()
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'api -i repos/.*/commits/main$'; Do = { New-RelApi -Status 403 -Body @{ message = 'API rate limit exceeded' } -Headers @{ 'X-Ratelimit-Remaining' = '0'; 'X-Ratelimit-Reset' = "$reset" } } })
            $global:RelFake.RateLimit = [pscustomobject]@{ rate = @{ limit = 5000; used = 5000; remaining = 0; reset = $reset }; resources = @{ graphql = @{ limit = 5000; used = 0; remaining = 5000; reset = $reset } } }
            InModuleScope AITriad {
                try { Resolve-ReleaseSha -Ctx $script:TestCtx -Ref 'main'; throw 'expected a stop' }
                catch {
                    $i = Get-ReleaseStopInfo -ErrorRecord $_
                    $i.ReleaseClass | Should -Be 'RateLimited'
                    $i.RetryAfter | Should -Not -BeNullOrEmpty
                }
            }
        }
        It 'G4: a 500 on a read is retried with backoff, then succeeds' {
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'api -i repos/.*/commits/main$'; Do = {
                        $global:RelFake.Sleeps -ge 2 ? (New-RelApi -Body @{ sha = $global:RelSha }) : (New-RelApi -Status 500 -Body @{ message = 'Server Error' }) } })
            InModuleScope AITriad { Resolve-ReleaseSha -Ctx $script:TestCtx -Ref 'main' | Should -Be $global:RelSha }
            $global:RelFake.Sleeps | Should -Be 2
        }
        It 'G4: a write is never retried by the transport' {
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = '-X POST'; Do = { New-RelApi -Status 502 -Body @{ message = 'Bad Gateway' } } })
            InModuleScope AITriad { { Invoke-ReleaseGhApi -Ctx $script:TestCtx -Path 'repos/x/y/dispatches' -Method POST } | Should -Throw }
            @($global:RelFake.Calls | Where-Object { $_.Args -match '-X POST' }).Count | Should -Be 1
        }
        It 'G5: follows the Link header to page 2 (the ci-gate check-run on page 2, t/78)' {
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'check-runs\?check_name=ci-gate&per_page=100$'; Do = {
                        New-RelApi -Body @{ check_runs = @(@{ name = 'other' }) } -Headers @{ Link = '<https://api.github.com/repos/x/y/commits/s/check-runs?check_name=ci-gate&per_page=100&page=2>; rel="next"' } } })
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'page=2$'; Do = { New-RelApi -Body @{ check_runs = @(@{ name = 'ci-gate'; status = 'completed'; conclusion = 'success' }) } } })
            InModuleScope AITriad {
                $all = Invoke-ReleaseGhApiPaged -Ctx $script:TestCtx -Path 'repos/x/y/commits/s/check-runs?check_name=ci-gate&per_page=100' -ItemsProperty 'check_runs'
                @($all | Where-Object name -eq 'ci-gate').Count | Should -Be 1
            }
        }
        It 'G7: one jobs call per poll, and active polls are 15 s apart' {
            New-RelRun -Id 600 -Workflow 'container.yml' -Title 't' -Status 'in_progress' -Jobs @((New-RelJob -Id 1 -Name 'build-and-push' -Status 'in_progress' -Steps @('a', 'b') -Current 0))
            $global:RelFake.OnSleep = { if ($global:RelFake.Sleeps -ge 3) { $global:RelFake.Runs['600'].Run.status = 'completed'; $global:RelFake.Runs['600'].Run.conclusion = 'success' } }
            InModuleScope AITriad { $null = Wait-ReleaseRun -Ctx $script:TestCtx -RunId '600' -Workflow 'container.yml' -StepKey 'image' -Policy Idempotent }
            $jobsCalls = @($global:RelFake.Calls | Where-Object { $_.Args -match 'runs/600/jobs' }).Count
            $jobsCalls | Should -Be 4   # 4 polls (3 sleeps), one jobs call each
            Should -Invoke Start-ReleaseSleep -ModuleName AITriad -ParameterFilter { $Seconds -eq 15 } -Times 3 -Exactly
        }
    }

    Context 'CI (C1, C2)' {
        BeforeEach {
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'commits\?sha='; Do = { New-RelApi -Body @(@{ sha = $global:RelSha }) } })
        }
        It 'C1: ci-gate green passes even when the overall CI run concluded failure (advisory job)' {
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'ci.yml/runs\?head_sha'; Do = { New-RelApi -Body @{ workflow_runs = @(@{ id = 700; event = 'push'; head_branch = 'main'; status = 'completed'; conclusion = 'failure' }) } } })
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'check-runs\?check_name=ci-gate'; Do = { New-RelApi -Body @{ check_runs = @(@{ name = 'ci-gate'; status = 'completed'; conclusion = 'success'; started_at = '2026-12-01T10:00:00Z'; details_url = "https://github.com/x/actions/runs/700/job/1" }) } } })
            New-RelRun -Id 700 -Workflow 'ci.yml' -Title 'CI' -Status 'completed' -Conclusion 'failure' -Event 'push' -Jobs @((New-RelJob -Id 1 -Name 'test-container'), (New-RelJob -Id 2 -Name 'complexity-tickets' -Conclusion 'failure'))
            InModuleScope AITriad { (Get-ReleaseCiState -Ctx $script:TestCtx -Sha $global:RelSha).Verdict | Should -Be 'Pass' }
        }
        It 'C2: a newer pull_request run never counts; with no trusted run the verdict is None' {
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'ci.yml/runs\?head_sha'; Do = { New-RelApi -Body @{ workflow_runs = @(@{ id = 710; event = 'pull_request'; head_branch = 'feature'; status = 'completed'; conclusion = 'success' }) } } })
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'check-runs\?check_name=ci-gate'; Do = { New-RelApi -Body @{ check_runs = @(@{ name = 'ci-gate'; status = 'completed'; conclusion = 'success'; started_at = '2026-12-01T10:00:00Z'; details_url = "https://github.com/x/actions/runs/710/job/1" }) } } })
            InModuleScope AITriad { (Get-ReleaseCiState -Ctx $script:TestCtx -Sha $global:RelSha).Verdict | Should -Be 'None' }
        }
        It 't/974 item 3: C3 (no CI on the tip, docs-only since the judged ancestor) warns that it judged the ancestor; a tip with its own CI does not' {
            $anc = ('f2' * 20)
            $global:RelAnc = $anc
            $global:RelFake.Handlers.Insert(0, [pscustomobject]@{ Name = 'gh'; Pattern = 'commits\?sha='; Do = { New-RelApi -Body @(@{ sha = $global:RelSha }, @{ sha = $global:RelAnc }) } })
            $global:RelFake.Handlers.Insert(0, [pscustomobject]@{ Name = 'gh'; Pattern = 'compare/'; Do = { New-RelApi -Body @{ status = 'ahead'; ahead_by = 1; behind_by = 0; files = @(@{ filename = 'docs/notes.md' }); commits = @() } } })
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'ci.yml/runs\?head_sha=(\w+)'; Do = { param($a, $m) if ($m[1] -eq $global:RelAnc) { New-RelApi -Body @{ workflow_runs = @(@{ id = 730; event = 'push'; head_branch = 'main'; status = 'completed'; conclusion = 'success' }) } } else { New-RelApi -Body @{ workflow_runs = @() } } } })
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'check-runs\?check_name=ci-gate'; Do = { New-RelApi -Body @{ check_runs = @(@{ name = 'ci-gate'; status = 'completed'; conclusion = 'success'; started_at = '2026-12-01T10:00:00Z'; details_url = 'https://github.com/x/actions/runs/730/job/1' }) } } })
            New-RelRun -Id 730 -Workflow 'ci.yml' -Title 'CI' -Status 'completed' -Conclusion 'success' -Event 'push' -Jobs @((New-RelJob -Id 1 -Name 'test-container'))
            InModuleScope AITriad {
                $out = @(Get-ReleaseCiState -Ctx $script:TestCtx -Sha $global:RelSha 3>&1)
                $w = @($out | Where-Object { $_ -is [System.Management.Automation.WarningRecord] })
                ($w.Message -join ' ') | Should -Match 'docs-only .*\(C3\)'
                @($out | Where-Object { $_ -isnot [System.Management.Automation.WarningRecord] })[0].JudgedSha | Should -Be $global:RelAnc
            }
        }
        It 't/1687: a compare capped at 300 files that local git completed is still a docs-only walk (C3 resolves the ancestor)' {
            $anc = ('f2' * 20)
            $global:RelFake.LocalDiffFiles = @(1..420 | ForEach-Object { "docs/page$_.md" })
            $global:RelAnc = $anc
            $global:RelFake.Handlers.Insert(0, [pscustomobject]@{ Name = 'gh'; Pattern = 'commits\?sha='; Do = { New-RelApi -Body @(@{ sha = $global:RelSha }, @{ sha = $global:RelAnc }) } })
            $global:RelFake.Handlers.Insert(0, [pscustomobject]@{ Name = 'gh'; Pattern = 'compare/'; Do = { New-RelApi -Body @{ status = 'ahead'; ahead_by = 1; behind_by = 0; files = @(1..300 | ForEach-Object { @{ filename = "docs/page$_.md" } }); commits = @() } } })
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'ci.yml/runs\?head_sha=(\w+)'; Do = { param($a, $m) if ($m[1] -eq $global:RelAnc) { New-RelApi -Body @{ workflow_runs = @(@{ id = 730; event = 'push'; head_branch = 'main'; status = 'completed'; conclusion = 'success' }) } } else { New-RelApi -Body @{ workflow_runs = @() } } } })
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'check-runs\?check_name=ci-gate'; Do = { New-RelApi -Body @{ check_runs = @(@{ name = 'ci-gate'; status = 'completed'; conclusion = 'success'; started_at = '2026-12-01T10:00:00Z'; details_url = 'https://github.com/x/actions/runs/730/job/1' }) } } })
            New-RelRun -Id 730 -Workflow 'ci.yml' -Title 'CI' -Status 'completed' -Conclusion 'success' -Event 'push' -Jobs @((New-RelJob -Id 1 -Name 'test-container'))
            InModuleScope AITriad {
                $out = @(Get-ReleaseCiState -Ctx $script:TestCtx -Sha $global:RelSha 3>&1)
                $v = @($out | Where-Object { $_ -isnot [System.Management.Automation.WarningRecord] })[0]
                $v.JudgedSha | Should -Be $global:RelAnc
                $v.Verdict | Should -Be 'Pass'      # a None verdict also names the ancestor as JudgedSha, so the verdict is what proves the walk went on
            }
        }
        It 't/1738: an empty compare list although the head is ahead (not capped), with a failed local git listing, cannot prove docs-only (fail closed, Verdict None)' {
            $anc = ('f2' * 20)
            $global:RelFake.LocalDiffFiles = $null
            $global:RelAnc = $anc
            $global:RelFake.Handlers.Insert(0, [pscustomobject]@{ Name = 'gh'; Pattern = 'commits\?sha='; Do = { New-RelApi -Body @(@{ sha = $global:RelSha }, @{ sha = $global:RelAnc }) } })
            $global:RelFake.Handlers.Insert(0, [pscustomobject]@{ Name = 'gh'; Pattern = 'compare/'; Do = { New-RelApi -Body @{ status = 'ahead'; ahead_by = 1; behind_by = 0; files = @(); commits = @() } } })
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'ci.yml/runs\?head_sha=(\w+)'; Do = { param($a, $m) if ($m[1] -eq $global:RelAnc) { New-RelApi -Body @{ workflow_runs = @(@{ id = 730; event = 'push'; head_branch = 'main'; status = 'completed'; conclusion = 'success' }) } } else { New-RelApi -Body @{ workflow_runs = @() } } } })
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'check-runs\?check_name=ci-gate'; Do = { New-RelApi -Body @{ check_runs = @(@{ name = 'ci-gate'; status = 'completed'; conclusion = 'success'; started_at = '2026-12-01T10:00:00Z'; details_url = 'https://github.com/x/actions/runs/730/job/1' }) } } })
            New-RelRun -Id 730 -Workflow 'ci.yml' -Title 'CI' -Status 'completed' -Conclusion 'success' -Event 'push' -Jobs @((New-RelJob -Id 1 -Name 'test-container'))
            InModuleScope AITriad {
                $out = @(Get-ReleaseCiState -Ctx $script:TestCtx -Sha $global:RelSha 3>&1)
                $v = @($out | Where-Object { $_ -isnot [System.Management.Automation.WarningRecord] })[0]
                $v.Verdict | Should -Be 'None'
                $v.Reason | Should -Match 'no readable file list'
            }
        }
        It 't/1687: a compare capped at 300 files with a failed local git listing cannot prove docs-only (fail closed, Verdict None)' {
            $anc = ('f2' * 20)
            $global:RelFake.LocalDiffFiles = $null
            $global:RelAnc = $anc
            $global:RelFake.Handlers.Insert(0, [pscustomobject]@{ Name = 'gh'; Pattern = 'commits\?sha='; Do = { New-RelApi -Body @(@{ sha = $global:RelSha }, @{ sha = $global:RelAnc }) } })
            $global:RelFake.Handlers.Insert(0, [pscustomobject]@{ Name = 'gh'; Pattern = 'compare/'; Do = { New-RelApi -Body @{ status = 'ahead'; ahead_by = 1; behind_by = 0; files = @(1..300 | ForEach-Object { @{ filename = "docs/page$_.md" } }); commits = @() } } })
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'ci.yml/runs\?head_sha=(\w+)'; Do = { param($a, $m) if ($m[1] -eq $global:RelAnc) { New-RelApi -Body @{ workflow_runs = @(@{ id = 730; event = 'push'; head_branch = 'main'; status = 'completed'; conclusion = 'success' }) } } else { New-RelApi -Body @{ workflow_runs = @() } } } })
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'check-runs\?check_name=ci-gate'; Do = { New-RelApi -Body @{ check_runs = @(@{ name = 'ci-gate'; status = 'completed'; conclusion = 'success'; started_at = '2026-12-01T10:00:00Z'; details_url = 'https://github.com/x/actions/runs/730/job/1' }) } } })
            New-RelRun -Id 730 -Workflow 'ci.yml' -Title 'CI' -Status 'completed' -Conclusion 'success' -Event 'push' -Jobs @((New-RelJob -Id 1 -Name 'test-container'))
            InModuleScope AITriad {
                $out = @(Get-ReleaseCiState -Ctx $script:TestCtx -Sha $global:RelSha 3>&1)
                $v = @($out | Where-Object { $_ -isnot [System.Management.Automation.WarningRecord] })[0]
                $v.Verdict | Should -Be 'None'
                $v.Reason | Should -Match 'lists 300 files'
            }
        }
        It 't/974 item 3: C3 clean arm: a tip that has its own CI run takes no fallback and prints no C3 warning' {
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'ci.yml/runs\?head_sha'; Do = { New-RelApi -Body @{ workflow_runs = @(@{ id = 731; event = 'push'; head_branch = 'main'; status = 'completed'; conclusion = 'success' }) } } })
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'check-runs\?check_name=ci-gate'; Do = { New-RelApi -Body @{ check_runs = @(@{ name = 'ci-gate'; status = 'completed'; conclusion = 'success'; started_at = '2026-12-01T10:00:00Z'; details_url = 'https://github.com/x/actions/runs/731/job/1' }) } } })
            New-RelRun -Id 731 -Workflow 'ci.yml' -Title 'CI' -Status 'completed' -Conclusion 'success' -Event 'push' -Jobs @((New-RelJob -Id 1 -Name 'test-container'))
            InModuleScope AITriad {
                $out = @(Get-ReleaseCiState -Ctx $script:TestCtx -Sha $global:RelSha 3>&1)
                @($out | Where-Object { $_ -is [System.Management.Automation.WarningRecord] }).Count | Should -Be 0
                @($out | Where-Object { $_ -isnot [System.Management.Automation.WarningRecord] })[0].Verdict | Should -Be 'Pass'
            }
        }
        It 'C7: a real ci-gate failure stops Precondition and is not re-run' {
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'ci.yml/runs\?head_sha'; Do = { New-RelApi -Body @{ workflow_runs = @(@{ id = 720; event = 'push'; head_branch = 'main'; status = 'completed'; conclusion = 'failure' }) } } })
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'check-runs\?check_name=ci-gate'; Do = { New-RelApi -Body @{ check_runs = @(@{ name = 'ci-gate'; status = 'completed'; conclusion = 'failure'; started_at = '2026-12-01T10:00:00Z'; details_url = "https://github.com/x/actions/runs/720/job/1" }) } } })
            New-RelRun -Id 720 -Workflow 'ci.yml' -Title 'CI' -Status 'completed' -Conclusion 'failure' -Event 'push' -Jobs @((New-RelJob -Id 1 -Name 'test-powershell' -Conclusion 'failure' -Steps @('Run Pester')))
            $global:RelFake.FailedLog = "test-powershell`tRun Pester`tExpected 1 but got 2"
            InModuleScope AITriad {
                $script:TestCtx.KnownFlaky = @(@{ id = 'hf'; job = 'test-electron'; step = ''; pattern = 'huggingface'; evidence = 'x' })
                { Invoke-ReleaseCiStep -Ctx $script:TestCtx -Sha $global:RelSha -StepState (Get-ReleaseStepState -Ctx $script:TestCtx -Key 'ci') } | Should -Throw '*never re-run automatically*'
            }
            $global:RelFake.Reruns.Count | Should -Be 0
        }
    }

    Context 'Registry, staging and production checks' {
        It 'B3: a green build whose tag stays 404 is a WorkflowBug after the propagation window' {
            InModuleScope AITriad { { Wait-ReleaseImageTag -Ctx $script:TestCtx -Sha $global:RelSha -RunId '1' 3>$null } | Should -Throw '*still 404*' }
            $global:RelFake.Sleeps | Should -BeGreaterThan 1
        }
        It 'B3 clean arm: a tag that appears after a short propagation delay is accepted' {
            $global:RelFake.OnSleep = { $global:RelFake.Tags["sha-$global:RelSha"] = 'sha256:late' }
            InModuleScope AITriad { Wait-ReleaseImageTag -Ctx $script:TestCtx -Sha $global:RelSha -RunId '1' 3>$null | Should -Be 'sha256:late' }
        }
        It 'G6: the image check uses the anonymous GHCR token, never the packages API' {
            InModuleScope AITriad { $null = Get-ReleaseImageDigest -Ctx $script:TestCtx -Tag "sha-$global:RelSha" }
            @($global:RelFake.Http | Where-Object { $_ -match 'ghcr.io/token' }).Count | Should -Be 1
            @($global:RelFake.Calls | Where-Object { $_.Args -match '/packages/' }).Count | Should -Be 0
        }
        It 't/974 A: a GHCR token timeout is retried with a WARN and then succeeds (no stop)' {
            $global:RelTokenCalls = 0
            $global:RelFake.HttpHandlers.Add([pscustomobject]@{ Pattern = 'ghcr\.io/token'; Do = {
                        $global:RelTokenCalls++
                        if ($global:RelTokenCalls -le 2) { return [pscustomobject]@{ StatusCode = 0; Headers = @{}; Content = ''; Error = 'The request was canceled due to the configured HttpClient.Timeout of 20 seconds elapsing.'; DurationMs = 20000 } }
                        $null } })
            $global:RelFake.Tags["sha-$global:RelSha"] = 'sha256:abc'
            InModuleScope AITriad { Get-ReleaseImageDigest -Ctx $script:TestCtx -Tag "sha-$global:RelSha" 3>$null | Should -Be 'sha256:abc' }
            $global:RelTokenCalls | Should -Be 3
            $log = @(Get-Content -LiteralPath (Join-Path $global:RelTmp 'log.jsonl') | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object { $_.event -eq 'G4' })
            $log.Count | Should -Be 2
        }
        It 't/974 A: repeated GHCR token timeouts stop as Transient after the bound, never as a precondition' {
            $global:RelTokenCalls = 0
            $global:RelFake.HttpHandlers.Add([pscustomobject]@{ Pattern = 'ghcr\.io/token'; Do = {
                        $global:RelTokenCalls++
                        [pscustomobject]@{ StatusCode = 0; Headers = @{}; Content = ''; Error = 'HttpClient.Timeout of 20 seconds elapsing'; DurationMs = 20000 } } })
            $info = InModuleScope AITriad {
                try { $null = Get-ReleaseImageDigest -Ctx $script:TestCtx -Tag "sha-$global:RelSha" 3>$null; $null }
                catch { Get-ReleaseStopInfo -ErrorRecord $_ }
            }
            $info.ReleaseClass | Should -Be 'Transient'
            $info.Problem | Should -Match 'after retries'
            $global:RelTokenCalls | Should -Be 4
        }
        It 't/974 A: a 404 is not retried (the clean arm: a real answer is judged at once)' {
            $global:RelTokenCalls = 0
            $global:RelFake.HttpHandlers.Add([pscustomobject]@{ Pattern = 'ghcr\.io/token'; Do = { $global:RelTokenCalls++; $null } })
            InModuleScope AITriad { Get-ReleaseImageDigest -Ctx $script:TestCtx -Tag 'no-such-tag' 3>$null | Should -BeNullOrEmpty }
            $global:RelTokenCalls | Should -Be 1
        }
        It 't/974 A (Quality mutant): a 502 from the token endpoint and from the manifest HEAD is retried, then succeeds, and the manifest call count is exact' {
            $global:RelTokenCalls = 0; $global:RelManifestCalls = 0
            $global:RelFake.HttpHandlers.Add([pscustomobject]@{ Pattern = 'ghcr\.io/token'; Do = { $global:RelTokenCalls++; if ($global:RelTokenCalls -eq 1) { return [pscustomobject]@{ StatusCode = 502; Headers = @{}; Content = ''; Error = 'Bad Gateway'; DurationMs = 5 } }; $null } })
            $global:RelFake.HttpHandlers.Add([pscustomobject]@{ Pattern = '/manifests/'; Do = { $global:RelManifestCalls++; if ($global:RelManifestCalls -eq 1) { return [pscustomobject]@{ StatusCode = 503; Headers = @{}; Content = ''; Error = 'Service Unavailable'; DurationMs = 5 } }; $null } })
            $global:RelFake.Tags["sha-$global:RelSha"] = 'sha256:abc'
            InModuleScope AITriad { Get-ReleaseImageDigest -Ctx $script:TestCtx -Tag "sha-$global:RelSha" 3>$null | Should -Be 'sha256:abc' }
            $global:RelTokenCalls | Should -Be 2
            $global:RelManifestCalls | Should -Be 2
        }
        It 't/974 A (Quality mutant): a 404 on the manifest is judged at once (exactly one manifest call)' {
            $global:RelManifestCalls = 0
            $global:RelFake.HttpHandlers.Add([pscustomobject]@{ Pattern = '/manifests/'; Do = { $global:RelManifestCalls++; $null } })
            InModuleScope AITriad { Get-ReleaseImageDigest -Ctx $script:TestCtx -Tag 'no-such-tag' 3>$null | Should -BeNullOrEmpty }
            $global:RelManifestCalls | Should -Be 1
        }
        It 't/974 A (Quality gaps 2, 3, 5): the manifest HEAD stop after retries is Transient row G4; every retry WARNs; the back-off grows by try' {
            $global:RelManifestCalls = 0
            $global:RelFake.HttpHandlers.Add([pscustomobject]@{ Pattern = '/manifests/'; Do = { $global:RelManifestCalls++; [pscustomobject]@{ StatusCode = 502; Headers = @{}; Content = ''; Error = 'Bad Gateway'; DurationMs = 5 } } })
            $global:RelFake.Sleeps = 0; $t0 = $global:RelFake.Now
            $info = InModuleScope AITriad { try { $null = Get-ReleaseImageDigest -Ctx $script:TestCtx -Tag "sha-$global:RelSha" 3>$null; $null } catch { Get-ReleaseStopInfo -ErrorRecord $_ } }
            $info.ReleaseClass | Should -Be 'Transient'
            $info.RowId | Should -Be 'G4'
            $info.Problem | Should -Match 'manifest HEAD'
            $global:RelManifestCalls | Should -Be 4
            $log = @(Get-Content -LiteralPath (Join-Path $global:RelTmp 'log.jsonl') | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object { $_.event -eq 'G4' })
            $log.Count | Should -Be 3
            @($log | Where-Object { $_.class -ne 'Transient' }).Count | Should -Be 0
            # back-off 3 s, 6 s, 9 s (the default 3 s x try), on the injected clock
            ($global:RelFake.Now - $t0).TotalSeconds | Should -Be 18
        }
        It 't/974 B: a multi-line UNKNOWN row is parsed with its reason and named in the stop message; a clean two-row PASS still passes' {
            InModuleScope AITriad {
                Mock Invoke-ReleaseCommand {
                    [pscustomobject]@{ ExitCode = 1; StdOut = "## Route check`n| check | status | detail |`n|---|---|---|`n| branch-policy | **PASS** | ok |`n| ci | **UNKNOWN** | cannot verify CI: rate limited`nretry after 18:10Z |`n| what-if | **UNKNOWN** | skipped (-SkipWhatIf) |`n"; StdErr = ''; TimedOut = $false }
                }
                $rc = Invoke-ReleaseRouteCheck -Ctx $script:TestCtx -Sha $global:RelSha
                $rc.Passed | Should -BeFalse
                $ci = $rc.Rows | Where-Object Check -eq 'ci'
                $ci.Status | Should -Be 'UNKNOWN'
                $ci.Detail | Should -Be 'cannot verify CI: rate limited retry after 18:10Z'
                $ci.Detail | Should -Match 'rate limited'
                $ci.Detail | Should -Match 'retry after 18:10Z'
                @($rc.Rows).Count | Should -Be 3
                Mock Invoke-ReleaseCommand {
                    [pscustomobject]@{ ExitCode = 1; StdOut = "| branch-policy | **PASS** | ok |`n| ci | **PASS** | green |`n| what-if | **UNKNOWN** | skipped (-SkipWhatIf) |"; StdErr = ''; TimedOut = $false }
                }
                (Invoke-ReleaseRouteCheck -Ctx $script:TestCtx -Sha $global:RelSha).Passed | Should -BeTrue
            }
        }
        It 'T1: the staging run is matched by the gate log''s built SHA, not by head_sha' {
            New-RelRun -Id 800 -Workflow 'deploy-staging.yml' -Title 'Auto-Deploy to Staging' -Status 'completed' -Conclusion 'success' -Event 'workflow_run' -Jobs @((New-RelJob -Id 81 -Name 'gate'))
            New-RelRun -Id 801 -Workflow 'deploy-staging.yml' -Title 'Auto-Deploy to Staging' -Status 'completed' -Conclusion 'success' -Event 'workflow_run' -Jobs @((New-RelJob -Id 82 -Name 'gate')) -Created $global:RelFake.Now.AddSeconds(30)
            $global:RelFake.Runs['800'].Run.head_sha = $global:RelSha   # the decoy has our SHA as head_sha
            $global:RelFake.JobLogs['81'] = "Built commit (from run name): 1111111111111111111111111111111111111111`ngate: proceeding -- x"
            $global:RelFake.JobLogs['82'] = "Built commit (from run name): $global:RelSha`ngate: proceeding -- forward"
            InModuleScope AITriad { (Find-ReleaseStagingRun -Ctx $script:TestCtx -Sha $global:RelSha -After $global:RelFake.Now.AddMinutes(-1) -Once).Run.id | Should -Be 801 }
        }
        It 'P13: a missing known-good tag refuses the prod preflight' {
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'compare/'; Do = { New-RelApi -Body @{ status = 'ahead'; ahead_by = 1; behind_by = 0; files = @(); commits = @() } } })
            InModuleScope AITriad {
                $script:TestCtx.StagingEvidence = [pscustomobject]@{ RunId = '1'; Smoke = '33/33'; BuildSha = $global:RelSha; ReadyZ = '200 ready' }
                { Invoke-ReleaseProdPreflightStep -Ctx $script:TestCtx -Sha $global:RelSha } | Should -Throw "*'known-good' tag does not exist*"
            }
            $global:RelFake.Dispatches.Count | Should -Be 0
        }
        It 'P9: a failed soak announced as a COMMENT on an existing prod-soak-alert issue is still found' {
            $global:RelFake.SoakIssues = @(@{ number = 42; created_at = '2026-11-20T00:00:00Z'; html_url = 'u'; title = 'old' })
            $global:RelFake.SoakComments = @(@{ created_at = $global:RelFake.Now.AddMinutes(5).ToString('o'); html_url = 'c' })
            InModuleScope AITriad { (Get-ReleaseSoakAlert -Ctx $script:TestCtx -Since $global:RelFake.Now).Kind | Should -Be 'new comment' }
        }
        It 'P9 clean arm: an old issue with no new comment is not a soak failure' {
            $global:RelFake.SoakIssues = @(@{ number = 42; created_at = '2026-11-20T00:00:00Z'; html_url = 'u'; title = 'old' })
            InModuleScope AITriad { Get-ReleaseSoakAlert -Ctx $script:TestCtx -Since $global:RelFake.Now | Should -BeNullOrEmpty }
        }
        It 'L2: an expired az token stops Precondition before an Azure read' {
            $global:RelFake.AzExpiry = $global:RelFake.Now.AddMinutes(-1).ToLocalTime()
            InModuleScope AITriad { { Assert-ReleaseAzToken -Ctx $script:TestCtx } | Should -Throw '*expired*' }
        }
        It 'L2 clean arm: a token valid for hours passes without a warning' {
            InModuleScope AITriad { { Assert-ReleaseAzToken -Ctx $script:TestCtx 3>$null } | Should -Not -Throw }
        }
    }

    Context 'Production go (§2.3)' {
        BeforeEach {
            InModuleScope AITriad { $script:TestCtx.StagingEvidence = [pscustomobject]@{ RunId = '1'; Smoke = '33/33'; BuildSha = $global:RelSha; ReadyZ = '200 ready' } }
        }
        It 'non-interactive without -ApprovedBy is refused' {
            Mock Test-ReleaseInteractiveHost -ModuleName AITriad { $false }
            InModuleScope AITriad {
                $script:TestCtx.BoundConfirm = $false
                { Confirm-ReleaseProductionGo -Ctx $script:TestCtx -Sha $global:RelSha -ProdSha $global:RelOld -GoRef "t/946#9 sha $global:RelSha" } | Should -Throw '*-ApprovedBy*'
            }
        }
        It 'non-interactive with -Confirm:$false and -ApprovedBy records the go' {
            Mock Test-ReleaseInteractiveHost -ModuleName AITriad { $false }
            InModuleScope AITriad {
                $script:TestCtx.BoundConfirm = $false
                $g = Confirm-ReleaseProductionGo -Ctx $script:TestCtx -Sha $global:RelSha -ProdSha $global:RelOld -ApprovedBy 'PI' -GoRef "t/946#9 sha $global:RelSha"
                $g.ApprovedBy | Should -Be 'PI'
                $g.Ref | Should -Match $global:RelSha
                $script:TestCtx.State['go']['sha'] | Should -Be $global:RelSha
            }
        }
        It '-Force without -ApprovedBy still prompts (Force never records a go by itself)' {
            Mock Test-ReleaseInteractiveHost -ModuleName AITriad { $true }
            Mock Write-Host -ModuleName AITriad { }
            $global:RelFake.ShouldContinue = $false
            InModuleScope AITriad { { Confirm-ReleaseProductionGo -Ctx $script:TestCtx -Sha $global:RelSha -ProdSha $global:RelOld -GoRef "t/946#9 sha $global:RelSha" -Force } | Should -Throw '*declined*' }
        }
        # t/1722 (D-92): the production go is the TL's now; the wording says so and NO check changed.
        It 't/1722: the non-interactive refusal and its next step name the TL''s go (PI delegation D-92), and still ask for -Confirm:$false with -ApprovedBy' {
            Mock Test-ReleaseInteractiveHost -ModuleName AITriad { $false }
            InModuleScope AITriad {
                $script:TestCtx.BoundConfirm = $null
                $e = try { Confirm-ReleaseProductionGo -Ctx $script:TestCtx -Sha $global:RelSha -ProdSha $global:RelOld -GoRef "t/946#9 sha $global:RelSha"; $null } catch { $_ }
                $e | Should -Not -BeNullOrEmpty -Because 'the call must be refused'
                $e.Exception.Message | Should -BeLike "*the TL's go (PI delegation D-92) on the exact SHA*"
                $e.Exception.Message | Should -BeLike '*-Confirm:$false together with -ApprovedBy*'
                $e.Exception.Message | Should -Not -BeLike "*the PI's go*"
            }
        }
        It 't/1722: -Confirm:$false without -ApprovedBy is refused and says who the name is for: whoever gave the go, the TL (PI delegation D-92)' {
            Mock Test-ReleaseInteractiveHost -ModuleName AITriad { $true }
            InModuleScope AITriad {
                $script:TestCtx.BoundConfirm = $false
                $e = try { Confirm-ReleaseProductionGo -Ctx $script:TestCtx -Sha $global:RelSha -ProdSha $global:RelOld -GoRef "t/946#9 sha $global:RelSha"; $null } catch { $_ }
                $e | Should -Not -BeNullOrEmpty -Because 'the call must be refused'
                $e.Exception.Message | Should -BeLike '*-ApprovedBy <name of whoever gave the go: the TL (PI delegation D-92)>*'
            }
        }
        It 't/1722: -ApprovedBy is NOT validated against any name: the TL, the PI and an arbitrary name are all recorded as given (the check is that a name is given)' {
            Mock Test-ReleaseInteractiveHost -ModuleName AITriad { $false }
            InModuleScope AITriad {
                $script:TestCtx.BoundConfirm = $false
                foreach ($who in 'Tech Lead', 'PI', 'someone else') {
                    $g = Confirm-ReleaseProductionGo -Ctx $script:TestCtx -Sha $global:RelSha -ProdSha $global:RelOld -ApprovedBy $who -GoRef "t/946#9 sha $global:RelSha"
                    $g.ApprovedBy | Should -Be $who
                }
            }
        }
        It 't/1722: the go ref is still a RECORD that must name the SHA and start with t/N#M: a missing one, one with no SHA, another SHA, and text not starting with t/N#M are each refused, and the next step names the TL''s go' {
            InModuleScope AITriad {
                $bad = @($null, 't/946#9 no sha here', "t/946#9 sha $('b' * 40)", "go sha $global:RelSha", "sha $global:RelSha t/946#9")
                foreach ($g in $bad) {
                    $e = try { Test-ReleaseGoRef -Ctx $script:TestCtx -Sha $global:RelSha -GoRef $g; $null } catch { $_ }
                    $e | Should -Not -BeNullOrEmpty -Because "the go '$g' must be refused"
                    $e.Exception.Message | Should -BeLike "*Get the TL's go (PI delegation D-92) on this exact SHA*"
                }
                { Test-ReleaseGoRef -Ctx $script:TestCtx -Sha $global:RelSha -GoRef "t/946#9 sha $global:RelSha" } | Should -Not -Throw
            }
        }
        It 't/1722: no production go text in the cmdlet help or the stop messages still says the PI gives the go' {
            $root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
            foreach ($rel in 'scripts/AITriad/Private/TaxEditorRelease/Release.Production.ps1', 'scripts/AITriad/Public/Deploy-TaxEditorRelease.ps1') {
                $text = Get-Content -Raw -LiteralPath (Join-Path $root $rel)
                $text | Should -Not -Match "the PI(''|')s go" -Because "$rel must say the TL's go (PI delegation D-92)"
                $text | Should -Not -Match 'the PI who gave the go' -Because $rel
                $text | Should -Match 'PI delegation D-92' -Because $rel
            }
        }
    }

    Context 'Gates (PI: slimmed t/948)' {
        BeforeEach {
            $global:RelTip = ('a1' * 20)
            $global:RelProd = $global:RelOld
        }
        It 'tooling tree: at the fetched origin/main tip and clean passes; behind, dirty or an unfetchable remote each refuse' {
            InModuleScope AITriad { { Test-ReleaseToolingTree -Ctx $script:TestCtx } | Should -Not -Throw; $script:TestCtx.ToolingSha | Should -Be ('c' * 40) }
            $global:RelFake.ToolingHead = ('d' * 40)
            InModuleScope AITriad { { Test-ReleaseToolingTree -Ctx $script:TestCtx } | Should -Throw '*not at origin/main*' }
            $global:RelFake.ToolingHead = ('c' * 40); $global:RelFake.ToolingDirty = ' M scripts/AITriad/Public/X.ps1'
            InModuleScope AITriad { { Test-ReleaseToolingTree -Ctx $script:TestCtx } | Should -Throw '*uncommitted changes*' }
            $global:RelFake.ToolingDirty = ''; $global:RelFake.ToolingFetchExit = 1
            InModuleScope AITriad { { Test-ReleaseToolingTree -Ctx $script:TestCtx } | Should -Throw '*fetch origin main failed*' }
        }
        It 'tooling tree: the module must come from the tree being checked (a stale module run from a clean directory is refused)' {
            InModuleScope AITriad {
                # pass arm: the module's own tree is RepoRoot (the default test context)
                { Test-ReleaseToolingTree -Ctx $script:TestCtx } | Should -Not -Throw
                # refuse arm: the checked tree (RepoRoot, e.g. via AI_TRIAD_CODE_ROOT or the cwd) is a different, clean tree
                $script:TestCtx.RepoRoot = Join-Path ([System.IO.Path]::GetTempPath()) 'some-other-clean-tree'
                { Test-ReleaseToolingTree -Ctx $script:TestCtx } | Should -Throw '*was loaded from*'
                # and it is the module's tree that is named, so the operator knows which one to fix
                $err = try { Test-ReleaseToolingTree -Ctx $script:TestCtx } catch { "$_" }
                $err | Should -Match ([regex]::Escape([System.IO.Path]::GetFullPath((Join-Path $script:ModuleRoot '..' '..')).TrimEnd([char]92, '/')))
            }
        }
        It 'verdict: a clean PASS clears; every contract violation refuses (two-armed)' {
            InModuleScope AITriad {
                $now = [datetime]::new(2026, 12, 1, 12, 0, 0, [DateTimeKind]::Utc)
                $good = { [pscustomobject]@{ schemaVersion = 1; kind = 'bicep-whatif-verdict'; sha = $global:RelSha; controlSha = $global:RelOld; generatedAt = '2026-12-01T11:00:00Z'; verdict = 'PASS'; mode = 'live'; deletes = @(); unintended = @(); keyVaultTouched = $false } }
                Get-ReleaseVerdictProblem -Verdict (& $good) -Sha $global:RelSha -ProdSha $global:RelOld -Now $now | Should -BeNullOrEmpty
                $cases = @(
                    @{ N = 'other sha'; M = { $v = & $good; $v.sha = ('b' * 40); $v }; P = 'not for' }
                    @{ N = 'prod moved'; M = { $v = & $good; $v.controlSha = ('b' * 40); $v }; P = 'stale' }
                    @{ N = 'STOP'; M = { $v = & $good; $v.verdict = 'STOP'; $v }; P = 'not PASS' }
                    @{ N = 'delete under PASS'; M = { $v = & $good; $v.deletes = @('x'); $v }; P = 'delete' }
                    @{ N = 'unintended under PASS'; M = { $v = & $good; $v.unintended = @('x'); $v }; P = 'unintended' }
                    @{ N = 'key vault'; M = { $v = & $good; $v.keyVaultTouched = $true; $v }; P = 'Key Vault' }
                    @{ N = 'older than 24h'; M = { $v = & $good; $v.generatedAt = '2026-11-30T11:00:00Z'; $v }; P = 'hours old' }
                    @{ N = 'future-dated'; M = { $v = & $good; $v.generatedAt = '2026-12-01T12:10:00Z'; $v }; P = 'future' }
                    @{ N = 'schema 2'; M = { $v = & $good; $v.schemaVersion = 2; $v }; P = 'schemaVersion' }
                    @{ N = 'wrong kind'; M = { $v = & $good; $v.kind = 'other'; $v }; P = 'kind' }
                    @{ N = 'offline mode (P1)'; M = { $v = & $good; $v.mode = 'offline'; $v }; P = 'only mode ''live''' }
                    @{ N = 'no mode (P1)'; M = { $v = & $good; $v.PSObject.Properties.Remove('mode'); $v }; P = 'no ''mode'' field' }
                    @{ N = 'missing field'; M = { $v = & $good; $v.PSObject.Properties.Remove('unintended'); $v }; P = 'no ''unintended''' }
                )
                foreach ($c in $cases) {
                    $p = Get-ReleaseVerdictProblem -Verdict (& $c.M) -Sha $global:RelSha -ProdSha $global:RelOld -Now $now
                    $p | Should -Match $c.P -Because $c.N
                }
                # boundary clean arms: 23 h old and 4 min in the future are accepted
                $v = & $good; $v.generatedAt = '2026-11-30T13:00:00Z'
                Get-ReleaseVerdictProblem -Verdict $v -Sha $global:RelSha -ProdSha $global:RelOld -Now $now | Should -BeNullOrEmpty
                $v.generatedAt = '2026-12-01T12:04:00Z'
                Get-ReleaseVerdictProblem -Verdict $v -Sha $global:RelSha -ProdSha $global:RelOld -Now $now | Should -BeNullOrEmpty
            }
        }
        Context 'infrastructure gate' {
            BeforeEach {
                $script:vp = Join-Path $global:RelTmp 'whatif.json'
                $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'compare/'; Do = { New-RelApi -Body @{ status = 'ahead'; ahead_by = 1; behind_by = 0; files = @(@{ filename = $global:RelInfraFile }); commits = @() } } })
                $global:RelInfraFile = 'deploy/azure/main.bicep'
                $verdict = @{ schemaVersion = 1; kind = 'bicep-whatif-verdict'; sha = $global:RelSha; controlSha = $global:RelOld; generatedAt = $global:RelFake.Now.AddHours(-1).ToString('o'); author = 'agent'; verdict = 'PASS'; mode = 'live'; deletes = @(); unintended = @(); keyVaultTouched = $false }
                $verdict | ConvertTo-Json | Set-Content -LiteralPath $script:vp
            }
            It 'no change under deploy/ or .github/: no verdict is needed and none is read' {
                $global:RelInfraFile = 'src/app.ts'
                Remove-Item $script:vp
                InModuleScope AITriad {
                    $g = Invoke-ReleaseInfraGate -Ctx $script:TestCtx -Sha $global:RelSha -ProdSha $global:RelOld -VerdictPath (Join-Path $global:RelTmp 'whatif.json')
                    $g.Required | Should -BeFalse
                    $g.Result | Should -Be 'no infra change'
                }
            }
            It 'infra changed and a clean verdict exists: PASS is recorded with its generatedAt' {
                InModuleScope AITriad {
                    $g = Invoke-ReleaseInfraGate -Ctx $script:TestCtx -Sha $global:RelSha -ProdSha $global:RelOld -VerdictPath (Join-Path $global:RelTmp 'whatif.json')
                    $g.Required | Should -BeTrue
                    $g.Result | Should -Be 'PASS'
                    $g.Author | Should -Be 'agent'
                }
            }
            It 'infra changed and no verdict: refused (fails closed), naming DeployAzure' {
                Remove-Item $script:vp
                InModuleScope AITriad { { Invoke-ReleaseInfraGate -Ctx $script:TestCtx -Sha $global:RelSha -ProdSha $global:RelOld -VerdictPath (Join-Path $global:RelTmp 'whatif.json') } | Should -Throw '*none exists*' }
            }
            It 'a verdict made against a prod that has since moved is stale and refused' {
                InModuleScope AITriad { { Invoke-ReleaseInfraGate -Ctx $script:TestCtx -Sha $global:RelSha -ProdSha ('e' * 40) -VerdictPath (Join-Path $global:RelTmp 'whatif.json') } | Should -Throw '*stale*' }
            }
            It 'an unreadable verdict is refused' {
                Set-Content -LiteralPath $script:vp -Value '{not json'
                InModuleScope AITriad { { Invoke-ReleaseInfraGate -Ctx $script:TestCtx -Sha $global:RelSha -ProdSha $global:RelOld -VerdictPath (Join-Path $global:RelTmp 'whatif.json') } | Should -Throw '*cannot be read*' }
            }
            It 'a verdict path inside any git working tree is refused even when the verdict is clean' {
                $global:RelFake.VerdictInRepo = $true
                InModuleScope AITriad { { Invoke-ReleaseInfraGate -Ctx $script:TestCtx -Sha $global:RelSha -ProdSha $global:RelOld -VerdictPath (Join-Path $global:RelTmp 'whatif.json') } | Should -Throw '*inside a git working tree*' }
            }
            It 'the default path is outside every repo: LocalApplicationData/AITriad/deploy-verdicts/whatif-SHA.json' {
                InModuleScope AITriad {
                    $p = Get-ReleaseVerdictPath -Sha $global:RelSha
                    $p | Should -BeLike "*AITriad*deploy-verdicts*whatif-$($global:RelSha).json"
                    $p | Should -Not -BeLike "$((Get-CodeRoot))*"
                }
            }
        }
        It 'go: a ref that names the exact 40-hex SHA is accepted; none, abbreviated, another SHA or an extra SHA is refused' {
            InModuleScope AITriad {
                { Test-ReleaseGoRef -Ctx $script:TestCtx -Sha $global:RelSha -GoRef "t/946#9 go sha $($global:RelSha)" } | Should -Not -Throw
                # t/949: the SAME rule as deploy-azure.yml's preflight: it must START with t/N#M and carry the lower-case sha, so old-style go text is refused here, not at dispatch
                { Test-ReleaseGoRef -Ctx $script:TestCtx -Sha $global:RelSha -GoRef "ping p/9#1 go sha $($global:RelSha)" } | Should -Throw '*would be refused by the deploy workflow*start with the ticket comment*'
                { Test-ReleaseGoRef -Ctx $script:TestCtx -Sha $global:RelSha -GoRef "go sha $($global:RelSha)" } | Should -Throw '*t/N#M*'
                { Test-ReleaseGoRef -Ctx $script:TestCtx -Sha $global:RelSha -GoRef "t/946#9 go sha $($global:RelSha.ToUpper())" } | Should -Throw '*would be refused by the deploy workflow*'
                { Test-ReleaseGoRef -Ctx $script:TestCtx -Sha $global:RelSha } | Should -Throw '*none was given*'
                { Test-ReleaseGoRef -Ctx $script:TestCtx -Sha $global:RelSha -GoRef 't/946#9' } | Should -Throw '*does not name a full 40-character SHA*'
                { Test-ReleaseGoRef -Ctx $script:TestCtx -Sha $global:RelSha -GoRef "t/946#9 sha $($global:RelSha.Substring(0, 12))" } | Should -Throw '*does not name a full 40-character SHA*'
                { Test-ReleaseGoRef -Ctx $script:TestCtx -Sha $global:RelSha -GoRef "go sha $($global:RelOld)" } | Should -Throw '*never carries over*'
                { Test-ReleaseGoRef -Ctx $script:TestCtx -Sha $global:RelSha -GoRef "go $($global:RelOld) and $($global:RelSha)" } | Should -Throw '*never carries over*'
            }
        }
        Context 'the production go comment is verified through the tickets app (t/1727)' {
            BeforeEach { $global:RelGo = "t/1727#5 production go $($global:RelSha)"; $global:RelLastN = 5 }
            It 'a valid go (Tech Lead, same sha, production, fresh) passes and the log names ids only' {
                Mock Write-ReleaseLog -ModuleName AITriad { }
                InModuleScope AITriad { { Confirm-ReleaseGoComment -Ctx $script:TestCtx -Sha $global:RelSha -GoRef $global:RelGo } | Should -Not -Throw }
                Should -Invoke Write-ReleaseLog -ModuleName AITriad -Times 1 -Exactly -ParameterFilter { $EventName -eq 'go-verified' -and $Detail -match 't/1727#5' -and $Detail -match $global:RelTl -and $Detail -notmatch 'approved by TL' }
            }
            It 'a go_ref that is not t/N#M first is refused (nothing to read)' {
                InModuleScope AITriad { { Confirm-ReleaseGoComment -Ctx $script:TestCtx -Sha $global:RelSha -GoRef "go sha $($global:RelSha)" } | Should -Throw '*no comment to verify*' }
            }
            It 'a missing comment is refused' {
                $global:RelTickets = { param($Arguments) @{ id = $Arguments.id; thread = @() } }
                InModuleScope AITriad { { Confirm-ReleaseGoComment -Ctx $script:TestCtx -Sha $global:RelSha -GoRef $global:RelGo } | Should -Throw '*does not exist*' }
            }
            It 'a comment by someone other than the Tech Lead is refused' {
                $global:RelTl = 'd5e8998c-084e-4e10-85d5-04e7fa7ee3af'
                $global:RelTickets = { param($Arguments) @{ id = $Arguments.id; thread = @(@{ id = "$($Arguments.id)#5"; author = @{ id = 'd5e8998c-084e-4e10-85d5-04e7fa7ee3af' }; body = "production go $($global:RelSha)"; createdAt = $global:RelFake.Now.ToString('o') }) } }
                InModuleScope AITriad { { Confirm-ReleaseGoComment -Ctx $script:TestCtx -Sha $global:RelSha -GoRef $global:RelGo } | Should -Throw '*not by the Tech Lead*' }
            }
            It 'a comment that names a different sha is refused, and so is one that names the right sha plus another' {
                $global:RelTickets = { param($Arguments) @{ id = $Arguments.id; thread = @(@{ id = "$($Arguments.id)#5"; author = @{ id = $global:RelTl }; body = "production go $($global:RelOld)"; createdAt = $global:RelFake.Now.ToString('o') }) } }
                InModuleScope AITriad { { Confirm-ReleaseGoComment -Ctx $script:TestCtx -Sha $global:RelSha -GoRef $global:RelGo } | Should -Throw '*does not name the release sha*' }
                $global:RelTickets = { param($Arguments) @{ id = $Arguments.id; thread = @(@{ id = "$($Arguments.id)#5"; author = @{ id = $global:RelTl }; body = "production go $($global:RelSha) and $($global:RelOld)"; createdAt = $global:RelFake.Now.ToString('o') }) } }
                InModuleScope AITriad { { Confirm-ReleaseGoComment -Ctx $script:TestCtx -Sha $global:RelSha -GoRef $global:RelGo } | Should -Throw '*another full sha*' }
            }
            It 'a stale comment (older than the window) is refused, a 2 h old one is refused inside a 1 h window and kept inside the default' {
                $global:RelTickets = { param($Arguments) @{ id = $Arguments.id; thread = @(@{ id = "$($Arguments.id)#5"; author = @{ id = $global:RelTl }; body = "production go $($global:RelSha)"; createdAt = $global:RelFake.Now.AddHours(-25).ToString('o') }) } }
                InModuleScope AITriad { { Confirm-ReleaseGoComment -Ctx $script:TestCtx -Sha $global:RelSha -GoRef $global:RelGo } | Should -Throw '*h old*' }
                $global:RelTickets = { param($Arguments) @{ id = $Arguments.id; thread = @(@{ id = "$($Arguments.id)#5"; author = @{ id = $global:RelTl }; body = "production go $($global:RelSha)"; createdAt = $global:RelFake.Now.AddHours(-2).ToString('o') }) } }
                InModuleScope AITriad { { Confirm-ReleaseGoComment -Ctx $script:TestCtx -Sha $global:RelSha -GoRef $global:RelGo -MaxAgeHours 1 } | Should -Throw '*h old*' }
                InModuleScope AITriad { { Confirm-ReleaseGoComment -Ctx $script:TestCtx -Sha $global:RelSha -GoRef $global:RelGo } | Should -Not -Throw }
            }
            It 'a comment with no readable time, or one dated in the future, is refused (freshness cannot be judged)' {
                $global:RelTickets = { param($Arguments) @{ id = $Arguments.id; thread = @(@{ id = "$($Arguments.id)#5"; author = @{ id = $global:RelTl }; body = "production go $($global:RelSha)" }) } }
                InModuleScope AITriad { { Confirm-ReleaseGoComment -Ctx $script:TestCtx -Sha $global:RelSha -GoRef $global:RelGo } | Should -Throw '*no readable time*' }
                $global:RelTickets = { param($Arguments) @{ id = $Arguments.id; thread = @(@{ id = "$($Arguments.id)#5"; author = @{ id = $global:RelTl }; body = "production go $($global:RelSha)"; createdAt = $global:RelFake.Now.AddHours(2).ToString('o') }) } }
                InModuleScope AITriad { { Confirm-ReleaseGoComment -Ctx $script:TestCtx -Sha $global:RelSha -GoRef $global:RelGo } | Should -Throw '*dated in the future*' }
            }
            It 'an empty author list in the policy is refused by its own check, not left to the author comparison' {
                Mock Get-ReleasePolicyRequired -ModuleName AITriad -ParameterFilter { $Name -eq 'goAuthorCollaboratorIds' } { @() }
                InModuleScope AITriad { { Confirm-ReleaseGoComment -Ctx $script:TestCtx -Sha $global:RelSha -GoRef $global:RelGo } | Should -Throw '*goAuthorCollaboratorIds is empty*' }
                Should -Invoke Invoke-ReleaseTicketsApp -ModuleName AITriad -Times 0 -Exactly
            }
            It 'a go forged for the Tech Lead by another session is refused: the ticket was last written by someone else (updatedBy), whatever the comment author says' {
                $global:RelTickets = { param($Arguments) @{ id = $Arguments.id; updatedBy = @{ id = 'd5e8998c-084e-4e10-85d5-04e7fa7ee3af' }; lastChange = @{ kind = 'comment'; ref = "$($Arguments.id)#5" }
                    thread = @(@{ id = "$($Arguments.id)#5"; author = @{ id = $global:RelTl }; body = "production go $($global:RelSha)"; createdAt = $global:RelFake.Now.ToString('o') }) } }
                InModuleScope AITriad { { Confirm-ReleaseGoComment -Ctx $script:TestCtx -Sha $global:RelSha -GoRef $global:RelGo } | Should -Throw '*not the latest write*Re-post the go, then dispatch at once*' }
            }
            It 'a go that is not the last write on its ticket (a later comment or another kind of change) is refused with the re-post instruction' {
                $global:RelLastN = 6
                InModuleScope AITriad { { Confirm-ReleaseGoComment -Ctx $script:TestCtx -Sha $global:RelSha -GoRef $global:RelGo } | Should -Throw '*not the latest write*Re-post the go*' }
                $global:RelLastN = 5
                $global:RelTickets = { param($Arguments) @{ id = $Arguments.id; lastChange = @{ kind = 'status'; ref = "$($Arguments.id)#5" }
                    thread = @(@{ id = "$($Arguments.id)#5"; author = @{ id = $global:RelTl }; body = "production go $($global:RelSha)"; createdAt = $global:RelFake.Now.ToString('o') }) } }
                InModuleScope AITriad { { Confirm-ReleaseGoComment -Ctx $script:TestCtx -Sha $global:RelSha -GoRef $global:RelGo } | Should -Throw '*not the latest write*' }
            }
            It '-MaxAgeHours may only lower the 24 h ceiling: 48 is refused, 1 is honoured' {
                InModuleScope AITriad { { Confirm-ReleaseGoComment -Ctx $script:TestCtx -Sha $global:RelSha -GoRef $global:RelGo -MaxAgeHours 48 } | Should -Throw '*above the 24 h ceiling*' }
                $global:RelTickets = { param($Arguments) @{ id = $Arguments.id; thread = @(@{ id = "$($Arguments.id)#5"; author = @{ id = $global:RelTl }; body = "production go $($global:RelSha)"; createdAt = $global:RelFake.Now.AddHours(-2).ToString('o') }) } }
                InModuleScope AITriad { { Confirm-ReleaseGoComment -Ctx $script:TestCtx -Sha $global:RelSha -GoRef $global:RelGo -MaxAgeHours 1 } | Should -Throw '*h old*' }
                InModuleScope AITriad { { Confirm-ReleaseGoComment -Ctx $script:TestCtx -Sha $global:RelSha -GoRef $global:RelGo -MaxAgeHours 24 } | Should -Not -Throw }
            }
            It 'the ticket read goes to the local daemon only: a non-loopback daemon URL is refused before any request, loopback forms pass' {
                InModuleScope AITriad {
                    foreach ($u in 'http://evil.example:7420', 'https://127.0.0.1:7420', 'http://127.0.0.1.evil.example', 'ftp://localhost', 'not a url', 'http://10.0.0.5:7420') {
                        { Assert-ReleaseLoopbackDaemonUrl -Url $u } | Should -Throw '*not a loopback http URL*'
                    }
                    foreach ($u in 'http://127.0.0.1:7420', 'http://localhost:7420', 'http://[::1]:7420') { { Assert-ReleaseLoopbackDaemonUrl -Url $u } | Should -Not -Throw }
                }
                (Get-Content -Raw (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Private' 'TaxEditorRelease' 'Release.Production.ps1')) | Should -Match 'Assert-ReleaseLoopbackDaemonUrl -Url \$base'
            }
            It 'a body that says production go but also no-go, do not deploy or on hold is refused' {
                $global:RelTickets = { param($Arguments) @{ id = $Arguments.id; thread = @(@{ id = "$($Arguments.id)#5"; author = @{ id = $global:RelTl }; body = "production go $($global:RelSha)? No: do not deploy, on hold"; createdAt = $global:RelFake.Now.ToString('o') }) } }
                InModuleScope AITriad { { Confirm-ReleaseGoComment -Ctx $script:TestCtx -Sha $global:RelSha -GoRef $global:RelGo } | Should -Throw '*not a go for production*' }
            }
            It 'the named comment is the one verified, wherever it sits in the thread: a valid go #5 after a bad #1 passes, a bad #5 after a valid #1 is refused' {
                $tl = { param($n, $body) @{ id = "t/1727#$n"; author = @{ id = $global:RelTl }; body = $body; createdAt = $global:RelFake.Now.ToString('o') } }
                $global:RelTickets = { param($Arguments) @{ id = $Arguments.id; thread = @((& $tl 1 'staging go, nothing to see'), (& $tl 5 "production go $($global:RelSha)")) } }
                InModuleScope AITriad { { Confirm-ReleaseGoComment -Ctx $script:TestCtx -Sha $global:RelSha -GoRef $global:RelGo } | Should -Not -Throw }
                $global:RelTickets = { param($Arguments) @{ id = $Arguments.id; thread = @((& $tl 1 "production go $($global:RelSha)"), (& $tl 5 'staging go, nothing to see')) } }
                InModuleScope AITriad { { Confirm-ReleaseGoComment -Ctx $script:TestCtx -Sha $global:RelSha -GoRef $global:RelGo } | Should -Throw '*does not name the release sha*' }
            }
            It 'the 5-minute clock skew: a go 2 minutes old and one 3 minutes in the future pass, one 6 minutes in the future is refused' {
                foreach ($c in @(@{ Min = -2; Ok = $true }, @{ Min = 3; Ok = $true }, @{ Min = 6; Ok = $false })) {
                    $global:RelSkew = $c.Min
                    $global:RelTickets = { param($Arguments) @{ id = $Arguments.id; thread = @(@{ id = "$($Arguments.id)#5"; author = @{ id = $global:RelTl }; body = "production go $($global:RelSha)"; createdAt = $global:RelFake.Now.AddMinutes($global:RelSkew).ToString('o') }) } }
                    if ($c.Ok) { InModuleScope AITriad { { Confirm-ReleaseGoComment -Ctx $script:TestCtx -Sha $global:RelSha -GoRef $global:RelGo } | Should -Not -Throw } }
                    else { InModuleScope AITriad { { Confirm-ReleaseGoComment -Ctx $script:TestCtx -Sha $global:RelSha -GoRef $global:RelGo } | Should -Throw '*dated in the future*' } }
                }
            }
            It 'the production wording: production go and go production pass; prod go, product launch and reproduce go are refused' {
                foreach ($c in @(@{ B = 'production go'; Ok = $true }, @{ B = 'go production'; Ok = $true }, @{ B = 'prod go'; Ok = $false }, @{ B = 'product launch go'; Ok = $false }, @{ B = 'reproduce go'; Ok = $false })) {
                    $global:RelBody = "$($c.B) $($global:RelSha)"
                    $global:RelTickets = { param($Arguments) @{ id = $Arguments.id; thread = @(@{ id = "$($Arguments.id)#5"; author = @{ id = $global:RelTl }; body = $global:RelBody; createdAt = $global:RelFake.Now.ToString('o') }) } }
                    if ($c.Ok) { InModuleScope AITriad { { Confirm-ReleaseGoComment -Ctx $script:TestCtx -Sha $global:RelSha -GoRef $global:RelGo } | Should -Not -Throw } }
                    else { InModuleScope AITriad { { Confirm-ReleaseGoComment -Ctx $script:TestCtx -Sha $global:RelSha -GoRef $global:RelGo } | Should -Throw '*not a go for production*' } }
                }
            }
            It 'Invoke-ReleaseTicketsApp itself: code 1 with a NotFound body, an error body and an HTTP failure each throw, and the request goes to the tickets app at the daemon' {
                $global:RelRest = @()
                Mock Invoke-RestMethod -ModuleName AITriad { $global:RelRest += $Uri; & $global:RelRestAnswer }
                # Invoke-ReleaseTicketsApp is mocked for every other test: load the REAL function from the source under another name
                InModuleScope AITriad {
                    $src = Join-Path (Get-Module AITriad).ModuleBase 'Private' 'TaxEditorRelease' 'Release.Production.ps1'
                    $ast = [System.Management.Automation.Language.Parser]::ParseFile($src, [ref]$null, [ref]$null)
                    $fn = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Invoke-ReleaseTicketsApp' }, $true)
                    . ([scriptblock]::Create(($fn.Extent.Text -replace '^function Invoke-ReleaseTicketsApp', 'function script:Invoke-RealReleaseTicketsApp')))
                }
                $global:RelRestAnswer = { [pscustomobject]@{ code = 1; stdout = '{"error":{"code":"NotFound","message":"no such ticket"}}' } }
                InModuleScope AITriad { { Invoke-RealReleaseTicketsApp -Command 'get' -Arguments @{ id = 't/1' } } | Should -Throw '*answered code 1*' }
                $global:RelRestAnswer = { [pscustomobject]@{ code = 0; stdout = '{"error":{"code":"NotFound","message":"no such ticket"}}' } }
                InModuleScope AITriad { { Invoke-RealReleaseTicketsApp -Command 'get' -Arguments @{ id = 't/1' } } | Should -Throw '*refused*NotFound*' }
                $global:RelRestAnswer = { throw 'connection refused' }
                InModuleScope AITriad { { Invoke-RealReleaseTicketsApp -Command 'get' -Arguments @{ id = 't/1' } } | Should -Throw '*connection refused*' }
                $global:RelRestAnswer = { [pscustomobject]@{ code = 0; stdout = '{"id":"t/1","thread":[]}' } }
                InModuleScope AITriad { (Invoke-RealReleaseTicketsApp -Command 'get' -Arguments @{ id = 't/1' }).id | Should -Be 't/1' }
                @($global:RelRest | Select-Object -Unique) | Should -Be @('http://127.0.0.1:7420/api/apps/tickets/commands/get')
            }
            It 'the age limit is wired end to end: the Ctx carries -GoMaxAgeHours (default 24), the prompt-time and the dispatch-time checks both use it, the public parameter is capped at 24' {
                $p = (Get-Command Deploy-TaxEditorRelease).Parameters['GoMaxAgeHours']
                ($p.Attributes | Where-Object { $_ -is [System.Management.Automation.ValidateRangeAttribute] }).MaxRange | Should -Be 24
                { Deploy-TaxEditorRelease -Target Production -Sha $global:RelSha -GoMaxAgeHours 30 -WhatIf } | Should -Throw '*GoMaxAgeHours*'
                { Deploy-TaxEditorRelease -Target Production -Sha $global:RelSha -GoMaxAgeHours 500 -WhatIf } | Should -Throw '*GoMaxAgeHours*'
                (Get-Content -Raw (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Public' 'Deploy-TaxEditorRelease.ps1')) | Should -Match '-GoMaxAgeHours \$GoMaxAgeHours'
                $global:RelTickets = { param($Arguments) @{ id = $Arguments.id; thread = @(@{ id = "$($Arguments.id)#5"; author = @{ id = $global:RelTl }; body = "production go $($global:RelSha)"; createdAt = $global:RelFake.Now.AddHours(-2).ToString('o') }) } }
                InModuleScope AITriad {
                    $script:TestCtx.GoMaxAgeHours | Should -Be 24
                    # the context builder carries the parameter through: -GoMaxAgeHours 2 reaches Ctx, the default is 24
                    $root2 = Get-CodeRoot
                    $facts2 = Get-ReleaseDeploymentFacts -Path (Join-Path $root2 'deploy' 'azure' 'runbooks' 'deployment-facts.md')
                    $dur2 = Get-ReleaseDurationData -Path (Join-Path $root2 'scripts' 'AITriad' 'Data' 'release-step-durations.json')
                    (New-ReleaseContext -RepoRoot $root2 -Sha $global:RelSha -Cmdlet (New-RelCmdlet) -StateDirectory $global:RelTmp -LogPath (Join-Path $global:RelTmp 'log2.jsonl') -Facts $facts2 -Durations $dur2 -GoMaxAgeHours 2).GoMaxAgeHours | Should -Be 2
                    (New-ReleaseContext -RepoRoot $root2 -Sha $global:RelSha -Cmdlet (New-RelCmdlet) -StateDirectory $global:RelTmp -LogPath (Join-Path $global:RelTmp 'log3.jsonl') -Facts $facts2 -Durations $dur2).GoMaxAgeHours | Should -Be 24
                        { Confirm-ReleaseGoComment -Ctx $script:TestCtx -Sha $global:RelSha -GoRef $global:RelGo -MaxAgeHours $script:TestCtx.GoMaxAgeHours } | Should -Not -Throw
                    $script:TestCtx.GoMaxAgeHours = 1
                    { Confirm-ReleaseProductionGo -Ctx $script:TestCtx -Sha $global:RelSha -ProdSha $global:RelOld -GoRef $global:RelGo -ApprovedBy 'PI' } | Should -Throw '*h old*'
                    $st = @{}
                    { Invoke-ReleaseProdStep -Ctx $script:TestCtx -Sha $global:RelSha -PreflightData $null -StepState $st -GoRef $global:RelGo } | Should -Throw '*h old*'
                }
                @($global:RelFake.Calls | Where-Object { $_.Name -eq 'gh' -and $_.Args -match 'workflow run' }).Count | Should -Be 0
            }
            It 'the go is verified BEFORE the prompt: a stale go or a go not by the Tech Lead is refused by Confirm-ReleaseProductionGo before any confirmation is asked' {
                $global:RelAsked = 0
                Mock Test-ReleaseInteractiveHost -ModuleName AITriad { $true }
                Mock Read-Host -ModuleName AITriad { $global:RelAsked++; 'y' }
                $global:RelTickets = { param($Arguments) @{ id = $Arguments.id; thread = @(@{ id = "$($Arguments.id)#5"; author = @{ id = $global:RelTl }; body = "production go $($global:RelSha)"; createdAt = $global:RelFake.Now.AddHours(-30).ToString('o') }) } }
                InModuleScope AITriad { { Confirm-ReleaseProductionGo -Ctx $script:TestCtx -Sha $global:RelSha -ProdSha $global:RelOld -GoRef $global:RelGo } | Should -Throw '*h old*' }
                $global:RelTickets = { param($Arguments) @{ id = $Arguments.id; updatedBy = @{ id = 'd5e8998c-084e-4e10-85d5-04e7fa7ee3af' }; thread = @(@{ id = "$($Arguments.id)#5"; author = @{ id = 'd5e8998c-084e-4e10-85d5-04e7fa7ee3af' }; body = "production go $($global:RelSha)"; createdAt = $global:RelFake.Now.ToString('o') }) } }
                InModuleScope AITriad { { Confirm-ReleaseProductionGo -Ctx $script:TestCtx -Sha $global:RelSha -ProdSha $global:RelOld -GoRef $global:RelGo } | Should -Throw '*not by the Tech Lead*' }
                $global:RelAsked | Should -Be 0
            }
            It 'a comment that is not for production is refused' {
                $global:RelTickets = { param($Arguments) @{ id = $Arguments.id; thread = @(@{ id = "$($Arguments.id)#5"; author = @{ id = $global:RelTl }; body = "staging go $($global:RelSha)"; createdAt = $global:RelFake.Now.ToString('o') }) } }
                InModuleScope AITriad { { Confirm-ReleaseGoComment -Ctx $script:TestCtx -Sha $global:RelSha -GoRef $global:RelGo } | Should -Throw '*not a go for production*' }
            }
            It 'the go_ref sha differs from the dispatched sha: refused before the tickets app is asked' {
                InModuleScope AITriad { { Confirm-ReleaseGoComment -Ctx $script:TestCtx -Sha $global:RelSha -GoRef "t/1727#5 production go $($global:RelOld)" } | Should -Throw '*does not name exactly the release sha*' }
                Should -Invoke Invoke-ReleaseTicketsApp -ModuleName AITriad -Times 0 -Exactly
            }
            It 'an unreachable tickets app is a refusal, never a skip (and the policy author list is the config, not a literal)' {
                $global:RelTickets = { param($Arguments) throw 'connection refused' }
                InModuleScope AITriad { { Confirm-ReleaseGoComment -Ctx $script:TestCtx -Sha $global:RelSha -GoRef $global:RelGo } | Should -Throw '*never accepted*' }
                (Get-Content -Raw (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Data' 'release-policy.json') | ConvertFrom-Json).goAuthorCollaboratorIds | Should -Contain 'ad4e628f-977f-474e-ae78-f0600f1b1066'
                (Get-Content -Raw (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Private' 'TaxEditorRelease' 'Release.Production.ps1')) | Should -Not -Match 'ad4e628f'
            }
            It 'the production step refuses at the dispatch when the verification fails: nothing is dispatched, there is no skip' {
                $global:RelTickets = { param($Arguments) throw 'connection refused' }
                $global:RelFake.Handlers.Insert(0, [pscustomobject]@{ Name = 'gh'; Pattern = 'workflow run'; Do = { throw 'a dispatch happened' } })
                InModuleScope AITriad {
                    $st = @{}
                    { Invoke-ReleaseProdStep -Ctx $script:TestCtx -Sha $global:RelSha -PreflightData $null -StepState $st -GoRef $global:RelGo } | Should -Throw '*never accepted*'
                }
                @($global:RelFake.Calls | Where-Object { $_.Name -eq 'gh' -and $_.Args -match 'workflow run' }).Count | Should -Be 0
            }
            It 'there is no override: the cmdlet has -GoMaxAgeHours (default 24) and no switch that skips the check' {
                $p = (Get-Command Deploy-TaxEditorRelease).Parameters
                $p.ContainsKey('GoMaxAgeHours') | Should -BeTrue
                @($p.Keys | Where-Object { $_ -match 'SkipGo|NoGo|NoVerify|SkipVerif|IgnoreGo' }).Count | Should -Be 0
            }
        }
        It '-BudgetScale is refused with -Target Production (and still works for staging)' {
            { Deploy-TaxEditorRelease -Target Production -Sha $global:RelSha -BudgetScale 0.1 -WhatIf } | Should -Throw '*BudgetScale*'
            (Get-Command Deploy-TaxEditorRelease).Parameters['BudgetScale'].Attributes | Where-Object { $_ -is [System.Management.Automation.ParameterAttribute] } | ForEach-Object { $_.DontShow } | Should -Contain $true
        }
        It '-WhatIfJsonPath is gone: the verdict file is the one source' {
            (Get-Command Deploy-TaxEditorRelease).Parameters.ContainsKey('WhatIfJsonPath') | Should -BeFalse
            (Get-Command Deploy-TaxEditorRelease).Parameters.ContainsKey('VerdictPath') | Should -BeTrue
        }
        Context 'docs-only tip: walk back to the newest commit with a successful ci-gate (explicit -Sha is never substituted)' {
            BeforeEach {
                $global:RelTipSha = ('f1' * 20); $global:RelParentSha = ('f2' * 20)
                $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'commits/main$'; Do = { New-RelApi -Body @{ sha = $global:RelTipSha } } })
                $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'commits\?sha='; Do = { New-RelApi -Body @(@{ sha = $global:RelTipSha }, @{ sha = $global:RelParentSha }) } })
                $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'ci.yml/runs\?head_sha=(\w+)'; Do = { param($a, $m) if ($m[1] -eq $global:RelParentSha) { New-RelApi -Body @{ workflow_runs = @(@{ id = 900; event = 'push'; head_branch = 'main'; status = 'completed'; conclusion = 'success' }) } } else { New-RelApi -Body @{ workflow_runs = @() } } } })
                $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'commits/(\w+)/check-runs\?check_name=ci-gate'; Do = { param($a, $m) if ($m[1] -eq $global:RelParentSha) { New-RelApi -Body @{ check_runs = @(@{ name = 'ci-gate'; status = 'completed'; conclusion = 'success'; started_at = '2026-12-01T10:00:00Z'; details_url = 'https://github.com/x/actions/runs/900/job/1' }) } } else { New-RelApi -Body @{ check_runs = @() } } } })
            }
            It 'a tip with no ci-gate selects its parent and says why in a warning' {
                InModuleScope AITriad {
                    $p = Find-ReleaseLastGreenCommit -Ctx $script:TestCtx -Tip $global:RelTipSha
                    $p.Sha | Should -Be $global:RelParentSha
                    $p.Skipped[0] | Should -Match 'no trusted ci-gate'
                }
            }
            It 'a tip whose ci-gate is still running is selected (CI waits), not skipped' {
                $global:RelFake.Handlers.Insert(0, [pscustomobject]@{ Name = 'gh'; Pattern = 'ci.yml/runs\?head_sha=(\w+)'; Do = { New-RelApi -Body @{ workflow_runs = @(@{ id = 901; event = 'push'; head_branch = 'main'; status = 'in_progress'; conclusion = $null }) } } })
                $global:RelFake.Handlers.Insert(0, [pscustomobject]@{ Name = 'gh'; Pattern = 'commits/(\w+)/check-runs\?check_name=ci-gate'; Do = { New-RelApi -Body @{ check_runs = @(@{ name = 'ci-gate'; status = 'in_progress'; conclusion = $null; started_at = '2026-12-01T10:00:00Z'; details_url = 'https://github.com/x/actions/runs/901/job/1' }) } } })
                InModuleScope AITriad { (Find-ReleaseLastGreenCommit -Ctx $script:TestCtx -Tip $global:RelTipSha).Sha | Should -Be $global:RelTipSha }
            }
            It 'a failed ci-gate on the tip is skipped with the conclusion as the reason' {
                $global:RelFake.Handlers.Insert(0, [pscustomobject]@{ Name = 'gh'; Pattern = 'ci.yml/runs\?head_sha=(\w+)'; Do = { param($a, $m) if ($m[1] -eq $global:RelTipSha) { New-RelApi -Body @{ workflow_runs = @(@{ id = 902; event = 'push'; head_branch = 'main'; status = 'completed'; conclusion = 'failure' }) } } } })
                $global:RelFake.Handlers.Insert(0, [pscustomobject]@{ Name = 'gh'; Pattern = 'commits/(\w+)/check-runs\?check_name=ci-gate'; Do = { param($a, $m) if ($m[1] -eq $global:RelTipSha) { New-RelApi -Body @{ check_runs = @(@{ name = 'ci-gate'; status = 'completed'; conclusion = 'failure'; started_at = '2026-12-01T10:00:00Z'; details_url = 'https://github.com/x/actions/runs/902/job/1' }) } } } })
                InModuleScope AITriad {
                    $p = Find-ReleaseLastGreenCommit -Ctx $script:TestCtx -Tip $global:RelTipSha
                    $p.Sha | Should -Be $global:RelParentSha
                    $p.Skipped[0] | Should -Match "concluded 'failure'"
                }
            }
            It 'a ci-gate that passed on an UNTRUSTED event (a pull_request run) does not count as green; the parent is selected (t/974)' {
                $global:RelFake.Handlers.Insert(0, [pscustomobject]@{ Name = 'gh'; Pattern = 'ci.yml/runs\?head_sha=(\w+)'; Do = { param($a, $m) if ($m[1] -eq $global:RelTipSha) { New-RelApi -Body @{ workflow_runs = @(@{ id = 905; event = 'pull_request'; head_branch = 'topic'; status = 'completed'; conclusion = 'success' }) } } } })
                $global:RelFake.Handlers.Insert(0, [pscustomobject]@{ Name = 'gh'; Pattern = 'commits/(\w+)/check-runs\?check_name=ci-gate'; Do = { param($a, $m) if ($m[1] -eq $global:RelTipSha) { New-RelApi -Body @{ check_runs = @(@{ name = 'ci-gate'; status = 'completed'; conclusion = 'success'; started_at = '2026-12-01T10:00:00Z'; details_url = 'https://github.com/x/actions/runs/905/job/1' }) } } } })
                InModuleScope AITriad {
                    $p = Find-ReleaseLastGreenCommit -Ctx $script:TestCtx -Tip $global:RelTipSha
                    $p.Sha | Should -Be $global:RelParentSha
                    $p.Skipped[0] | Should -Match 'no trusted ci-gate'
                }
            }
            It 'no successful ci-gate within the walkback limit refuses with the reasons' {
                $global:RelFake.Handlers.Insert(0, [pscustomobject]@{ Name = 'gh'; Pattern = 'commits/(\w+)/check-runs\?check_name=ci-gate'; Do = { New-RelApi -Body @{ check_runs = @() } } })
                InModuleScope AITriad { { Find-ReleaseLastGreenCommit -Ctx $script:TestCtx -Tip $global:RelTipSha } | Should -Throw '*None of main''s newest 2 commits*' }
            }
            It 'resolve with no -Sha uses the walkback and warns; an explicit -Sha is used as given' {
                $global:RelFake.StagingSha = $global:RelOld
                $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'compare/'; Do = { New-RelApi -Body @{ status = 'ahead'; ahead_by = 1; behind_by = 0; files = @(); commits = @() } } })
                $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = "commits/$($global:RelTipSha)$"; Do = { New-RelApi -Body @{ sha = $global:RelTipSha } } })
                $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = "commits/$($global:RelSha)$"; Do = { New-RelApi -Body @{ sha = $global:RelSha } } })
                InModuleScope AITriad {
                    $r = Invoke-ReleaseResolveStep -Ctx $script:TestCtx -Target 'Staging' 3>$null
                    $r.Sha | Should -Be $global:RelParentSha
                    ($script:TestCtx.Warnings -join ' ') | Should -Match 'no successful ci-gate'
                    $script:TestCtx.Warnings.Clear()
                    $r2 = Invoke-ReleaseResolveStep -Ctx $script:TestCtx -RequestedSha $global:RelSha -Target 'Staging' 3>$null
                    $r2.Sha | Should -Be $global:RelSha
                    $script:TestCtx.Warnings.Count | Should -Be 0
                }
            }
        }
        It 'S3: the same NOT-cancelling warning is logged once per stall, not every no-progress period' {
            New-RelRun -Id 512 -Workflow 'deploy-staging.yml' -Title 'Auto-Deploy to Staging' -Status 'in_progress' -Event 'workflow_run' `
                -Jobs @((New-RelJob -Id 1 -Name 'deploy-staging' -Status 'in_progress' -Steps @('Smoke test new revision (pre-traffic gate)', 'Promote traffic to new revision', 'Post-deploy verification') -Current 1))
            InModuleScope AITriad {
                { Wait-ReleaseRun -Ctx $script:TestCtx -RunId '512' -Workflow 'deploy-staging.yml' -StepKey 'staging' -Policy Staging -StepState (Get-ReleaseStepState -Ctx $script:TestCtx -Key 'staging') 3>$null } | Should -Throw '*hard budget*'
                $events = @(Get-Content -LiteralPath $script:TestCtx.LogPath | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object { $_.event -eq 'S3' })
                $events.Count | Should -Be 1
            }
        }
        It 'Save-ReleaseState stamps lastActive on the running step only (the heartbeat that active time reads)' {
            InModuleScope AITriad {
                $ctx = $script:TestCtx
                $ctx.StatePath = Join-Path $global:RelTmp 'hb.json'
                $run = Get-ReleaseStepState -Ctx $ctx -Key 'ci'; $run['status'] = 'Running'
                $done = Get-ReleaseStepState -Ctx $ctx -Key 'image'; $done['status'] = 'Completed'
                $ctx.CurrentStep = 'ci'
                $global:RelFake.Now = $global:RelFake.Now.AddSeconds(42)
                Save-ReleaseState -Ctx $ctx
                $run['lastActive'] | Should -Be $ctx.State['updatedAt']
                $done.ContainsKey('lastActive') | Should -BeFalse
                $ctx.CurrentStep = 'image'
                $global:RelFake.Now = $global:RelFake.Now.AddSeconds(60)
                Save-ReleaseState -Ctx $ctx
                $done.ContainsKey('lastActive') | Should -BeFalse -Because 'a completed step is not heartbeated'
            }
        }
        It 'attestations are printed in the report and in the ticket comment (t/953 d)' {
            InModuleScope AITriad {
                $ctx = $script:TestCtx
                $ctx.Attestations.Add('env-baseline: test attestation')
                $ctx.Ticket = 't/946'; $ctx.LogPath = Join-Path $global:RelTmp 'att.jsonl'
                $ctx.Sha = $global:RelSha; $ctx.Target = 'Production'
                $r = New-ReleaseResult -Ctx $ctx -Outcome 'Succeeded' -Started $global:RelFake.Now
                $r.Attestations | Should -Contain 'env-baseline: test attestation'
                $out = @(Write-ReleaseReport -Ctx $ctx -Result $r 6>&1 3>$null | ForEach-Object { "$_" }) -join "`n"
                $out | Should -Match 'Attested\s*: env-baseline: test attestation'
                (Get-Content -Raw -LiteralPath (Join-Path $global:RelTmp 'att.ticket-comment.md')) | Should -Match 'Attested: env-baseline: test attestation\.'
            }
        }
        It 'a resumed step counts only its active time, not the time it was interrupted' {
            InModuleScope AITriad {
                $ctx = $script:TestCtx
                $t0 = $global:RelFake.Now
                $ctx.Plan = @([pscustomobject]@{ Key = 'ci'; Label = 'Trusted, green CI' }); $ctx.StepCount = 1
                $st = Get-ReleaseStepState -Ctx $ctx -Key 'ci'
                # first attempt: runs 100 s, then the process dies (state says Running, last heartbeat at +100 s)
                $st['status'] = 'Running'; $st['started'] = $t0.ToString('o'); $st['segmentStart'] = $t0.ToString('o'); $st['lastActive'] = $t0.AddSeconds(100).ToString('o'); $st['activeSec'] = 0.0
                # resumed 2 hours later; the step then takes 50 s
                $global:RelFake.Now = $t0.AddHours(2)
                $null = Invoke-ReleaseStep -Ctx $ctx -Key 'ci' -Body { param($s) $global:RelFake.Now = $global:RelFake.Now.AddSeconds(50); $null }
                $rec = $ctx.StepRecords | Where-Object Name -eq 'Trusted, green CI'
                [math]::Round($rec.Duration.TotalSeconds) | Should -Be 150
            }
        }
        It 'the org-wide run count is cached, so a second S1 stall does not list every repo again' {
            InModuleScope AITriad {
                $a = Get-ReleaseOrgRunningCount -Ctx $script:TestCtx
                $before = @($global:RelFake.Calls | Where-Object { $_.Args -match 'orgs/' }).Count
                $b = Get-ReleaseOrgRunningCount -Ctx $script:TestCtx
                @($global:RelFake.Calls | Where-Object { $_.Args -match 'orgs/' }).Count | Should -Be $before
                $b.Total | Should -Be $a.Total
                $global:RelFake.Now = $global:RelFake.Now.AddSeconds(400)
                $null = Get-ReleaseOrgRunningCount -Ctx $script:TestCtx
                @($global:RelFake.Calls | Where-Object { $_.Args -match 'orgs/' }).Count | Should -BeGreaterThan $before
            }
        }
        It 'the route check passes on branch-policy and ci rows alone (it runs with -SkipWhatIf) and fails closed on a missing row' {
            InModuleScope AITriad {
                Mock Invoke-ReleaseCommand {
                    [pscustomobject]@{ ExitCode = 1; StdOut = "| branch-policy | **PASS** | ok |`n| ci | **PASS** | green |`n| what-if | **UNKNOWN** | skipped (-SkipWhatIf) |"; StdErr = ''; TimedOut = $false }
                }
                (Invoke-ReleaseRouteCheck -Ctx $script:TestCtx -Sha $global:RelSha).Passed | Should -BeTrue
                Should -Invoke Invoke-ReleaseCommand -ParameterFilter { $Arguments -contains '-SkipWhatIf' -and $Arguments -notcontains '-WhatIfJsonPath' }
                Mock Invoke-ReleaseCommand {
                    [pscustomobject]@{ ExitCode = 1; StdOut = "| branch-policy | **PASS** | ok |`n| what-if | **UNKNOWN** | skipped |"; StdErr = ''; TimedOut = $false }
                }
                (Invoke-ReleaseRouteCheck -Ctx $script:TestCtx -Sha $global:RelSha).Passed | Should -BeFalse
                Mock Invoke-ReleaseCommand {
                    [pscustomobject]@{ ExitCode = 1; StdOut = "| branch-policy | **PASS** | ok |`n| ci | **FAIL** | red |`n| what-if | **UNKNOWN** | skipped |"; StdErr = ''; TimedOut = $false }
                }
                (Invoke-ReleaseRouteCheck -Ctx $script:TestCtx -Sha $global:RelSha).Passed | Should -BeFalse
            }
        }
    }

    Context 'Production preflight at the cmdlet level (TL P5, P6)' {
        BeforeEach {
            $global:RelHost = [System.Collections.Generic.List[string]]::new()
            Mock Write-Host -ModuleName AITriad { $global:RelHost.Add(($Object -join ' ')) }
            Mock Test-ReleaseInteractiveHost -ModuleName AITriad { $false }
            Mock Invoke-ReleasePreflightStep -ModuleName AITriad { @{} }
            Mock Invoke-ReleaseResolveStep -ModuleName AITriad { @{ Sha = $global:RelSha; AlreadyServing = $false; StagingSha = $global:RelOld; ProdSha = $global:RelOld } }
            Mock Invoke-ReleaseCiStep -ModuleName AITriad { @{} }
            Mock Invoke-ReleaseImageStep -ModuleName AITriad { @{ BuildCompletedAt = $null } }
            Mock Invoke-ReleaseStagingStep -ModuleName AITriad { @{ RunId = '1' } }
            Mock Invoke-ReleaseVerifyStagingStep -ModuleName AITriad { $Ctx.StagingEvidence = [pscustomobject]@{ RunId = '1'; Smoke = '31/31'; BuildSha = $global:RelSha; ReadyZ = '200 ready' }; @{} }
            Mock Invoke-ReleaseProdStep -ModuleName AITriad { @{ RunId = '77'; Revision = 'taxonomy-editor--deploy-x-1'; RollbackTarget = 'taxonomy-editor--deploy-76cbe5f-1'; RunCreated = $global:RelFake.Now.ToString('o') } }
            Mock Invoke-ReleaseSoakStep -ModuleName AITriad { @{} }
            Mock Invoke-ReleaseAfterStep -ModuleName AITriad { @{} }
            Mock Invoke-ReleaseRollback -ModuleName AITriad { throw 'rollback must never run on its own' }
            $global:RelFake.Tags['known-good'] = 'sha256:kg'
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'pwsh'; Pattern = 'Test-DeployRoute'; Do = { New-RelOut -Exit 1 -Out "| branch-policy | **PASS** | ok |`n| ci | **PASS** | green |`n| what-if | **UNKNOWN** | skipped (-SkipWhatIf) |" } })
            $global:RelCompare = @{ files = @(); ahead = 3 }
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'compare/'; Do = { New-RelApi -Body @{ status = 'ahead'; ahead_by = $global:RelCompare.ahead; behind_by = 0; files = @($global:RelCompare.files | ForEach-Object { @{ filename = $_ } }); commits = @() } } })
            $script:vp = Join-Path $global:RelTmp 'verdict.json'
            @{ schemaVersion = 1; kind = 'bicep-whatif-verdict'; sha = $global:RelSha; controlSha = $global:RelOld; generatedAt = $global:RelFake.Now.AddHours(-1).ToString('o'); author = 'a'; verdict = 'PASS'; mode = 'live'; deletes = @(); unintended = @(); keyVaultTouched = $false } | ConvertTo-Json | Set-Content -LiteralPath $script:vp
            $script:run = {
                param([hashtable]$Extra = @{})
                $a = @{ Target = 'Production'; Sha = $global:RelSha; Go = "t/946#9 sha $global:RelSha"; ApprovedBy = 'PI'; Confirm = $false; PassThru = $true; VerdictPath = $script:vp
                    StatePath = (Join-Path $global:RelTmp "$([guid]::NewGuid()).json"); LogPath = (Join-Path $global:RelTmp "$([guid]::NewGuid()).jsonl"); InformationAction = 'SilentlyContinue' }
                foreach ($k in $Extra.Keys) { $a[$k] = $Extra[$k] }
                Deploy-TaxEditorRelease @a 3>$null
            }
        }
        It 'P6: zero hits (no deploy wiring, no serialize path) runs through the preflight to the dispatch, with no verdict needed' {
            $global:RelCompare.files = @('src/app.ts')
            $r = & $script:run @{ VerdictPath = (Join-Path $global:RelTmp 'absent.json') }
            $r.Outcome | Should -Be 'Succeeded'
            $r.InfraGate.Result | Should -Be 'no infra change'
            @($r.Attestations).Count | Should -Be 0 -Because 'nothing was attested when no gate applied (t/953 d)'
            Should -Invoke Invoke-ReleaseProdStep -ModuleName AITriad -Times 1 -Exactly
        }
        It 'P6: one deploy-wiring hit needs the baseline attestation and a clean verdict (both arms)' {
            $global:RelCompare.files = @('deploy/azure/main.bicep')
            $no = & $script:run
            $no.Outcome | Should -Be 'PreconditionFailed'
            $no.Problem | Should -Match 'env baseline was not confirmed'
            Should -Invoke Invoke-ReleaseProdStep -ModuleName AITriad -Times 0 -Exactly
            $yes = & $script:run @{ EnvBaselineTaken = $true }
            $yes.Outcome | Should -Be 'Succeeded'
            $yes.InfraGate.Result | Should -Be 'PASS'
            Should -Invoke Invoke-ReleaseProdStep -ModuleName AITriad -Times 1 -Exactly
            @($yes.Attestations) | Should -HaveCount 1
            $yes.Attestations[0] | Should -Match '^env-baseline:'
        }
        It 'P6: one serialize-path hit needs the canary attestation (both arms)' {
            $global:RelCompare.files = @('taxonomy-editor/src/server/httpKit.ts')
            $no = & $script:run
            $no.Problem | Should -Match 'serialize canary was not confirmed'
            $yes = & $script:run @{ SerializeCanaryPassed = $true }
            $yes.Outcome | Should -Be 'Succeeded'
            @($yes.Attestations) | Should -HaveCount 1
            $yes.Attestations[0] | Should -Match '^serialize-canary:'
        }
        Context 'serialize canary N/A when the guarded functions are byte-identical (t/1179)' {
            BeforeEach {
                # One TS file body per (path, ref). $global:RelSrc[ref][path] = text; a missing entry answers 404.
                $global:RelSrc = @{}
                $global:RelFake.Handlers.Insert(0, [pscustomobject]@{ Name = 'gh'; Pattern = '/contents/'; Do = {
                            $u = $global:RelFake.Calls[-1].Args
                            if ($u -notmatch 'contents/([^?\s]+)\?ref=([0-9a-f]+)') { return $null }
                            $path = $Matches[1]; $ref = $Matches[2]
                            if ($global:RelSrc.ContainsKey($ref) -and $global:RelSrc[$ref].ContainsKey($path)) {
                                return (New-RelApi -Body @{ encoding = 'base64'; content = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($global:RelSrc[$ref][$path])) })
                            }
                            New-RelApi -Status 404 -Body @{ message = 'Not Found' }
                        } })
                $global:RelFiles = @{
                    'taxonomy-editor/src/main/fileIO.ts'            = @('export function loadSyntheticEmbeddings(): number {')
                    'taxonomy-editor/src/server/storage/fileIO.ts'  = @('export async function loadSyntheticEmbeddings(): Promise<number> {')
                    'taxonomy-editor/src/server/httpKit.ts'         = @('export async function jsonStringifyChunked(v: unknown): Promise<Buffer> {', 'async function stringifyArrayChunked(v: unknown[]): Promise<Buffer> {', 'async function stringifyObjectChunked(v: object): Promise<Buffer> {', 'export async function concatChunked(c: Buffer[]): Promise<Buffer> {')
                    'taxonomy-editor/src/server/routes/taxonomy.ts' = @('async function getSyntheticEmbeddingsBuffer(): Promise<Buffer> {')
                }
                $script:setSrc = {
                    param([string]$Ref, [string]$Extra = '', [string]$Body = "  return 1;`n", [string[]]$Omit = @())
                    $global:RelSrc[$Ref] = @{}
                    foreach ($p in $global:RelFiles.Keys) {
                        if ($Omit -contains $p) { continue }
                        $fns = (@($global:RelFiles[$p] | ForEach-Object { "$_`n$Body}`n" }) -join "`n")
                        $global:RelSrc[$Ref][$p] = "import x from 'y';`n$Extra`n$fns`nexport const other = 1;`n"
                    }
                }
            }
            It 'a file hit with every guarded function byte-identical records N/A with a WARN and needs no switch' {
                $global:RelCompare.files = @('taxonomy-editor/src/main/fileIO.ts', 'taxonomy-editor/src/server/storage/fileIO.ts')
                & $script:setSrc $global:RelOld ''
                & $script:setSrc $global:RelSha 'export const changedElsewhere = 2;'
                $r = & $script:run
                $r.Outcome | Should -Be 'Succeeded'
                @($r.Attestations) | Should -HaveCount 1
                $r.Attestations[0] | Should -Match '^serialize-canary: N/A, guarded functions byte-identical \(loadSyntheticEmbeddings=[0-9a-f]{12}'
                (@($r.Warnings) -join "`n") | Should -Match 'serialize canary is N/A'
            }
            It 'a changed guarded body still requires the canary (both arms)' {
                $global:RelCompare.files = @('taxonomy-editor/src/server/httpKit.ts')
                & $script:setSrc $global:RelOld ''
                & $script:setSrc $global:RelSha '' "  return 2;`n"
                $no = & $script:run
                $no.Problem | Should -Match 'serialize canary was not confirmed'
                $yes = & $script:run @{ SerializeCanaryPassed = $true }
                $yes.Outcome | Should -Be 'Succeeded'
                $yes.Attestations[0] | Should -Match '^serialize-canary: the serialize canary passed'
            }
            It 'a guarded function missing at the target still requires the canary' {
                $global:RelCompare.files = @('taxonomy-editor/src/server/httpKit.ts')
                & $script:setSrc $global:RelOld ''
                & $script:setSrc $global:RelSha '' "  return 1;`n" @('taxonomy-editor/src/server/httpKit.ts')
                $no = & $script:run
                $no.Problem | Should -Match 'serialize canary was not confirmed'
            }
            It 'an unreadable file (API error) still requires the canary' {
                $global:RelCompare.files = @('taxonomy-editor/src/server/httpKit.ts')
                $no = & $script:run   # no handler data: every contents read 404s
                $no.Problem | Should -Match 'serialize canary was not confirmed'
            }
            It 'an incomplete compare requires the canary even when the functions look identical' {
                $global:RelCompare.files = @()
                & $script:setSrc $global:RelOld ''
                & $script:setSrc $global:RelSha ''
                $no = & $script:run @{ EnvBaselineTaken = $true }
                $no.Problem | Should -Match 'serialize canary was not confirmed'
            }
            Context 'a compare the API capped at 300 files is listed with local git (t/1687)' {
            BeforeEach {
                # 300 files: exactly the API cap, none of them an infra or serialize file; the rest only local git can see
                $global:RelCapped = @(1..300 | ForEach-Object { "docs/page$_.md" })
                $global:RelCompare = @{ files = $global:RelCapped; ahead = 40 }
            }
            It 'the complete list (438 files) comes from git diff --name-only, so FilesIncomplete is false and a hidden serialize-path file is seen' {
                $global:RelFake.LocalDiffFiles = @($global:RelCapped) + @(1..137 | ForEach-Object { "docs/more$_.md" }) + @('taxonomy-editor/src/main/fileIO.ts')
                InModuleScope AITriad {
                    $c = Get-ReleaseCompare -Ctx $script:TestCtx -Base $global:RelOld -Head $global:RelSha
                    $c.FilesIncomplete | Should -BeFalse
                    $c.FilesCapped | Should -BeTrue
                    $c.FilesSource | Should -Be 'git'
                    @($c.Files).Count | Should -Be 438
                    $c.FileCount | Should -Be 438
                    @($c.Files) | Should -Contain 'taxonomy-editor/src/main/fileIO.ts'
                }
                ($global:RelFake.Calls | Where-Object { $_.Name -eq 'git' -and $_.Args -match ' diff --name-only --no-renames ' }).Count | Should -Be 1
                ($global:RelFake.Calls | Where-Object { $_.Name -eq 'git' -and $_.Args -match ' fetch origin [0-9a-f]{40} [0-9a-f]{40} ' }).Count | Should -Be 1
            }
            It 'a guarded-function-unchanged release over the cap gets serialize-canary N/A, not both attestations' {
                $global:RelFake.LocalDiffFiles = @($global:RelCapped) + @('taxonomy-editor/src/main/fileIO.ts')
                & $script:setSrc $global:RelOld ''
                & $script:setSrc $global:RelSha ''
                $r = & $script:run
                $r.Outcome | Should -Be 'Succeeded'
                @($r.Attestations) | Should -HaveCount 1
                $r.Attestations[0] | Should -Match '^serialize-canary: N/A, guarded functions byte-identical'
                (@($r.Warnings) -join "`n") | Should -Not -Match 'incomplete set of files'
            }
            It 'a changed guarded body over the cap still requires the canary (the git list does not weaken the check)' {
                $global:RelFake.LocalDiffFiles = @($global:RelCapped) + @('taxonomy-editor/src/main/fileIO.ts')
                & $script:setSrc $global:RelOld ''
                & $script:setSrc $global:RelSha '' "  return 2;`n"
                $no = & $script:run
                $no.Problem | Should -Match 'serialize canary was not confirmed'
            }
            It 'when the local git listing fails the API list stays incomplete and BOTH attestations are required (fail closed), with a WARN' {
                $global:RelFake.LocalDiffFiles = $null
                Mock Write-ReleaseLog -ModuleName AITriad { }
                InModuleScope AITriad {
                    $c = Get-ReleaseCompare -Ctx $script:TestCtx -Base $global:RelOld -Head $global:RelSha
                    $c.FilesIncomplete | Should -BeTrue
                    $c.FilesSource | Should -Be 'api'
                    @($c.Files).Count | Should -Be 300
                }
                Should -Invoke Write-ReleaseLog -ModuleName AITriad -Times 1 -Exactly -ParameterFilter { $Event -eq 'compare' -and $Warn -and $Detail -match 'local git listing failed' }
                & $script:setSrc $global:RelOld ''
                & $script:setSrc $global:RelSha ''
                $no = & $script:run
                $no.Problem | Should -Match 'env baseline was not confirmed'
            }
            It 'an empty git listing is not a complete list: the API list stays incomplete (fail closed)' {
                $global:RelFake.LocalDiffFiles = @()
                Mock Write-ReleaseLog -ModuleName AITriad { }
                InModuleScope AITriad {
                    $c = Get-ReleaseCompare -Ctx $script:TestCtx -Base $global:RelOld -Head $global:RelSha
                    $c.FilesIncomplete | Should -BeTrue
                    $c.FilesSource | Should -Be 'api'
                }
            }
            It 'a failed git fetch discards the listing even when git diff would answer (the diff may read missing commits)' {
                $global:RelFake.LocalDiffFiles = @($global:RelCapped) + @('docs/more.md')
                $global:RelFake.LocalFetchFails = $true
                Mock Write-ReleaseLog -ModuleName AITriad { }
                InModuleScope AITriad {
                    $c = Get-ReleaseCompare -Ctx $script:TestCtx -Base $global:RelOld -Head $global:RelSha
                    $c.FilesIncomplete | Should -BeTrue
                    $c.FilesSource | Should -Be 'api'
                }
                @($global:RelFake.Calls | Where-Object { $_.Name -eq 'git' -and $_.Args -match ' diff --name-only ' }).Count | Should -Be 0
            }
            It 'an empty API list although the head is ahead (no cap) is listed with local git too' {
                $global:RelCompare = @{ files = @(); ahead = 5 }
                $global:RelFake.LocalDiffFiles = @('a.ts', 'b.ts', 'c.ts')
                InModuleScope AITriad {
                    $c = Get-ReleaseCompare -Ctx $script:TestCtx -Base $global:RelOld -Head $global:RelSha
                    $c.FilesCapped | Should -BeFalse
                    $c.FilesIncomplete | Should -BeFalse
                    $c.FilesSource | Should -Be 'git'
                    $c.FileCount | Should -Be 3
                }
            }
            It 'an empty API list although the head is ahead stays incomplete when git fails (fail closed)' {
                $global:RelCompare = @{ files = @(); ahead = 5 }
                $global:RelFake.LocalDiffFiles = $null
                Mock Write-ReleaseLog -ModuleName AITriad { }
                InModuleScope AITriad {
                    $c = Get-ReleaseCompare -Ctx $script:TestCtx -Base $global:RelOld -Head $global:RelSha
                    $c.FilesIncomplete | Should -BeTrue
                    $c.FilesSource | Should -Be 'api'
                }
            }
            It 'a SHA with junk around it never reaches git arguments' {
                $global:RelFake.LocalDiffFiles = @('a.ts')
                InModuleScope AITriad {
                    Get-ReleaseLocalDiffFile -Ctx $script:TestCtx -Base ('x' + $global:RelOld) -Head $global:RelSha | Should -BeNullOrEmpty
                    Get-ReleaseLocalDiffFile -Ctx $script:TestCtx -Base $global:RelOld -Head ($global:RelSha + "`n--help") | Should -BeNullOrEmpty
                }
                @($global:RelFake.Calls | Where-Object { $_.Name -eq 'git' }).Count | Should -Be 0
            }
            It 'under the cap the API list is used and git is never called' {
                $global:RelCompare = @{ files = @('src/app.ts'); ahead = 1 }
                InModuleScope AITriad {
                    $c = Get-ReleaseCompare -Ctx $script:TestCtx -Base $global:RelOld -Head $global:RelSha
                    $c.FilesIncomplete | Should -BeFalse
                    $c.FilesSource | Should -Be 'api'
                }
                @($global:RelFake.Calls | Where-Object { $_.Name -eq 'git' -and $_.Args -match ' diff ' }).Count | Should -Be 0
            }
        }
        }
        It 'a production run with infra changes and no verdict dispatches nothing; with a valid verdict it does' {
            $global:RelCompare.files = @('deploy/azure/main.bicep')
            $none = & $script:run @{ VerdictPath = (Join-Path $global:RelTmp 'absent.json'); EnvBaselineTaken = $true }
            $none.Outcome | Should -Be 'GateRefused'
            Should -Invoke Invoke-ReleaseProdStep -ModuleName AITriad -Times 0 -Exactly
            $ok = & $script:run @{ EnvBaselineTaken = $true }
            $ok.Outcome | Should -Be 'Succeeded'
            Should -Invoke Invoke-ReleaseProdStep -ModuleName AITriad -Times 1 -Exactly
        }
        It 'P4: an incomplete compare (empty file list though the head is ahead) requires both attestations and a verdict' {
            $global:RelCompare.files = @()
            $none = & $script:run @{ VerdictPath = (Join-Path $global:RelTmp 'absent.json') }
            $none.Outcome | Should -Be 'GateRefused'
            $noAtt = & $script:run
            $noAtt.Problem | Should -Match 'env baseline was not confirmed'
            $yes = & $script:run @{ EnvBaselineTaken = $true; SerializeCanaryPassed = $true }
            $yes.Outcome | Should -Be 'Succeeded'
        }
        It 'a production failure never rolls back by itself, and the report prints the rollback command' {
            $global:RelCompare.files = @('src/app.ts')
            Mock Invoke-ReleaseProdStep -ModuleName AITriad { throw (& (Get-Module AITriad) { param($c) New-ReleaseStop -Ctx $c -Class Incident -Goal 'Production deploy' -Problem 'the deploy failed' -NextSteps @('look') } $Ctx) }
            $r = & $script:run
            $r.Outcome | Should -Be 'Incident'
            Should -Invoke Invoke-ReleaseRollback -ModuleName AITriad -Times 0 -Exactly
            (@($global:RelFake.Calls | Where-Object { $_.Args -match 'Invoke-GatedRollback' }).Count) | Should -Be 0
            ($global:RelHost -join "`n") | Should -Match '-Rollback -RevisionName taxonomy-editor--deploy-76cbe5f-1'
        }
        It 'P7: a relative -StatePath and -VerdictPath resolve against the PowerShell location, not the process directory (also under -WhatIf)' {
            $global:RelCompare.files = @('src/app.ts')
            Push-Location $global:RelTmp
            try {
                [System.IO.Directory]::SetCurrentDirectory([System.IO.Path]::GetTempPath())   # the process dir differs from the PS location
                $r = & $script:run @{ StatePath = 'rel-state.json'; LogPath = 'rel-log.jsonl'; VerdictPath = 'absent.json' }
                $r.Outcome | Should -Be 'Succeeded'
                Test-Path -LiteralPath (Join-Path $global:RelTmp 'rel-state.json') | Should -BeTrue
                Test-Path -LiteralPath (Join-Path ([System.IO.Path]::GetTempPath()) 'rel-state.json') | Should -BeFalse
                Test-Path -LiteralPath (Join-Path $global:RelTmp 'rel-log.jsonl') | Should -BeTrue
            }
            finally { Pop-Location; [System.IO.Directory]::SetCurrentDirectory((Get-Location).Path) }
        }
        It 't/984 item 2: a route-check ci UNKNOWN from a GitHub 502 is retried with a WARN, then passes' {
            $global:RelCompare.files = @('src/app.ts')
            $global:RelRouteCalls = 0
            $global:RelFix502 = Get-Content -Raw (Join-Path $script:Fx 'route-check.ci-unknown-502.txt')
            $global:RelFake.Handlers.Insert(0, [pscustomobject]@{ Name = 'pwsh'; Pattern = 'Test-DeployRoute'; Do = {
                        $global:RelRouteCalls++
                        if ($global:RelRouteCalls -le 2) { return (New-RelOut -Exit 1 -Out $global:RelFix502) }
                        $null } })
            $r = & $script:run
            $r.Outcome | Should -Be 'Succeeded'
            $global:RelRouteCalls | Should -Be 3
            @(Get-Content -LiteralPath $r.LogPath | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object { $_.event -eq 'G4' -and $_.detail -match 'route check' }).Count | Should -Be 2
            Should -Invoke Invoke-ReleaseProdStep -ModuleName AITriad -Times 1 -Exactly
        }
        It 't/984 item 2: three 502 UNKNOWN rows stop as Transient with exit 7 and the reason; nothing is dispatched' {
            $global:RelCompare.files = @('src/app.ts')
            $global:RelRouteCalls = 0
            $global:RelFix502 = Get-Content -Raw (Join-Path $script:Fx 'route-check.ci-unknown-502.txt')
            $global:RelFake.Handlers.Insert(0, [pscustomobject]@{ Name = 'pwsh'; Pattern = 'Test-DeployRoute'; Do = { $global:RelRouteCalls++; New-RelOut -Exit 1 -Out $global:RelFix502 } })
            $r = & $script:run
            $r.Outcome | Should -Be 'Transient'
            $r.ExitCode | Should -Be 7
            $r.FailureClass | Should -Be 'Transient'
            $r.Problem | Should -Match 'ci UNKNOWN: .*Bad Gateway \(HTTP 502\)'
            $global:RelRouteCalls | Should -Be 3
            Should -Invoke Invoke-ReleaseProdStep -ModuleName AITriad -Times 0 -Exactly
        }
        It 't/984 item 2 clean arm: a ci UNKNOWN from an auth failure (401) is NOT retried and stays a precondition' {
            $global:RelCompare.files = @('src/app.ts')
            $global:RelRouteCalls = 0
            $global:RelFixAuth = Get-Content -Raw (Join-Path $script:Fx 'route-check.ci-unknown-auth.txt')
            $global:RelFake.Handlers.Insert(0, [pscustomobject]@{ Name = 'pwsh'; Pattern = 'Test-DeployRoute'; Do = { $global:RelRouteCalls++; New-RelOut -Exit 1 -Out $global:RelFixAuth } })
            $r = & $script:run
            $r.Outcome | Should -Be 'PreconditionFailed'
            $r.ExitCode | Should -Be 5
            $r.Problem | Should -Match 'ci UNKNOWN: .*HTTP 401'
            $global:RelRouteCalls | Should -Be 1
        }
        It 't/984 item 5: the exit-code map: Transient is 7 (not 5) and an unrecognised error is Unknown (1)' {
            InModuleScope AITriad {
                $script:ReleaseExitCodes['Transient'] | Should -Be 7
                $script:ReleaseClassOutcome['Transient'] | Should -Be 'Transient'
                $script:ReleaseExitCodes[$script:ReleaseClassOutcome['Unknown']] | Should -Be 1
                $script:ReleaseExitCodes[$script:ReleaseClassOutcome['Precondition']] | Should -Be 5
                (@($script:ReleaseClassOutcome.Values | Sort-Object -Unique | Where-Object { -not $script:ReleaseExitCodes.ContainsKey($_) })).Count | Should -Be 0
            }
        }
        It 't/974 item 1: an error no rule covers reaches the catch fallback as Outcome Unknown with exit 1; a ruled stop is not Unknown' {
            $global:RelCompare.files = @('src/app.ts')
            Mock Invoke-ReleaseSoakStep -ModuleName AITriad { throw 'kaboom: nobody wrote a rule for this' }
            $r = & $script:run
            $r.Outcome | Should -Be 'Unknown'
            $r.ExitCode | Should -Be 1
            $r.FailureClass | Should -Be 'Unknown'
            $r.Problem | Should -Match 'kaboom'
            $LASTEXITCODE | Should -Be 1
            # clean arm: an error the rules do cover keeps its own class and exit code
            $global:RelFake.Handlers.Insert(0, [pscustomobject]@{ Name = 'pwsh'; Pattern = 'Test-DeployRoute'; Do = { New-RelOut -Exit 1 -Out '| branch-policy | **FAIL** | not main |' } })
            $p = & $script:run
            $p.Outcome | Should -Be 'PreconditionFailed'
            $p.ExitCode | Should -Be 5
        }
        It 't/974 item 4: the .diagnosis.md redacts a token in an unrecognised error message, and keep the rest' {
            $global:RelCompare.files = @('src/app.ts')
            $tok = 'ghp_' + ('Z9y8' * 6)
            $global:RelTok = $tok
            Mock Invoke-ReleaseSoakStep -ModuleName AITriad { throw "kaboom while calling with token $global:RelTok" }
            $r = & $script:run
            $r.Outcome | Should -Be 'Unknown'
            $dp = [System.IO.Path]::ChangeExtension($r.LogPath, '.diagnosis.md')
            Test-Path -LiteralPath $dp | Should -BeTrue
            $md = Get-Content -Raw -LiteralPath $dp
            $md | Should -Match 'kaboom while calling with token'
            $md | Should -Not -Match 'ghp_'
            $md | Should -Match 'redacted'
        }
        It 't/974 item 2: the Transient route-check stop passes the reason through Get-ReleaseRedactedText (a token in a 502 reason is redacted)' {
            $global:RelCompare.files = @('src/app.ts')
            $tok = 'ghp_' + ('A1b2' * 6)
            $global:RelFix = (Get-Content -Raw (Join-Path $script:Fx 'route-check.ci-unknown-502.txt')) -replace 'HTTP 502', "HTTP 502 with token $tok"
            $global:RelFake.Handlers.Insert(0, [pscustomobject]@{ Name = 'pwsh'; Pattern = 'Test-DeployRoute'; Do = { New-RelOut -Exit 1 -Out $global:RelFix } })
            $r = & $script:run
            $r.Outcome | Should -Be 'Transient'
            $r.Problem | Should -Match 'Bad Gateway \(HTTP 502'
            $r.Problem | Should -Not -Match 'ghp_'
            $r.Problem | Should -Match 'redacted'
        }
        It 'Test-ReleaseTransientText: 5xx, timeouts and resets are transient; auth, 4xx and run ids are not' {
            InModuleScope AITriad {
                foreach ($t in 'gh: Bad Gateway (HTTP 502)', 'HTTP 503', 'Service Unavailable', 'Gateway Timeout', 'the operation timed out', 'connection reset by peer') { Test-ReleaseTransientText -Text $t | Should -BeTrue -Because $t }
                foreach ($t in 'gh: Bad credentials (HTTP 401)', 'HTTP 404 Not Found', 'rate limit exceeded (HTTP 403)', 'run 4650012345 failed', '') { Test-ReleaseTransientText -Text $t | Should -BeFalse -Because $t }
            }
        }
        It 't/974 B (Quality gap 4): the stop message for a multi-line UNKNOWN row shows the check, status and reason; a token in the reason is redacted' {
            $global:RelCompare.files = @('src/app.ts')
            $tok = 'ghp_' + ('A1b2' * 6)
            $global:RelFix = (Get-Content -Raw (Join-Path $script:Fx 'route-check.ci-unknown-auth.txt')) -replace 'HTTP 401', "HTTP 401 with token $tok"
            $global:RelFake.Handlers.Insert(0, [pscustomobject]@{ Name = 'pwsh'; Pattern = 'Test-DeployRoute'; Do = { New-RelOut -Exit 1 -Out $global:RelFix } })
            $r = & $script:run
            $r.Problem | Should -Match 'ci UNKNOWN: cannot verify CI'
            $r.Problem | Should -Match 'Bad credentials \(HTTP 401'
            $r.Problem | Should -Not -Match 'ghp_'
            $r.Problem | Should -Match 'redacted'
        }
        It 'resume go arms: a run whose prod dispatch is already recorded re-attaches without a go; one without a dispatch still needs the go' {
            $global:RelCompare.files = @('src/app.ts')
            $sp = Join-Path $global:RelTmp 'resume.json'
            @{ version = 1; sha = $global:RelSha; target = 'Production'; steps = @{ prod = @{ runId = '77'; status = 'Running' } } } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $sp
            Mock Get-ReleaseRun -ModuleName AITriad { [pscustomobject]@{ id = '77'; status = 'in_progress'; conclusion = $null } }   # t/2393: the recorded run is still going
            $re = & $script:run @{ Resume = $true; StatePath = $sp; Go = $null; ApprovedBy = $null }
            $re.Outcome | Should -Be 'Succeeded'
            Should -Invoke Invoke-ReleaseProdStep -ModuleName AITriad -Times 1 -Exactly
            $sp2 = Join-Path $global:RelTmp 'resume2.json'
            @{ version = 1; sha = $global:RelSha; target = 'Production'; steps = @{ prod = @{ status = 'Pending' } } } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $sp2
            $no = & $script:run @{ Resume = $true; StatePath = $sp2; Go = $null; ApprovedBy = $null }
            $no.Outcome | Should -Be 'PreconditionFailed'
            $no.Problem | Should -Match '-Go <ref>'
            Should -Invoke Invoke-ReleaseProdStep -ModuleName AITriad -Times 1 -Exactly
        }
        It 't/2393: -Resume over a recorded prod run that FINISHED failed stops (names the run and conclusion, points at a fresh -StatePath) and never re-attaches or dispatches' {
            $global:RelCompare.files = @('src/app.ts')
            $sp3 = Join-Path $global:RelTmp 'resume3.json'
            @{ version = 1; sha = $global:RelSha; target = 'Production'; go = @{ ref = "t/2391#4 $($global:RelSha)" }; steps = @{ prod = @{ runId = '88'; status = 'Failed'; result = 'GateRefused: x' } } } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $sp3
            Mock Get-ReleaseRun -ModuleName AITriad { [pscustomobject]@{ id = '88'; status = 'completed'; conclusion = 'failure' } }
            $r = & $script:run @{ Resume = $true; StatePath = $sp3; Go = "t/2391#5 $($global:RelSha)"; ApprovedBy = $null }
            $r.Outcome | Should -Be 'PreconditionFailed'
            $r.Problem | Should -Match '88'
            $r.Problem | Should -Match "finished 'failure'"
            $r.Problem | Should -Match 't/2391#4'
            $r.Problem | Should -Match 't/2391#5'
            Should -Invoke Invoke-ReleaseProdStep -ModuleName AITriad -Times 0 -Exactly -Because 'a finished failed run is never re-attached'
        }
    }

    Context 'Progress (§7)' {
        It 'level 2 has ParentId 1, and Clear-ReleaseProgress completes both levels' {
            InModuleScope AITriad {
                $script:TestCtx.ProgressEnabled = $true
                Update-ReleaseProgress -Ctx $script:TestCtx -Level 2 -Status 'x'
                Clear-ReleaseProgress -Ctx $script:TestCtx
            }
            Should -Invoke Write-ReleaseProgressRecord -ModuleName AITriad -ParameterFilter { $Splat.Id -eq 2 -and $Splat.ParentId -eq 1 -and -not $Splat.ContainsKey('Completed') } -Times 1 -Exactly
            Should -Invoke Write-ReleaseProgressRecord -ModuleName AITriad -ParameterFilter { $Splat.Id -eq 2 -and $Splat.Completed } -Times 1 -Exactly
            Should -Invoke Write-ReleaseProgressRecord -ModuleName AITriad -ParameterFilter { $Splat.Id -eq 1 -and $Splat.Completed } -Times 1 -Exactly
        }
        It 'no progress records at all without -Progress' {
            InModuleScope AITriad { Update-ReleaseProgress -Ctx $script:TestCtx -Level 1 -Status 'x'; Clear-ReleaseProgress -Ctx $script:TestCtx }
            Should -Invoke Write-ReleaseProgressRecord -ModuleName AITriad -Times 0 -Exactly
        }
        It 'level 1 percent is weighted by p50, not step count' {
            InModuleScope AITriad {
                $script:TestCtx.ProgressEnabled = $true
                $script:TestCtx.Plan = @([pscustomobject]@{ Key = 'preflight'; Label = 'Preflight' }, [pscustomobject]@{ Key = 'image'; Label = 'Container image' })
                $script:TestCtx.StepCount = 2; $script:TestCtx.CurrentStepIndex = 2; $script:TestCtx.CurrentStep = 'image'
                Update-ReleaseOverallProgress -Ctx $script:TestCtx -CurrentElapsedSec 0
            }
            # preflight p50 15 s vs image p50 ~325 s: step 2 of 2 starting is ~4%, not 50%.
            Should -Invoke Write-ReleaseProgressRecord -ModuleName AITriad -ParameterFilter { $Splat.Id -eq 1 -and $Splat.PercentComplete -lt 20 } -Times 1 -Exactly
        }
    }

    Context 'The cmdlet' {
        BeforeEach {
            Mock Write-Host -ModuleName AITriad { }
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'api -i repos/.*/commits/main$'; Do = { New-RelApi -Body @{ sha = $global:RelSha } } })
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'api -i repos/.*/commits/[0-9a-f]{40}$'; Do = { New-RelApi -Body @{ sha = $global:RelSha } } })
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'compare/'; Do = { New-RelApi -Body @{ status = 'ahead'; ahead_by = 1; behind_by = 0; files = @(); commits = @() } } })
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'commits\?sha='; Do = { New-RelApi -Body @(@{ sha = $global:RelSha }) } })
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'ci.yml/runs\?head_sha'; Do = { New-RelApi -Body @{ workflow_runs = @(@{ id = 900; event = 'push'; head_branch = 'main'; status = 'completed'; conclusion = 'success' }) } } })
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'check-runs\?check_name=ci-gate'; Do = { New-RelApi -Body @{ check_runs = @(@{ name = 'ci-gate'; status = 'completed'; conclusion = 'success'; started_at = '2026-12-01T10:00:00Z'; details_url = 'https://github.com/x/actions/runs/900/job/1' }) } } })
            New-RelRun -Id 900 -Workflow 'ci.yml' -Title 'CI' -Status 'completed' -Conclusion 'success' -Event 'push' -Jobs @((New-RelJob -Id 1 -Name 'test-container'))
        }
        It '-WhatIf makes no write call: no dispatch, cancel, rerun or az mutation reaches the seam' {
            $p = Deploy-TaxEditorRelease -WhatIf -PassThru -StatePath (Join-Path $global:RelTmp 'x.json') -LogPath (Join-Path $global:RelTmp 'w.jsonl')
            $p.Sha | Should -Be $global:RelSha
            $writes = @($global:RelFake.Calls | Where-Object { $_.Args -match '^(workflow run|run cancel|run rerun)|-X (POST|PUT|PATCH|DELETE)' -or ($_.Name -eq 'az' -and $_.Args -match ' (update|create|activate|deactivate|set|delete) ') })
            $writes.Count | Should -Be 0
            $global:RelFake.Dispatches.Count | Should -Be 0
        }
        It 't/949: the production what-if plan shows the dispatch WITH go_ref (the what-if must not lie about the dispatch the workflow now requires)' {
            InModuleScope AITriad {
                $script:TestCtx.Target = 'Production'
                $plan = Get-ReleaseWhatIfPlan -Ctx $script:TestCtx 3>$null 6>$null
                $line = @(@($plan.WouldDispatch) | Where-Object { $_ -match 'deploy-azure' })
                $line.Count | Should -Be 1 -Because (($plan | Format-List * | Out-String))
                $line[0] | Should -Match "-f sha=$global:RelSha"
                $line[0] | Should -Match "-f go_ref='t/N#M <the ticket comment that records the go> $global:RelSha'"
                $line[0] | Should -Match 'refuses a production dispatch without go_ref'
                $script:TestCtx.Target = 'Staging'
                $stage = Get-ReleaseWhatIfPlan -Ctx $script:TestCtx 3>$null 6>$null
                @(@($stage.WouldDispatch) | Where-Object { $_ -match 'deploy-azure' }).Count | Should -Be 0 -Because 'a staging what-if never mentions the production dispatch'
            }
            $global:RelFake.Dispatches.Count | Should -Be 0
        }
        It 'exit code 0 and no dispatch when staging already serves the SHA' {
            $global:RelFake.StagingSha = $global:RelSha
            $r = Deploy-TaxEditorRelease -PassThru -StatePath (Join-Path $global:RelTmp "$global:RelSha.json") -LogPath (Join-Path $global:RelTmp 'a.jsonl') -InformationAction SilentlyContinue
            $r.Outcome | Should -Be 'Succeeded'
            $LASTEXITCODE | Should -Be 0
            $global:RelFake.Dispatches.Count | Should -Be 0
        }
        It 'a precondition failure exits 5, writes the run log and a diagnosis, and offers the -Resume command' {
            $global:RelFake.Scopes = 'gist, read:org'   # no repo/workflow scope
            $r = Deploy-TaxEditorRelease -PassThru -StatePath (Join-Path $global:RelTmp "$global:RelSha.json") -LogPath (Join-Path $global:RelTmp 'b.jsonl') -InformationAction SilentlyContinue
            $r.Outcome | Should -Be 'PreconditionFailed'
            $LASTEXITCODE | Should -Be 5
            $r.Problem | Should -Match 'scope'
            Test-Path (Join-Path $global:RelTmp 'b.jsonl') | Should -BeTrue
            Test-Path (Join-Path $global:RelTmp 'b.diagnosis.md') | Should -BeTrue
        }
        It 'progress records are cleared even when the run throws' {
            $global:RelFake.Scopes = 'gist'
            $null = Deploy-TaxEditorRelease -Progress -PassThru -StatePath (Join-Path $global:RelTmp "$global:RelSha.json") -LogPath (Join-Path $global:RelTmp 'c.jsonl') -InformationAction SilentlyContinue
            Should -Invoke Write-ReleaseProgressRecord -ModuleName AITriad -ParameterFilter { $Splat.Id -eq 1 -and $Splat.Completed } -Times 1
            Should -Invoke Write-ReleaseProgressRecord -ModuleName AITriad -ParameterFilter { $Splat.Id -eq 2 -and $Splat.Completed } -Times 1
        }
        It 'production without -Go is refused before the build, and a go for another SHA too (nothing dispatched)' {
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = "commits/$($global:RelSha)$"; Do = { New-RelApi -Body @{ sha = $global:RelSha } } })
            $r = Deploy-TaxEditorRelease -Target Production -Sha $global:RelSha -ApprovedBy 'PI' -Confirm:$false -PassThru -StatePath (Join-Path $global:RelTmp 'g1.json') -LogPath (Join-Path $global:RelTmp 'g1.jsonl') -InformationAction SilentlyContinue 3>$null
            $r.Outcome | Should -Be 'PreconditionFailed'
            $r.Problem | Should -Match '-Go <ref>'
            $r2 = Deploy-TaxEditorRelease -Target Production -Sha $global:RelSha -Go "t/946#9 sha $global:RelOld" -ApprovedBy 'PI' -Confirm:$false -PassThru -StatePath (Join-Path $global:RelTmp 'g2.json') -LogPath (Join-Path $global:RelTmp 'g2.jsonl') -InformationAction SilentlyContinue 3>$null
            $r2.Problem | Should -Match 'never carries over'
            $global:RelFake.Dispatches.Count | Should -Be 0
        }
        It 'production without -Sha is refused before anything else' {
            $r = Deploy-TaxEditorRelease -Target Production -PassThru -LogPath (Join-Path $global:RelTmp 'd.jsonl') -InformationAction SilentlyContinue
            $r.Outcome | Should -Be 'PreconditionFailed'
            $r.Problem | Should -Match 'explicit -Sha'
            $global:RelFake.Dispatches.Count | Should -Be 0
        }
        It 'B6: a failed most-recent build is reported as a warning before anything is dispatched' {
            New-RelRun -Id 950 -Workflow 'container.yml' -Title 'Container Image (sha-x) (push=true)' -Status 'completed' -Conclusion 'failure'
            $global:RelFake.StagingSha = $global:RelSha
            $r = Deploy-TaxEditorRelease -PassThru -StatePath (Join-Path $global:RelTmp "$global:RelSha.json") -LogPath (Join-Path $global:RelTmp 'e.jsonl') -InformationAction SilentlyContinue 3>$null
            ($r.Warnings -join ' ') | Should -Match 'B6'
        }
    }

    Context 'D1 orphaned prod run: -IgnoreOrphanRun (t/1543)' {
        BeforeEach {
            $global:OrphanOther = ('1' * 40)
            $global:OrphanTitle = "Deploy to Azure (production, sha-$global:OrphanOther)"
            # The tool's own cancel and force-cancel are refused, as GitHub did in the 2026-12-07 outage.
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = '^run cancel 900'; Do = { $global:RelFake.Cancels.Add('900'); New-RelOut -Exit 1 -Err 'HTTP 409: Cannot cancel a workflow run that is completed' } })
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'force-cancel'; Do = { New-RelOut -Exit 1 -Err 'HTTP 409: Cannot cancel a workflow run that is not queued yet' } })
        }
        AfterAll { Remove-Variable -Name OrphanOther, OrphanTitle -Scope Global -ErrorAction SilentlyContinue }

        It 'ignores ONLY the named run when it is a prod run, 60 min old, with 0 jobs and the tool''s cancel failed; records it, logs a WARN and saves it in the state' {
            New-RelRun -Id 900 -Workflow 'deploy-azure.yml' -Title $global:OrphanTitle -Status 'queued' -Created $global:RelFake.Now.AddMinutes(-60) -Jobs @()
            InModuleScope AITriad {
                $r = Wait-ReleaseOtherDeploys -Ctx $script:TestCtx -Sha $global:RelSha -IgnoreOrphanRun '900'
                $r.Waited | Should -BeFalse
                $o = $script:TestCtx.State['orphanIgnored']
                $o['runId'] | Should -Be '900'
                $o['jobs'] | Should -Be 0
                $o['ageMinutes'] | Should -BeGreaterThan 30
                ($o['cancelAttempts'] -join ';') | Should -Match 'cancel exit 1;force-cancel exit 1'
            }
            @($global:RelFake.Calls | Where-Object { $_.Args -match '^run cancel 900' }).Count | Should -Be 1
            @($global:RelFake.Calls | Where-Object { $_.Args -match 'force-cancel' }).Count | Should -Be 1
            $global:RelFake.Dispatches.Count | Should -Be 0
        }
        It '(a) a run with a job is NOT an orphan: a Stop naming condition a, and no cancel is attempted' {
            New-RelRun -Id 900 -Workflow 'deploy-azure.yml' -Title $global:OrphanTitle -Status 'queued' -Created $global:RelFake.Now.AddMinutes(-60) -Jobs @((New-RelJob -Id 5 -Name 'resolve' -Status 'queued'))
            InModuleScope AITriad {
                { Wait-ReleaseOtherDeploys -Ctx $script:TestCtx -Sha $global:RelSha -IgnoreOrphanRun '900' } | Should -Throw '*condition (a: 0 jobs)*'
                $script:TestCtx.State.ContainsKey('orphanIgnored') | Should -BeFalse
            }
            @($global:RelFake.Calls | Where-Object { $_.Args -match 'cancel' }).Count | Should -Be 0
        }
        It '(b) the age floor is MORE than 30 minutes: 10 and exactly 30 are refused, 31 passes' {
            New-RelRun -Id 900 -Workflow 'deploy-azure.yml' -Title $global:OrphanTitle -Status 'queued' -Created $global:RelFake.Now.AddMinutes(-10) -Jobs @()
            InModuleScope AITriad {
                { Wait-ReleaseOtherDeploys -Ctx $script:TestCtx -Sha $global:RelSha -IgnoreOrphanRun '900' } | Should -Throw '*condition (b: older than 30 minutes)*'
            }
            $global:RelFake.Runs['900'].Run.created_at = $global:RelFake.Now.AddMinutes(-30).ToString('o')
            InModuleScope AITriad {
                { Wait-ReleaseOtherDeploys -Ctx $script:TestCtx -Sha $global:RelSha -IgnoreOrphanRun '900' } | Should -Throw '*condition (b: older than 30 minutes)*'
            }
            @($global:RelFake.Calls | Where-Object { $_.Args -match 'cancel' }).Count | Should -Be 0
            $global:RelFake.Runs['900'].Run.created_at = $global:RelFake.Now.AddMinutes(-31).ToString('o')
            InModuleScope AITriad {
                { Wait-ReleaseOtherDeploys -Ctx $script:TestCtx -Sha $global:RelSha -IgnoreOrphanRun '900' } | Should -Not -Throw
            }
        }
        It '(c) a staging run is never ignored: a Stop naming condition c' {
            New-RelRun -Id 900 -Workflow 'deploy-azure.yml' -Title "Deploy to Azure (staging, sha-$global:OrphanOther)" -Status 'queued' -Created $global:RelFake.Now.AddMinutes(-60) -Jobs @()
            InModuleScope AITriad {
                { Wait-ReleaseOtherDeploys -Ctx $script:TestCtx -Sha $global:RelSha -IgnoreOrphanRun '900' } | Should -Throw '*condition (c: same environment)*'
            }
            @($global:RelFake.Calls | Where-Object { $_.Args -match 'cancel' }).Count | Should -Be 0
        }
        It '(d) when the tool''s own cancel WORKS the run is cancelled and nothing is ignored' {
            New-RelRun -Id 900 -Workflow 'deploy-azure.yml' -Title $global:OrphanTitle -Status 'queued' -Created $global:RelFake.Now.AddMinutes(-60) -Jobs @()
            $global:RelFake.Handlers.Clear()   # the built-in 'gh run cancel' completes the run
            InModuleScope AITriad {
                $r = Wait-ReleaseOtherDeploys -Ctx $script:TestCtx -Sha $global:RelSha -IgnoreOrphanRun '900'
                $r.Waited | Should -BeFalse
                $script:TestCtx.State.ContainsKey('orphanIgnored') | Should -BeFalse
            }
            $global:RelFake.Cancels | Should -Contain '900'
        }
        It 'any OTHER in-flight prod run still blocks D1 (the named orphan does not widen the skip)' {
            New-RelRun -Id 900 -Workflow 'deploy-azure.yml' -Title $global:OrphanTitle -Status 'queued' -Created $global:RelFake.Now.AddMinutes(-60) -Jobs @()
            New-RelRun -Id 901 -Workflow 'deploy-azure.yml' -Title "Deploy to Azure (production, sha-$('2' * 40))" -Status 'in_progress' -Created $global:RelFake.Now.AddMinutes(-5) -Jobs @((New-RelJob -Id 6 -Name 'deploy' -Status 'in_progress'))
            InModuleScope AITriad {
                { Wait-ReleaseOtherDeploys -Ctx $script:TestCtx -Sha $global:RelSha -IgnoreOrphanRun '900' } | Should -Throw '*Another prod deploy*run 901*'
            }
            @($global:RelFake.Calls | Where-Object { $_.Args -match 'cancel 901|runs/901/force-cancel' }).Count | Should -Be 0
        }
        It 'without the parameter the orphan blocks D1 as before' {
            New-RelRun -Id 900 -Workflow 'deploy-azure.yml' -Title $global:OrphanTitle -Status 'queued' -Created $global:RelFake.Now.AddMinutes(-60) -Jobs @()
            InModuleScope AITriad {
                { Wait-ReleaseOtherDeploys -Ctx $script:TestCtx -Sha $global:RelSha } | Should -Throw '*Another prod deploy*run 900*'
            }
        }
        It 'a run id that is not an in-flight prod deploy for another commit (not found, or the run for THIS sha) is refused, never ignored' {
            New-RelRun -Id 902 -Workflow 'deploy-azure.yml' -Title "Deploy to Azure (production, sha-$global:RelSha)" -Status 'queued' -Created $global:RelFake.Now.AddMinutes(-60) -Jobs @()
            InModuleScope AITriad {
                { Wait-ReleaseOtherDeploys -Ctx $script:TestCtx -Sha $global:RelSha -IgnoreOrphanRun '999' } | Should -Throw '*names no in-flight prod deploy*'
                { Wait-ReleaseOtherDeploys -Ctx $script:TestCtx -Sha $global:RelSha -IgnoreOrphanRun '902' } | Should -Throw '*names no in-flight prod deploy*'
            }
        }
        It 'the parameter is numeric only and reaches the prod preflight: a non-numeric id is rejected at binding' {
            { Deploy-TaxEditorRelease -Sha $global:RelSha -Target Production -IgnoreOrphanRun '9; calc' -WhatIf } | Should -Throw '*IgnoreOrphanRun*'
            (Get-Command Deploy-TaxEditorRelease).Parameters['IgnoreOrphanRun'].ParameterSets.Keys | Should -Contain 'Release'
        }
    }

    Context 'a prod run waiting on the PI environment approval is not an S1 stall (t/1549)' {
        BeforeEach {
            $global:ApvUrl = 'https://github.com/AI-Rosetta-Stone/ai-triad-research/deployments/activity_log?environments_filter=production'
            New-RelRun -Id 700 -Workflow 'deploy-azure.yml' -Title 'Deploy to Azure (production, sha-49e329f39a1b2c3d4e5f60718293a4b5c6d7e8f9)' -Status 'waiting' -Jobs @((New-RelJob -Id 7 -Name 'deploy' -Status 'waiting' -Steps @('Approve')))
            $global:RelFake.OrgRunning = 0   # an S1 classification would end in the 'outage' stop: any S1 is visible
            $global:ApvMode = 'pending'
            $global:RelFake.Handlers.Add([pscustomobject]@{ Name = 'gh'; Pattern = 'actions/runs/700/pending_deployments'; Do = {
                        switch ($global:ApvMode) {
                            'pending' { New-RelApi -Body @(@{ environment = @{ name = 'production'; html_url = $global:ApvUrl }; reviewers = @(@{ type = 'User'; reviewer = @{ login = 'the-pi' } }, @{ type = 'Team'; reviewer = @{ slug = 'release-approvers' } }) }) }
                            'noreviewers' { New-RelApi -Body @(@{ environment = @{ name = 'production'; html_url = $global:ApvUrl } }) }
                            'none' { New-RelApi -Body @() }
                            'fail' { New-RelApi -Status 403 -Body @{ message = 'Resource not accessible by integration' } }
                        } } })
            $complete = { $global:RelFake.Runs['700'].Run.status = 'completed'; $global:RelFake.Runs['700'].Run.conclusion = 'success'; $global:RelFake.Runs['700'].Jobs = @() }
            Set-Variable -Name ApvComplete -Scope Global -Value $complete
        }
        AfterAll { Remove-Variable -Name ApvUrl, ApvMode, ApvComplete -Scope Global -ErrorAction SilentlyContinue }

        It 'a pending environment review is reported as awaiting PI approval with the review URL, is NOT classified S1, and the run is watched to its end' {
            $global:RelFake.OnSleep = { if ($global:RelFake.Sleeps -gt 20) { & $global:ApvComplete } }   # 21 x 120 s, far past the 900 s no-progress limit
            InModuleScope AITriad {
                $VerbosePreference = 'Continue'
                $out = & { Wait-ReleaseRun -Ctx $script:TestCtx -RunId '700' -Workflow 'deploy-azure.yml' -StepKey 'prod' -Policy Production } 4>&1 3>&1
                @($out | Where-Object { $_ -is [pscustomobject] -and $_.PSObject.Properties['Run'] })[0].Run.conclusion | Should -Be 'success'
                $w = (@($out | Where-Object { $_ -is [System.Management.Automation.VerboseRecord] }) | ForEach-Object { $_.Message }) -join "`n"
                $warnings = @($out | Where-Object { $_ -is [System.Management.Automation.WarningRecord] } | ForEach-Object { $_.Message }) -join "`n"
                $warnings | Should -Not -Match 'awaiting approval'   # an Info line, not a WARN (DeployAzure p/227#163 (1))
                $w | Should -Match "run 700, sha-49e329f, dispatched 2026-12-01 12:00Z is awaiting approval by the environment's reviewer\(s\) \(environment production; who can approve: the-pi, team release-approvers\)"
                $w | Should -Match ([regex]::Escape($global:ApvUrl))
                $w | Should -Not -Match 'classified S1'
            }
            @($global:RelFake.Calls | Where-Object { $_.Args -match 'actions/runs\?status=in_progress' }).Count | Should -Be 0   # the S1 org-wide count never ran
        }
        It 'the approval clock is separate from the hard budget: 80 minutes awaiting approval (past the hard budget) is not a Stalled stop' {
            $global:RelFake.OnSleep = { if ($global:RelFake.Sleeps -gt 40) { & $global:ApvComplete } }
            InModuleScope AITriad {
                $script:TestCtx.Durations['policy'] = @{ approvalWaitSec = 100000 }
                $hard = (Get-ReleaseBudget -Ctx $script:TestCtx -StepKey 'prod').HardSec
                $hard | Should -BeLessThan 4800
                (Wait-ReleaseRun -Ctx $script:TestCtx -RunId '700' -Workflow 'deploy-azure.yml' -StepKey 'prod' -Policy Production 3>$null).Run.conclusion | Should -Be 'success'
            }
        }
        It 'the approval clock expires at 60 minutes with a Stop that says approval is still pending (not an outage)' {
            $global:RelFake.OnSleep = { if ($global:RelFake.Sleeps -gt 100) { throw 'RUNAWAY: the approval clock never expired' } }
            InModuleScope AITriad {
                $e = $null
                try { Wait-ReleaseRun -Ctx $script:TestCtx -RunId '700' -Workflow 'deploy-azure.yml' -StepKey 'prod' -Policy Production 3>$null } catch { $e = $_ }
                $e | Should -Not -BeNullOrEmpty
                $e.Exception.Message | Should -Match "run 700, sha-49e329f, dispatched 2026-12-01 12:00Z is still awaiting approval by the environment's reviewer\(s\) \(environment production; who can approve: the-pi, team release-approvers\)"
                $e.Exception.Message | Should -Not -Match 'PI approval'
                $e.TargetObject['ReleaseClass'] | Should -Be 'Stalled'   # no neutral class exists in New-ReleaseStop's set (t/1549)
                ($e.TargetObject['NextSteps'] -join ' ') | Should -Match 'Approve it ONLY if this is the release you started \(run 700, sha-49e329f'
                $e.Exception.Message | Should -Not -Match 'outage|RUNAWAY'
                ($e.TargetObject['NextSteps'] -join ' ') | Should -Match 'Resume'
            }
            $global:RelFake.Sleeps | Should -BeGreaterThan 28
            $global:RelFake.Sleeps | Should -BeLessThan 40
        }
        It 'when GitHub does not list the reviewers the message says the environment reviewers can approve, never an empty list' {
            $global:ApvMode = 'noreviewers'
            $global:RelFake.OnSleep = { if ($global:RelFake.Sleeps -gt 2) { & $global:ApvComplete } }
            InModuleScope AITriad {
                $VerbosePreference = 'Continue'
                $out = & { Wait-ReleaseRun -Ctx $script:TestCtx -RunId '700' -Workflow 'deploy-azure.yml' -StepKey 'prod' -Policy Production } 4>&1 3>&1
                $w = (@($out | Where-Object { $_ -is [System.Management.Automation.VerboseRecord] }) | ForEach-Object { $_.Message }) -join "`n"
                $w | Should -Match 'the environment reviewers can approve \(GitHub did not list them\)'
                $w | Should -Not -Match 'who can approve: \)'
            }
        }
        It 'the run id and the sha being deployed appear in BOTH texts, and the Stop says to approve only the release you started' {
            $global:RelFake.OnSleep = { if ($global:RelFake.Sleeps -gt 100) { throw 'RUNAWAY' } }
            InModuleScope AITriad {
                $VerbosePreference = 'Continue'
                $e = $null; $out = $null
                try { $out = & { Wait-ReleaseRun -Ctx $script:TestCtx -RunId '700' -Workflow 'deploy-azure.yml' -StepKey 'prod' -Policy Production } 4>&1 3>$null } catch { $e = $_ }
                $e | Should -Not -BeNullOrEmpty
                $stop = $e.Exception.Message + ' ' + ($e.TargetObject['NextSteps'] -join ' ')
                foreach ($needle in 'run 700', 'sha-49e329f', 'dispatched 2026-12-01 12:00Z') { $stop | Should -Match ([regex]::Escape($needle)) }
                ($e.TargetObject['NextSteps'] -join ' ') | Should -Match 'Approve it ONLY if this is the release you started'
                ($e.TargetObject['NextSteps'] -join ' ') | Should -Match 'Reject it if it is not'
            }
            $global:RelFake.Calls.Count | Should -BeGreaterThan 0
        }
        It 'an unreadable pending_deployments is today''s behaviour plus a WARN: the wait is classified S1 as before' {
            $global:ApvMode = 'fail'
            InModuleScope AITriad {
                $e = $null; $out = $null
                try { $out = & { Wait-ReleaseRun -Ctx $script:TestCtx -RunId '700' -Workflow 'deploy-azure.yml' -StepKey 'prod' -Policy Production } 3>&1 } catch { $e = $_ }
                $e.Exception.Message | Should -Match '0 jobs are running anywhere in the org'
            }
        }
        It 'the unreadable read is logged once as a WARN naming the fallback' {
            $global:ApvMode = 'fail'
            InModuleScope AITriad {
                $w = @()
                try { Wait-ReleaseRun -Ctx $script:TestCtx -RunId '700' -Workflow 'deploy-azure.yml' -StepKey 'prod' -Policy Production 3>&1 | ForEach-Object { if ($_ -is [System.Management.Automation.WarningRecord]) { $w += $_.Message } } } catch { }
                @($w | Where-Object { $_ -match 'pending approvals could not be read' }).Count | Should -Be 1
            }
        }
        It 'a waiting run with NO pending review is still S1 (a real stall), not an approval wait' {
            $global:ApvMode = 'none'
            InModuleScope AITriad {
                { Wait-ReleaseRun -Ctx $script:TestCtx -RunId '700' -Workflow 'deploy-azure.yml' -StepKey 'prod' -Policy Production 3>$null } | Should -Throw '*0 jobs are running anywhere in the org*'
            }
        }
        It 'when the approval is granted after 56 minutes (past the hard budget) the run is watched on to completion, the approval time not counted against the budget' {
            $global:RelFake.OnSleep = {
                if ($global:RelFake.Sleeps -eq 28) { $global:ApvMode = 'none'; $global:RelFake.Runs['700'].Run.status = 'in_progress'; $global:RelFake.Runs['700'].Jobs = @((New-RelJob -Id 7 -Name 'deploy' -Status 'in_progress' -Steps @('a', 'b') -Current 0)) }
                if ($global:RelFake.Sleeps -eq 31) { & $global:ApvComplete }
            }
            InModuleScope AITriad {
                $out = & { Wait-ReleaseRun -Ctx $script:TestCtx -RunId '700' -Workflow 'deploy-azure.yml' -StepKey 'prod' -Policy Production } 3>&1
                @($out | Where-Object { $_ -is [pscustomobject] -and $_.PSObject.Properties['Run'] })[0].Run.conclusion | Should -Be 'success'
            }
        }
    }
}
