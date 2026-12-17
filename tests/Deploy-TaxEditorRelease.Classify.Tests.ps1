# Tag: unit (Deploy-TaxEditorRelease)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Deploy-TaxEditorRelease classifiers: one two-armed test per prompt §6 catalog row whose rule is a pure
    function (the failure arm gets the right class, the clean arm passes without noise). Fixtures under
    tests/fixtures/release are recorded responses (jobs converted to the REST shape; logs are real tails).
    Runs under Set-StrictMode -Version Latest, like the calling context (lesson #426).
#>

BeforeAll {
    Set-StrictMode -Version Latest
    $ModulePath = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1'
    Import-Module $ModulePath -Force -WarningAction SilentlyContinue
    $script:Fx = Join-Path $PSScriptRoot 'fixtures' 'release'
}

Describe 'GitHub API failure classification (G1-G4)' -Tag 'unit' {
    It 'G1 failure arm: 403 with x-ratelimit-remaining 0 is RateLimited, with the reset time' {
        InModuleScope AITriad {
            $reset = [DateTimeOffset]::UtcNow.AddMinutes(6).ToUnixTimeSeconds()
            $v = Get-ReleaseApiFailureClass -Status 403 -Headers @{ 'x-ratelimit-remaining' = '0'; 'x-ratelimit-reset' = "$reset" } -Message 'API rate limit exceeded for user ID 1.'
            $v.Class | Should -Be 'RateLimited'
            $v.Reset | Should -Not -BeNullOrEmpty
        }
    }
    It 'G1 clean arm: a 403 with quota left is a permission problem (Precondition), not a rate limit (t/125)' {
        InModuleScope AITriad {
            $v = Get-ReleaseApiFailureClass -Status 403 -Headers @{ 'x-ratelimit-remaining' = '4211' } -Message 'Resource not accessible by integration'
            $v.Class | Should -Be 'Precondition'
        }
    }
    It 'G1: a 403 that names a rate limit is confirmed with the probe before it counts' {
        InModuleScope AITriad {
            $first = Get-ReleaseApiFailureClass -Status 403 -Message 'API rate limit exceeded'
            $first.NeedsProbe | Should -BeTrue
            $probe = [pscustomobject]@{ Core = [pscustomobject]@{ Remaining = 0; Reset = [datetime]::UtcNow.AddMinutes(3) }; GraphQL = $null }
            (Get-ReleaseApiFailureClass -Status 403 -Message 'API rate limit exceeded' -Probe $probe).Class | Should -Be 'RateLimited'
            $probe.Core.Remaining = 900
            (Get-ReleaseApiFailureClass -Status 403 -Message 'API rate limit exceeded' -Probe $probe).Class | Should -Be 'Transient'
        }
    }
    It 'G2: a GraphQL 403 is judged against the GraphQL pool, not the REST pool' {
        InModuleScope AITriad {
            $probe = [pscustomobject]@{ Core = [pscustomobject]@{ Remaining = 4000; Reset = [datetime]::UtcNow }; GraphQL = [pscustomobject]@{ Remaining = 0; Reset = [datetime]::UtcNow.AddMinutes(70) } }
            $v = Get-ReleaseApiFailureClass -Status 403 -Headers @{ 'x-ratelimit-remaining' = '0'; 'x-ratelimit-resource' = 'graphql' } -Probe $probe
            $v.Class | Should -Be 'RateLimited'
            $v.Resource | Should -Be 'graphql'
        }
    }
    It 'G3: reads .rate and .resources.graphql from a recorded rate_limit response' {
        InModuleScope AITriad -Parameters @{ Fx = $script:Fx } {
            param($Fx)
            $body = Get-Content -Raw (Join-Path $Fx 'rate_limit.ok.json') | ConvertFrom-Json
            $rl = Get-ReleaseRateLimitFromBody -Body $body
            $rl.Core.Limit | Should -Be 5000
            $rl.GraphQL | Should -Not -BeNullOrEmpty
            $rl.Core.Reset | Should -BeOfType [datetime]
        }
    }
    It 'G3 empty arm: a body without .rate or .resources.core yields $null (never a silent zero)' {
        InModuleScope AITriad {
            Get-ReleaseRateLimitFromBody -Body ([pscustomobject]@{ rate_limit = @{ remaining = 0 } }) | Should -BeNullOrEmpty
        }
    }
    It 'G4 failure arm: <Name> is Transient' -ForEach @(
        @{ Name = 'HTTP 500'; Status = 500; Msg = 'Server Error'; Hdr = @{} }
        @{ Name = 'HTTP 502'; Status = 502; Msg = 'Bad Gateway'; Hdr = @{} }
        @{ Name = 'secondary limit'; Status = 403; Msg = 'You have exceeded a secondary rate limit'; Hdr = @{ 'x-ratelimit-remaining' = '3000' } }
        @{ Name = '429 with quota left'; Status = 429; Msg = 'Too Many Requests'; Hdr = @{ 'x-ratelimit-remaining' = '3000' } }
        @{ Name = 'connection reset'; Status = 0; Msg = 'read: connection reset by peer'; Hdr = @{} }
    ) {
        InModuleScope AITriad -Parameters $_ {
            param($Status, $Msg, $Hdr)
            (Get-ReleaseApiFailureClass -Status $Status -Headers $Hdr -Message $Msg).Class | Should -Be 'Transient'
        }
    }
    It 'G4 clean arm: a 404 is NotFound, not Transient (no pointless retries)' {
        InModuleScope AITriad { (Get-ReleaseApiFailureClass -Status 404).Class | Should -Be 'NotFound' }
    }
    It 'parses gh api -i output: status, lower-cased headers, JSON body' {
        InModuleScope AITriad {
            $raw = "HTTP/2.0 403 Forbidden`r`nX-Ratelimit-Remaining: 0`r`nX-Ratelimit-Reset: 1796122566`r`n`r`n{`"message`":`"API rate limit exceeded`"}"
            $p = ConvertFrom-ReleaseGhApiOutput -Raw $raw
            $p.Status | Should -Be 403
            $p.Headers['x-ratelimit-remaining'] | Should -Be '0'
            $p.Body.message | Should -Be 'API rate limit exceeded'
        }
    }
    It 'parses empty gh output as status 0 (the empty-result arm)' {
        InModuleScope AITriad { (ConvertFrom-ReleaseGhApiOutput -Raw '').Status | Should -Be 0 }
    }
}

