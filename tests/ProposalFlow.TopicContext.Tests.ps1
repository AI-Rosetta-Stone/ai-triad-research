# Tag: unit (t/2798 slice 3, platform separation phase 3 A)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Approving a proposal, and the commands that follow it (Find-PolicyAction, Invoke-AttributeExtraction, Invoke-EdgeDiscovery, Export-AggregatedCruxes), take their
    camps from the active topic.
.DESCRIPTION
    Every case runs twice on the same small world: under the built-in AI topic, and under fixture pack-a (tidal-power), whose Steward camp keeps its taxonomy in
    steward-camp.json. The model and the embeddings are stubs. The AI cases passed on the code before t/2798 slice 3.
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    $script:Fixtures = Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__'
    $script:Utf8 = [System.Text.UTF8Encoding]::new($false)

    function script:Write-FixtureJson([string]$Path, $Object) {
        [void][System.IO.Directory]::CreateDirectory((Split-Path -Parent $Path))
        [System.IO.File]::WriteAllText($Path, ($Object | ConvertTo-Json -Depth 20), $script:Utf8)
    }

    # Writes the world for one topic and points the module at it. Sets $script:K (camp keys), $script:P (prefixes), $script:F (files), $script:Tax, $script:Root.
    function script:Enter-World([switch]$Pack) {
        $script:K = if ($Pack) { 'builder', 'steward', 'witness' } else { 'accelerationist', 'safetyist', 'skeptic' }
        $script:P = if ($Pack) { 'bld', 'stw', 'wit' } else { 'acc', 'saf', 'skp' }
        $script:F = if ($Pack) { 'builder.json', 'steward-camp.json', 'witness.json' } else { 'accelerationist.json', 'safetyist.json', 'skeptic.json' }
        $script:Root = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $script:Tax = Join-Path $script:Root 'taxonomy' 'Origin'
        foreach ($d in 'taxonomy/Origin', 'conflicts', 'summaries', 'sources', 'debates') { [void][System.IO.Directory]::CreateDirectory((Join-Path $script:Root $d)) }
        $manifest = if ($Pack) { Join-Path $script:Fixtures 'two-pack' 'pack-a' 'topic.json' } else { Join-Path $script:Fixtures 'ai-pack-topic.json' }
        # The data configuration's taxonomy folder is taxonomy/Origin; a write refuses a manifest that names another one.
        $topic = Get-Content -Raw -LiteralPath $manifest | ConvertFrom-Json -AsHashtable
        $topic['topic']['taxonomyDir'] = 'taxonomy/Origin'
        script:Write-FixtureJson (Join-Path $script:Root 'topic.json') $topic
        for ($i = 0; $i -lt 3; $i++) {
            $id = "$($script:P[$i])-beliefs-001"
            $nodes = @([ordered]@{ id = $id; category = 'Beliefs'; label = "Label $id"; description = "About $id."; parent_id = $null; children = @(); situation_refs = @() })
            # The second camp (in pack-a the one whose file is not named after its key) also holds a superseded node.
            if ($i -eq 1) { $nodes += [ordered]@{ id = "$($script:P[1])-beliefs-002"; category = 'Beliefs'; label = 'Old'; description = 'Old.'; parent_id = $null; children = @(); situation_refs = @(); superseded_by = $id } }
            script:Write-FixtureJson (Join-Path $script:Tax $script:F[$i]) ([ordered]@{ pov = $script:K[$i]; last_modified = '2026-01-01'; nodes = $nodes })
        }
        script:Write-FixtureJson (Join-Path $script:Tax 'situations.json') ([ordered]@{ last_modified = '2026-01-01'; nodes = @([ordered]@{ id = 'sit-001'; label = 'A situation'; description = 'About sit-001.'; linked_nodes = @() }) })
        $env:AI_TRIAD_DATA_ROOT = $script:Root
        $env:AI_TRIAD_SOURCES_ROOT = Join-Path $script:Root 'sources'
        InModuleScope AITriad {
            $script:TopicManifestReadCache = @{}; $script:TopicReadPending.Clear()
            $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new()
            $script:TaxonomyData = @{}; $script:TaxonomyCacheLastCheck = $null; $script:PillarNodeIds = $null
            $script:CachedEmbeddings = $null; $script:CachedSyntheticVectors = $null; $script:TaxonomySupersession = $null
        }
        Mock Assert-DataWriteAllowed -ModuleName AITriad { }
        Mock Get-AIModelKeyStatus -ModuleName AITriad { [pscustomobject]@{ HasKey = $true; Backend = 'stub'; EnvHint = 'STUB' } }
        Mock Start-Sleep -ModuleName AITriad { }
    }

    # A situation whose interpretations hold the given camps; -Blank leaves one field of the last camp a sentinel.
    function script:New-Interpretations([string[]]$Keys, [switch]$Blank) {
        $r = [ordered]@{}
        foreach ($k in $Keys) { $r[$k] = [ordered]@{ belief = "b $k"; desire = "d $k"; intention = "i $k"; summary = "s $k" } }
        if ($Blank) { $r[$Keys[-1]].desire = 'n/a' }
        $r
    }

    function script:Approve-Situation([string[]]$AnswerFor) {
        $script:Decomposition = script:New-Interpretations $AnswerFor | ConvertTo-Json -Depth 5
        $script:Asked = $null
        Mock Invoke-AIByUsage -ModuleName AITriad { $script:Asked = $Values.existing_interpretations; [pscustomobject]@{ Text = $script:Decomposition } }
        $file = Join-Path $script:Root 'proposal-1.json'
        $topicId = & (Get-Module AITriad) { (Get-AITriadTopicContext).TopicId }   # as Invoke-TaxonomyProposal writes it (t/2975)
        script:Write-FixtureJson $file ([ordered]@{ topic_id = $topicId; proposals = @([ordered]@{ action = 'NEW'; suggested_id = 'sit-009'; pov = 'situations'; category = $null; label = 'A new situation'; description = 'What happens.'; rationale = 'r' }) })
        $said = @(Approve-TaxonomyProposal -Path $file -ApproveAll -Confirm:$false 6>&1 3>&1 | ForEach-Object { "$_" }) -join "`n"
        @{
            Said   = $said
            Status = (Get-Content -Raw -LiteralPath $file | ConvertFrom-Json).proposals[0].status
            Node   = @((Get-Content -Raw -LiteralPath (Join-Path $script:Tax 'situations.json') | ConvertFrom-Json).nodes | Where-Object id -EQ 'sit-009')
        }
    }
}

