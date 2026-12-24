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

    It 'a NaN live cpu is UNDETERMINABLE' {
        (Get-StagingLoadTestSizeDriftVerdict -LiveCpu 'NaN' -BaselineCpu '0.5').Determinable | Should -BeFalse
    }

    It 'an infinite live cpu is UNDETERMINABLE' {
        (Get-StagingLoadTestSizeDriftVerdict -LiveCpu 'Infinity' -BaselineCpu '0.5').Determinable | Should -BeFalse
    }

    It 'a zero live cpu is UNDETERMINABLE' {
        (Get-StagingLoadTestSizeDriftVerdict -LiveCpu '0' -BaselineCpu '0.5').Determinable | Should -BeFalse
    }

    It 'a negative live cpu is UNDETERMINABLE' {
        (Get-StagingLoadTestSizeDriftVerdict -LiveCpu '-0.1' -BaselineCpu '0.5').Determinable | Should -BeFalse
    }

    It 'a NaN baseline is UNDETERMINABLE' {
        (Get-StagingLoadTestSizeDriftVerdict -LiveCpu '1.5' -BaselineCpu 'NaN').Determinable | Should -BeFalse
    }

    It 'an infinite baseline is UNDETERMINABLE' {
        (Get-StagingLoadTestSizeDriftVerdict -LiveCpu '1.5' -BaselineCpu 'Infinity').Determinable | Should -BeFalse
    }

    It 'a zero baseline is UNDETERMINABLE' {
        (Get-StagingLoadTestSizeDriftVerdict -LiveCpu '1.5' -BaselineCpu '0').Determinable | Should -BeFalse
    }

    It 'a negative baseline is UNDETERMINABLE' {
        (Get-StagingLoadTestSizeDriftVerdict -LiveCpu '1.5' -BaselineCpu '-0.1').Determinable | Should -BeFalse
    }

    It 'an undeterminable result does not auto-close an existing drift issue' {
        $v = Get-StagingLoadTestSizeDriftVerdict -LiveCpu 'NaN' -BaselineCpu '0.5'
        $v.Determinable | Should -BeFalse
        $actions = Get-StagingLoadTestSizeDriftWorkflowActions -Verdict $v
        $actions.Drifted | Should -Be 'unknown'
        $actions.OpenOrEscalate | Should -BeFalse
        $actions.AutoClose | Should -BeFalse
    }
}

Describe 'health-monitor.yml uses the tested tri-state (t/3085)' {
    # The action mapping is only protected by the tests above if the workflow runs that same function.
    BeforeAll {
        $script:Workflow = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '..' '.github' 'workflows' 'health-monitor.yml')
    }

    It 'derives drifted from Get-StagingLoadTestSizeDriftWorkflowActions' {
        $script:Workflow | Should -Match '\$Drifted = \(Get-StagingLoadTestSizeDriftWorkflowActions -Verdict \$Verdict\)\.Drifted'
    }

    It 'opens the drift issue only on true and auto-closes it only on false' {
        $script:Workflow | Should -Match "Open or update the drift issue[^\r\n]*\r?\n\s*if: steps\.sizecheck\.outputs\.drifted == 'true'"
        $script:Workflow | Should -Match "Auto-close resolved drift issues\r?\n\s*if: steps\.sizecheck\.outputs\.drifted == 'false'"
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
        # A caller's own global `az` / `Write-Warning` functions, restored in AfterAll.
        $script:PriorShadows = @{}
        foreach ($name in 'az', 'Write-Warning') {
            $prior = Get-Item -Path "Function:\$name" -ErrorAction Ignore
            if ($prior) { $script:PriorShadows[$name] = $prior.ScriptBlock }
        }
        function global:az { $global:LASTEXITCODE = 0; return $global:T2964AzOutput }
        function global:Write-Warning { param([Parameter(Position=0)][string[]]$Message) $global:T2964Warnings.Add([string]$Message) }
    }

    # The global shadows outlive this file otherwise: every later suite in the same Pester run would
    # lose its warnings (CI run 51512355002 failed four ClaudeSamplingMemo tests this way).
    AfterAll {
        foreach ($name in 'az', 'Write-Warning') {
            if ($script:PriorShadows.ContainsKey($name)) { Set-Item -Path "function:global:$name" -Value $script:PriorShadows[$name] }
            else { Remove-Item -Path "Function:\$name" }
        }
        Remove-Variable -Name T2964AzOutput, T2964Warnings -Scope Global -ErrorAction SilentlyContinue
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