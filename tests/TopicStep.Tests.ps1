#Requires -Version 7.0
# Tag: unit (t/3177): the setup commands that call a model. The model is stubbed; lib/debate/newTopic has its own tests.

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    $script:Repo = Split-Path $PSScriptRoot -Parent
    Import-Module (Join-Path $script:Repo 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    Import-Module (Join-Path $script:Repo 'scripts' 'RosettaStone' 'RosettaStone.psd1')

    $script:Saved = @{}
    foreach ($Name in 'HOME', 'USERPROFILE', 'XDG_CONFIG_HOME') { $script:Saved[$Name] = [Environment]::GetEnvironmentVariable($Name) }
    $script:User = Join-Path $TestDrive 'home'
    $null = New-Item -ItemType Directory -Path $script:User -Force
    [System.IO.File]::WriteAllText((Join-Path $script:User '.gitconfig'), "[user]`n`tname = Test Person`n`temail = test@example.invalid`n")
    $env:HOME = $script:User; $env:USERPROFILE = $script:User; $env:XDG_CONFIG_HOME = $script:User

    $global:TopicStepLog = [System.Collections.Generic.List[object]]::new()
    $global:TopicStepFail = ''
    $global:TopicStepThrow = $false
    Mock -ModuleName AITriad Invoke-TopicStepCli {
        if ($PlanOnly) { return @([pscustomobject]@{ part = $Part; model = $Model; inputTokens = 1000; expectedOutputTokens = 500; maxOutputTokens = 2000 }) }
        if ($global:TopicStepThrow) {
            $Record = [System.Management.Automation.ErrorRecord]::new([System.Exception]::new('boom'), 'boom', 'NotSpecified', $null)
            $Record.Exception.Data['TopicCode'] = 'Internal'
            throw $Record
        }
        $global:TopicStepLog.Add([pscustomobject]@{ Step = $Step; Part = $Part; Input = $InputData })
        $Used = @([pscustomobject]@{ part = $Part; model = $Model; inputTokens = 1000; outputTokens = 500 })
        if ($global:TopicStepFail -eq $Part) {
            return [pscustomobject]@{ ok = $false; calls = $Used; error = [pscustomobject]@{ code = 'bad_answer'; goal = 'g'; problem = 'camp builder names Jane Example'; nextSteps = @('Run the step again') } }
        }
        $Result = switch ($Part) {
            'subtopics' { [pscustomobject]@{ subtopics = @([pscustomobject]@{ label = 'Cost'; description = 'Who pays.'; tensions = @('a') }) } }
            'camps' { [pscustomobject]@{ camps = @([pscustomobject]@{ key = 'builder'; prefix = 'bld'; label = 'Builder'; role = 'for'; description = 'Build.'; proponents = @('engineers') }); subjectLike = @(); namesToAvoid = @('Jane Example') } }
            'contrast' { [pscustomobject]@{ contrast = @([pscustomobject]@{ subtopic = 'cost'; views = @() }) } }
            default { [pscustomobject]@{ topicId = 'tidal-power' } }
        }
        [pscustomobject]@{ ok = $true; result = $Result; calls = $Used }
    }

    function script:New-Pack([string]$Leaf, [int]$Stages = 2, [double]$Budget = 0) {
        $Pack = (New-TopicPack -Path (Join-Path $TestDrive $Leaf) -Name 'Tidal power' 6>$null).Path
        $More = if ($Budget) { @{ BudgetUsd = $Budget } } else { @{} }
        if ($Stages -ge 1) { $null = Set-TopicIssue -Path $Pack -Issue 'Should we?' -TopicId tidal-power -DomainPhrase tidal @More 6>$null }
        if ($Stages -ge 2) {
            $null = Set-TopicSubtopic -Path $Pack 6>$null -Subtopic @(
                [pscustomobject]@{ label = 'Cost'; description = 'a'; tensions = @('t') }, [pscustomobject]@{ label = 'Wildlife'; description = 'b'; tensions = @('t') })
        }
        $Pack
    }
}

AfterAll {
    foreach ($Name in $script:Saved.Keys) { [Environment]::SetEnvironmentVariable($Name, $script:Saved[$Name]) }
    Remove-Variable -Name TopicStepLog, TopicStepFail, TopicStepThrow -Scope Global -ErrorAction SilentlyContinue
    Exit-IsolatedDataRoot
}

