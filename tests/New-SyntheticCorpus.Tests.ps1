# Tag: ingestion (t/1416)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    New-SyntheticCorpus -Models accepts registry models only (t/1416). The old default named claude-sonnet-4, which is
    not in ai-models.json. An unregistered id must be refused before any prompt is built or any call is made.
#>

BeforeAll {
    # t/2238, t/2241: point the data root at a throwaway directory BEFORE anything else, and prove it after the import (a mock that does not take must not reach real data).
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
}

AfterAll {
    Exit-IsolatedDataRoot
}

Describe 'New-SyntheticCorpus -Models' -Tag 'ingestion' {
    It 'refuses an unregistered model id with the list of registered ones' {
        { New-SyntheticCorpus -PilotNodes 'acc-beliefs-001' -Models 'claude-sonnet-4' -WhatIf } | Should -Throw -ExpectedMessage '*Invalid model*claude-sonnet-4*'
    }
    It 'refuses a mix when one of the ids is unregistered' {
        { New-SyntheticCorpus -PilotNodes 'acc-beliefs-001' -Models 'gemini-3.5-flash-lite', 'no-such-model' -WhatIf } | Should -Throw -ExpectedMessage '*no-such-model*'
    }
    It 'defaults to registered models only' {
        $file = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Public' 'New-SyntheticCorpus.ps1'
        $ast = [System.Management.Automation.Language.Parser]::ParseFile($file, [ref]$null, [ref]$null)
        $p = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.ParameterAst] -and $n.Name.VariablePath.UserPath -eq 'Models' }, $true)
        $ids = @($p.DefaultValue.FindAll({ param($n) $n -is [System.Management.Automation.Language.StringConstantExpressionAst] }, $true) | ForEach-Object Value)
        $ids.Count | Should -BeGreaterThan 0
        foreach ($m in $ids) { (& (Get-Module AITriad) { param($x) Test-AIModelId $x } $m) | Should -BeTrue }
    }
}