Describe 'CI rules (C2, C3, C5, C7)' -Tag 'unit' {
    It 'C2: trusted events are push to main or epic/**, merge_group and workflow_dispatch; pull_request never' -ForEach @(
        @{ E = 'push'; B = 'main'; T = $true }, @{ E = 'push'; B = 'epic/t1-hotfix'; T = $true }, @{ E = 'merge_group'; B = 'gh-readonly-queue/main/pr-1'; T = $true }
        @{ E = 'workflow_dispatch'; B = 'feature'; T = $true }, @{ E = 'pull_request'; B = 'main'; T = $false }, @{ E = 'push'; B = 'feature/x'; T = $false }
    ) {
        InModuleScope AITriad -Parameters $_ { param($E, $B, $T) Test-ReleaseTrustedEvent -Event $E -HeadBranch $B | Should -Be $T }
    }
    It 't/599: a skipped test-container counts only from a push to main' {
        InModuleScope AITriad {
            Test-ReleaseTestContainerCountsGreen -Result 'skipped' -Event 'push' -HeadBranch 'main' | Should -BeTrue
            Test-ReleaseTestContainerCountsGreen -Result 'skipped' -Event 'merge_group' -HeadBranch 'q' | Should -BeFalse
            Test-ReleaseTestContainerCountsGreen -Result 'success' -Event 'merge_group' -HeadBranch 'q' | Should -BeTrue
        }
    }
    It 'C3 failure arm: a code file since the CI ancestor means no docs-only pass' {
        InModuleScope AITriad {
            $r = Test-ReleaseDocsOnlyChange -Files @('docs/a.md', 'taxonomy-editor/src/x.ts') -PathsIgnore @('**.md', 'docs/**', 'deploy/azure/runbooks/**')
            $r.DocsOnly | Should -BeFalse
            $r.CodeFiles | Should -Be @('taxonomy-editor/src/x.ts')
        }
    }
    It 'C3 clean arm: docs-only changes are accepted; the empty change list is docs-only' {
        InModuleScope AITriad {
            (Test-ReleaseDocsOnlyChange -Files @('README.md', 'deploy/azure/runbooks/x.txt') -PathsIgnore @('**.md', 'docs/**', 'deploy/azure/runbooks/**')).DocsOnly | Should -BeTrue
            (Test-ReleaseDocsOnlyChange -Files @() -PathsIgnore @('**.md')).DocsOnly | Should -BeTrue
        }
    }
    It 'C3: paths-ignore is read from verify-deploy-ci.sh (one source), not copied' {
        InModuleScope AITriad {
            $globs = Get-ReleaseCiPathsIgnore -ScriptPath (Join-Path (Get-CodeRoot) 'operations' 'devops' 'verify-deploy-ci.sh')
            $globs | Should -Contain 'docs/**'
            $globs.Count | Should -BeGreaterThan 0
        }
    }
    It 'C5: job names match by prefix (matrix suffixes)' {
        InModuleScope AITriad {
            Test-ReleaseJobName -Actual 'test-electron (taxonomy-editor)' -Expected 'test-electron' | Should -BeTrue
            Test-ReleaseJobName -Actual 'test-electron-coverage' -Expected 'test-electron' | Should -BeFalse
            Test-ReleaseJobName -Actual $null -Expected 'x' | Should -BeFalse
        }
    }
    It 'C7 failure arm: a known-flaky signature matches once' {
        InModuleScope AITriad {
            $e = @(@{ id = 'hf'; job = 'test-electron'; step = ''; pattern = 'huggingface\.co.*timed out'; evidence = 't/55' })
            (Test-ReleaseKnownFlaky -Entries $e -Job 'test-electron (x)' -Step 'Run tests' -Log 'GET https://huggingface.co/x timed out').Flaky | Should -BeTrue
        }
    }
    It 'C7 clean arm: a real failure matches nothing and is never re-run; no entries means never flaky' {
        InModuleScope AITriad {
            $e = @(@{ id = 'hf'; job = 'test-electron'; step = ''; pattern = 'huggingface\.co.*timed out'; evidence = 't/55' })
            (Test-ReleaseKnownFlaky -Entries $e -Job 'test-electron' -Step 'Run tests' -Log 'expected 3 to be 4').Flaky | Should -BeFalse
            (Test-ReleaseKnownFlaky -Entries @() -Job 'test-electron' -Step 's' -Log 'x').Flaky | Should -BeFalse
        }
    }
}

