# Tag: unit (Deploy-TaxEditorRelease)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    The what-if verdict contract file (t/974 item 2): Data/whatif-verdict-contract.json, its fail-loud reader
    Get-WhatIfVerdictContract, the Release.Verdict.ps1 checks that follow it, and a text pin that the producer
    deploy/azure/Invoke-WhatIfVerdict.ps1 still hard-codes the same values (until DeployAzure reads the file).
#>

BeforeAll {
    Set-StrictMode -Version Latest
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    $script:Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
    $script:ContractPath = Join-Path $script:Root 'scripts' 'AITriad' 'Data' 'whatif-verdict-contract.json'
    $script:Tmp = Join-Path ([System.IO.Path]::GetTempPath()) "relverdict-$([guid]::NewGuid())"
    $null = New-Item -ItemType Directory -Path $script:Tmp
    function global:New-TempContract {
        # A temp copy of the real contract with one mutation applied to the parsed object.
        param([scriptblock]$Mutate = { })
        $c = Get-Content -Raw -LiteralPath $script:ContractPath | ConvertFrom-Json -AsHashtable
        & $Mutate $c
        $p = Join-Path $script:Tmp "$([guid]::NewGuid()).json"
        $c | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $p
        $p
    }
    function global:Invoke-InModule { param([scriptblock]$Do, $A = @{}) InModuleScope AITriad -Parameters @{ Do = $Do; A = $A } { param($Do, $A) & ([scriptblock]::Create($Do.ToString())) $A } }
    $script:Sha = 'c' * 40; $script:Prod = 'b' * 40
    $script:Now = [datetime]::new(2026, 12, 1, 12, 0, 0, [DateTimeKind]::Utc)
    $script:Good = {
        [pscustomobject]@{ schemaVersion = 1; kind = 'bicep-whatif-verdict'; mode = 'live'; sha = $script:Sha; controlSha = $script:Prod; generatedAt = '2026-12-01T11:00:00Z'
            verdict = 'PASS'; deletes = @(); unintended = @(); keyVaultTouched = $false }
    }
}
AfterAll {
    Remove-Item -Recurse -Force $script:Tmp -ErrorAction SilentlyContinue
    Remove-Item function:global:New-TempContract, function:global:Invoke-InModule -ErrorAction SilentlyContinue
}

Describe 'Get-WhatIfVerdictContract' -Tag 'unit' {
    It 'reads the shipped file: the v1 values both sides agree on' {
        $c = Invoke-InModule { Get-WhatIfVerdictContract }
        $c.SchemaVersion | Should -Be 1
        $c.Kind | Should -Be 'bicep-whatif-verdict'
        @($c.RequiredFields) | Should -Be @('schemaVersion', 'kind', 'sha', 'controlSha', 'generatedAt', 'verdict', 'deletes', 'unintended', 'keyVaultTouched', 'mode')
        @($c.PathSegments) | Should -Be @('AITriad', 'deploy-verdicts')
        $c.FileNamePattern | Should -Be 'whatif-{sha}.json'
        $c.ClearingMode | Should -Be 'live'
    }
    It 'a missing file stops loudly as an ActionableError' {
        $e = try { Invoke-InModule { Get-WhatIfVerdictContract -Path $args[0].P } -A @{ P = (Join-Path $script:Tmp 'nope.json') } } catch { $_ }
        $e | Should -Not -BeNullOrEmpty
        $e.Exception.Message | Should -Match 'not found'
        $e.Exception.Message | Should -Match 'Goal'
        $e.Exception.Message | Should -Match 'Location'
        $e.Exception.Message | Should -Match 'Resolve:'
    }
    It 'invalid JSON stops loudly' {
        $p = Join-Path $script:Tmp 'bad.json'; Set-Content -LiteralPath $p -Value '{ nope'
        { Invoke-InModule { Get-WhatIfVerdictContract -Path $args[0].P } -A @{ P = $p } } | Should -Throw '*not valid JSON*'
    }
    It 'a missing key <k> stops loudly (no default)' -ForEach @('schemaVersion', 'kind', 'requiredFields', 'pathSegments', 'fileNamePattern', 'clearingMode' | ForEach-Object { @{ k = $_ } }) {
        $p = New-TempContract { param($c) $c.Remove($k) }
        { Invoke-InModule { Get-WhatIfVerdictContract -Path $args[0].P } -A @{ P = $p } } | Should -Throw "*has no key '$k'*"
    }
    It 'malformed value <why> stops loudly' -ForEach @(
        @{ why = 'schemaVersion string'; m = { param($c) $c.schemaVersion = '1' } }
        @{ why = 'schemaVersion 0'; m = { param($c) $c.schemaVersion = 0 } }
        @{ why = 'kind empty'; m = { param($c) $c.kind = '' } }
        @{ why = 'requiredFields empty'; m = { param($c) $c.requiredFields = @() } }
        @{ why = 'requiredFields with an empty name'; m = { param($c) $c.requiredFields = @('sha', '') } }
        @{ why = 'pathSegments not an array'; m = { param($c) $c.pathSegments = 'AITriad' } }
        @{ why = 'clearingMode empty'; m = { param($c) $c.clearingMode = '' } }
        @{ why = 'clearingMode not a string'; m = { param($c) $c.clearingMode = @('live') } }
        @{ why = 'fileNamePattern without {sha}'; m = { param($c) $c.fileNamePattern = 'whatif.json' } }
    ) {
        $p = New-TempContract $m
        { Invoke-InModule { Get-WhatIfVerdictContract -Path $args[0].P } -A @{ P = $p } } | Should -Throw
    }
}