Describe 'New-SyntheticCorpus spend: measured usage, hard cap, -ReplaceExisting (t/1431, t/1435)' -Tag 'ingestion' {
    BeforeAll {
        $script:Fix = Join-Path $TestDrive 'tax'
        New-Item -ItemType Directory -Force -Path (Join-Path $script:Fix 'synthetic') | Out-Null
        function script:Node($id, $d) { @{ id = $id; label = $id; description = $d; category = 'Beliefs'; plain_description = "plain $d"; interpretations = @{}; graph_attributes = @{} } }
        $nodes = @{ nodes = @((script:Node 'acc-beliefs-001' 'Scaling compute and data reliably improves capability.'), (script:Node 'acc-beliefs-002' 'Markets correct unsafe deployments faster than regulators.')) }
        [System.IO.File]::WriteAllText((Join-Path $script:Fix 'accelerationist.json'), ($nodes | ConvertTo-Json -Depth 6))
        '{"nodes":[]}' | Set-Content (Join-Path $script:Fix 'safetyist.json'); '{"nodes":[]}' | Set-Content (Join-Path $script:Fix 'skeptic.json')
        $script:Out = '{"statements":[{"statement":"A synthetic statement.","rationale":"why"}]}'
        # Hermetic (the CI PowerShell job has no numpy): get-prompts is mocked with a fixture prompt list; these tests are about the
        # spend logic, not the Python prompt assembler (which scripts/test_generate_corpus.py covers).
        $sys = 'S' * 2000; $usr = 'U' * 2000
        $prompts = 1..40 | ForEach-Object { @{ node_id = 'acc-beliefs-001'; archetype = "arch$($_ % 8)"; audience = ''; count = 50; system = $sys; user = $usr; prompt_hash = ('ph{0:D4}' -f $_); description_hash = 'dh0001' } }
        $script:PromptJson = @{ prompts = @($prompts) } | ConvertTo-Json -Depth 5 -Compress
    }
    BeforeEach {
        Get-ChildItem (Join-Path $script:Fix 'synthetic') -Force | Remove-Item -Force -Recurse
        Mock Get-TaxonomyDir { $script:Fix } -ModuleName AITriad
        Mock python { $global:LASTEXITCODE = 0; $script:PromptJson } -ModuleName AITriad
        $script:Calls = 0
        Mock Invoke-AIApi { $script:Calls++; [pscustomobject]@{ Text = $script:Out; Usage = [pscustomobject]@{ InputTokens = 100000; OutputTokens = 0 } } } -ModuleName AITriad
    }
    It 'refuses to start when an explicit cap is below the projected cost, before any call' {
        { New-SyntheticCorpus -PilotNodes 'acc-beliefs-001' -MaxCostUsd 0.01 6>$null } | Should -Throw -ExpectedMessage '*projected cost*'
        $script:Calls | Should -Be 0
    }
    It 'with -Force stops before the call that would cross the cap, reports the measured spend, and keeps what is done' {
        $r = New-SyntheticCorpus -PilotNodes 'acc-beliefs-001' -MaxCostUsd 0.1 -Force 6>$null 3>$null
        $r.Halted | Should -Match 'cap'
        $r.ApiCalls | Should -Be $script:Calls
        $r.InputTokens | Should -Be (100000 * $script:Calls)
        [Math]::Round($r.CostUsd, 4) | Should -Be ([Math]::Round(0.03 * $script:Calls, 4))   # 100k input tokens at $0.30/M
        ($r.CostUsd - 0.03) | Should -BeLessThan 0.1                                           # the cap was reached, not passed by more than one call
        $m = [System.IO.File]::ReadAllText((Join-Path $script:Fix 'synthetic' 'metadata.json')) | ConvertFrom-Json
        $m.cost_usd | Should -Be $r.CostUsd; $m.halted | Should -Match 'cap'; $m.input_tokens | Should -Be $r.InputTokens
    }
    It 'completes within a sufficient cap, with tokens and cost in the result and the metadata' {
        $r = New-SyntheticCorpus -PilotNodes 'acc-beliefs-001' -MaxCostUsd 50 -Force 6>$null 3>$null
        $r.Halted | Should -BeNullOrEmpty
        $r.ApiCalls | Should -BeGreaterThan 5
        $r.CostUsd | Should -BeGreaterThan 0
        $r.CostUsd | Should -BeLessOrEqual 50
    }
    It 'counts a failed call at a flat 0.001 USD against the cap' {
        Mock Invoke-AIApi { $script:Calls++; throw 'provider error' } -ModuleName AITriad
        $r = New-SyntheticCorpus -PilotNodes 'acc-beliefs-001' -MaxCostUsd 50 -Force 6>$null 3>$null
        $r.FailedCalls | Should -Be $r.ApiCalls
        [Math]::Round($r.CostUsd, 3) | Should -Be ([Math]::Round(0.001 * $r.ApiCalls, 3))
    }
    It 'derives the default cap as 1.5 x the projection (rounded up to a cent) when -MaxCostUsd is not given' {
        $pr = & (Get-Module AITriad) { Get-ClaimModelPrice -Model 'gemini-3.5-flash-lite' }
        $proj = 40 * ((4000 / 4.0) * $pr.InputPer1M / 1e6 + 4500 * $pr.OutputPer1M / 1e6)   # 40 fixture prompts of 4,000 chars, count 50 -> 4,500 output tokens
        $r = New-SyntheticCorpus -PilotNodes 'acc-beliefs-001' 6>$null 3>$null
        $r.CapUsd | Should -Be ([Math]::Ceiling($proj * 1.5 * 100) / 100)
    }
    It 'projects only the prompts not already done: a second plain run makes no call and gets the minimum cap' {
        New-SyntheticCorpus -PilotNodes 'acc-beliefs-001' -MaxCostUsd 50 -Force 6>$null 3>$null | Out-Null
        $script:Calls = 0
        $r = New-SyntheticCorpus -PilotNodes 'acc-beliefs-001' 6>$null 3>$null
        $script:Calls | Should -Be 0
        $r.CapUsd | Should -Be 0.01
    }
    It 'charges the output and thinking tokens, not only the input' {
        Mock Invoke-AIApi { $script:Calls++; [pscustomobject]@{ Text = $script:Out; Usage = [pscustomobject]@{ InputTokens = 0; OutputTokens = 1000000; ThoughtsTokens = 500000 } } } -ModuleName AITriad
        $pr = & (Get-Module AITriad) { Get-ClaimModelPrice -Model 'gemini-3.5-flash-lite' }
        $per = 1500000 * $pr.OutputPer1M / 1e6
        $r = New-SyntheticCorpus -PilotNodes 'acc-beliefs-001' -MaxCostUsd ($per * 2.5) -Force 6>$null 3>$null
        $r.ApiCalls | Should -Be 3                     # two calls fit under the cap by reservation, the third crosses it
        [Math]::Round($r.CostUsd, 4) | Should -Be ([Math]::Round($per * 3, 4))
        $r.OutputTokens | Should -Be (1500000 * 3)
    }
    It '-ReplaceExisting drops the old entries of the generated node and keeps other nodes; without it both are kept' {
        $old = @(@{ node_id = 'acc-beliefs-001'; statement = 'OLD one'; prompt_hash = 'old1'; pruned = $false }, @{ node_id = 'acc-beliefs-002'; statement = 'OTHER node'; prompt_hash = 'old2'; pruned = $false })
        $corpus = Join-Path $script:Fix 'synthetic' 'corpus_acc.json'
        [System.IO.File]::WriteAllText($corpus, (@{ pov = 'acc'; entries = $old } | ConvertTo-Json -Depth 6))
        New-SyntheticCorpus -PilotNodes 'acc-beliefs-001' -MaxCostUsd 50 -Force -ReplaceExisting 6>$null 3>$null | Out-Null
        $e = @(([System.IO.File]::ReadAllText($corpus) | ConvertFrom-Json).entries)
        @($e | Where-Object statement -eq 'OLD one').Count | Should -Be 0
        @($e | Where-Object statement -eq 'OTHER node').Count | Should -Be 1
        @($e | Where-Object { $_.node_id -eq 'acc-beliefs-001' }).Count | Should -BeGreaterThan 0
        [System.IO.File]::WriteAllText($corpus, (@{ pov = 'acc'; entries = $old } | ConvertTo-Json -Depth 6))
        New-SyntheticCorpus -PilotNodes 'acc-beliefs-001' -MaxCostUsd 50 -Force 6>$null 3>$null | Out-Null
        @(([System.IO.File]::ReadAllText($corpus) | ConvertFrom-Json).entries | Where-Object statement -eq 'OLD one').Count | Should -Be 1
    }
    It '-ReplaceExisting regenerates a node whose old entries are partly current: no prompt is skipped as done, so the replace loses nothing' {
        # first generate the node, then replay with -ReplaceExisting: every prompt must be called again (none skipped by an old hash)
        New-SyntheticCorpus -PilotNodes 'acc-beliefs-001' -MaxCostUsd 50 -Force 6>$null 3>$null | Out-Null
        $first = $script:Calls; $script:Calls = 0
        $r = New-SyntheticCorpus -PilotNodes 'acc-beliefs-001' -MaxCostUsd 50 -Force -ReplaceExisting 6>$null 3>$null
        $script:Calls | Should -Be $first
        $e = @(([System.IO.File]::ReadAllText((Join-Path $script:Fix 'synthetic' 'corpus_acc.json')) | ConvertFrom-Json).entries | Where-Object node_id -eq 'acc-beliefs-001')
        $e.Count | Should -Be $r.TotalStatements
    }
    It '-ReplaceExisting on a halted run writes nothing and replaces nothing' {
        $old = @(@{ node_id = 'acc-beliefs-001'; statement = 'OLD one'; prompt_hash = 'old1'; pruned = $false })
        $corpus = Join-Path $script:Fix 'synthetic' 'corpus_acc.json'
        [System.IO.File]::WriteAllText($corpus, (@{ pov = 'acc'; entries = $old } | ConvertTo-Json -Depth 6))
        $before = [System.IO.File]::ReadAllText($corpus)
        $r = New-SyntheticCorpus -PilotNodes 'acc-beliefs-001' -MaxCostUsd 0.1 -Force -ReplaceExisting 6>$null 3>$null
        $r.Halted | Should -Match 'cap'
        [System.IO.File]::ReadAllText($corpus) | Should -BeExactly $before
    }
}