Describe 'Container build failures (B1, B3, B4, mined K2-K9)' -Tag 'unit' {
    It 'B1 failure arm: the recorded Trivy failure is GateRefused and never re-run' {
        InModuleScope AITriad -Parameters @{ Fx = $script:Fx } {
            param($Fx)
            $j = Get-Content -Raw (Join-Path $Fx 'container-trivy-B1.jobs.json') | ConvertFrom-Json
            $v = Get-ReleaseContainerFailureVerdict -Jobs $j.jobs -Log (Get-Content -Raw (Join-Path $Fx 'container-trivy-B1.log.txt'))
            $v.Class | Should -Be 'GateRefused'
            $v.RowId | Should -Be 'B1'
            $v.Rerun | Should -BeFalse
        }
    }
    It 'B4/K5 failure arm: the recorded ci-gate 403 ("CI run N failed") is RateLimited and re-runnable, not a CI failure' {
        InModuleScope AITriad -Parameters @{ Fx = $script:Fx } {
            param($Fx)
            $j = Get-Content -Raw (Join-Path $Fx 'container-ratelimit-K5.jobs.json') | ConvertFrom-Json
            $v = Get-ReleaseContainerFailureVerdict -Jobs $j.jobs -Log (Get-Content -Raw (Join-Path $Fx 'container-ratelimit-K5.log.txt'))
            $v.Class | Should -Be 'RateLimited'
            $v.Rerun | Should -BeTrue
        }
    }
    It 'B clean arm: a recorded green build has no failed step' {
        InModuleScope AITriad -Parameters @{ Fx = $script:Fx } {
            param($Fx)
            $j = Get-Content -Raw (Join-Path $Fx 'container-success.jobs.json') | ConvertFrom-Json
            Get-ReleaseFailedStep -Jobs $j.jobs | Should -BeNullOrEmpty
        }
    }
    It 'B2: in the recorded green dispatched build, smoke-published is skipped (expected, not a failure)' {
        $j = Get-Content -Raw (Join-Path $script:Fx 'container-success.jobs.json') | ConvertFrom-Json
        ($j.jobs | Where-Object name -eq 'smoke-published').conclusion | Should -Be 'skipped'
    }
    It 'mined <Row>: <Text> is <Class>' -ForEach @(
        @{ Row = 'K2'; Class = 'Precondition'; Text = "##[error]The process '/usr/bin/git' failed with exit code 1`n  ref: ee0821a77" }
        @{ Row = 'K7'; Class = 'WorkflowBug'; Text = 'Unable to resolve action `actions/cache@cf430e03`, unable to find version' }
        @{ Row = 'K8'; Class = 'WorkflowBug'; Text = 'FATAL --skip-db-update cannot be specified on the first run' }
        @{ Row = 'K9'; Class = 'WorkflowBug'; Text = 'ERROR: buildx failed with: failed to build: failed to solve' }
    ) {
        InModuleScope AITriad -Parameters $_ {
            param($Row, $Class, $Text)
            $jobs = @([pscustomobject]@{ id = 1; name = 'build-and-push'; conclusion = 'failure'; steps = @([pscustomobject]@{ name = 'Build and push'; conclusion = 'failure' }) })
            $v = Get-ReleaseContainerFailureVerdict -Jobs $jobs -Log $Text
            $v.Class | Should -Be $Class
            $v.RowId | Should -Be $Row
        }
    }
    It 'an unrecognised build failure is Unknown (fail closed), never re-run' {
        InModuleScope AITriad {
            $jobs = @([pscustomobject]@{ id = 1; name = 'build-and-push'; conclusion = 'failure'; steps = @([pscustomobject]@{ name = 'Something new'; conclusion = 'failure' }) })
            $v = Get-ReleaseContainerFailureVerdict -Jobs $jobs -Log 'novel error'
            $v.Class | Should -Be 'Unknown'
            $v.Rerun | Should -BeFalse
        }
    }
}

