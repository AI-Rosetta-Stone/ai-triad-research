# Tag: unit (t/2541 step 2, t/2619)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Invoke-RSProposalApply called DIRECTLY with a non-AI topic context (criterion 7, TL t/2075#20): the camp check before any handler
    (6), the callbacks' arguments (3) and their refusals (2, PA t/2541#17 item 1), node ids from the context's camps (item 2), the policy
    ids and the policy module (4), the one result object (5), the clock (item 5), and a clean session that never loads AITriad.
#>

BeforeAll {
    $script:Repo = Join-Path $PSScriptRoot '..'
    $script:RsPsd1 = Join-Path $script:Repo 'scripts' 'RosettaStone' 'RosettaStone.psd1'
    Import-Module $script:RsPsd1 -Force
    $script:Fixture = Join-Path $script:Repo 'lib' 'topic' '__fixtures__' 'ai-pack-topic.json'
    $script:Now = [datetime]::new(2026, 5, 6, 7, 8, 9)

    # A topic that is not the AI one: two camps, 'lions' (prefix 'lio') and 'zebras' (prefix 'zeb').
    function script:Get-ZooManifest([bool]$PolicyOn = $true) {
        $m = Get-Content -Raw $script:Fixture | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50
        $m['topic']['id'] = 'zoo'
        $lions = $m['camps'][0]; $lions['key'] = 'lions'; $lions['prefix'] = 'lio'; $lions['taxonomyFile'] = 'lions.json'
        $zebras = $m['camps'][1]; $zebras['key'] = 'zebras'; $zebras['prefix'] = 'zeb'; $zebras['taxonomyFile'] = 'zebras.json'
        $m['camps'] = [System.Collections.Generic.List[object]]::new(); $m['camps'].Add($lions); $m['camps'].Add($zebras)
        $m['modules']['policyActions']['enabled'] = $PolicyOn
        $m
    }
    $script:Zoo = New-RSTopicContext -Manifest (script:Get-ZooManifest) -DataRoot ([System.IO.Path]::GetTempPath())

    function script:New-Doc {
        '{ "last_modified": "2026-01-01", "nodes": [
            { "id": "lio-beliefs-001", "category": "Beliefs", "label": "Pride", "description": "d", "parent_id": null, "children": ["lio-beliefs-002"], "pov_tags": ["mane"] },
            { "id": "lio-beliefs-002", "category": "Beliefs", "label": "Cub", "description": "d", "parent_id": "lio-beliefs-001", "children": [], "pov_tags": ["paw"], "graph_attributes": { "policy_actions": [ { "policy_id": "pol-009" } ] } },
            { "id": "lio-desires-003", "category": "Desires", "label": "Hunt", "description": "d", "parent_id": null, "children": [] }
        ] }' | ConvertFrom-Json
    }
    function script:P([string]$Json) { $Json | ConvertFrom-Json }
    $script:AnyValidator = { param($Entries, $Goal, $CampKey, $TopicContext) }
}