AfterAll {
    InModuleScope AITriad { $script:TopicManifestReadCache = @{}; $script:TaxonomyData = @{}; $script:TaxonomyCacheLastCheck = $null; $script:PillarNodeIds = $null; $script:CachedEmbeddings = $null }
    Exit-IsolatedDataRoot
}

Describe 'approving a proposal and what follows it, on <Topic> (t/2798 slice 3)' -Tag 'unit' -ForEach @(@{ Topic = 'the AI topic'; Pack = $false }, @{ Topic = 'pack-a'; Pack = $true }) {
    BeforeEach { script:Enter-World -Pack:$Pack }
    AfterEach {
        $env:AI_TRIAD_DATA_ROOT = $script:IsoRoot
        $env:AI_TRIAD_SOURCES_ROOT = Join-Path $script:IsoRoot 'sources'
    }

    It 'Approve-TaxonomyProposal writes a new situation with one interpretation per camp, in the topic''s order' {
        $r = script:Approve-Situation $script:K
        $r.Status | Should -Be 'approved'
        $r.Node.Count | Should -Be 1
        @($r.Node[0].interpretations.PSObject.Properties.Name) | Should -Be $script:K
        $r.Node[0].interpretations.($script:K[1]).belief | Should -Be "b $($script:K[1])"
        $script:Asked | Should -Be (@($script:K | ForEach-Object { "${_}: (none)" }) -join "`n")
    }
    It 'Approve-TaxonomyProposal writes nothing when the decomposition leaves out one of the camps' {
        $r = script:Approve-Situation $script:K[0..1]
        $r.Status | Should -Be 'failed'
        $r.Said | Should -BeLike "*Decomposition is missing the '$($script:K[2])' POV.*"
        $r.Node.Count | Should -Be 0
    }
    It 'Test-SituationBdiDecomposition passes only a situation with all the camps decomposed' {
        $nodes = @(
            [pscustomobject]@{ id = 'sit-1'; interpretations = (script:New-Interpretations $script:K | ConvertTo-Json -Depth 5 | ConvertFrom-Json) }
            [pscustomobject]@{ id = 'sit-2'; interpretations = (script:New-Interpretations $script:K[0..1] | ConvertTo-Json -Depth 5 | ConvertFrom-Json) }
            [pscustomobject]@{ id = 'sit-3'; interpretations = (script:New-Interpretations $script:K -Blank | ConvertTo-Json -Depth 5 | ConvertFrom-Json) }
            [pscustomobject]@{ id = 'sit-4'; interpretations = [pscustomobject]@{ nobody = 'x' } })
        $r = InModuleScope AITriad -Parameters @{ N = $nodes } { param($N) Test-SituationBdiDecomposition -Node $N }
        $r.Pass | Should -Be 1
        @($r.NonDecomposedIds) | Should -Be @('sit-2', 'sit-3')
        @($r.EmptyIds) | Should -Be @('sit-4')
    }
    It 'Get-TaxonomyNodeKind knows the topic''s camp prefixes, and no other topic''s' {
        $r = InModuleScope AITriad -Parameters @{ P = $script:P } { param($P)
            foreach ($id in @($P | ForEach-Object { "$_-beliefs-001" }) + 'sit-001', 'conflict-x', $(if ($P[0] -eq 'acc') { 'bld-beliefs-001' } else { 'acc-beliefs-001' })) { [string](Get-TaxonomyNodeKind $id) }
        }
        $r | Should -Be @('pov', 'pov', 'pov', 'situation', 'conflict', '')
    }
    It 'Add-EmiKeyPointContainers names each camp''s key points by its id prefix' {
        $pov = [ordered]@{}; foreach ($k in $script:K) { $pov[$k] = @{ key_points = @(@{ point = "one $k" }, @{ point = "two $k" }) } }
        $summary = [ordered]@{ pov_summaries = $pov } | ConvertTo-Json -Depth 8 | ConvertFrom-Json
        $keys = InModuleScope AITriad -Parameters @{ S = $summary } { param($S) $c = [ordered]@{}; Add-EmiKeyPointContainers -Summary $S -DocId 'd' -Containers $c; @($c.Keys) }
        $keys | Should -Be @(foreach ($x in $script:P) { "summary:d#$x-kp-0"; "summary:d#$x-kp-1" })
    }

    It '<Command> reads every camp''s file and the situations; -POV reads only that camp''s' -ForEach @(@{ Command = 'Find-PolicyAction' }, @{ Command = 'Invoke-AttributeExtraction' }) {
        $script:Prompts = [System.Collections.Generic.List[string]]::new()
        Mock Invoke-AIApi -ModuleName AITriad { $script:Prompts.Add([string]$Prompt); [pscustomobject]@{ Text = '{}'; Backend = 'stub'; Truncated = $false; Usage = $null } }
        Mock Get-Prompt -ModuleName AITriad { "PROMPT:$Name" }
        $null = & $Command -Model 'gemini-3.5-flash-lite' -Confirm:$false 3>&1 6>&1
        $all = $script:Prompts -join "`n"
        foreach ($id in @($script:P | ForEach-Object { "$_-beliefs-001" }) + 'sit-001') { $all | Should -BeLike "*`"$id`"*" }
        $all | Should -Not -BeLike "*$($script:P[1])-beliefs-002*" -Because 'a superseded node gets no AI call'
        $script:Prompts.Clear()
        $null = & $Command -POV $script:K[1] -Model 'gemini-3.5-flash-lite' -Confirm:$false 3>&1 6>&1
        $one = $script:Prompts -join "`n"
        $one | Should -BeLike "*`"$($script:P[1])-beliefs-001`"*"
        $one | Should -Not -BeLike "*`"$($script:P[0])-beliefs-001`"*"
    }
    It 'Invoke-EdgeDiscovery offers a node the nodes of every other camp and the situations' {
        $script:Prompts = [System.Collections.Generic.List[string]]::new()
        Mock Invoke-AIApi -ModuleName AITriad { $script:Prompts.Add([string]$Prompt); [pscustomobject]@{ Text = '{"edges":[]}'; Backend = 'stub'; Truncated = $false; Usage = $null } }
        Mock Get-Prompt -ModuleName AITriad { "PROMPT:$Name" }
        $said = @(Invoke-EdgeDiscovery -POV $script:K[0] -SkipEmbeddingFilter -MaxConcurrent 1 -Model 'gemini-3.5-flash-lite' -Confirm:$false 3>&1 6>&1 | ForEach-Object { "$_" }) -join "`n"
        $said | Should -BeLike '*Loaded 4 nodes across 4 POVs*'
        $script:Prompts.Count | Should -Be 1
        foreach ($id in "$($script:P[0])-beliefs-001", "$($script:P[1])-beliefs-001", "$($script:P[2])-beliefs-001", 'sit-001') { $script:Prompts[0] | Should -BeLike "*$id*" }
        $script:Prompts[0] | Should -Not -BeLike "*$($script:P[1])-beliefs-002*" -Because 'a superseded node is no edge candidate'
    }
    It 'Export-AggregatedCruxes links a crux to the camps'' nodes and the situations, and to nothing else' {
        $v = @{ vector = @(1.0, 0.0) }
        $nodes = [ordered]@{}; foreach ($x in $script:P) { $nodes["$x-beliefs-001"] = $v }
        foreach ($x in 'sit-001', 'cc-001', 'pol-001', 'zzz-beliefs-001') { $nodes[$x] = $v }
        script:Write-FixtureJson (Join-Path $script:Tax 'embeddings.json') ([ordered]@{ nodes = $nodes })
        foreach ($n in 1, 2) {
            script:Write-FixtureJson (Join-Path $script:Root 'debates' "debate-$n.json") ([ordered]@{ id = "d$n"; topic = 'T'; transcript = @([ordered]@{ type = 'synthesis'; metadata = @{ synthesis = @{ cruxes = @(@{ question = 'Does it scale?'; type = 'empirical' }) } } }) })
        }
        Mock Get-DebatesDir -ModuleName AITriad { Join-Path $env:AI_TRIAD_DATA_ROOT 'debates' }
        Mock Get-TextEmbedding -ModuleName AITriad { $r = @{}; foreach ($i in $Ids) { $r["$i"] = [double[]]@(1.0, 0.0) }; $r }
        Mock Merge-CruxQuestionForm -ModuleName AITriad { [pscustomobject]@{ Preserved = 0; Generated = 0; Failed = 0 } }
        $out = Join-Path $script:Root 'cruxes.json'
        $null = Export-AggregatedCruxes -OutputPath $out -MaxLinkedNodes 10 -Confirm:$false 3>&1 6>&1
        $crux = @((Get-Content -Raw -LiteralPath $out | ConvertFrom-Json).cruxes)[0]
        @($crux.linked_node_ids | Sort-Object) | Should -Be @(@($script:P | ForEach-Object { "$_-beliefs-001" }) + 'sit-001' | Sort-Object)
    }
    It 'Write-Utf8NoBom blocks a write over 10 MB to any of the topic''s taxonomy files, and to no other file' {
        $big = 'x' * 11MB
        foreach ($f in @($script:F) + 'situations.json') {
            $path = Join-Path $script:Root 'out' $f
            $w = @(InModuleScope AITriad -Parameters @{ A = $path; B = $big } { param($A, $B) Write-Utf8NoBom -Path $A -Value $B 3>&1 })
            Test-Path -LiteralPath $path | Should -BeFalse -Because $f
            "$w" | Should -BeLike "*BLOCKED write to $f*"
        }
        $other = Join-Path $script:Root 'out' 'edges.json'
        InModuleScope AITriad -Parameters @{ A = $other; B = $big } { param($A, $B) Write-Utf8NoBom -Path $A -Value $B }
        Test-Path -LiteralPath $other | Should -BeTrue
    }
}

Describe 'Invoke-AITDebate runs on the open topic (t/2798 slice 3, t/3450)' -Tag 'unit' {
    AfterEach {
        $env:AI_TRIAD_DATA_ROOT = $script:IsoRoot
        $env:AI_TRIAD_SOURCES_ROOT = Join-Path $script:IsoRoot 'sources'
    }
    It 'gets past the topic check on the AI topic' {
        script:Enter-World
        { Invoke-AITDebate -Topic 'T' -Debaters 'Skeptic' } | Should -Throw 'At least 2 debaters are required*'
    }
    It 'takes another topic''s camps as debaters (t/3450)' {
        script:Enter-World -Pack
        { Invoke-AITDebate -Topic 'T' -Debaters 'builder' } | Should -Throw 'At least 2 debaters are required*'
    }
    It 'says which camps have no debater voice, before it writes anything (t/3450)' {
        script:Enter-World -Pack
        Remove-Item -LiteralPath (Join-Path $script:Root 'personas' 'steward.soul.json') -ErrorAction SilentlyContinue
        $out = Join-Path $script:Root 'debate-out'
        $e = { Invoke-AITDebate -Topic 'T' -OutputDirectory $out } | Should -Throw -PassThru
        $e.Exception.Message | Should -BeLike '*no debater voice yet for:*steward*'
        Test-Path -LiteralPath $out | Should -BeFalse
    }
    It 'sends the engine the topic''s camps, all of them by default, and the topic''s folder (t/3450)' {
        script:Enter-World -Pack
        $personas = Join-Path $script:Root 'personas'
        $null = New-Item -ItemType Directory -Path $personas -Force
        foreach ($camp in 'builder', 'steward', 'witness') { Set-Content -LiteralPath (Join-Path $personas "$camp.soul.json") -Value '{}' }
        $seen = Join-Path $script:Root 'seen.json'
        $stub = Join-Path $script:Root 'stub.ps1'
        Set-Content -LiteralPath $stub -Value @"
`$config = Get-Content -Raw -LiteralPath `$args[1] | ConvertFrom-Json
@{ povers = `$config.activePovers; pack = `$config.topicPack; out = `$config.outputDir; root = `$env:AI_TRIAD_DATA_ROOT } | ConvertTo-Json | Set-Content -LiteralPath '$seen'
'[TurnPipeline] a progress line'
'{"success":true,"debateId":"i","name":"n","slug":"s","topic":"T","stats":{"rounds":0,"entries":0,"apiCalls":0,"totalTimeMs":1,"claimsAccepted":0,"claimsRejected":0},"files":{"debate":"d","transcript":"t","diagnostics":"g","harvest":"h","markdown":"m"}}'
"@
        $env:AITRIAD_DEBATE_CLI_OVERRIDE = $stub
        try { $null = Invoke-AITDebate -Topic 'T' 6>$null } finally { Remove-Item env:AITRIAD_DEBATE_CLI_OVERRIDE }
        $got = Get-Content -Raw -LiteralPath $seen | ConvertFrom-Json
        @($got.povers) | Should -Be @('builder', 'steward', 'witness')
        $got.root | Should -Be $script:Root
        $got.pack | Should -Be $script:Root
        $got.out | Should -BeLike "$($script:Root)*cli-runs"
    }
    It '<Name> refuses a topic.json that cannot be read, instead of taking it for the AI topic' -ForEach @(
        @{ Name = 'Invoke-AITDebate'; Run = { Invoke-AITDebate -Topic 'T' -Debaters 'Skeptic' } }
        @{ Name = 'Export-AggregatedCruxes'; Run = { Export-AggregatedCruxes -OutputPath (Join-Path $script:Root 'out.json') -Confirm:$false } }
        @{ Name = 'Update-EntityMentionIndex'; Run = { Update-EntityMentionIndex -OutputPath (Join-Path $script:Root 'out.json') -Confirm:$false } }
        @{ Name = 'Find-PolicyAction'; Run = { Find-PolicyAction -DryRun } }
        @{ Name = 'Invoke-AttributeExtraction'; Run = { Invoke-AttributeExtraction -DryRun } }
        @{ Name = 'Invoke-EdgeDiscovery'; Run = { Invoke-EdgeDiscovery -DryRun } }
    ) {
        script:Enter-World -Pack
        [System.IO.File]::WriteAllText((Join-Path $script:Root 'topic.json'), '{ "topic": ', $script:Utf8)
        { & $Run 3>$null 6>$null } | Should -Throw '*topic.json*'
        Test-Path -LiteralPath (Join-Path $script:Root 'out.json') | Should -BeFalse
    }
}

Describe 'the files that are also loaded without the module (t/2798 slice 3)' -Tag 'unit' {
    BeforeAll {
        $script:Private = (Resolve-Path (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Private')).Path
        $script:Public = (Resolve-Path (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Public')).Path
    }
    It 'the situation check falls back to the built-in AI camps with one WARN' {
        $file = Join-Path $TestDrive 'candidate.json'
        script:Write-FixtureJson $file ([ordered]@{ nodes = @([ordered]@{ id = 'sit-1'; interpretations = (script:New-Interpretations 'accelerationist', 'safetyist') }, [ordered]@{ id = 'sit-2'; interpretations = (script:New-Interpretations 'accelerationist', 'skeptic') }) })
        $cmd = ". '$script:Private/Test-SituationBdiDecomposition.ps1'; . '$script:Public/Get-SituationBdiViolationsFromJson.ps1'; " +
            "`$v = Get-SituationBdiViolationsFromJson -BaselineJson '' -CandidateJson (Get-Content -Raw -LiteralPath '$file') -WarningVariable w 3>`$null; " +
            "'V:' + ((`$v | ForEach-Object { `$_.id + '=' + `$_.pov }) -join ','); 'W:' + @(`$w).Count"
        $out = @(pwsh -NoProfile -Command $cmd)
        $out | Should -Contain 'V:sit-1=skeptic,sit-2=safetyist'
        $out | Should -Contain 'W:1'
    }
    It 'the situation check takes the camps it is given' {
        $cmd = ". '$script:Private/Test-SituationBdiDecomposition.ps1'; `$b = [pscustomobject]@{ belief = 'b'; desire = 'd'; intention = 'i' }; " +
            "(Test-SituationBdiDecomposition -CampKey x, y -Node ([pscustomobject]@{ id = 's'; interpretations = [pscustomobject]@{ x = `$b; y = `$b } })).Pass"
        @(pwsh -NoProfile -Command $cmd) | Should -Be @('1')
    }
    It 'Write-Utf8NoBom holds every .json file to the 10 MB limit, and no other file' {
        $dir = (New-Item -ItemType Directory -Path (Join-Path $TestDrive 'standalone')).FullName
        $cmd = ". '$script:Private/Write-Utf8NoBom.ps1'; `$big = 'x' * 11MB; Write-Utf8NoBom -Path '$dir/a.json' -Value `$big; Write-Utf8NoBom -Path '$dir/a.txt' -Value `$big; Write-Utf8NoBom -Path '$dir/b.json' -Value '{}'"
        $null = pwsh -NoProfile -Command $cmd
        @(Get-ChildItem -LiteralPath $dir -Name | Sort-Object) | Should -Be @('a.txt', 'b.json')
    }
}

Describe 'Get-SituationBdiViolationsFromJson in the module (t/2798 slice 3)' -Tag 'unit' {
    AfterEach {
        $env:AI_TRIAD_DATA_ROOT = $script:IsoRoot
        $env:AI_TRIAD_SOURCES_ROOT = Join-Path $script:IsoRoot 'sources'
    }
    It 'names the topic''s own camp that is missing' {
        script:Enter-World -Pack
        $json = @{ nodes = @(@{ id = 'sit-1'; interpretations = (script:New-Interpretations 'builder', 'witness') }) } | ConvertTo-Json -Depth 8
        $v = @(Get-SituationBdiViolationsFromJson -BaselineJson '' -CandidateJson $json)
        $v.pov | Should -Be @('steward')
    }
}