Describe 'Staging gate and failures (T1, T2, T4, mined S-rows)' -Tag 'unit' {
    It 'T2: <Decision> from the real gate line' -ForEach @(
        @{ Decision = 'Proceed'; Line = "gate: proceeding -- staging's current DEPLOY_SHA is an ancestor of the built SHA -- forward deploy confirmed." }
        @{ Decision = 'SkipPushFalse'; Line = '##[warning]Auto-Deploy to Staging (SKIPPED): the triggering Container Image run did not push (push=false -- an A/B or dry-run dispatch, t/4840); staging must not deploy an image nothing tagged.' }
        @{ Decision = 'AlreadyDeployed'; Line = "##[warning]Auto-Deploy to Staging (SKIPPED): built SHA abc already matches staging's current DEPLOY_SHA -- nothing to redeploy." }
        @{ Decision = 'SkipDowngrade'; Line = "##[warning]Auto-Deploy to Staging (SKIPPED): built SHA abc does not descend from staging's current DEPLOY_SHA def (downgrade or diverged build) -- refusing." }
        @{ Decision = 'SkipUnresolvable'; Line = '##[warning]Auto-Deploy to Staging (SKIPPED): built SHA abc does not resolve in this checkout -- refusing to deploy an image this checkout cannot even verify is a real commit.' }
        @{ Decision = 'SkipReadFailed'; Line = "##[warning]Auto-Deploy to Staging (SKIPPED): an active revision exists but its DEPLOY_SHA could not be read (az call failed)" }
        @{ Decision = 'ProceedWithGap'; Line = "##[warning]Auto-Deploy to Staging (PROCEEDING WITH GAP): proceeding, but staging's current DEPLOY_SHA (x) was not found" }
    ) {
        InModuleScope AITriad -Parameters $_ {
            param($Decision, $Line)
            $log = "Built commit (from run name): 8545f57e53d1ec49e731accf0f51d6abb0ee4a83`n$Line"
            $v = Get-ReleaseStagingGateVerdict -Log $log
            $v.Decision | Should -Be $Decision
            $v.BuiltSha | Should -Be '8545f57e53d1ec49e731accf0f51d6abb0ee4a83'
        }
    }
    It 'T1 empty arm: a log without the built-SHA line yields no SHA, so the run is never matched' {
        InModuleScope AITriad { (Get-ReleaseStagingGateVerdict -Log 'gate: proceeding -- x').BuiltSha | Should -BeNullOrEmpty }
    }
    It 'T4 failure arm: the recorded gate crash (S6: exit 1 with no error text) is a WorkflowBug' {
        InModuleScope AITriad -Parameters @{ Fx = $script:Fx } {
            param($Fx)
            $j = Get-Content -Raw (Join-Path $Fx 'staging-gate-crash-T4.jobs.json') | ConvertFrom-Json
            $v = Get-ReleaseStagingFailureVerdict -Jobs $j.jobs -Log (Get-Content -Raw (Join-Path $Fx 'staging-gate-crash-T4.log.txt'))
            $v.Class | Should -Be 'WorkflowBug'
            $v.RowId | Should -Be 'T4'
        }
    }
    It 'T4: a StrictMode runtime error is a script bug; a gate verdict is not' {
        InModuleScope AITriad {
            (Test-ReleaseWorkflowScriptBug -Log "The property 'Count' cannot be found on this object.").IsBug | Should -BeTrue
            (Test-ReleaseWorkflowScriptBug -Log "The term 'New-ActionableError' is not recognized as a name of a cmdlet").IsBug | Should -BeTrue
            (Test-ReleaseWorkflowScriptBug -Log 'Smoke test failed on new staging revision').IsBug | Should -BeFalse
        }
    }
    It 'mined S4: the recorded mount-gate defect is a WorkflowBug' {
        InModuleScope AITriad -Parameters @{ Fx = $script:Fx } {
            param($Fx)
            $j = Get-Content -Raw (Join-Path $Fx 'staging-mount-defect-S4.jobs.json') | ConvertFrom-Json
            $v = Get-ReleaseStagingFailureVerdict -Jobs $j.jobs -Log (Get-Content -Raw (Join-Path $Fx 'staging-mount-defect-S4.log.txt'))
            $v.Class | Should -Be 'WorkflowBug'
        }
    }
    It 'mined <Row> is <Class>' -ForEach @(
        @{ Row = 'S3'; Class = 'GateRefused'; Text = '##[error]Mount readiness probe failed after 30 attempt(s)' }
        @{ Row = 'S7'; Class = 'Conflict'; Text = "t/4376 revision verdict for 'x': refuse (existing-revision-different-image)" }
        @{ Row = 'S2'; Class = 'GateRefused'; Text = 'Silent drop: totalEvents did not increase after write' }
        @{ Row = 'S9'; Class = 'Unknown'; Text = "serving revision 'x' traffic weight is 0, not 100 — traffic did not land where expected" }
    ) {
        InModuleScope AITriad -Parameters $_ {
            param($Row, $Class, $Text)
            $jobs = @([pscustomobject]@{ id = 2; name = 'deploy-staging'; conclusion = 'failure'; steps = @([pscustomobject]@{ name = 'Smoke test new revision (pre-traffic gate)'; conclusion = 'failure' }) })
            $v = Get-ReleaseStagingFailureVerdict -Jobs $jobs -Log $Text
            $v.Class | Should -Be $Class
            $v.RowId | Should -Be $Row
        }
    }
}