Describe 'Release.Verdict.ps1 follows the contract' -Tag 'unit' {
    It 'baseline: a clean verdict clears the check with the shipped contract' {
        $v = & $script:Good
        Invoke-InModule { Get-ReleaseVerdictProblem -Verdict $args[0].V -Sha $args[0].S -ProdSha $args[0].P -Now $args[0].N } -A @{ V = $v; S = $script:Sha; P = $script:Prod; N = $script:Now } | Should -BeNullOrEmpty
    }
    It 'a changed kind in a temp copy is what the check enforces' {
        $p = New-TempContract { param($c) $c.kind = 'other-kind' }
        $r = Invoke-InModule { Get-ReleaseVerdictProblem -Verdict $args[0].V -Sha $args[0].S -ProdSha $args[0].P -Now $args[0].N -Contract (Get-WhatIfVerdictContract -Path $args[0].C) } -A @{ V = (& $script:Good); S = $script:Sha; P = $script:Prod; N = $script:Now; C = $p }
        $r | Should -Match "expected 'other-kind'"
    }
    It 'a changed schemaVersion in a temp copy is what the check enforces' {
        $p = New-TempContract { param($c) $c.schemaVersion = 2 }
        $r = Invoke-InModule { Get-ReleaseVerdictProblem -Verdict $args[0].V -Sha $args[0].S -ProdSha $args[0].P -Now $args[0].N -Contract (Get-WhatIfVerdictContract -Path $args[0].C) } -A @{ V = (& $script:Good); S = $script:Sha; P = $script:Prod; N = $script:Now; C = $p }
        $r | Should -Match 'this cmdlet reads 2'
    }
    It 'an added required field in a temp copy is demanded of the verdict' {
        $p = New-TempContract { param($c) $c.requiredFields = @($c.requiredFields) + 'extraField' }
        $r = Invoke-InModule { Get-ReleaseVerdictProblem -Verdict $args[0].V -Sha $args[0].S -ProdSha $args[0].P -Now $args[0].N -Contract (Get-WhatIfVerdictContract -Path $args[0].C) } -A @{ V = (& $script:Good); S = $script:Sha; P = $script:Prod; N = $script:Now; C = $p }
        $r | Should -Be "the verdict has no 'extraField' field"
    }
    It 'a field dropped from the contract is no longer demanded (clean arm)' {
        $p = New-TempContract { param($c) $c.requiredFields = @($c.requiredFields | Where-Object { $_ -ne 'controlSha' }) }
        $v = & $script:Good
        # without controlSha the later stale check still reads it, so test only the presence rule: the message must not be the missing-field one
        $v.PSObject.Properties.Remove('controlSha')
        $r = try { Invoke-InModule { Get-ReleaseVerdictProblem -Verdict $args[0].V -Sha $args[0].S -ProdSha $args[0].P -Now $args[0].N -Contract (Get-WhatIfVerdictContract -Path $args[0].C) } -A @{ V = $v; S = $script:Sha; P = $script:Prod; N = $script:Now; C = $p } } catch { "threw: $($_.Exception.Message)" }
        $r | Should -Not -Match "has no 'controlSha' field"
        $real = Invoke-InModule { Get-ReleaseVerdictProblem -Verdict $args[0].V -Sha $args[0].S -ProdSha $args[0].P -Now $args[0].N } -A @{ V = $v; S = $script:Sha; P = $script:Prod; N = $script:Now }
        $real | Should -Be "the verdict has no 'controlSha' field"
    }
    It 'a temp contract with another clearingMode makes the check follow it: live is refused, the matching mode is accepted' {
        $p = New-TempContract { param($c) $c.clearingMode = 'attended' }
        $call = { Get-ReleaseVerdictProblem -Verdict $args[0].V -Sha $args[0].S -ProdSha $args[0].P -Now $args[0].N -Contract (Get-WhatIfVerdictContract -Path $args[0].C) }
        $r = Invoke-InModule $call -A @{ V = (& $script:Good); S = $script:Sha; P = $script:Prod; N = $script:Now; C = $p }
        $r | Should -Match "mode is 'live', and only mode 'attended'"
        $v = & $script:Good; $v.mode = 'attended'
        Invoke-InModule $call -A @{ V = $v; S = $script:Sha; P = $script:Prod; N = $script:Now; C = $p } | Should -BeNullOrEmpty
    }
    It 'with the shipped contract an offline or unknown mode is refused' -ForEach @(@{ m = 'offline' }, @{ m = 'attended' }) {
        $v = & $script:Good; $v.mode = $m
        Invoke-InModule { Get-ReleaseVerdictProblem -Verdict $args[0].V -Sha $args[0].S -ProdSha $args[0].P -Now $args[0].N } -A @{ V = $v; S = $script:Sha; P = $script:Prod; N = $script:Now } | Should -Match "mode is '$m'"
    }
    It 'a verdict without mode is refused as a missing required field' {
        $v = & $script:Good; $v.PSObject.Properties.Remove('mode')
        Invoke-InModule { Get-ReleaseVerdictProblem -Verdict $args[0].V -Sha $args[0].S -ProdSha $args[0].P -Now $args[0].N } -A @{ V = $v; S = $script:Sha; P = $script:Prod; N = $script:Now } | Should -Be "the verdict has no 'mode' field"
    }
    It 'the verdict path follows the temp copy: segments and file name pattern' {
        $p = New-TempContract { param($c) $c.pathSegments = @('X', 'y', 'z'); $c.fileNamePattern = 'v-{sha}.json' }
        $r = Invoke-InModule { Get-ReleaseVerdictPath -Sha 'abc' -Contract (Get-WhatIfVerdictContract -Path $args[0].C) } -A @{ C = $p }
        $r | Should -BeLike (Join-Path (Join-Path (Join-Path '*' 'X') 'y') 'z' | Join-Path -ChildPath 'v-abc.json')
    }
    It 'the default verdict path is the contract''s: LocalApplicationData/AITriad/deploy-verdicts/whatif-<sha>.json' {
        $r = Invoke-InModule { Get-ReleaseVerdictPath -Sha 'abc' }
        $r | Should -BeLike (Join-Path (Join-Path '*' 'AITriad') 'deploy-verdicts' | Join-Path -ChildPath 'whatif-abc.json')
    }
    It 'the checks no longer carry their own copy of the values' {
        $src = Get-Content -Raw (Join-Path $script:Root 'scripts' 'AITriad' 'Private' 'TaxEditorRelease' 'Release.Verdict.ps1')
        $body = $src.Substring($src.IndexOf('function Get-ReleaseVerdictPath'))
        $body = $body.Substring(0, $body.IndexOf('function Invoke-ReleaseInfraGate'))
        $body | Should -Not -Match "'bicep-whatif-verdict'"
        $body | Should -Not -Match "'deploy-verdicts'"
        $body | Should -Not -Match "-ne 'live'"
        $body | Should -Not -Match "'keyVaultTouched', *'"
    }
}