Describe 'Find-TopicSubtopic' {
    BeforeEach { $global:TopicStepLog.Clear(); $global:TopicStepFail = '' }

    It 'records the spend and the suggestion, and asks only once for the same issue' {
        $Pack = script:New-Pack 'find-a'
        $Out = Find-TopicSubtopic -Path $Pack
        $Out.status | Should -Be 'Completed'
        $Out.calls | Should -Be 1
        $Out.costUsd | Should -BeGreaterThan 0
        $Out.result.subtopics[0].label | Should -Be 'Cost'
        $Stage = (Get-RSTopicFlow -Path $Pack)['stages']['2']
        $Stage['calls'] | Should -Be 1
        (Find-TopicSubtopic -Path $Pack).calls | Should -Be 0
        $global:TopicStepLog | Should -HaveCount 1
    }

    It 'hashes one input the same way in any process' {
        $Hash = InModuleScope AITriad { Get-TopicStepInputHash -InputData @{ out = @(); issue = 'x'; in = @('b', 'a'); more = @{ z = 1; a = 2 } } }
        $Sha = [System.Security.Cryptography.SHA256]::HashData([System.Text.Encoding]::UTF8.GetBytes('{"in":["b","a"],"issue":"x","more":{"a":2,"z":1},"out":[]}'))
        $Hash | Should -BeExactly ([System.Convert]::ToHexString($Sha).ToLowerInvariant())
    }

    It 'reports Failed, not Completed, when the step program throws' {
        $Pack = script:New-Pack 'find-throws'
        $global:TopicStepThrow = $true
        try { $Out = Find-TopicSubtopic -Path $Pack 3>$null } finally { $global:TopicStepThrow = $false }
        $Out.status | Should -Be 'Failed'
        $Out.error.code | Should -Be 'Internal'
        $Out.remaining | Should -Be @('subtopics')
        (Get-RSTopicFlow -Path $Pack)['stages']['2']['lastRun']['outcome'] | Should -Be 'failed'
        Test-Path (Join-Path $Pack 'setup' 'stage-2.lock') | Should -BeFalse
    }

    It '-WhatIf returns the plan and calls no model' {
        $Pack = script:New-Pack 'find-b'
        $Plan = Find-TopicSubtopic -Path $Pack -WhatIf
        $Plan.Calls | Should -Be 1
        $Plan.CostUsdHigh | Should -BeGreaterThan 0
        $global:TopicStepLog | Should -HaveCount 0
    }

    It 'stops before a call that could pass the budget' {
        $Pack = script:New-Pack 'find-c' 2 0.0000001
        $Out = Find-TopicSubtopic -Path $Pack
        $Out.status | Should -Be 'BudgetStop'
        $Out.budgetUsd | Should -BeGreaterThan 0
        $global:TopicStepLog | Should -HaveCount 0
        (Get-RSTopicFlow -Path $Pack)['stages']['2']['lastRun']['outcome'] | Should -Be 'budget'
    }

    It 'stops when cancelled' {
        $Pack = script:New-Pack 'find-d'
        $Cancel = Join-Path $TestDrive 'cancel'
        Set-Content $Cancel 'x'
        (Find-TopicSubtopic -Path $Pack -CancelFile $Cancel).status | Should -Be 'Cancelled'
        $global:TopicStepLog | Should -HaveCount 0
    }
}

Describe 'Find-TopicCamp' {
    BeforeEach { $global:TopicStepLog.Clear(); $global:TopicStepFail = '' }

    It 'keeps the names only in namesToAvoid, and hands them to the comparison' {
        $Pack = script:New-Pack 'camp-find-a'
        $Out = Find-TopicCamp -Path $Pack
        $Out.status | Should -Be 'Completed'
        $Out.calls | Should -Be 2
        $Out.result.camps[0].key | Should -Be 'builder'
        ($Out | ConvertTo-Json -Depth 20) | Should -Not -Match 'Jane Example'
        $Flow = Get-RSTopicFlow -Path $Pack
        $Flow['namesToAvoid'] | Should -Be @('Jane Example')
        $global:TopicStepLog[1].Input['namesToAvoid'] | Should -Be @('Jane Example')
        $Flow.Remove('namesToAvoid')
        ($Flow | ConvertTo-Json -Depth 20) | Should -Not -Match 'Jane Example'
        @(Get-ChildItem -Path $Pack -Recurse -File | Where-Object { $_.Name -ne 'flow.json' } | Select-String -Pattern 'Jane Example') | Should -HaveCount 0
    }

    It 'keeps the camps when the comparison fails, shows none of the refused answer, and continues from there' {
        $Pack = script:New-Pack 'camp-find-b'
        $global:TopicStepFail = 'contrast'
        $Out = Find-TopicCamp -Path $Pack
        $Out.status | Should -Be 'Partial'
        $Out.done | Should -Be @('camps')
        $Out.remaining | Should -Be @('contrast')
        $Out.error.code | Should -Be 'BadReply'
        ($Out.error.problem + (Get-RSTopicFlow -Path $Pack)['stages']['3']['lastRun']['message']) | Should -Not -Match 'Jane'
        $global:TopicStepFail = ''
        $global:TopicStepLog.Clear()
        (Find-TopicCamp -Path $Pack).status | Should -Be 'Completed'
        @($global:TopicStepLog | ForEach-Object { $_.Part }) | Should -Be @('contrast')
        (Get-RSTopicFlow -Path $Pack)['stages']['3'].Contains('lastRun') | Should -BeFalse
    }
}

Describe 'Test-TopicIssue' {
    BeforeEach { $global:TopicStepLog.Clear(); $global:TopicStepFail = '' }
    It 'returns the check and approves nothing' {
        $Pack = script:New-Pack 'issue-check' 0
        (Test-TopicIssue -Path $Pack -Issue 'Should we?').result.topicId | Should -Be 'tidal-power'
        (Get-RSTopicFlow -Path $Pack)['stages']['1']['state'] | Should -Be 'in_progress'
        $global:TopicStepLog[0].Input['issue'] | Should -Be 'Should we?'
    }
}