Describe 'Echoed script source is never a signal' -Tag 'unit' {
    It 'an echoed "gate: proceeding --" source line does not read as Proceed' {
        InModuleScope AITriad {
            $esc = [char]27
            $log = "Built commit (from run name): 8545f57e53d1ec49e731accf0f51d6abb0ee4a83`n$esc[36;1m    Write-Host `"gate: proceeding -- `$(`$Result.Reason)`"$esc[0m"
            (Get-ReleaseStagingGateVerdict -Log $log).Decision | Should -Be 'Unknown'
        }
    }
    It 'the P5 refusal text in an echoed step source does not classify a run as a downgrade' {
        InModuleScope AITriad {
            $esc = [char]27
            $jobs = @([pscustomobject]@{ id = 8; name = 'deploy'; conclusion = 'failure'; steps = @([pscustomobject]@{ name = 'Something'; conclusion = 'failure' }) })
            $log = "$esc[36;1m  Write-Host `"::error::refusing to deploy — it is NOT a descendant of the commit already running in prod`"$esc[0m`nreal failure text"
            (Get-ReleaseProdRunVerdict -Jobs $jobs -Log $log -RunConclusion 'failure').RowId | Should -Not -Be 'P5'
        }
    }
    It 'the recorded S4 log matches on the printed ##[error] line, with its echoed source present' {
        $raw = Get-Content -Raw (Join-Path $script:Fx 'staging-mount-defect-S4.log.txt')
        $raw | Should -Match '36;1m.*MOUNT READINESS GATE DEFECT'   # the fixture really contains the echo
        InModuleScope AITriad -Parameters @{ Raw = $raw } {
            param($Raw)
            (Get-ReleaseLogSignal -Log $Raw) | Should -Match '##\[error\]MOUNT READINESS GATE DEFECT'
        }
    }
}

Describe 'Staging smoke per category (T6, lesson #71)' -Tag 'unit' {
    It 'T6 failure arm: a failed category fails the verdict even when OverallPass says true' {
        InModuleScope AITriad {
            $r = [pscustomobject]@{ OverallPass = $true; HealthOk = $true; AzureOk = $true; EndpointsPassed = 32; EndpointsTotal = 33
                Categories = @([pscustomobject]@{ Category = 'DataPresence'; Pass = 2; Fail = 1 }, [pscustomobject]@{ Category = 'Health'; Pass = 5; Fail = 0 }) }
            $v = Get-ReleaseSmokeVerdict -Result $r
            $v.Pass | Should -BeFalse
            $v.Reasons -join ';' | Should -Match 'DataPresence'
        }
    }
    It 'T6 clean arm: every category green passes even if OverallPass folded in a GitHub flap' {
        InModuleScope AITriad {
            $r = [pscustomobject]@{ OverallPass = $false; HealthOk = $true; AzureOk = $true; EndpointsPassed = 33; EndpointsTotal = 33
                Categories = @([pscustomobject]@{ Category = 'Health'; Pass = 5; Fail = 0 }) }
            $v = Get-ReleaseSmokeVerdict -Result $r
            $v.Pass | Should -BeTrue
            $v.Summary | Should -Be '33/33'
        }
    }
    It 'empty arm: a smoke result with no categories fails closed' {
        InModuleScope AITriad {
            $r = [pscustomobject]@{ HealthOk = $true; AzureOk = $true; EndpointsPassed = 0; EndpointsTotal = 0; Categories = @() }
            (Get-ReleaseSmokeVerdict -Result $r).Pass | Should -BeFalse
        }
    }
}

Describe 'Production run verdicts (P1-P8, P10, D4, mined A-rows)' -Tag 'unit' {
    It 'P7: the recorded rollback run is RolledBack (the cause is read from the log, not the jobs API)' {
        InModuleScope AITriad -Parameters @{ Fx = $script:Fx } {
            param($Fx)
            $j = Get-Content -Raw (Join-Path $Fx 'prod-rollback-P7.jobs.json') | ConvertFrom-Json
            $v = Get-ReleaseProdRunVerdict -Jobs $j.jobs -Log (Get-Content -Raw (Join-Path $Fx 'prod-rollback-P7.log.txt')) -RunConclusion 'failure'
            $v.Class | Should -Be 'RolledBack'
            $v.RolledBack | Should -BeTrue
        }
    }
    It 'D4: the recorded environment rejection (deploy job, zero steps, empty log) is Precondition' {
        InModuleScope AITriad -Parameters @{ Fx = $script:Fx } {
            param($Fx)
            $j = Get-Content -Raw (Join-Path $Fx 'prod-env-rejected-D4.jobs.json') | ConvertFrom-Json
            $v = Get-ReleaseProdRunVerdict -Jobs $j.jobs -Log '' -RunConclusion 'failure'
            $v.Class | Should -Be 'Precondition'
            $v.RowId | Should -Be 'D4'
        }
    }
    It 'A8: the recorded P5 refusal that raised a Sev-1 asks the caller to verify serving instead of declaring an incident' {
        InModuleScope AITriad -Parameters @{ Fx = $script:Fx } {
            param($Fx)
            $j = Get-Content -Raw (Join-Path $Fx 'prod-p5-false-sev1-A8.jobs.json') | ConvertFrom-Json
            $v = Get-ReleaseProdRunVerdict -Jobs $j.jobs -Log (Get-Content -Raw (Join-Path $Fx 'prod-p5-false-sev1-A8.log.txt')) -RunConclusion 'failure'
            $v.RowId | Should -Be 'P5/A8'
            $v.VerifyServing | Should -BeTrue
        }
    }
    It 'P8: a Sev-1 step that ran without a P5 cause is an Incident' {
        InModuleScope AITriad {
            $jobs = @([pscustomobject]@{ id = 3; name = 'deploy'; conclusion = 'failure'; steps = @(
                        [pscustomobject]@{ name = 'Rollback on failure'; conclusion = 'success' },
                        [pscustomobject]@{ name = 'Sev-1 alert — restored revision not serving after a gate rollback (t/353)'; conclusion = 'success' }) })
            (Get-ReleaseProdRunVerdict -Jobs $jobs -Log 'Smoke test failed' -RunConclusion 'failure').Class | Should -Be 'Incident'
        }
    }
    It 'clean arm: a green run with the recovery steps skipped is Succeeded' {
        InModuleScope AITriad {
            $jobs = @([pscustomobject]@{ id = 3; name = 'deploy'; conclusion = 'success'; steps = @(
                        [pscustomobject]@{ name = 'Rollback on failure'; conclusion = 'skipped' },
                        [pscustomobject]@{ name = 'Sev-1 alert — restored revision not serving after a gate rollback (t/353)'; conclusion = 'skipped' }) })
            (Get-ReleaseProdRunVerdict -Jobs $jobs -Log '' -RunConclusion 'success').Class | Should -Be 'Succeeded'
        }
    }
    It '<Row> failed preflight is <Class>' -ForEach @(
        @{ Row = 'P1'; Class = 'Precondition'; Text = 'ImageTagNotFound: No GHCR image is tagged sha-abc' }
        @{ Row = 'P2'; Class = 'RateLimited'; Text = '::error::cannot verify CI (rate limit, resets at 2026-11-26T02:00:00Z)' }
        @{ Row = 'P2'; Class = 'RateLimited'; Text = 'failed to get run: HTTP 403: API rate limit exceeded for installation ID 1 ... CI run 1 failed' }
        @{ Row = 'P3'; Class = 'Precondition'; Text = 'No completed green CI run (test-container success from a trusted event' }
        @{ Row = 'P4'; Class = 'GateRefused'; Text = "##[error]required entry 'github:1=' is missing" }
        @{ Row = 'P4'; Class = 'GateRefused'; Text = 'Goal:     Deploy production with a complete IDENTITY_MAP' }
        @{ Row = 'P4'; Class = 'GateRefused'; Text = '::error::secrets.IDENTITY_MAP contains a quote, backtick or $ — not supported (t/4326).' }
        @{ Row = 'P5'; Class = 'GateRefused'; Text = 'refusing to deploy abc — it is NOT a descendant of the commit already running in prod' }
        @{ Row = 'P6'; Class = 'GateRefused'; Text = '::error::Bicep what-if detected resource DELETIONS — review before deploying' }
        @{ Row = 'A11'; Class = 'Precondition'; Text = 'sha input is invalid — it must be a hex commit SHA' }
        @{ Row = 'A5'; Class = 'Transient'; Text = 'AADSTS700024: Client assertion is not within its valid time range' }
        @{ Row = 'A6'; Class = 'Precondition'; Text = 'AADSTS700213: No matching federated identity record found' }
        @{ Row = 'A3'; Class = 'WorkflowBug'; Text = '"code": "InvalidTemplate", "message": "The language expression length limit exceeded"' }
    ) {
        InModuleScope AITriad -Parameters $_ {
            param($Row, $Class, $Text)
            $jobs = @([pscustomobject]@{ id = 4; name = 'preflight'; conclusion = 'failure'; steps = @([pscustomobject]@{ name = 'Verify container-relevant CI passed for this commit'; conclusion = 'failure' }) },
                [pscustomobject]@{ id = 5; name = 'deploy'; conclusion = 'skipped'; steps = @() })
            $v = Get-ReleaseProdRunVerdict -Jobs $jobs -Log $Text -RunConclusion 'failure'
            $v.Class | Should -Be $Class
            $v.RowId | Should -Be $Row
        }
    }
    It 't/2392: a run that only MENTIONS IDENTITY_MAP (the t/1252 mask lines) and fails at the t/4194 guard is T4194, not P4' {
        InModuleScope AITriad {
            $jobs = @([pscustomobject]@{ id = 8; name = 'deploy'; conclusion = 'failure'; steps = @([pscustomobject]@{ name = 'Refuse deploying an older commit'; conclusion = 'failure' }) })
            # The failing log of deploy-azure.yml run 49936453173 (release AP): the mask lines, then the guard's own refusal.
            $log = @(
                '  MASK_ADMIN_USERS: ***',
                '  MASK_IDENTITY_MAP: ***',
                't/1252: log masks registered for ADMIN_USERS and IDENTITY_MAP elements (values not printed).',
                "##[error]t/4194 guard: the older-than-running check was INCONCLUSIVE (unparseable-revision-name), so it could not show that c07d3009 is not older than what prod runs (revision 'taxonomy-editor--sources-prod'), and the deploy is refused (fail-closed, t/1004).",
                '##[error]Process completed with exit code 1.') -join "`n"
            $v = Get-ReleaseProdRunVerdict -Jobs $jobs -Log $log -RunConclusion 'failure'
            $v.RowId | Should -BeExactly 'T4194'
            $v.Class | Should -Be 'GateRefused'
            $v.Reason | Should -Not -Match 'IDENTITY_MAP'
            $v.Reason | Should -Match 'older-than-running'
        }
    }
    It 't/2392: the mask lines alone are NOT any gate (no P4)' {
        InModuleScope AITriad {
            $jobs = @([pscustomobject]@{ id = 9; name = 'deploy'; conclusion = 'failure'; steps = @([pscustomobject]@{ name = 'Something else'; conclusion = 'failure' }) })
            $log = "  MASK_IDENTITY_MAP: ***`nt/1252: log masks registered for ADMIN_USERS and IDENTITY_MAP elements (values not printed).`n##[error]something unrelated"
            (Get-ReleaseProdRunVerdict -Jobs $jobs -Log $log -RunConclusion 'failure').RowId | Should -Not -BeExactly 'P4'
        }
    }
    It 'P10 failure arm: ARM Succeeded but the step failed on BCP warnings is a false red (WorkflowBug), not a deploy failure' {
        InModuleScope AITriad {
            $jobs = @([pscustomobject]@{ id = 6; name = 'deploy'; conclusion = 'failure'; steps = @([pscustomobject]@{ name = 'Deploy Bicep template'; conclusion = 'failure' }) })
            $log = "Warning BCP422: ...`n`"provisioningState`": `"Succeeded`""
            (Get-ReleaseProdRunVerdict -Jobs $jobs -Log $log -RunConclusion 'failure').RowId | Should -Be 'P10'
            (Get-ReleaseProdRunVerdict -Jobs $jobs -Log $log -RunConclusion 'failure').Class | Should -Be 'WorkflowBug'
        }
    }
    It 'P10 clean arm: a Bicep step failure without that evidence is Unknown (read the step log), never guessed' {
        InModuleScope AITriad {
            $jobs = @([pscustomobject]@{ id = 6; name = 'deploy'; conclusion = 'failure'; steps = @([pscustomobject]@{ name = 'Deploy Bicep template'; conclusion = 'failure' }) })
            (Get-ReleaseProdRunVerdict -Jobs $jobs -Log 'some error' -RunConclusion 'failure').Class | Should -Be 'Unknown'
        }
    }
    It 'Bicep stderr warnings ("##[error]WARNING:") are never taken as the cause' {
        InModuleScope AITriad {
            $jobs = @([pscustomobject]@{ id = 7; name = 'deploy'; conclusion = 'failure'; steps = @([pscustomobject]@{ name = 'Rollback on failure'; conclusion = 'failure' }) })
            $v = Get-ReleaseProdRunVerdict -Jobs $jobs -Log "##[error]WARNING: x : Warning BCP422 IDENTITY_MAP`n##[error]Smoke test failed — NOT shifting traffic" -RunConclusion 'failure'
            $v.Class | Should -Be 'RolledBack'
            $v.Reason | Should -Not -Match 'IDENTITY_MAP'
        }
    }
}

