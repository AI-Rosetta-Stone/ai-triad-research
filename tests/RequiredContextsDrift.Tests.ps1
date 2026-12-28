# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Arms for the t/3646 required-contexts drift comparator (RequiredContextsDriftVerdict.ps1).
.DESCRIPTION
    The SSOT is a mirror of branch protection; a drifted mirror makes workflow-lint enforce the wrong
    set. These test the pure set-comparison (no network): in-sync (order-insensitive), over-claim
    (SSOT has extra), under-claim (API has extra), and both directions at once.
#>

Describe 'Get-RequiredContextsDriftVerdict (t/3646)' -Tag 'devops' {

    BeforeAll {
        . "$PSScriptRoot/../operations/devops/RequiredContextsDriftVerdict.ps1"
    }

    It 'IN SYNC — same set, different order' {
        $v = Get-RequiredContextsDriftVerdict -Ssot @('ci-gate', 'joint-gv-guard', 'CodeQL') -Api @('CodeQL', 'ci-gate', 'joint-gv-guard')
        $v.InSync | Should -BeTrue
        @($v.MissingFromApi).Count | Should -Be 0
        @($v.MissingFromSsot).Count | Should -Be 0
    }

    It 'over-claim — SSOT lists a context branch protection does NOT require' {
        $v = Get-RequiredContextsDriftVerdict -Ssot @('ci-gate', 'CodeQL', 'ghost-gate') -Api @('ci-gate', 'CodeQL')
        $v.InSync | Should -BeFalse
        $v.MissingFromApi | Should -Be @('ghost-gate')
        @($v.MissingFromSsot).Count | Should -Be 0
    }

    It 'under-claim — branch protection requires a context MISSING from the SSOT' {
        $v = Get-RequiredContextsDriftVerdict -Ssot @('ci-gate') -Api @('ci-gate', 'CodeQL')
        $v.InSync | Should -BeFalse
        @($v.MissingFromApi).Count | Should -Be 0
        $v.MissingFromSsot | Should -Be @('CodeQL')
    }

    It 'both directions — over- and under-claim at once' {
        $v = Get-RequiredContextsDriftVerdict -Ssot @('ci-gate', 'old-gate') -Api @('ci-gate', 'new-gate')
        $v.InSync | Should -BeFalse
        $v.MissingFromApi | Should -Be @('old-gate')
        $v.MissingFromSsot | Should -Be @('new-gate')
    }

    It 'dedupes and trims whitespace before comparing' {
        $v = Get-RequiredContextsDriftVerdict -Ssot @('ci-gate', ' ci-gate ', 'CodeQL') -Api @('CodeQL', 'ci-gate')
        $v.InSync | Should -BeTrue
    }

    Context '"strict" assertion (t/3804 PR-1)' {
        It 'BACKWARD COMPAT: omitting -SsotStrict/-ApiStrict does not affect InSync (pre-existing callers unaffected)' {
            $v = Get-RequiredContextsDriftVerdict -Ssot @('ci-gate') -Api @('ci-gate')
            $v.InSync | Should -BeTrue
            $v.StrictChecked | Should -BeFalse
        }

        It 'IN SYNC on contexts AND matching strict (both false)' {
            $v = Get-RequiredContextsDriftVerdict -Ssot @('ci-gate') -Api @('ci-gate') -SsotStrict $false -ApiStrict $false
            $v.InSync | Should -BeTrue
            $v.StrictChecked | Should -BeTrue
            $v.StrictInSync | Should -BeTrue
        }

        It 'LOAD-BEARING: contexts in sync but strict MISMATCHES (SSOT false, live true) -> NOT in sync' {
            $v = Get-RequiredContextsDriftVerdict -Ssot @('ci-gate') -Api @('ci-gate') -SsotStrict $false -ApiStrict $true
            $v.InSync | Should -BeFalse
            $v.StrictChecked | Should -BeTrue
            $v.StrictInSync | Should -BeFalse
            $v.SsotStrict | Should -BeFalse
            $v.ApiStrict | Should -BeTrue
        }

        It 'a strict mismatch alone (contexts otherwise in sync) is the ONLY reason InSync is false' {
            $v = Get-RequiredContextsDriftVerdict -Ssot @('ci-gate', 'CodeQL') -Api @('ci-gate', 'CodeQL') -SsotStrict $false -ApiStrict $true
            @($v.MissingFromApi).Count | Should -Be 0
            @($v.MissingFromSsot).Count | Should -Be 0
            $v.InSync | Should -BeFalse
        }

        It 'strict mismatch is INDEPENDENT of context drift — both can fire together' {
            $v = Get-RequiredContextsDriftVerdict -Ssot @('ci-gate', 'ghost-gate') -Api @('ci-gate') -SsotStrict $false -ApiStrict $true
            $v.MissingFromApi | Should -Be @('ghost-gate')
            $v.StrictInSync | Should -BeFalse
            $v.InSync | Should -BeFalse
        }
    }

    Context '"enforce_admins" assertion (t/3804 PR-2)' {
        It 'BACKWARD COMPAT: omitting -SsotEnforceAdmins/-ApiEnforceAdmins does not affect InSync' {
            $v = Get-RequiredContextsDriftVerdict -Ssot @('ci-gate') -Api @('ci-gate') -SsotStrict $false -ApiStrict $false
            $v.InSync | Should -BeTrue
            $v.EnforceAdminsChecked | Should -BeFalse
        }

        It 'IN SYNC on contexts, strict, AND matching enforce_admins (both true)' {
            $v = Get-RequiredContextsDriftVerdict -Ssot @('ci-gate') -Api @('ci-gate') -SsotStrict $false -ApiStrict $false -SsotEnforceAdmins $true -ApiEnforceAdmins $true
            $v.InSync | Should -BeTrue
            $v.EnforceAdminsChecked | Should -BeTrue
            $v.EnforceAdminsInSync | Should -BeTrue
        }

        It 'LOAD-BEARING: contexts and strict in sync but enforce_admins MISMATCHES (SSOT true, live false) -> NOT in sync' {
            $v = Get-RequiredContextsDriftVerdict -Ssot @('ci-gate') -Api @('ci-gate') -SsotStrict $false -ApiStrict $false -SsotEnforceAdmins $true -ApiEnforceAdmins $false
            $v.InSync | Should -BeFalse
            $v.EnforceAdminsChecked | Should -BeTrue
            $v.EnforceAdminsInSync | Should -BeFalse
            $v.SsotEnforceAdmins | Should -BeTrue
            $v.ApiEnforceAdmins | Should -BeFalse
        }

        It 'an enforce_admins mismatch alone (contexts and strict otherwise in sync) is the ONLY reason InSync is false' {
            $v = Get-RequiredContextsDriftVerdict -Ssot @('ci-gate', 'CodeQL') -Api @('ci-gate', 'CodeQL') -SsotStrict $false -ApiStrict $false -SsotEnforceAdmins $true -ApiEnforceAdmins $false
            @($v.MissingFromApi).Count | Should -Be 0
            @($v.MissingFromSsot).Count | Should -Be 0
            $v.StrictInSync | Should -BeTrue
            $v.InSync | Should -BeFalse
        }

        It 'enforce_admins mismatch is INDEPENDENT of strict mismatch and context drift — all three can fire together' {
            $v = Get-RequiredContextsDriftVerdict -Ssot @('ci-gate', 'ghost-gate') -Api @('ci-gate') -SsotStrict $false -ApiStrict $true -SsotEnforceAdmins $true -ApiEnforceAdmins $false
            $v.MissingFromApi | Should -Be @('ghost-gate')
            $v.StrictInSync | Should -BeFalse
            $v.EnforceAdminsInSync | Should -BeFalse
            $v.InSync | Should -BeFalse
        }
    }
}