Describe 'the producer script still hard-codes what the contract says (text pin; DeployAzure replaces it with a read)' -Tag 'unit' {
    BeforeAll {
        $script:Producer = Get-Content -Raw (Join-Path $script:Root 'deploy' 'azure' 'Invoke-WhatIfVerdict.ps1')
        $script:C = Get-Content -Raw -LiteralPath $script:ContractPath | ConvertFrom-Json -AsHashtable
        $m = [regex]::Match($script:Producer, '(?ms)return \[ordered\]@\{\s*\r?\n\s*schemaVersion = .*?^\s{4}\}')
        $script:ProducerObject = $m.Value
    }
    It 'found the producer''s verdict object' { $script:ProducerObject | Should -Not -BeNullOrEmpty }
    It 'schemaVersion equals the contract''s' {
        [regex]::Match($script:ProducerObject, '(?m)^\s*schemaVersion = (\d+)').Groups[1].Value | Should -Be "$($script:C.schemaVersion)"
    }
    It 'kind equals the contract''s' {
        [regex]::Match($script:ProducerObject, "(?m)^\s*kind = '([^']+)'").Groups[1].Value | Should -Be $script:C.kind
    }
    It 'the producer emits every required field of the contract' {
        $keys = @([regex]::Matches($script:ProducerObject, '(?m)^\s{8}(\w+) =') | ForEach-Object { $_.Groups[1].Value })
        foreach ($f in $script:C.requiredFields) { $keys | Should -Contain $f }
    }
    It 'the producer emits mode (the field the contract requires and clearingMode is compared with)' {
        [regex]::IsMatch($script:ProducerObject, '(?m)^\s{8}mode = ') | Should -BeTrue
    }
    It 'the producer''s default path segments and file name equal the contract''s' {
        $m = [regex]::Match($script:Producer, "(?m)Join-Path \`$base ((?:'[^']+' )+)""([^""]+)""")
        $m.Success | Should -BeTrue
        $segs = @([regex]::Matches($m.Groups[1].Value, "'([^']+)'") | ForEach-Object { $_.Groups[1].Value })
        $segs | Should -Be @($script:C.pathSegments)
        $m.Groups[2].Value.Replace('$Sha', '{sha}') | Should -Be $script:C.fileNamePattern
    }
}