Describe 'Stall classification (§5.3) and the S3 cancel rule' -Tag 'unit' {
    It 'S1 for a queued run; S2/S3/S4 by policy for a running step; S5 for a readiness step' {
        InModuleScope AITriad {
            $q = [pscustomobject]@{ status = 'queued' }
            $r = [pscustomobject]@{ status = 'in_progress' }
            $cur = [pscustomobject]@{ JobStatus = 'in_progress'; StepName = 'Build and push' }
            Get-ReleaseStallClass -Run $q -Current $null -Policy Idempotent | Should -Be 'S1'
            Get-ReleaseStallClass -Run $r -Current $cur -Policy Idempotent | Should -Be 'S2'
            Get-ReleaseStallClass -Run $r -Current $cur -Policy Staging | Should -Be 'S3'
            Get-ReleaseStallClass -Run $r -Current $cur -Policy Production | Should -Be 'S4'
            $cur.StepName = 'Warm-gate (/readyz) — staging parity port (t/3309)'
            Get-ReleaseStallClass -Run $r -Current $cur -Policy Staging | Should -Be 'S5'
        }
    }
    It 'S3: cancelling is allowed before "Promote traffic", refused at or after it, and refused when the step is unknown' {
        InModuleScope AITriad {
            $names = @('Set up job', 'Smoke test new revision (pre-traffic gate)', 'Promote traffic to new revision', 'Deactivate stale revisions')
            Test-ReleaseStagingCancelAllowed -Current ([pscustomobject]@{ StepIndex = 1; StepNames = $names }) | Should -BeTrue
            Test-ReleaseStagingCancelAllowed -Current ([pscustomobject]@{ StepIndex = 2; StepNames = $names }) | Should -BeFalse
            Test-ReleaseStagingCancelAllowed -Current ([pscustomobject]@{ StepIndex = 3; StepNames = $names }) | Should -BeFalse
            Test-ReleaseStagingCancelAllowed -Current ([pscustomobject]@{ StepIndex = 1; StepNames = @('a', 'b') }) | Should -BeFalse
        }
    }
}

