# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/2964: both arms of the pure size-drift predicate + the Bicep baseline extractor (no Azure calls,
# mirroring tests/Test-ProdStagingDigestParity.Tests.ps1), plus the orchestrator-level WARN coverage
# from the t/3085 review (p/584#12).

BeforeAll {
    . (Join-Path $PSScriptRoot '..' 'operations' 'devops' 'Test-StagingLoadTestSizeDrift.ps1')
}

Describe 'Get-StagingLoadTestSizeDriftVerdict' {
    It 'ordinary staging cpu (equal to the declared baseline) is NOT drifted' {
        $v = Get-StagingLoadTestSizeDriftVerdict -LiveCpu '0.5' -BaselineCpu '0.5'
        $v.Determinable | Should -Be $true
        $v.Drifted | Should -Be $false
        $v.Message | Should -Match 'at or below'
    }

    It 'the pre-t/520 false positive cannot recur: 0.5 live against a 0.5 baseline is a pass' {
        # t/2964: the old check hard-coded "cpu > 0.25", so the ordinary post-t/520 baseline
        # (stagingCpu = 0.5) false-alarmed on healthy staging (issue #5477). The baseline now
        # comes from the Bicep var, not a literal in the workflow.
        $v = Get-StagingLoadTestSizeDriftVerdict -LiveCpu '0.5' -BaselineCpu '0.5'
        $v.Drifted | Should -Be $false
    }

    It 'load-test cpu (prod-sized, above the baseline) IS drifted' {
        $v = Get-StagingLoadTestSizeDriftVerdict -LiveCpu '1.5' -BaselineCpu '0.5'
        $v.Determinable | Should -Be $true
        $v.Drifted | Should -Be $true
        $v.Message | Should -Match 'exceeds'
    }

    It 'a cpu just above the baseline is drifted; equal is not (strict >)' {
        (Get-StagingLoadTestSizeDriftVerdict -LiveCpu '0.51' -BaselineCpu '0.5').Drifted | Should -Be $true
        (Get-StagingLoadTestSizeDriftVerdict -LiveCpu '0.5' -BaselineCpu '0.5').Drifted | Should -Be $false
    }

    It 'an empty live cpu is UNDETERMINABLE, not a pass' {
        $v = Get-StagingLoadTestSizeDriftVerdict -LiveCpu '' -BaselineCpu '0.5'
        $v.Determinable | Should -Be $false
        $v.Drifted | Should -Be $false
        $v.Message | Should -Match 'UNKNOWN'
    }

    It 'an empty baseline is UNDETERMINABLE' {
        $v = Get-StagingLoadTestSizeDriftVerdict -LiveCpu '1.5' -BaselineCpu ''
        $v.Determinable | Should -Be $false
        $v.Drifted | Should -Be $false
    }

    It 'a non-numeric live cpu is UNDETERMINABLE' {
        $v = Get-StagingLoadTestSizeDriftVerdict -LiveCpu 'not-a-number' -BaselineCpu '0.5'
        $v.Determinable | Should -Be $false
    }

    It 'a non-numeric baseline is UNDETERMINABLE' {
        $v = Get-StagingLoadTestSizeDriftVerdict -LiveCpu '0.5' -BaselineCpu "an-expression"
        $v.Determinable | Should -Be $false
    }

    It 'an undeterminable verdict never flips a genuinely open drift issue closed (Drifted=false only with Determinable=true)' {
        # The workflow gates auto-close on the exact 'false' string; 'unknown' (this verdict)
        # skips both the open/escalate and the auto-close steps (t/4203 SO C2b).
        $v = Get-StagingLoadTestSizeDriftVerdict -LiveCpu '' -BaselineCpu ''
        $v.Determinable | Should -Be $false
        $v.Drifted | Should -Be $false
    }
}

