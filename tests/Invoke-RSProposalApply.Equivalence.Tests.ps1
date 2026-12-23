# Tag: taxonomy (t/2541 step 2, t/2619)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    The moved handlers do what the originals do. For every proposal kind, on success and on each refusal, AITriad's Invoke-ProposalApply
    (only its file I/O and its two AI steps stubbed, the clock fixed) and RosettaStone's Invoke-RSProposalApply (the AI pack's context, the
    same instant, callbacks that record) are run on identical documents, and the results are compared: the document as written, the
    error text, the warnings, the aphorism and situation-node calls, the pov_tags entries and their one validation call, and the policy ids.
    Also: the private copies (history entries, policy-id scan, node-id check) against their originals (PA t/2541#17 items 2-4).

    Since step 3 (t/2620), AITriad's Invoke-ProposalApply delegates to Invoke-RSProposalApply, so the 'original' side is the wrapper: these
    cases now hold the wrapper's read, callbacks, write and recount to the platform's result. The originals' own output stays pinned by the
    #7720 byte baseline (Invoke-ProposalApply.ByteBaseline.Tests.ps1), which this step leaves unchanged.
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    $script:Repo = Join-Path $PSScriptRoot '..'
    Import-Module (Join-Path $script:Repo 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot

    $script:Fixture = Join-Path $script:Repo 'lib' 'topic' '__fixtures__' 'ai-pack-topic.json'
    $script:Ctx = New-RSTopicContext -Manifest (Get-Content -Raw $script:Fixture | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50) -DataRoot $script:IsoRoot
    $script:Instant = [datetime]::new(2026, 3, 4, 5, 6, 7, 890)

    $script:TaxDir = Join-Path ([System.IO.Path]::GetTempPath()) "rs-proposal-eq-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
    New-Item -ItemType Directory -Path $script:TaxDir -Force | Out-Null
    foreach ($f in 'accelerationist.json', 'safetyist.json', 'skeptic.json', 'situations.json') { Set-Content -Path (Join-Path $script:TaxDir $f) -Value '{}' }

    # One record for both sides of a case: what the original's stubs saw, and what the platform's callbacks saw.
    $global:RsEq = @{}
    $global:RsEqSituationNode = {
        param($Id, $Label, $Description)
        [pscustomobject][ordered]@{ id = $Id; label = $Label; description = $Description; interpretations = @('i1'); linked_nodes = @(); conflict_ids = @() }
    }

    Mock -ModuleName AITriad Get-TaxonomyDir { $script:TaxDir }
    Mock -ModuleName AITriad Get-TopicPovFileMap { [ordered]@{ accelerationist = 'accelerationist.json'; safetyist = 'safetyist.json'; skeptic = 'skeptic.json'; situations = 'situations.json' } }
    Mock -ModuleName AITriad Read-PovTaxonomyFile { $global:RsEq.Doc }
    Mock -ModuleName AITriad Get-RSCampDocumentPath { $ExpectedPath }
    Mock -ModuleName AITriad Save-RSCampDocument { $global:RsEq.Written = $Document }
    Mock -ModuleName AITriad Set-NodeAphorism { $global:RsEq.Aph += , "$($Node.id)|$Pov|$Reason" }
    Mock -ModuleName AITriad New-SituationNode {
        $global:RsEq.Sit += , "$Id|$Label|$Description"
        if ($global:RsEq.SitThrow) { throw $global:RsEq.SitThrow }
        & $global:RsEqSituationNode -Id $Id -Label $Label -Description $Description
    }
    Mock -ModuleName AITriad Invoke-PovTagsValidation {
        $global:RsEq.Tags += , ($Goal + ' :: ' + (@($Entries | ForEach-Object { "$($_.NodeId)=$($_.Tags -join ',')/$($_.Reason)" }) -join ' ; '))
        if ($global:RsEq.TagThrow) { throw $global:RsEq.TagThrow }
    }
    Mock -ModuleName AITriad Invoke-NodePolicyRegistration { $global:RsEq.Pol += , "$(@($NodeId) -join ',')|$(@($PriorPolicyIds) -join ',')" }
    Mock -ModuleName AITriad Get-Date { $script:Instant }

    function script:New-Record([string]$DocJson, [hashtable]$Opts) {
        @{ Doc = ($DocJson | ConvertFrom-Json); Written = $null; Aph = @(); Sit = @(); Tags = @(); Pol = @(); TagThrow = $Opts.TagThrow; SitThrow = $Opts.SitThrow }
    }

    function script:Invoke-Original([string]$DocJson, [string]$ProposalJson, [hashtable]$Opts) {
        $global:RsEq = script:New-Record $DocJson $Opts
        $p = $ProposalJson | ConvertFrom-Json
        $out = & (Get-Module AITriad) {
            param($P)
            $wv = $null
            try { $res = Invoke-ProposalApply -Proposal $P -WarningVariable wv -WarningAction SilentlyContinue; $thrown = $null } catch { $res = $null; $thrown = $_.Exception.Message }
            [pscustomobject]@{ R = $res; W = @($wv | ForEach-Object { "$_" }); T = $thrown }
        } $p
        $r = $out.R; $w = $out.W
        [pscustomobject]@{
            Thrown = $out.T
            Success = $(if ($r) { $r.Success }); Error = $(if ($r) { $r.Error })
            Doc = if ($global:RsEq.Written) { $global:RsEq.Written | ConvertTo-Json -Depth 30 -Compress } else { $null }
            Warnings = @($w); Aph = @($global:RsEq.Aph); Sit = @($global:RsEq.Sit); Tags = @($global:RsEq.Tags); Pol = @($global:RsEq.Pol)
            Review = @(if ($r -and $r.Success) { $r.PovTagReview | ForEach-Object { "$($_.NodeId)=$($_.Tags -join ',')/$($_.Reason)" } })
        }
    }

    function script:Invoke-Platform([string]$DocJson, [string]$ProposalJson, [hashtable]$Opts) {
        $global:RsEq = script:New-Record $DocJson $Opts
        $p = $ProposalJson | ConvertFrom-Json
        $doc = $global:RsEq.Doc
        $wv = $null
        $thrown = $null
        try {
        $r = Invoke-RSProposalApply -TopicContext $script:Ctx -Proposal $p -Document $doc -Now $script:Instant -WarningVariable wv -WarningAction SilentlyContinue `
            -ValidatePovTags {
                param($Entries, $Goal, $CampKey, $TopicContext)
                $global:RsEq.Tags += , ($Goal + ' :: ' + (@($Entries | ForEach-Object { "$($_.NodeId)=$($_.Tags -join ',')/$($_.Reason)" }) -join ' ; '))
                if ($global:RsEq.TagThrow) { throw $global:RsEq.TagThrow }
            } `
            -Aphorism { param($Node, $CampKey, $Reason, $TopicContext) $global:RsEq.Aph += , "$($Node.id)|$CampKey|$Reason" } `
            -NewSituationNode {
                param($Id, $Label, $Description, $TopicContext)
                $global:RsEq.Sit += , "$Id|$Label|$Description"
                if ($global:RsEq.SitThrow) { throw $global:RsEq.SitThrow }
                & $global:RsEqSituationNode -Id $Id -Label $Label -Description $Description
            }
        } catch { $r = $null; $thrown = $_.Exception.Message }
        [pscustomobject]@{
            Thrown = $thrown
            Success = $(if ($r) { $r.Success }); Error = $(if ($r) { $r.Error })
            Doc = if ($r -and $r.Success) { $doc | ConvertTo-Json -Depth 30 -Compress } else { $null }
            Warnings = @($wv | ForEach-Object { "$_" }); Aph = @($global:RsEq.Aph); Sit = @($global:RsEq.Sit); Tags = @($global:RsEq.Tags)
            Pol = @(if ($r -and @($r.PolicyPriorIds).Count -gt 0) { "$(@($r.PolicyRecountNodeIds) -join ',')|$(@($r.PolicyPriorIds) -join ',')" })
            Review = @($(if ($r) { $r.TagValidationEntries }) | ForEach-Object { "$($_.NodeId)=$($_.Tags -join ',')/$($_.Reason)" })
        }
    }

    $script:CampDoc = @'
{ "last_modified": "2026-01-01", "nodes": [
  { "id": "acc-beliefs-001", "category": "Beliefs", "label": "Root", "description": "Root d", "parent_id": null, "children": ["acc-beliefs-002", "acc-beliefs-003"], "situation_refs": ["sit-001"], "pov_tags": ["alpha"], "graph_attributes": { "policy_actions": [ { "policy_id": "pol-001" } ] } },
  { "id": "acc-beliefs-002", "category": "Beliefs", "label": "Two", "description": "Two d", "parent_id": "acc-beliefs-001", "children": [], "situation_refs": ["sit-002"], "pov_tags": ["beta", "alpha"], "graph_attributes": { "policy_actions": [ { "policy_id": "pol-002" }, { "policy_id": "pol-003" } ] } },
  { "id": "acc-beliefs-003", "category": "Beliefs", "label": "Three", "description": "Three d", "parent_id": "acc-beliefs-001", "children": [], "situation_refs": ["acc-beliefs-002"] },
  { "id": "acc-desires-004", "category": "Desires", "label": "Four", "description": "Four d", "parent_id": "acc-beliefs-002" },
  { "id": "acc-desires-005", "category": "Desires", "label": "Five", "description": "Five d", "parent_id": null }
] }
'@
    $script:SitDoc = @'
{ "last_modified": "2026-01-01", "nodes": [
  { "id": "sit-001", "label": "S1", "description": "S1 d", "interpretations": [], "children": ["sit-002"], "situation_refs": [] },
  { "id": "sit-002", "label": "S2", "description": "S2 d", "interpretations": [], "pov_tags": ["x"], "children": [], "situation_refs": ["sit-001"] },
  { "id": "sit-003", "label": "S3", "description": "S3 d", "interpretations": [], "parent_id": "sit-002" }
] }
'@
}

AfterAll {
    Remove-Item -LiteralPath $script:TaxDir -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Variable -Name RsEq, RsEqSituationNode -Scope Global -ErrorAction SilentlyContinue
    Exit-IsolatedDataRoot
}

Describe 'Invoke-RSProposalApply does what Invoke-ProposalApply does, for every kind (t/2619)' -Tag 'taxonomy' {
    It '<Name>' -ForEach @(
        @{ Name = 'NEW, a camp node with a description'; Doc = 'camp'; P = '{ "pov": "accelerationist", "action": "NEW", "suggested_id": "acc-beliefs-010", "category": "Beliefs", "label": "New L", "description": "New D" }' }
        @{ Name = 'NEW, no description'; Doc = 'camp'; P = '{ "pov": "accelerationist", "action": "NEW", "suggested_id": "acc-intentions-011", "category": "Intentions", "label": "New L" }' }
        @{ Name = 'NEW, a situation node (the callback)'; Doc = 'sit'; P = '{ "pov": "situations", "action": "NEW", "suggested_id": "sit-010", "label": "Sit L", "description": "Sit D" }' }
        @{ Name = 'NEW, the situation callback fails (fail-closed)'; Doc = 'sit'; P = '{ "pov": "situations", "action": "NEW", "suggested_id": "sit-011", "label": "Sit L", "description": "Sit D" }'; O = @{ SitThrow = 'enrichment failed twice' } }
        @{ Name = 'NEW, an invalid id'; Doc = 'camp'; P = '{ "pov": "accelerationist", "action": "NEW", "suggested_id": "xyz-beliefs-010", "category": "Beliefs", "label": "L" }' }
        @{ Name = 'NEW, a category mismatch'; Doc = 'camp'; P = '{ "pov": "accelerationist", "action": "NEW", "suggested_id": "acc-desires-012", "category": "Beliefs", "label": "L" }' }
        @{ Name = 'NEW, an existing id'; Doc = 'camp'; P = '{ "pov": "accelerationist", "action": "NEW", "suggested_id": "acc-beliefs-002", "category": "Beliefs", "label": "L" }' }
        @{ Name = 'NEW, another camp''s prefix in this camp''s file'; Doc = 'camp'; P = '{ "pov": "accelerationist", "action": "NEW", "suggested_id": "saf-beliefs-013", "category": "Beliefs", "label": "L" }' }
        @{ Name = 'RELABEL, label and description'; Doc = 'camp'; P = '{ "pov": "accelerationist", "action": "RELABEL", "target_node_id": "acc-beliefs-003", "label": "Three B", "description": "Three d B" }' }
        @{ Name = 'RELABEL, description only'; Doc = 'camp'; P = '{ "pov": "accelerationist", "action": "RELABEL", "target_node_id": "acc-beliefs-003", "description": "Three d C" }' }
        @{ Name = 'RELABEL, nothing to change'; Doc = 'camp'; P = '{ "pov": "accelerationist", "action": "RELABEL", "target_node_id": "acc-beliefs-003" }' }
        @{ Name = 'RELABEL, a missing target'; Doc = 'camp'; P = '{ "pov": "accelerationist", "action": "RELABEL", "target_node_id": "acc-beliefs-099", "label": "X" }' }
        @{ Name = 'MERGE, with pov_tags and policies'; Doc = 'camp'; P = '{ "pov": "accelerationist", "action": "MERGE", "surviving_node_id": "acc-beliefs-003", "merge_node_ids": ["acc-beliefs-002", "acc-beliefs-003"], "label": "Merged" }' }
        @{ Name = 'MERGE, the tag validation refuses'; Doc = 'camp'; P = '{ "pov": "accelerationist", "action": "MERGE", "surviving_node_id": "acc-beliefs-003", "merge_node_ids": ["acc-beliefs-002"] }'; O = @{ TagThrow = 'beta is not a registered tag' } }
        @{ Name = 'MERGE, no tags and no policies'; Doc = 'camp'; P = '{ "pov": "accelerationist", "action": "MERGE", "surviving_node_id": "acc-desires-005", "merge_node_ids": ["acc-desires-004"] }' }
        @{ Name = 'MERGE, situations'; Doc = 'sit'; P = '{ "pov": "situations", "action": "MERGE", "surviving_node_id": "sit-001", "merge_node_ids": ["sit-002"], "description": "S1 merged" }' }
        @{ Name = 'MERGE, a missing survivor'; Doc = 'camp'; P = '{ "pov": "accelerationist", "action": "MERGE", "surviving_node_id": "acc-beliefs-099", "merge_node_ids": ["acc-beliefs-002"] }' }
        @{ Name = 'SPLIT, inheriting pov_tags'; Doc = 'camp'; P = '{ "pov": "accelerationist", "action": "SPLIT", "target_node_id": "acc-beliefs-001", "children": [ { "suggested_id": "acc-beliefs-020", "label": "C1", "description": "C1 d" }, { "suggested_id": "acc-desires-021", "category": "Desires", "label": "C2" } ] }' }
        @{ Name = 'SPLIT, a parent with no tags'; Doc = 'camp'; P = '{ "pov": "accelerationist", "action": "SPLIT", "target_node_id": "acc-beliefs-003", "children": [ { "suggested_id": "acc-beliefs-022", "label": "C1" } ] }' }
        @{ Name = 'SPLIT, a bad child id'; Doc = 'camp'; P = '{ "pov": "accelerationist", "action": "SPLIT", "target_node_id": "acc-beliefs-001", "children": [ { "suggested_id": "acc-beliefs-2", "label": "C1" } ] }' }
        @{ Name = 'SPLIT, no children'; Doc = 'camp'; P = '{ "pov": "accelerationist", "action": "SPLIT", "target_node_id": "acc-beliefs-001", "children": [] }' }
        @{ Name = 'SPLIT, situations'; Doc = 'sit'; P = '{ "pov": "situations", "action": "SPLIT", "target_node_id": "sit-002", "children": [ { "suggested_id": "sit-030", "label": "C1" } ] }' }
        @{ Name = 'REORDER'; Doc = 'camp'; P = '{ "pov": "accelerationist", "action": "REORDER", "target_node_id": "acc-beliefs-003", "new_parent_id": "acc-beliefs-002" }' }
        @{ Name = 'REORDER, to a parent with no children list'; Doc = 'camp'; P = '{ "pov": "accelerationist", "action": "REORDER", "target_node_id": "acc-beliefs-003", "new_parent_id": "acc-desires-005" }' }
        @{ Name = 'REORDER, from a parent with no children list'; Doc = 'camp'; P = '{ "pov": "accelerationist", "action": "REORDER", "target_node_id": "acc-desires-004", "new_parent_id": "acc-beliefs-003" }' }
        @{ Name = 'REORDER, a missing new parent'; Doc = 'camp'; P = '{ "pov": "accelerationist", "action": "REORDER", "target_node_id": "acc-beliefs-003", "new_parent_id": "acc-beliefs-099" }' }
        @{ Name = 'DEPTH_EXPAND, moving children and inheriting tags'; Doc = 'camp'; P = '{ "pov": "accelerationist", "action": "DEPTH_EXPAND", "target_node_id": "acc-beliefs-001", "children": [ { "suggested_id": "acc-beliefs-040", "label": "G1", "description": "G1 d", "assigned_children": ["acc-beliefs-002", "acc-beliefs-099"] }, { "suggested_id": "acc-beliefs-041", "label": "G2" }, { "suggested_id": "acc-beliefs-042", "label": "G3", "assigned_children": ["acc-beliefs-003"] } ] }' }
        @{ Name = 'DEPTH_EXPAND, four sub-groups'; Doc = 'camp'; P = '{ "pov": "accelerationist", "action": "DEPTH_EXPAND", "target_node_id": "acc-beliefs-001", "children": [ { "suggested_id": "acc-beliefs-040", "label": "a" }, { "suggested_id": "acc-beliefs-041", "label": "b" }, { "suggested_id": "acc-beliefs-042", "label": "c" }, { "suggested_id": "acc-beliefs-043", "label": "d" } ] }' }
        @{ Name = 'DEPTH_EXPAND, a bad sub-group id'; Doc = 'camp'; P = '{ "pov": "accelerationist", "action": "DEPTH_EXPAND", "target_node_id": "acc-beliefs-001", "children": [ { "suggested_id": "acc-bogus-040", "label": "a" } ] }' }
        @{ Name = 'WIDTH_EXPAND'; Doc = 'camp'; P = '{ "pov": "accelerationist", "action": "WIDTH_EXPAND", "suggested_id": "acc-desires-050", "category": "Desires", "label": "W", "description": "W d" }' }
        @{ Name = 'WIDTH_EXPAND, an invalid id'; Doc = 'camp'; P = '{ "pov": "accelerationist", "action": "WIDTH_EXPAND", "suggested_id": "acc-desires-5", "category": "Desires", "label": "W" }' }
        @{ Name = 'an unknown action'; Doc = 'camp'; P = '{ "pov": "accelerationist", "action": "DELETE", "target_node_id": "acc-beliefs-003" }' }
    ) {
        $docJson = if ($Doc -eq 'sit') { $script:SitDoc } else { $script:CampDoc }
        $opts = if ($O) { $O } else { @{} }
        $orig = script:Invoke-Original $docJson $P $opts
        $plat = script:Invoke-Platform $docJson $P $opts

        $plat.Thrown | Should -BeExactly $orig.Thrown
        $plat.Success | Should -Be $orig.Success
        $plat.Error | Should -BeExactly $orig.Error
        $plat.Doc | Should -BeExactly $orig.Doc
        $plat.Warnings | Should -Be $orig.Warnings
        $plat.Aph | Should -Be $orig.Aph
        $plat.Sit | Should -Be $orig.Sit
        $plat.Tags | Should -Be $orig.Tags
        if ($orig.Success) {
            $plat.Pol | Should -Be $orig.Pol
            $plat.Review | Should -Be $orig.Review
        }
    }
}

Describe 'The private copies match their AITriad originals (PA t/2541#17 items 2-4, t/2619)' -Tag 'taxonomy' {
    It 'Add-RSTextHistoryEntry: the same node JSON as Add-TextHistoryEntry, for <Name>' -ForEach @(
        @{ Name = 'a first entry'; Start = '{ "id": "n" }'; A = @{ Field = 'label'; Value = 'v'; Source = 'initial' } }
        @{ Name = 'a later entry with previous and reason'; Start = '{ "id": "n", "description_history": [ { "date": "2025-01-01", "value": "a", "source": "initial" } ] }'; A = @{ Field = 'description'; Value = 'b'; Previous = 'a'; Reason = 'why'; Source = 'batch_audit' } }
    ) {
        $n1 = $Start | ConvertFrom-Json; $n2 = $Start | ConvertFrom-Json
        $a = $A
        & (Get-Module AITriad) { param($N, $A) Add-TextHistoryEntry -Node $N @A } $n1 $a
        & (Get-Module RosettaStone) { param($N, $A, $T) Add-RSTextHistoryEntry -Node $N @A -Now $T } $n2 $a $script:Instant
        ($n2 | ConvertTo-Json -Depth 10 -Compress) | Should -BeExactly ($n1 | ConvertTo-Json -Depth 10 -Compress)
    }

    It 'Add-RSChangeHistoryEntry: the same node JSON as Add-ChangeHistoryEntry, for <Name>' -ForEach @(
        @{ Name = 'a first entry'; Start = '{ "id": "n" }' }
        @{ Name = 'the sixth entry (the cap of 5)'; Start = '{ "id": "n", "change_history": [ {"date":"1","action":"modified","fields":["a"]}, {"date":"2","action":"modified","fields":["b"]}, {"date":"3","action":"modified","fields":["c"]}, {"date":"4","action":"modified","fields":["d"]}, {"date":"5","action":"modified","fields":["e"]} ] }' }
    ) {
        $n1 = $Start | ConvertFrom-Json; $n2 = $Start | ConvertFrom-Json
        & (Get-Module AITriad) { param($N) Add-ChangeHistoryEntry -Node $N -Action 'created' -Fields @('label', 'description') } $n1
        & (Get-Module RosettaStone) { param($N, $T) Add-RSChangeHistoryEntry -Node $N -Action 'created' -Fields @('label', 'description') -Now $T } $n2 $script:Instant
        ($n2 | ConvertTo-Json -Depth 10 -Compress) | Should -BeExactly ($n1 | ConvertTo-Json -Depth 10 -Compress)
    }

    It 'Get-RSGraphAttributePolicyIds: the same ids as Get-GraphAttributePolicyIds, for <Name>' -ForEach @(
        @{ Name = 'none'; G = 'null' }
        @{ Name = 'no policy_actions'; G = '{ "x": 1 }' }
        @{ Name = 'ids, nulls and blanks'; G = '{ "policy_actions": [ { "policy_id": "pol-001" }, null, { "policy_id": "" }, { "other": 1 }, { "policy_id": "pol-002" } ] }' }
    ) {
        $g = $G | ConvertFrom-Json
        $o = & (Get-Module AITriad) { param($X) @(Get-GraphAttributePolicyIds -GraphAttributes $X) } $g
        $r = & (Get-Module RosettaStone) { param($X) @(Get-RSGraphAttributePolicyIds -GraphAttributes $X) } $g
        @($r) | Should -Be @($o)
    }

    # Test-PovNodeId had one caller, Invoke-ProposalApply, and is deleted in step 3 (PA t/2541#18): the parity table is now Test-RSNodeId's own,
    # with the answers and error texts written out. They are Test-PovNodeId's, byte for byte, as the parity run at step 2 showed (CRLF between
    # the message's lines, LF between its next steps).
    It 'Test-RSNodeId with the AI pack: Test-PovNodeId''s answer or error text, for <Id> / <Cat>' -ForEach @(
        @{ Id = 'acc-beliefs-001'; Cat = 'Beliefs'; Want = 'True' }
        @{ Id = 'SKP-Desires-0001'; Cat = ''; Want = 'True' }
        @{ Id = 'saf-intentions-123'; Cat = 'Beliefs'; Want = "ERR:`r`n  Goal:     Create taxonomy node with valid BDI ID`r`n  Error:    Category mismatch: node ID 'saf-intentions-123' has category 'Intentions' but node.category is 'Beliefs'. Expected ID to contain '-beliefs-'`r`n  Location: Test-PovNodeId`r`n  Resolve:`r`n   1. Fix the suggested_id to use '-beliefs-' instead of '-intentions-'" }
        @{ Id = 'sit-001'; Cat = 'Beliefs'; Want = 'True' }
        @{ Id = 'cc-0042'; Cat = ''; Want = 'True' }
        @{ Id = 'pol-007'; Cat = ''; Want = 'True' }
        @{ Id = 'zzz-beliefs-001'; Cat = ''; Want = 'INVALID' }
        @{ Id = 'acc-beliefs-01'; Cat = ''; Want = 'INVALID' }
        @{ Id = 'acc-feelings-001'; Cat = ''; Want = 'INVALID' }
    ) {
        $expected = if ($Want -eq 'INVALID') {
            "ERR:`r`n  Goal:     Create taxonomy node with valid ID`r`n  Error:    Invalid node ID '$Id'. Expected format: {acc|saf|skp}-{beliefs|desires|intentions}-{NNN}, sit-{NNN}, cc-{NNN}, or pol-{NNN}`r`n  Location: Test-PovNodeId`r`n  Resolve:`r`n   1. Check that the POV prefix is acc, saf, or skp`n   2. Check that the category is beliefs, desires, or intentions`n   3. Check that the number is 3+ digits, zero-padded"
        } else { $Want }
        $r = & (Get-Module RosettaStone) { param($I, $C, $X) try { Test-RSNodeId -TopicContext $X -Id $I -Category $C } catch { "ERR:" + $_.Exception.Message } } $Id $Cat $script:Ctx
        ([string]$r) | Should -BeExactly $expected
    }
}