Describe 'Durations data (§1.1)' -Tag 'unit' {
    It 'percentiles use nearest rank; the empty set is $null' {
        InModuleScope AITriad {
            Get-ReleasePercentile -Values @(1, 2, 3, 4, 100) -Percent 50 | Should -Be 3
            Get-ReleasePercentile -Values @(1, 2, 3, 4, 100) -Percent 95 | Should -Be 100
            Get-ReleasePercentile -Values @() -Percent 50 | Should -BeNullOrEmpty
        }
    }
    It 'collects job and step durations from recorded jobs, folding matrix names' {
        InModuleScope AITriad -Parameters @{ Fx = $script:Fx } {
            param($Fx)
            $j = Get-Content -Raw (Join-Path $Fx 'container-success.jobs.json') | ConvertFrom-Json
            $run = Get-Content -Raw (Join-Path $Fx 'container-success.run.json') | ConvertFrom-Json
            $s = Get-ReleaseRunDurationSample -Samples @(@{ Run = $run; Jobs = $j.jobs })
            $s.jobs.Contains('build-and-push') | Should -BeTrue
            $s.jobs.Contains('smoke-published') | Should -BeFalse   # skipped jobs carry no duration
            $s.run.n | Should -Be 1
        }
    }
    It 'empty arm: no samples gives null stats, not zeros' {
        InModuleScope AITriad { (Get-ReleaseRunDurationSample -Samples @()).run | Should -BeNullOrEmpty }
    }
    It 'the committed data file has a budget for every step and the hard budget is max(floor, 2 x p95)' {
        InModuleScope AITriad {
            $d = Get-ReleaseDurationData -Path (Join-Path (Get-CodeRoot) 'scripts' 'AITriad' 'Data' 'release-step-durations.json')
            $ctx = New-ReleaseContext -Durations $d
            foreach ($k in @('preflight', 'prs', 'resolve', 'ci', 'image', 'staging', 'verify', 'prodpreflight', 'prod', 'soak', 'after')) {
                $b = Get-ReleaseBudget -Ctx $ctx -StepKey $k
                $s = $d['steps'][$k]
                $expected = [math]::Max([double]$s['floorSec'], 2 * $(if ($s.ContainsKey('p95')) { [double]$s['p95'] } else { 0 }))
                $b.HardSec | Should -Be $expected
                $b.NoProgressSec | Should -BeGreaterThan 0
            }
        }
    }
}

Describe 'Timestamps are normalized to UTC (live regression: durations clamped to 0s)' -Tag 'unit' {
    It 'an ISO string, a JSON-parsed value, a local DateTime and an unspecified DateTime all compare correctly' {
        InModuleScope AITriad {
            $iso = '2026-12-01T12:39:38.0000000Z'
            $fromJson = ('{"t":"' + $iso + '"}' | ConvertFrom-Json -AsHashtable)['t']
            $a = ConvertTo-ReleaseUtc $iso
            $b = ConvertTo-ReleaseUtc $fromJson
            $c = ConvertTo-ReleaseUtc ([datetime]$iso)            # a [datetime] cast yields LOCAL time
            $d = ConvertTo-ReleaseUtc ([datetime]::SpecifyKind([datetime]'2026-12-01 12:39:38', 'Unspecified'))
            foreach ($x in @($b, $c, $d)) { ($x - $a).TotalSeconds | Should -Be 0 }
            $a.Kind | Should -Be 'Utc'
            ((ConvertTo-ReleaseUtc '2026-12-01T12:41:35Z') - $fromJson).TotalSeconds | Should -Be 117
        }
    }
    It 'empty arm: $null and empty strings give $null' {
        InModuleScope AITriad { ConvertTo-ReleaseUtc $null | Should -BeNullOrEmpty; ConvertTo-ReleaseUtc '' | Should -BeNullOrEmpty }
    }
}