Describe 'Invoke-RSProposalApply with a non-AI context (t/2619)' -Tag 'unit' {
    It 'NEW takes an id with one of the context''s prefixes; the aphorism callback gets the camp KEY and the context, never a Pov' {
        $calls = [System.Collections.Generic.List[object]]::new()
        $doc = script:New-Doc
        $r = Invoke-RSProposalApply -TopicContext $script:Zoo -Document $doc -Now $script:Now `
            -Proposal (script:P '{ "pov": "lions", "action": "NEW", "suggested_id": "lio-intentions-010", "category": "Intentions", "label": "Roar", "description": "R" }') `
            -Aphorism { param($Node, $CampKey, $Reason, $TopicContext) $keys = (@($PSBoundParameters.Keys | Sort-Object) -join ','); $calls.Add("$($Node.id)|$CampKey|$Reason|$($TopicContext.TopicId)|$keys") }
        $r.Success | Should -BeTrue
        @($r.PSObject.TypeNames)[0] | Should -Be 'RosettaStone.ProposalApplyResult'
        $r.TopicId | Should -Be 'zoo'
        @($r.Changes.Added) | Should -Be @('lio-intentions-010')
        @($r.Changes.Removed).Count | Should -Be 0
        $calls.Count | Should -Be 1
        $calls[0] | Should -Be 'lio-intentions-010|lions|proposal-NEW|zoo|CampKey,Node,Reason,TopicContext'
    }

    It 'an id with the AI pack''s prefix is refused here, and the message lists this topic''s prefixes' {
        $r = Invoke-RSProposalApply -TopicContext $script:Zoo -Document (script:New-Doc) -Now $script:Now -Aphorism {} `
            -Proposal (script:P '{ "pov": "lions", "action": "NEW", "suggested_id": "acc-beliefs-010", "category": "Beliefs", "label": "x" }')
        $r.Success | Should -BeFalse
        $r.Error | Should -BeLike "*Invalid node ID 'acc-beliefs-010'. Expected format: {lio|zeb}-{beliefs|desires|intentions}-{NNN}, sit-{NNN}, cc-{NNN}, or pol-{NNN}*"
        $r.Error | Should -BeLike '*Check that the POV prefix is lio or zeb*'
        $r.TopicId | Should -Be 'zoo'
    }

    It 'refuses a camp that is not one of the context''s before any handler touches the document (criterion 6)' {
        $doc = script:New-Doc
        $before = $doc | ConvertTo-Json -Depth 10 -Compress
        { Invoke-RSProposalApply -TopicContext $script:Zoo -Document $doc -Now $script:Now -Proposal (script:P '{ "pov": "accelerationist", "action": "RELABEL", "target_node_id": "lio-beliefs-001", "label": "X" }') } |
            Should -Throw "*The proposal's camp 'accelerationist' is not one of this topic's camps (lions, zebras, situations)*"
        ($doc | ConvertTo-Json -Depth 10 -Compress) | Should -BeExactly $before
    }

    It 'refuses a situations NEW with no -NewSituationNode before any handler runs (PA item 1)' {
        $doc = [pscustomobject]@{ last_modified = 'x'; nodes = @() }
        { Invoke-RSProposalApply -TopicContext $script:Zoo -Document $doc -Now $script:Now -Proposal (script:P '{ "pov": "situations", "action": "NEW", "suggested_id": "sit-001", "category": null, "label": "L", "description": "D" }') } |
            Should -Throw '*A situations NEW needs its node from the -NewSituationNode callback, and none was given.*'
        @($doc.nodes).Count | Should -Be 0
        $doc.last_modified | Should -Be 'x'
    }

    It 'checks only that the situation callback returned one node with the id it asked for (<Name>)' -ForEach @(
        @{ Name = 'null'; Cb = { param($Id) $null }; Msg = '*callback returned no node.*' }
        @{ Name = 'two objects'; Cb = { param($Id) [pscustomobject]@{ id = $Id }; [pscustomobject]@{ id = $Id } }; Msg = '*returned 2 objects, not one node*' }
        @{ Name = 'another id'; Cb = { param($Id) [pscustomobject]@{ id = 'sit-999' } }; Msg = "*returned a node whose id is not 'sit-001'*" }
    ) {
        $r = Invoke-RSProposalApply -TopicContext $script:Zoo -Document ([pscustomobject]@{ last_modified = 'x'; nodes = @() }) -Now $script:Now -Aphorism {} `
            -Proposal (script:P '{ "pov": "situations", "action": "NEW", "suggested_id": "sit-001", "category": null, "label": "L", "description": "D" }') -NewSituationNode $Cb
        $r.Success | Should -BeFalse
        $r.Error | Should -BeLike $Msg
    }

    It 'the situation callback gets -Id, -Label, -Description and the context; its node is added with the history from -Now' {
        $seen = $null
        $doc = [pscustomobject]@{ last_modified = 'x'; nodes = @() }
        $r = Invoke-RSProposalApply -TopicContext $script:Zoo -Document $doc -Now $script:Now -Aphorism {} `
            -Proposal (script:P '{ "pov": "situations", "action": "NEW", "suggested_id": "sit-001", "category": null, "label": "L", "description": "D" }') `
            -NewSituationNode { param($Id, $Label, $Description, $TopicContext) $script:seenArgs = "$Id|$Label|$Description|$($TopicContext.TopicId)"; [pscustomobject]@{ id = $Id; label = $Label } }
        $r.Success | Should -BeTrue
        $script:seenArgs | Should -Be 'sit-001|L|D|zoo'
        $doc.nodes[0].change_history[0].date | Should -Be $script:Now.ToString('o')
        $doc.nodes[0].label_history[0].date | Should -Be '2026-05-06'
        $doc.last_modified | Should -Be '2026-05-06'
    }

    It 'a carry-forward with no -ValidatePovTags throws an ActionableError, and last_modified is not set (criterion 2)' {
        $doc = script:New-Doc
        { Invoke-RSProposalApply -TopicContext $script:Zoo -Document $doc -Now $script:Now -Aphorism {} `
            -Proposal (script:P '{ "pov": "lions", "action": "MERGE", "surviving_node_id": "lio-beliefs-001", "merge_node_ids": ["lio-beliefs-002"], "label": null, "description": null }') } |
            Should -Throw '*The proposal carries pov_tags forward (1 node(s)), and no -ValidatePovTags callback was given to check them.*'
        $doc.last_modified | Should -Be '2026-01-01'
    }

    It 'the validator gets the entries, the goal, the camp KEY and the context, once; its throw becomes the refusal' {
        $script:vcalls = @()
        $r = Invoke-RSProposalApply -TopicContext $script:Zoo -Document (script:New-Doc) -Now $script:Now -Aphorism {} `
            -Proposal (script:P '{ "pov": "lions", "action": "MERGE", "surviving_node_id": "lio-beliefs-001", "merge_node_ids": ["lio-beliefs-002"], "label": null, "description": null }') `
            -ValidatePovTags { param($Entries, $Goal, $CampKey, $TopicContext) $script:vcalls += , "$(@($Entries).Count)|$($Entries[0].NodeId)|$($Entries[0].Reason)|$Goal|$CampKey|$($TopicContext.TopicId)"; throw 'paw is retired' } `
            -WarningAction SilentlyContinue
        $script:vcalls | Should -Be @("1|lio-beliefs-001|merge-union|Validate pov_tags carried forward by MERGE on 'lions'|lions|zoo")
        $r.Success | Should -BeFalse
        $r.Error | Should -Be 'paw is retired'
    }

    It 'with no -Aphorism the step is skipped with ONE warning per apply that names it (criterion 2)' {
        $wv = $null
        $r = Invoke-RSProposalApply -TopicContext $script:Zoo -Document (script:New-Doc) -Now $script:Now -ValidatePovTags $script:AnyValidator `
            -Proposal (script:P '{ "pov": "lions", "action": "SPLIT", "target_node_id": "lio-desires-003", "children": [ { "suggested_id": "lio-desires-020", "label": "a", "description": null }, { "suggested_id": "lio-desires-021", "label": "b", "description": null } ] }') `
            -WarningVariable wv -WarningAction SilentlyContinue
        $r.Success | Should -BeTrue
        $skips = @($wv | Where-Object { "$_" -like '*no -Aphorism callback*' })
        $skips.Count | Should -Be 1
        "$($skips[0])" | Should -BeLike '*the aphorism step (proposal-SPLIT-child) is skipped*'
    }

    It 'MERGE returns the policy ids, what changed and the tag entries in one result (criteria 4 and 5)' {
        $r = Invoke-RSProposalApply -TopicContext $script:Zoo -Document (script:New-Doc) -Now $script:Now -Aphorism {} -ValidatePovTags $script:AnyValidator `
            -Proposal (script:P '{ "pov": "lions", "action": "MERGE", "surviving_node_id": "lio-beliefs-001", "merge_node_ids": ["lio-beliefs-002"], "label": "Big pride", "description": null }') -WarningAction SilentlyContinue
        $r.Success | Should -BeTrue
        @($r.PolicyRecountNodeIds) | Should -Be @('lio-beliefs-001', 'lio-beliefs-002')
        @($r.PolicyPriorIds) | Should -Be @('pol-009')
        @($r.Changes.Removed) | Should -Be @('lio-beliefs-002')
        @($r.Changes.Renamed) | Should -Be @('lio-beliefs-001')
        @($r.Changes.Added).Count | Should -Be 0
        @($r.TagValidationEntries).Count | Should -Be 1
        @($r.TagValidationEntries[0].Tags) | Should -Be @('mane', 'paw')
    }

    It 'with the policy module off, no policy ids are returned (criterion 4)' {
        $off = New-RSTopicContext -Manifest (script:Get-ZooManifest -PolicyOn $false) -DataRoot ([System.IO.Path]::GetTempPath())
        $r = Invoke-RSProposalApply -TopicContext $off -Document (script:New-Doc) -Now $script:Now -Aphorism {} -ValidatePovTags $script:AnyValidator `
            -Proposal (script:P '{ "pov": "lions", "action": "MERGE", "surviving_node_id": "lio-beliefs-001", "merge_node_ids": ["lio-beliefs-002"], "label": null, "description": null }') -WarningAction SilentlyContinue
        $r.Success | Should -BeTrue
        @($r.PolicyRecountNodeIds).Count | Should -Be 0
        @($r.PolicyPriorIds).Count | Should -Be 0
    }

    It 'with the policy module absent (<Name>), no policy ids are returned: the schema''s default is off (PA t/2619#6 item 1)' -ForEach @(
        @{ Name = 'no modules'; Strip = { param($M) $M.Remove('modules') } }
        @{ Name = 'modules without policyActions'; Strip = { param($M) $M['modules'].Remove('policyActions') } }
        # (policyActions without enabled cannot reach here: the schema requires enabled, so New-RSTopicContext refuses that manifest.)
    ) {
        $m = script:Get-ZooManifest
        $null = & $Strip $m
        $ctx = New-RSTopicContext -Manifest $m -DataRoot ([System.IO.Path]::GetTempPath())
        $r = Invoke-RSProposalApply -TopicContext $ctx -Document (script:New-Doc) -Now $script:Now -Aphorism {} -ValidatePovTags $script:AnyValidator `
            -Proposal (script:P '{ "pov": "lions", "action": "MERGE", "surviving_node_id": "lio-beliefs-001", "merge_node_ids": ["lio-beliefs-002"], "label": null, "description": null }') -WarningAction SilentlyContinue
        $r.Success | Should -BeTrue
        @($r.PolicyRecountNodeIds).Count | Should -Be 0
        @($r.PolicyPriorIds).Count | Should -Be 0
    }

    It 'refuses a context that is not valid for writes, before touching the document (PA t/2619#6 item 2)' {
        $bad = New-RSTopicContext -Manifest (script:Get-ZooManifest) -DataRoot ([System.IO.Path]::GetTempPath()) -ValidityProblem 'topic.json could not be read'
        $doc = script:New-Doc
        $before = $doc | ConvertTo-Json -Depth 10 -Compress
        { Invoke-RSProposalApply -TopicContext $bad -Document $doc -Now $script:Now -Aphorism {} -Proposal (script:P '{ "pov": "lions", "action": "RELABEL", "target_node_id": "lio-beliefs-001", "label": "X", "description": null }') } |
            Should -Throw '*topic.json could not be read*'
        ($doc | ConvertTo-Json -Depth 10 -Compress) | Should -BeExactly $before
    }

    It 'a throwing -Aphorism is one warning per node, naming it and the message, and the apply goes on (PA t/2619#6 item 3)' {
        $wv = $null
        $doc = script:New-Doc
        $r = Invoke-RSProposalApply -TopicContext $script:Zoo -Document $doc -Now $script:Now -ValidatePovTags $script:AnyValidator -Aphorism { throw 'model unavailable' } `
            -Proposal (script:P '{ "pov": "lions", "action": "SPLIT", "target_node_id": "lio-desires-003", "children": [ { "suggested_id": "lio-desires-020", "label": "a", "description": null }, { "suggested_id": "lio-desires-021", "label": "b", "description": null } ] }') `
            -WarningVariable wv -WarningAction SilentlyContinue
        $r.Success | Should -BeTrue
        @($doc.nodes | Where-Object { $_.id -in 'lio-desires-020', 'lio-desires-021' }).Count | Should -Be 2
        $fails = @($wv | ForEach-Object { "$_" } | Where-Object { $_ -like '*-Aphorism callback failed*' })
        $fails | Should -Be @(
            "Invoke-RSProposalApply: the -Aphorism callback failed for node 'lio-desires-020' (proposal-SPLIT-child), so it has no new aphorism: model unavailable"
            "Invoke-RSProposalApply: the -Aphorism callback failed for node 'lio-desires-021' (proposal-SPLIT-child), so it has no new aphorism: model unavailable"
        )
    }

    It 'a situations apply other than NEW needs no -NewSituationNode (Quality p/375#169)' {
        $doc = '{ "last_modified": "x", "nodes": [ { "id": "sit-001", "label": "S", "description": "d" } ] }' | ConvertFrom-Json
        $r = Invoke-RSProposalApply -TopicContext $script:Zoo -Document $doc -Now $script:Now -Aphorism {} `
            -Proposal (script:P '{ "pov": "situations", "action": "RELABEL", "target_node_id": "sit-001", "label": "S2", "description": null }')
        $r.Success | Should -BeTrue
        $doc.nodes[0].label | Should -Be 'S2'
    }

    It 'a relabel that only changes case counts as renamed (Quality p/375#169)' {
        $r = Invoke-RSProposalApply -TopicContext $script:Zoo -Document (script:New-Doc) -Now $script:Now -Aphorism {} `
            -Proposal (script:P '{ "pov": "lions", "action": "RELABEL", "target_node_id": "lio-beliefs-001", "label": "PRIDE", "description": null }')
        @($r.Changes.Renamed) | Should -Be @('lio-beliefs-001')
    }

    It 'a node with no label is read as an empty label in the change summary, so it is not counted as renamed (Quality p/375#169)' {
        $doc = '{ "last_modified": "x", "nodes": [ { "id": "lio-beliefs-001", "category": "Beliefs" }, { "id": "lio-beliefs-002", "category": "Beliefs", "label": "b", "description": "d" } ] }' | ConvertFrom-Json
        $r = Invoke-RSProposalApply -TopicContext $script:Zoo -Document $doc -Now $script:Now -Aphorism {} `
            -Proposal (script:P '{ "pov": "lions", "action": "RELABEL", "target_node_id": "lio-beliefs-002", "label": "b2", "description": null }')
        $r.Success | Should -BeTrue
        @($r.Changes.Renamed) | Should -Be @('lio-beliefs-002')
        @($r.Changes.Added).Count | Should -Be 0
    }

    It 'reads the clock nowhere: every date in the result is from -Now (PA item 5)' {
        Mock -ModuleName RosettaStone Get-Date { throw 'the clock was read' }
        $doc = script:New-Doc
        $r = Invoke-RSProposalApply -TopicContext $script:Zoo -Document $doc -Now $script:Now -Aphorism {} -ValidatePovTags $script:AnyValidator `
            -Proposal (script:P '{ "pov": "lions", "action": "DEPTH_EXPAND", "target_node_id": "lio-beliefs-001", "children": [ { "suggested_id": "lio-beliefs-040", "label": "G", "description": "g", "assigned_children": ["lio-beliefs-002"] } ] }') -WarningAction SilentlyContinue
        $r.Success | Should -BeTrue
        Should -Invoke -ModuleName RosettaStone Get-Date -Times 0 -Exactly
        $doc.last_modified | Should -Be '2026-05-06'
        @($doc.nodes | Where-Object id -eq 'lio-beliefs-040')[0].label_history[0].date | Should -Be '2026-05-06'
    }

    It 'an unknown action is a refusal as data, with the topic id' {
        $r = Invoke-RSProposalApply -TopicContext $script:Zoo -Document (script:New-Doc) -Now $script:Now -Proposal (script:P '{ "pov": "zebras", "action": "DELETE" }')
        $r.Success | Should -BeFalse
        $r.Error | Should -Be 'Unknown action: DELETE'
        $r.TopicId | Should -Be 'zoo'
    }
}

Describe 'Invoke-RSProposalApply in a clean session: RosettaStone alone, no AI path (criterion 7)' -Tag 'unit' {
    It 'applies a NEW, a MERGE and a situations NEW with AITriad and AIEnrich never loaded and no AI command defined' {
        $script = @'
Import-Module $env:RS_TEST_PSD1 -Force -ErrorAction Stop
$m = Get-Content -Raw $env:RS_TEST_FIXTURE | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50
$m['topic']['id'] = 'zoo'
$c = New-RSTopicContext -Manifest $m -DataRoot ([System.IO.Path]::GetTempPath())
$doc = '{ "nodes": [ { "id": "acc-beliefs-001", "category": "Beliefs", "label": "a", "children": [] }, { "id": "acc-beliefs-002", "category": "Beliefs", "label": "b", "parent_id": "acc-beliefs-001" } ] }' | ConvertFrom-Json
$now = [datetime]'2026-01-02T03:04:05'
$a = Invoke-RSProposalApply -TopicContext $c -Document $doc -Now $now -Aphorism {} -Proposal ('{ "pov": "accelerationist", "action": "NEW", "suggested_id": "acc-desires-010", "category": "Desires", "label": "n", "description": "d" }' | ConvertFrom-Json)
$b = Invoke-RSProposalApply -TopicContext $c -Document $doc -Now $now -Aphorism {} -ValidatePovTags {} -Proposal ('{ "pov": "accelerationist", "action": "MERGE", "surviving_node_id": "acc-beliefs-001", "merge_node_ids": ["acc-beliefs-002"], "label": null, "description": null }' | ConvertFrom-Json) -WarningAction SilentlyContinue
$s = Invoke-RSProposalApply -TopicContext $c -Document ([pscustomobject]@{ nodes = @() }) -Now $now -Aphorism {} -NewSituationNode { param($Id) [pscustomobject]@{ id = $Id } } -Proposal ('{ "pov": "situations", "action": "NEW", "suggested_id": "sit-001", "category": null, "label": "s", "description": "d" }' | ConvertFrom-Json)
$ai = @('Invoke-AIByUsage', 'Invoke-AIApi', 'Set-NodeAphorism', 'New-SituationNode', 'Invoke-PovTagsValidation') | Where-Object { Get-Command $_ -ErrorAction SilentlyContinue }
[pscustomobject]@{ A = $a.Success; B = $b.Success; S = $s.Success; AITriad = [bool](Get-Module AITriad); AIEnrich = [bool](Get-Module AIEnrich); AiCommands = @($ai) } | ConvertTo-Json -Compress
'@
        $env:RS_TEST_PSD1 = $script:RsPsd1; $env:RS_TEST_FIXTURE = $script:Fixture
        try { $out = & pwsh -NoProfile -NonInteractive -Command $script 2>&1 } finally { Remove-Item Env:RS_TEST_PSD1, Env:RS_TEST_FIXTURE -ErrorAction SilentlyContinue }
        $r = ($out | Select-Object -Last 1) | ConvertFrom-Json
        $r.A | Should -BeTrue
        $r.B | Should -BeTrue
        $r.S | Should -BeTrue
        $r.AITriad | Should -BeFalse
        $r.AIEnrich | Should -BeFalse
        @($r.AiCommands).Count | Should -Be 0
    }
}
