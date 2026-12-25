#Requires -Version 7.0
# Tag: unit (t/3179): drafting, approving and hearing a new topic's debater voices. The model is stubbed; lib/debate/newTopic has its own tests.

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

    function script:New-Voice([string]$Key) {
        $V = [ordered]@{}
        foreach ($N in 'disposition', 'style', 'reasoning', 'evidence', 'signature', 'prose_style', 'voice_hygiene', 'prose_style_short', 'voice_hygiene_short') { $V[$N] = "you $N" }
        [pscustomobject]@{ pov = $Key; label = 'x'; personality = 'you are calm'; voice = [pscustomobject]$V; anti_patterns = @('a'); value_hierarchy = @('v'); epistemic_stance = @('e'); boundaries = [pscustomobject]@{ hardcoded = @('h'); softcoded = @('s') } }
    }
    Mock -ModuleName AITriad Invoke-TopicStepCli {
        if ($PlanOnly) { return @([pscustomobject]@{ part = $Part; model = $Model; inputTokens = 1000; expectedOutputTokens = 500; maxOutputTokens = 1500 }) }
        $global:PersonaInputs.Add($InputData)
        [pscustomobject]@{ ok = $true; result = (script:New-Voice $Part); calls = @([pscustomobject]@{ part = $Part; model = $Model; inputTokens = 1000; outputTokens = 500 }) }
    }
    Mock -ModuleName AITriad Invoke-TopicDebateCli {
        if ($PlanOnly) { return @([pscustomobject]@{ part = 'round:1'; model = $Config.model; inputTokens = 5000; expectedOutputTokens = 1000; maxOutputTokens = 2000 }) }
        $global:DebateConfigs.Add($Config)
        [pscustomobject]@{ debatePath = (Join-Path $Config.outputDir "$($Config.slug)-debate.json") }
    }
    function script:New-SeedPack([string]$Leaf) {
        $Pack = (New-TopicPack -Path (Join-Path $TestDrive $Leaf) -Name 'Tidal power' 6>$null).Path
        $null = Set-TopicIssue -Path $Pack -Issue 'Should we?' -TopicId tidal-power -DomainPhrase tidal 6>$null
        $null = Set-TopicSubtopic -Path $Pack 6>$null -Subtopic @(
            [pscustomobject]@{ label = 'Cost'; description = 'a'; tensions = @('t') }, [pscustomobject]@{ label = 'Wildlife'; description = 'b'; tensions = @('t') })
        $null = Set-TopicCamp -Path $Pack 6>$null -Camp @(
            [pscustomobject]@{ key = 'builder'; prefix = 'bld'; label = 'Builder'; role = 'for'; description = 'Build.'; proponents = @('engineers') }
            [pscustomobject]@{ key = 'guardian'; prefix = 'grd'; label = 'Guardian'; role = 'against'; description = 'Guard.'; proponents = @() }
            [pscustomobject]@{ key = 'doubter'; prefix = 'dbt'; label = 'Doubter'; role = 'skeptic'; description = 'Doubt.'; proponents = @() })
        $Pack
    }
}

AfterAll {
    foreach ($Name in $script:Saved.Keys) { [Environment]::SetEnvironmentVariable($Name, $script:Saved[$Name]) }
    Remove-Variable -Name PersonaInputs, DebateConfigs -Scope Global -ErrorAction SilentlyContinue
    Remove-Module RosettaStone -Force -ErrorAction SilentlyContinue
    Exit-IsolatedDataRoot
}