Describe 'Deployment facts come from deployment-facts.md only' -Tag 'unit' {
    It 'reads app names, resource group, URLs and the image repository' {
        InModuleScope AITriad {
            $f = Get-ReleaseDeploymentFacts -Path (Join-Path (Get-CodeRoot) 'deploy' 'azure' 'runbooks' 'deployment-facts.md')
            $f.ProdApp | Should -Be 'taxonomy-editor'
            $f.StagingApp | Should -Be 'taxonomy-editor-staging'
            $f.ProdUrl | Should -Match '^https://taxonomy-editor\.'
            $f.ImageRepository | Should -Be 'ghcr.io/ai-rosetta-stone/taxonomy-editor'
        }
    }
    It 'fails closed when a fact is missing' {
        InModuleScope AITriad {
            $tmp = Join-Path ([System.IO.Path]::GetTempPath()) "facts-$([guid]::NewGuid()).md"
            Set-Content $tmp "## Production`n| Fact | Value |`n|---|---|`n| Container App | ``taxonomy-editor`` |"
            try { { Get-ReleaseDeploymentFacts -Path $tmp } | Should -Throw '*has no value*' } finally { Remove-Item $tmp }
        }
    }
}

Describe 'Serialize guarded-function comparison (t/1179)' -Tag 'unit' {
    BeforeAll {
        $script:src = {
            param([string]$Body = '  return 1;', [string]$Closer = '}')
            "import x from 'y';`nexport function guarded(): number {`n$Body`n$Closer`nexport const other = 1;`n"
        }
    }
    Context 'Get-ReleaseFunctionBody' {
        It 'extracts a function from its declaration to the first column-0 closing line' {
            InModuleScope AITriad -Parameters @{ T = (& $script:src) } { param($T) Get-ReleaseFunctionBody -Text $T -Name 'guarded' | Should -BeExactly "export function guarded(): number {`n  return 1;`n}" }
        }
        It 'a const arrow ends at a column-0 closing parenthesis form too' {
            $t = "const guarded = makeIt(`n  1,`n);`nexport const other = 1;`n"
            InModuleScope AITriad -Parameters @{ T = $t } { param($T) Get-ReleaseFunctionBody -Text $T -Name 'guarded' | Should -BeExactly "const guarded = makeIt(`n  1,`n);" }
        }
        It 'two matching declarations are ambiguous and return null (fail closed)' {
            $t = (& $script:src) + (& $script:src)
            InModuleScope AITriad -Parameters @{ T = $t } { param($T) Get-ReleaseFunctionBody -Text $T -Name 'guarded' | Should -BeNullOrEmpty }
        }
        It 'a missing name, no closing line, or empty text returns null' {
            InModuleScope AITriad { Get-ReleaseFunctionBody -Text 'export const x = 1;' -Name 'guarded' | Should -BeNullOrEmpty; Get-ReleaseFunctionBody -Text "function guarded() {`n  1;`n  return;" -Name 'guarded' | Should -BeNullOrEmpty; Get-ReleaseFunctionBody -Text '' -Name 'guarded' | Should -BeNullOrEmpty }
        }
    }
    Context 'Test-ReleaseSerializeGuardedUnchanged' {
        It 'an EMPTY guarded list is never N/A: the canary stays required' {
            InModuleScope AITriad {
                Mock Get-ReleaseFileTextAtSha { throw 'must not be read' }
                $r = Test-ReleaseSerializeGuardedUnchanged -Ctx @{} -BaseSha 'a' -HeadSha 'b' -Specs @()
                $r.Unchanged | Should -BeFalse
                $r.Reason | Should -Match 'no guarded functions'
            }
        }
        It 'a malformed entry without :: is never N/A' {
            InModuleScope AITriad {
                Mock Get-ReleaseFileTextAtSha { 'export function guarded() {
}
' }
                $r = Test-ReleaseSerializeGuardedUnchanged -Ctx @{} -BaseSha 'a' -HeadSha 'b' -Specs @('no-separator-here')
                $r.Unchanged | Should -BeFalse
                $r.Reason | Should -Match 'malformed'
            }
        }
        It 'identical bodies are N/A with the hashes; a one-byte change is not' {
            InModuleScope AITriad -Parameters @{ Same = (& $script:src); Diff = (& $script:src '  return 2;') } {
                param($Same, $Diff)
                Mock Get-ReleaseFileTextAtSha { if ($Sha -eq 'a') { $Same } else { $Same } }
                $ok = Test-ReleaseSerializeGuardedUnchanged -Ctx @{} -BaseSha 'a' -HeadSha 'b' -Specs @('f.ts::guarded')
                $ok.Unchanged | Should -BeTrue
                $ok.Hashes[0] | Should -Match '^guarded=[0-9a-f]{12}$'
                Mock Get-ReleaseFileTextAtSha { if ($Sha -eq 'a') { $Same } else { $Diff } }
                (Test-ReleaseSerializeGuardedUnchanged -Ctx @{} -BaseSha 'a' -HeadSha 'b' -Specs @('f.ts::guarded')).Unchanged | Should -BeFalse
            }
        }
    }
}