Describe 'Get-DeclaredStagingBaselineCpu' {
    It 'extracts var stagingCpu from Bicep text' {
        $text = "var prodCpu = '1.5'`nvar prodMemory = '3Gi'`nvar stagingCpu = '0.5'`nvar stagingMemory = '1Gi'`n"
        Get-DeclaredStagingBaselineCpu -BicepText $text | Should -Be '0.5'
    }

    It 'returns null when the var is absent (fail closed)' {
        Get-DeclaredStagingBaselineCpu -BicepText "var prodCpu = '1.5'" | Should -BeNullOrEmpty
    }

    It 'returns null when the var is an expression, not a plain literal' {
        Get-DeclaredStagingBaselineCpu -BicepText "var stagingCpu = loadTestSize ? '1.5' : '0.5'" | Should -BeNullOrEmpty
    }

    It 'returns null for empty or whitespace text' {
        Get-DeclaredStagingBaselineCpu -BicepText '' | Should -BeNullOrEmpty
        Get-DeclaredStagingBaselineCpu -BicepText '   ' | Should -BeNullOrEmpty
    }

    It 'ignores a commented-out declaration (fail closed, not a silent 0)' {
        Get-DeclaredStagingBaselineCpu -BicepText "// var stagingCpu = '0.5'" | Should -BeNullOrEmpty
    }
}

Describe 'Test-StagingLoadTestSizeDrift (orchestrator WARN, t/3085 review p/584#12)' {
    # t/2964 review (p/584#12): run the orchestrator with no Azure. A global-scope `az` function shadows the
    # native CLI (functions beat applications in command resolution) and a global Write-Warning makes the WARN
    # stream observable; $global: variables sidestep Pester's nested-scope variable traps.
    BeforeAll {
        $global:T2964AzOutput = ''
        $global:T2964Warnings = [System.Collections.Generic.List[string]]::new()
        function global:az { $global:LASTEXITCODE = 0; return $global:T2964AzOutput }
        function global:Write-Warning { param([Parameter(Position=0)][string[]]$Message) $global:T2964Warnings.Add([string]$Message) }
    }

    BeforeEach {
        $global:T2964AzOutput = ''
        $global:T2964Warnings.Clear()
    }

    It 'a malformed live cpu (az returned JSON but cpu is not a number) is UNDETERMINABLE and WARNs the reason' {
        $global:T2964AzOutput = '{"cpu":"abc","maxReplicas":"3"}'
        $bicep = Join-Path $TestDrive 'good.bicep'
        Set-Content -Path $bicep -Value "var stagingCpu = '0.5'"
        $result = Test-StagingLoadTestSizeDrift -ResourceGroup 'rg' -BicepPath $bicep
        $result.Determinable | Should -BeFalse
        ($global:T2964Warnings -join "`n") | Should -Match 'UNDETERMINABLE'
        ($global:T2964Warnings -join "`n") | Should -Match 'Could not determine staging size drift'
    }

    It 'a malformed declared baseline (var stagingCpu is not a number) is UNDETERMINABLE and WARNs' {
        $global:T2964AzOutput = '{"cpu":"0.5","maxReplicas":"3"}'
        $bicep = Join-Path $TestDrive 'bad.bicep'
        Set-Content -Path $bicep -Value "var stagingCpu = 'not-a-number'"
        $result = Test-StagingLoadTestSizeDrift -ResourceGroup 'rg' -BicepPath $bicep
        $result.Determinable | Should -BeFalse
        ($global:T2964Warnings -join "`n") | Should -Match 'UNDETERMINABLE'
    }

    It 'a healthy staging (live cpu at the declared baseline) is determinable and adds no UNDETERMINABLE WARN' {
        $global:T2964AzOutput = '{"cpu":"0.5","maxReplicas":"3"}'
        $bicep = Join-Path $TestDrive 'good.bicep'
        Set-Content -Path $bicep -Value "var stagingCpu = '0.5'"
        $result = Test-StagingLoadTestSizeDrift -ResourceGroup 'rg' -BicepPath $bicep
        $result.Determinable | Should -BeTrue
        ($global:T2964Warnings -join "`n") | Should -Not -Match 'UNDETERMINABLE'
    }
}