Describe 'camp personas (t/3179)' {
    BeforeAll {
        $global:PersonaInputs = [System.Collections.Generic.List[object]]::new()
        $global:DebateConfigs = [System.Collections.Generic.List[object]]::new()
        $script:Pack = script:New-SeedPack 'voices'
    }

    It '-WhatIf prices three calls and drafts nothing' {
        (New-CampPersona -Path $script:Pack -WhatIf).Parts.Count | Should -Be 3
        $global:PersonaInputs.Count | Should -Be 0
    }

    It 'drafts three voices into the progress file, not into voice files, and asks once' {
        $script:Drafts = (New-CampPersona -Path $script:Pack).result
        $script:Drafts.builder.personality | Should -Be 'you are calm'
        Test-Path (Join-Path $script:Pack 'personas' 'builder.soul.json') | Should -BeFalse
        $global:PersonaInputs[0].ContainsKey('namesToAvoid') | Should -BeFalse
        $global:PersonaInputs.Count | Should -Be 3
        $null = New-CampPersona -Path $script:Pack
        $global:PersonaInputs.Count | Should -Be 3
    }

    It 'will not run the debate before every camp has an approved voice' {
        { Test-CampPersona -Path $script:Pack } | Should -Throw '*approved voice*'
    }

    It 'refuses an incomplete voice and one that names a listed person' {
        { Set-CampPersona -Path $script:Pack -Camp builder -Persona ([pscustomobject]@{ personality = 'you' }) 6>$null } | Should -Throw '*missing*voice.style*'
        InModuleScope AITriad -Parameters @{ P = $script:Pack } { RosettaStone\Set-RSTopicStepRecord -Path $P -Stage 3 -NamesToAvoid @('Jane Example') }
        $Bad = script:New-Voice 'builder'; $Bad.personality = 'you argue like Jane Example'
        { Set-CampPersona -Path $script:Pack -Camp builder -Persona $Bad 6>$null } | Should -Throw '*names a real person*'
        $Bad.personality = 'you argue as Example would'
        { Set-CampPersona -Path $script:Pack -Camp builder -Persona $Bad 6>$null } | Should -Throw '*names a real person*'
        # The same word without its capital, and an organisation's last word, are ordinary words.
        InModuleScope RosettaStone {
            Get-RSSurname -Name 'Jane Example' | Should -Be 'Example'
            Get-RSSurname -Name 'Rocky Mountain Institute' | Should -BeNullOrEmpty
            Get-RSSurname -Name 'Friends of the Earth' | Should -BeNullOrEmpty
        }
        Test-Path (Join-Path $script:Pack 'personas' 'builder.soul.json') | Should -BeFalse
    }

    It 'approves stage 5 with the last camp, commits, and sets pov and label itself' {
        (Set-CampPersona -Path $script:Pack -Camp builder -Persona $script:Drafts.builder 6>$null).State | Should -Be 'in_progress'
        $null = Set-CampPersona -Path $script:Pack -Camp guardian -Persona $script:Drafts.guardian 6>$null
        (Set-CampPersona -Path $script:Pack -Camp doubter -Persona $script:Drafts.doubter 6>$null).State | Should -Be 'approved'
        $Saved = Get-Content -Raw (Join-Path $script:Pack 'personas' 'builder.soul.json') | ConvertFrom-Json
        $Saved.pov, $Saved.label | Should -Be @('builder', 'Builder')
        (Get-RSTopicFlow -Path $script:Pack)['stages']['5']['state'] | Should -Be 'approved'
        git -C $script:Pack status --porcelain -- personas setup | Should -BeNullOrEmpty
    }

    It 'runs the debate into the topic''s own folder and records the spend on stage 5' {
        $Before = (Get-RSTopicFlow -Path $script:Pack)['stages']['5']['costUsd']
        $Out = Test-CampPersona -Path $script:Pack 3>$null
        $Out.status | Should -Be 'Completed'
        $global:DebateConfigs[0].topicPack | Should -Be $script:Pack
        $Out.result.debatePath | Should -BeLike (Join-Path $script:Pack 'debates' 'persona-test-*')
        (Get-RSTopicFlow -Path $script:Pack)['stages']['5']['costUsd'] | Should -BeGreaterThan $Before
    }

    It 'charges the debate from returned usage, including one call without usage' {
        Mock -ModuleName AITriad Invoke-TopicDebateCli {
            if ($PlanOnly) { return @([pscustomobject]@{ part = 'round:1'; model = $Config.model; inputTokens = 5000; expectedOutputTokens = 1000; maxOutputTokens = 2000 }) }
            $global:DebateConfigs.Add($Config)
            $row = [pscustomobject]@{ model = $Config.model; apiModelId = $Config.model; backend = 'stub'; calls = 4; callsWithoutUsage = 1; failedCalls = 0; inputTokens = 1000; outputTokens = 500; cachedTokens = 100 }
            [pscustomobject]@{ debatePath = (Join-Path $Config.outputDir "$($Config.slug)-debate.json"); stats = [pscustomobject]@{ usage = @($row) } }
        }
        $flowBefore = Get-RSTopicFlow -Path $script:Pack
        $before = [double]$flowBefore['stages']['5']['costUsd']
        $callsBefore = [int]$flowBefore['stages']['5']['calls']
        $Out = Test-CampPersona -Path $script:Pack 3>$null
        $Out.status | Should -Be 'Completed'
        $Out.calls | Should -Be 4
        $model = $global:DebateConfigs[-1].model
        $price = & (Get-Module AITriad) { param($M) Get-ClaimModelPrice -Model $M } $model
        $expected = ((900 * $price.InputPer1M + 100 * $price.CachedInputPer1M + 500 * $price.OutputPer1M) / 1000000.0) +
            ((5000 * $price.InputPer1M + 2000 * $price.OutputPer1M) / 1000000.0)
        [math]::Abs($Out.costUsd - $expected) | Should -BeLessThan 0.0000001
        $flowAfter = Get-RSTopicFlow -Path $script:Pack
        [double]$flowAfter['stages']['5']['costUsd'] - $before | Should -Be $Out.costUsd
        [int]$flowAfter['stages']['5']['calls'] - $callsBefore | Should -Be 4
    }

    It 'charges a failed debate from the usage carried on its exception' {
        Mock -ModuleName AITriad Invoke-TopicDebateCli {
            if ($PlanOnly) { return @([pscustomobject]@{ part = 'round:1'; model = $Config.model; inputTokens = 5000; expectedOutputTokens = 1000; maxOutputTokens = 2000 }) }
            $row = [pscustomobject]@{ model = $Config.model; apiModelId = $Config.model; backend = 'stub'; calls = 2; callsWithoutUsage = 1; failedCalls = 1; inputTokens = 400; outputTokens = 200; cachedTokens = 50 }
            $stats = [pscustomobject]@{ usage = @($row) }
            $error = [System.Exception]::new('debate failed after two calls')
            $error.Data['Usage'] = $stats
            $error.Data['total_api_calls'] = 2
            throw $error
        }
        $Out = Test-CampPersona -Path $script:Pack 3>$null
        $Out.status | Should -Be 'Failed'
        $Out.calls | Should -Be 2
        $model = $global:DebateConfigs[-1].model
        $price = & (Get-Module AITriad) { param($M) Get-ClaimModelPrice -Model $M } $model
        $expected = ((350 * $price.InputPer1M + 50 * $price.CachedInputPer1M + 200 * $price.OutputPer1M) / 1000000.0) +
            ((5000 * $price.InputPer1M + 2000 * $price.OutputPer1M) / 1000000.0)
        [math]::Abs($Out.costUsd - $expected) | Should -BeLessThan 0.0000001
    }

    It 'keeps the real error and charges nothing when a debate fails before its first call' {
        Mock -ModuleName AITriad Invoke-TopicDebateCli {
            if ($PlanOnly) { return @([pscustomobject]@{ part = 'round:1'; model = $Config.model; inputTokens = 5000; expectedOutputTokens = 1000; maxOutputTokens = 2000 }) }
            $error = [System.Exception]::new('no key for the debate model')
            $error.Data['Usage'] = [pscustomobject]@{ usage = @() }
            $error.Data['total_api_calls'] = 0
            throw $error
        }
        $Out = Test-CampPersona -Path $script:Pack -WarningVariable Seen 3>$null
        $Out.status | Should -Be 'Failed'
        $Out.calls | Should -Be 0
        $Out.costUsd | Should -Be 0
        "$Seen" | Should -Match 'no key for the debate model'
    }

    It 'stops before the debate when its whole estimate passes the budget' {
        $null = Set-TopicIssue -Path $script:Pack -BudgetUsd 0.000001 6>$null
        $Runs = $global:DebateConfigs.Count
        (Test-CampPersona -Path $script:Pack 3>$null).status | Should -Be 'BudgetStop'
        $global:DebateConfigs.Count | Should -Be $Runs
    }
}
