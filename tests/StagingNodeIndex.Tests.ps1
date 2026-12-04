# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Modules @{ ModuleName = 'Pester'; ModuleVersion = '5.0.0' }

<#
.SYNOPSIS
    Pester tests for operations/devops/Test-StagingNodeIndex.ps1 (t/1073): the staging-only /health nodeSourceIndexEntryCount check.
#>

BeforeAll {
    $script:Script = (Resolve-Path (Join-Path $PSScriptRoot '..' 'operations' 'devops' 'Test-StagingNodeIndex.ps1')).ProviderPath
    $script:Pwsh = (Get-Process -Id $PID).Path
    . $script:Script   # defines Get-StagingNodeIndexVerdict only

    function ConvertTo-FlatText([string]$Text) {
        # PowerShell's error renderer decorates and line-wraps a message (ANSI colour, a ` | ` gutter, a width that differs between a Windows
        # terminal and a Linux runner), so a phrase match breaks when the wrap falls inside it. Match on flat text.
        $t = $Text -replace "`e\[[0-9;]*m", ''
        $t = $t -replace '(?m)^[ \t]*\|[ \t]?', ''
        ($t -replace '\s+', ' ').Trim()
    }

    function Invoke-Check([string]$Json, [string]$Mode = 'warn', [string]$Url = '') {
        $a = @('-NoProfile', '-NonInteractive', '-File', $script:Script)
        if ($Mode) { $a += @('-Mode', $Mode) }   # '' = leave the parameter unset (the script's own default)
        if ($Json) { $a += @('-HealthJson', $Json) }
        if ($Url) { $a += @('-BaseUrl', $Url) }
        $out = & $script:Pwsh @a 2>&1
        [pscustomobject]@{ Code = $LASTEXITCODE; Out = (ConvertTo-FlatText (@($out) -join "`n")) }
    }
}

Describe 'Get-StagingNodeIndexVerdict (pure)' -Tag 'devops' {
    It 'a count greater than 0 is ok, whatever the number is' {
        (Get-StagingNodeIndexVerdict ('{"nodeSourceIndexEntryCount":11110}' | ConvertFrom-Json)).Ok | Should -BeTrue
        (Get-StagingNodeIndexVerdict ('{"nodeSourceIndexEntryCount":1}' | ConvertFrom-Json)).Ok | Should -BeTrue
    }
    It 'zero, null, missing, not a number, and an unreadable /health are all NOT ok (fail closed)' {
        (Get-StagingNodeIndexVerdict ('{"nodeSourceIndexEntryCount":0}' | ConvertFrom-Json)).Ok | Should -BeFalse
        (Get-StagingNodeIndexVerdict ('{"nodeSourceIndexEntryCount":null}' | ConvertFrom-Json)).Ok | Should -BeFalse
        (Get-StagingNodeIndexVerdict ('{"status":"ok"}' | ConvertFrom-Json)).Reason | Should -Match 'missing'
        (Get-StagingNodeIndexVerdict ('{"nodeSourceIndexEntryCount":"many"}' | ConvertFrom-Json)).Ok | Should -BeFalse
        (Get-StagingNodeIndexVerdict $null).Ok | Should -BeFalse
    }
}

Describe 'Test-StagingNodeIndex.ps1 modes (t/1073)' -Tag 'devops' {
    It 'count 0: warn mode WARNS and says it is warn-only (exit 0); fail mode fails (exit 1)' {
        $w = Invoke-Check '{"nodeSourceIndexEntryCount":0}' 'warn'
        $w.Code | Should -Be 0 -Because $w.Out
        $w.Out | Should -Match '::warning::.*WARN ONLY'
        $w.Out | Should -Match 'STAGING_NODE_INDEX_MODE=fail'
        $f = Invoke-Check '{"nodeSourceIndexEntryCount":0}' 'fail'
        $f.Code | Should -Be 1 -Because $f.Out
        $f.Out | Should -Match '::error::'
    }
    It 'count > 0 passes in both modes with no warning' {
        foreach ($m in 'warn', 'fail') {
            $r = Invoke-Check '{"nodeSourceIndexEntryCount":11110,"status":"ok"}' $m
            $r.Code | Should -Be 0 -Because $r.Out
            $r.Out | Should -Not -Match '::warning::|::error::'
            $r.Out | Should -Match 'nodeSourceIndexEntryCount is 11110'
        }
    }
    It 'a missing field fails closed: fail mode exits 1, warn mode warns' {
        (Invoke-Check '{"status":"ok"}' 'fail').Code | Should -Be 1
        $w = Invoke-Check '{"status":"ok"}' 'warn'
        $w.Code | Should -Be 0
        $w.Out | Should -Match '::warning::.*missing'
    }
    It 'the default mode is warn' {
        $r = Invoke-Check '{"nodeSourceIndexEntryCount":0}' ''
        $r.Code | Should -Be 0 -Because 'warn is the default until the seed lands'
    }
    It 'an unreachable /health is "unreadable": fail mode fails, never a pass' {
        $r = Invoke-Check '' 'fail' 'http://127.0.0.1:9'
        $r.Code | Should -Be 1 -Because $r.Out
        $r.Out | Should -Match 'could not be read'
    }
    It 'no -BaseUrl and no -HealthJson is an actionable error' {
        $r = Invoke-Check '' 'warn' ''
        $r.Code | Should -Not -Be 0
        $r.Out | Should -Match 'neither -BaseUrl nor -HealthJson'
    }
}

Describe 'the workflow wiring (t/1073)' -Tag 'devops' {
    BeforeAll {
        $script:Staging = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '..' '.github' 'workflows' 'deploy-staging.yml')
        $script:Prod = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '..' '.github' 'workflows' 'deploy-azure.yml')
    }
    It 'deploy-staging.yml runs the check after the smoke test and before the warm-gate, defaulting to warn from the STAGING_NODE_INDEX_MODE variable' {
        $i = $script:Staging.IndexOf('Test-StagingNodeIndex.ps1')
        $i | Should -BeGreaterThan 0
        $script:Staging.IndexOf('id: smoke') | Should -BeLessThan $i
        $script:Staging.IndexOf('id: warm_gate') | Should -BeGreaterThan $i
        $script:Staging | Should -Match "vars\.STAGING_NODE_INDEX_MODE \|\| 'warn'"
        $script:Staging | Should -Match '-Mode \$env:NODE_INDEX_MODE'
    }
    It 'base_url reaches the script through an env var, never spliced into the pwsh text' {
        $i = $script:Staging.IndexOf('Test-StagingNodeIndex.ps1')
        $line = ($script:Staging.Substring($i) -split "`n")[0]
        $line | Should -Match '-BaseUrl \$env:NODE_INDEX_BASE_URL'
        $line | Should -Not -Match '\$\{\{' -Because 'no expression is expanded into the script text'
        $script:Staging | Should -Match 'NODE_INDEX_BASE_URL: \$\{\{ steps\.smoke\.outputs\.base_url \}\}'
    }
    It 'prod (deploy-azure.yml) does not run it: the check is staging-only' {
        $script:Prod | Should -Not -Match 'Test-StagingNodeIndex|STAGING_NODE_INDEX_MODE'
    }
}