Describe 'Get-RequiredContextsAppPinVerdict (t/728)' -Tag 'devops' {

    BeforeAll {
        . "$PSScriptRoot/../operations/devops/RequiredContextsDriftVerdict.ps1"
        function script:Pin($context, $id, $prop = 'app_id') { [PSCustomObject]@{ context = $context; $prop = $id } }
        $script:Ssot = @((Pin 'ci-gate' 15368), (Pin 'merge-approval' 5912670))
        $script:Classic = @((Pin 'ci-gate' 15368), (Pin 'merge-approval' 5912670))
        $script:Rules = @((Pin 'ci-gate' 15368 'integration_id'), (Pin 'merge-approval' 5912670 'integration_id'))
    }

    It 'IN SYNC: every pin matches in the mirror, classic protection and the ruleset' {
        $v = Get-RequiredContextsAppPinVerdict -Ssot $script:Ssot -Classic $script:Classic -Ruleset $script:Rules -RulesetChecked $true
        $v.InSync | Should -BeTrue
        @($v.Problems).Count | Should -Be 0
    }

    It 'the pin is removed LIVE (classic app_id -1): drift, even though the names still match' {
        $live = @((Pin 'ci-gate' 15368), (Pin 'merge-approval' -1))
        $v = Get-RequiredContextsAppPinVerdict -Ssot $script:Ssot -Classic $live
        $v.InSync | Should -BeFalse
        ($v.Problems -join ' ') | Should -Match "leaves 'merge-approval' unpinned"
    }

    It 'the pin is null LIVE: drift' {
        $live = @((Pin 'ci-gate' $null), (Pin 'merge-approval' 5912670))
        (Get-RequiredContextsAppPinVerdict -Ssot $script:Ssot -Classic $live).InSync | Should -BeFalse
    }

    It 'the pin CHANGED live (a different App): drift naming both ids' {
        $live = @((Pin 'ci-gate' 15368), (Pin 'merge-approval' 15368))
        $v = Get-RequiredContextsAppPinVerdict -Ssot $script:Ssot -Classic $live
        $v.InSync | Should -BeFalse
        ($v.Problems -join ' ') | Should -Match "pins 'merge-approval' to 15368, the SSOT expects 5912670"
    }

    It 'the pin is MISSING in the mirror: drift, and an unpinned live context is drift even when the mirror also says null' {
        $noPin = @([PSCustomObject]@{ context = 'ci-gate' }, (Pin 'merge-approval' 5912670))
        $v = Get-RequiredContextsAppPinVerdict -Ssot $noPin -Classic $script:Classic
        $v.InSync | Should -BeFalse
        ($v.Problems -join ' ') | Should -Match "SSOT has no valid app_id for 'ci-gate'"
        $bothNull = Get-RequiredContextsAppPinVerdict -Ssot @((Pin 'ci-gate' $null)) -Classic @((Pin 'ci-gate' $null))
        $bothNull.InSync | Should -BeFalse
        ($bothNull.Problems -join ' ') | Should -Match 'leaves .ci-gate. unpinned'
    }

    It 'the legacy contexts[] shape (no pin data) reads as unpinned, never in sync' {
        $v = Get-RequiredContextsAppPinVerdict -Ssot $script:Ssot -Classic @([PSCustomObject]@{ context = 'ci-gate'; app_id = $null }, [PSCustomObject]@{ context = 'merge-approval'; app_id = $null })
        $v.InSync | Should -BeFalse
    }

    It 'classic and the ruleset DISAGREE (the mirror matches classic): drift' {
        $rs = @((Pin 'ci-gate' 15368 'integration_id'), (Pin 'merge-approval' 15368 'integration_id'))
        $v = Get-RequiredContextsAppPinVerdict -Ssot $script:Ssot -Classic $script:Classic -Ruleset $rs -RulesetChecked $true
        $v.InSync | Should -BeFalse
        ($v.Problems -join ' ') | Should -Match "ruleset pins 'merge-approval' to 15368"
    }

    It 'the ruleset leaves a context unpinned (integration_id null) or does not require it: drift' {
        $unpinned = @((Pin 'ci-gate' 15368 'integration_id'), (Pin 'merge-approval' $null 'integration_id'))
        (Get-RequiredContextsAppPinVerdict -Ssot $script:Ssot -Classic $script:Classic -Ruleset $unpinned -RulesetChecked $true).InSync | Should -BeFalse
        $missing = @((Pin 'ci-gate' 15368 'integration_id'))
        $v = Get-RequiredContextsAppPinVerdict -Ssot $script:Ssot -Classic $script:Classic -Ruleset $missing -RulesetChecked $true
        $v.InSync | Should -BeFalse
        ($v.Problems -join ' ') | Should -Match "ruleset does not require 'merge-approval'"
    }

    It 'the ruleset arm is skipped when the ruleset was not read' {
        (Get-RequiredContextsAppPinVerdict -Ssot $script:Ssot -Classic $script:Classic -Ruleset @() -RulesetChecked $false).InSync | Should -BeTrue
    }

    It 'the committed SSOT carries a valid app_id for every required context' {
        $json = Get-Content -Raw (Join-Path $PSScriptRoot '..' '.github' 'ci' 'required-contexts.json') | ConvertFrom-Json
        foreach ($e in $json.required_contexts) {
            $e.PSObject.Properties['app_id'] | Should -Not -BeNullOrEmpty -Because "$($e.context) must name its App pin"
            [long]$e.app_id | Should -BeGreaterThan 0
        }
    }
}

Describe 'Test-RequiredContextsListDrift.ps1 run with a stand-in gh (t/3666)' -Tag 'devops' {

    BeforeAll {
        $script:repoRoot = Split-Path -Parent $PSScriptRoot
        $script:subject = Join-Path $repoRoot 'operations/devops/Test-RequiredContextsListDrift.ps1'
        $script:ssot = Join-Path $TestDrive 'ssot.json'
        @{
            strict = $false; enforce_admins = $true
            required_contexts = @(@{ context = 'ci-gate'; app_id = 15368 }, @{ context = 'merge-approval'; app_id = 5912670 })
            merge_queue_ruleset = @{ name = 'q'; active = $true; code_scanning_rule = @{ tool = 'CodeQL'; security_alerts_threshold = 'high_or_higher'; alerts_threshold = 'none' } }
        } | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $ssot

        function script:New-Live {
            $checks = @(@{ context = 'ci-gate'; app_id = 15368 }, @{ context = 'merge-approval'; app_id = 5912670 })
            @{
                branch = @{ protection = @{ enabled = $true; required_status_checks = @{ enforcement_level = 'everyone'; contexts = @('ci-gate', 'merge-approval'); checks = $checks } } }
                rulesets = @(@{ id = 1; name = 'q'; enforcement = 'active' })
                ruleset = @{ rules = @(
                        @{ type = 'required_status_checks'; parameters = @{ required_status_checks = @(@{ context = 'ci-gate'; integration_id = 15368 }, @{ context = 'merge-approval'; integration_id = 5912670 }) } },
                        @{ type = 'code_scanning'; parameters = @{ code_scanning_tools = @(@{ tool = 'CodeQL'; security_alerts_threshold = 'high_or_higher'; alerts_threshold = 'none' }) } }) }
                required_status_checks = @{ strict = $false; checks = $checks }
                protection = @{ enforce_admins = @{ enabled = $true } }
            }
        }
        # Runs the script in a child pwsh whose `gh` is a function answering from $Live. A path it does not hold fails like a 404.
        function script:Invoke-Drift {
            param($Live, [switch]$AdminRead, [string]$SsotFile = $ssot)
            $dir = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
            $null = New-Item -ItemType Directory -Path $dir
            $Live | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath (Join-Path $dir 'live.json')
            $runner = @'
param($Dir, $Subject, $Ssot, [switch]$PublicRead)
function global:gh {
    $live = Get-Content -LiteralPath (Join-Path $env:DRIFT_STUB 'live.json') -Raw | ConvertFrom-Json
    $path = [string]$args[1]
    Add-Content -LiteralPath (Join-Path $env:DRIFT_STUB 'calls.txt') -Value $path
    $key = switch -Regex ($path) {
        '/branches/main$' { 'branch' } '/protection/required_status_checks$' { 'required_status_checks' } '/protection$' { 'protection' }
        '/rulesets$' { 'rulesets' } '/rulesets/\d+$' { 'ruleset' }
    }
    if (-not $live.PSObject.Properties[$key]) { $global:LASTEXITCODE = 1; return 'gh: Not Found (HTTP 404)' }
    $global:LASTEXITCODE = 0
    ConvertTo-Json -InputObject $live.$key -Depth 12
}
$env:DRIFT_STUB = $Dir
& $Subject -Repo o/r -SsotPath $Ssot -PublicRead:$PublicRead
exit $LASTEXITCODE
'@
            $runnerPath = Join-Path $dir 'run.ps1'
            Set-Content -LiteralPath $runnerPath -Value $runner
            $pwshArgs = @('-NoProfile', '-File', $runnerPath, $dir, $subject, $SsotFile)
            if (-not $AdminRead) { $pwshArgs += '-PublicRead' }
            $out = (& pwsh @pwshArgs 2>&1 | ForEach-Object { "$_" }) -join "`n"
            [PSCustomObject]@{ Code = $LASTEXITCODE; Output = $out; Calls = @(Get-Content -LiteralPath (Join-Path $dir 'calls.txt') -ErrorAction SilentlyContinue) }
        }
    }

    It 'passes, reads only the public branch and the rulesets, and says strict was not compared' {
        $r = Invoke-Drift (New-Live)
        $r.Code | Should -Be 0 -Because $r.Output
        $r.Output | Should -Match 'IN SYNC.*strict was not compared'
        $r.Output | Should -Match "'strict' is NOT compared"
        $r.Output | Should -Not -Match 'strict=(True|False)'
        $r.Calls | Should -Be @('repos/o/r/branches/main', 'repos/o/r/rulesets', 'repos/o/r/rulesets/1')
    }

    It 'DRIFT (exit 1): <name>' -ForEach @(
        @{ name = 'a required check is missing'; change = { param($l) $l.branch.protection.required_status_checks.checks = @(@{ context = 'ci-gate'; app_id = 15368 }) } }
        @{ name = 'a required check is added'; change = { param($l) $l.branch.protection.required_status_checks.checks += @{ context = 'extra'; app_id = 15368 } } }
        @{ name = 'an App id is wrong'; change = { param($l) $l.branch.protection.required_status_checks.checks[0].app_id = 1 } }
        @{ name = 'an App id is missing'; change = { param($l) $l.branch.protection.required_status_checks.checks[0].Remove('app_id') } }
        @{ name = 'enforcement_level non_admins'; change = { param($l) $l.branch.protection.required_status_checks.enforcement_level = 'non_admins' } }
        @{ name = 'enforcement_level off'; change = { param($l) $l.branch.protection.required_status_checks.enforcement_level = 'off' } }
        @{ name = 'the ruleset is off'; change = { param($l) $l.rulesets[0].enforcement = 'disabled' } }
        @{ name = 'the code-scanning threshold changed'; change = { param($l) $l.ruleset.rules[1].parameters.code_scanning_tools[0].security_alerts_threshold = 'none' } }
        @{ name = 'the code-scanning rule is gone'; change = { param($l) $l.ruleset.rules = @($l.ruleset.rules[0]) } }
        @{ name = 'the ruleset is gone'; change = { param($l) $l.rulesets = @() } }
        @{ name = 'a ruleset check has no integration_id'; change = { param($l) $l.ruleset.rules[0].parameters.required_status_checks[0].Remove('integration_id') } }
    ) {
        $live = New-Live
        & $change $live
        $r = Invoke-Drift $live
        $r.Code | Should -Be 1 -Because $r.Output
        $r.Output | Should -Not -Match 'IN SYNC'
    }

    It 'COULD NOT VERIFY (exit 2): <name>' -ForEach @(
        @{ name = 'the branch cannot be read'; field = 'branches/main'; change = { param($l) $l.Remove('branch') } }
        @{ name = 'no protection block'; field = "'protection' block"; change = { param($l) $l.branch.Remove('protection') } }
        @{ name = 'no required_status_checks'; field = 'required_status_checks'; change = { param($l) $l.branch.protection.Remove('required_status_checks') } }
        @{ name = 'no checks list, though contexts is there'; field = '\.checks'; change = { param($l) $l.branch.protection.required_status_checks.Remove('checks') } }
        @{ name = 'an empty checks list'; field = 'is empty'; change = { param($l) $l.branch.protection.required_status_checks.checks = @() } }
        @{ name = 'no enforcement_level'; field = 'enforcement_level'; change = { param($l) $l.branch.protection.required_status_checks.Remove('enforcement_level') } }
        @{ name = 'an unknown enforcement_level'; field = 'enforcement_level'; change = { param($l) $l.branch.protection.required_status_checks.enforcement_level = 'Everyone' } }
        @{ name = 'a ruleset with no rules'; field = "no 'rules'"; change = { param($l) $l.ruleset.Remove('rules') } }
        @{ name = 'no enforcement in the ruleset list'; field = "no 'enforcement'"; change = { param($l) $l.rulesets[0].Remove('enforcement') } }
        @{ name = 'no id in the ruleset list'; field = "no 'id'"; change = { param($l) $l.rulesets[0].Remove('id') } }
        @{ name = 'no name in the ruleset list'; field = "no 'name'"; change = { param($l) $l.rulesets[0].Remove('name') } }
        @{ name = 'no type on a rule'; field = "no 'type'"; change = { param($l) $l.ruleset.rules[1].Remove('type') } }
        @{ name = 'no parameters on the required checks rule'; field = "no 'parameters'"; change = { param($l) $l.ruleset.rules[0].Remove('parameters') } }
        @{ name = 'no required_status_checks in that rule'; field = "no 'required_status_checks'"; change = { param($l) $l.ruleset.rules[0].parameters.Remove('required_status_checks') } }
        @{ name = 'no context on a ruleset check'; field = "no 'context'"; change = { param($l) $l.ruleset.rules[0].parameters.required_status_checks[0].Remove('context') } }
        @{ name = 'no parameters on the code_scanning rule'; field = "no 'parameters'"; change = { param($l) $l.ruleset.rules[1].Remove('parameters') } }
        @{ name = 'no code_scanning_tools'; field = "no 'code_scanning_tools'"; change = { param($l) $l.ruleset.rules[1].parameters.Remove('code_scanning_tools') } }
        @{ name = 'no tool'; field = "no 'tool'"; change = { param($l) $l.ruleset.rules[1].parameters.code_scanning_tools[0].Remove('tool') } }
        @{ name = 'no security_alerts_threshold'; field = "no 'security_alerts_threshold'"; change = { param($l) $l.ruleset.rules[1].parameters.code_scanning_tools[0].Remove('security_alerts_threshold') } }
        @{ name = 'no alerts_threshold'; field = "no 'alerts_threshold'"; change = { param($l) $l.ruleset.rules[1].parameters.code_scanning_tools[0].Remove('alerts_threshold') } }
    ) {
        $live = New-Live
        & $change $live
        $r = Invoke-Drift $live
        $r.Code | Should -Be 2 -Because $r.Output
        $r.Output | Should -Match $field
        $r.Output | Should -Not -Match 'IN SYNC'
    }

    It 'without -PublicRead a missing ruleset field is also could-not-verify' {
        $live = New-Live
        $live.rulesets[0].Remove('enforcement')
        $r = Invoke-Drift $live -AdminRead
        $r.Code | Should -Be 2 -Because $r.Output
        $r.Output | Should -Not -Match 'IN SYNC'
    }

    It 'an error no check foresaw ends as could-not-verify, never in sync' {
        $broken = Join-Path $TestDrive 'ssot-no-active.json'
        $json = Get-Content -LiteralPath $ssot -Raw | ConvertFrom-Json
        $json.merge_queue_ruleset.PSObject.Properties.Remove('active')
        $json | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $broken
        $r = Invoke-Drift (New-Live) -SsotFile $broken
        $r.Code | Should -Be 2 -Because $r.Output
        $r.Output | Should -Match 'unexpected error'
        $r.Output | Should -Not -Match 'IN SYNC'
    }

    It 'without -PublicRead a wrong strict is still drift' {
        $live = New-Live
        $live.required_status_checks.strict = $true
        $r = Invoke-Drift $live -AdminRead
        $r.Code | Should -Be 1 -Because $r.Output
        $r.Output | Should -Match "'strict' mismatch"
    }

    It 'the scheduled workflow reads publicly with the built-in token and names no RUNNER_PAT' {
        $yml = Get-Content -LiteralPath (Join-Path $repoRoot '.github/workflows/required-contexts-drift.yml') -Raw
        $yml | Should -Match 'GH_TOKEN: \$\{\{ github\.token \}\}'
        $yml | Should -Match 'Test-RequiredContextsListDrift\.ps1 -PublicRead'
        $yml | Should -Not -Match 'RUNNER_PAT'
    }
}
