# Tag: entities (t/587)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Characterization tests (t/587) for two helpers of InvokeEntityExtractionSteps.ps1 that are being split to CC <= 10:
    ConvertTo-EntityExtractionNode and Add-EntityMintCandidate. Written against the pre-refactor behaviour. The end-to-end
    goldens (Invoke-EntityExtraction.Characterization.Tests.ps1) run alongside them in the packet.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue

    # Runs ConvertTo-EntityExtractionNode with a mocked Invoke-AIByUsage that returns $Ai (or throws $Throw).
    # Returns @{ Node; Inv; Fail; Warnings; Calls } where Calls are the recorded Invoke-AIByUsage arguments.
    function script:Node {
        param($Ai, [string]$Throw = '', [string]$Model = '', $Item = $null, [string[]]$KnownTypes = @('Person', 'Organization'))
        InModuleScope AITriad -Parameters @{ Ai = $Ai; Throw = $Throw; Model = $Model; Item = $Item; Known = $KnownTypes } {
            param($Ai, $Throw, $Model, $Item, $Known)
            $script:AiCalls = [System.Collections.Generic.List[object]]::new()
            $script:AiReturn = $Ai
            $script:AiThrow = $Throw
            Mock Invoke-AIByUsage -MockWith {
                $script:AiCalls.Add(@{ UsageId = $UsageId; Values = $Values; Override = $Override })
                if ($script:AiThrow) { throw $script:AiThrow }
                $script:AiReturn
            }
            if ($null -eq $Item) { $Item = [PSCustomObject]@{ NodeId = 'node-1'; DocIds = @('d1', 'd2'); FactsText = '- a fact' } }
            $inv = [System.Collections.Concurrent.ConcurrentBag[string]]::new()
            $fail = [System.Collections.Concurrent.ConcurrentBag[string]]::new()
            $out = @(ConvertTo-EntityExtractionNode -Item $Item -UsageId 'entity-extraction' -KnownTypes $Known -InvBag $inv -FailBag $fail -Model $Model 3>&1)
            $node = $out | Where-Object { $_ -isnot [System.Management.Automation.WarningRecord] } | Select-Object -First 1
            $w = @($out | Where-Object { $_ -is [System.Management.Automation.WarningRecord] })
            @{ Node = $node; Inv = @($inv); Fail = @($fail); Warnings = @($w | ForEach-Object { $_.Message }); Calls = @($script:AiCalls) }
        }
    }

    function script:AiText([string]$Text, $Model = $null) {
        $o = [PSCustomObject]@{ Text = $Text }
        if ($null -ne $Model) { $o | Add-Member -NotePropertyName Model -NotePropertyValue $Model }
        $o
    }
    $script:GoodJson = '{"proposals":[{"name":"Acme Corp","entity_type":"Organization","confidence":0.9,"aliases":["Acme"],"quote":"the Acme Corp appears here"}],"org_mentions":[{"name":"Acme"}]}'

    # Builds an empty mint state in module scope and adds one candidate; returns the state after each call.
    function script:NewState {
        InModuleScope AITriad {
            [PSCustomObject]@{
                CandidateVectors = @{}; MintCandidates = [System.Collections.Generic.List[object]]::new(); MintIndexByKey = @{}
                EntityVectors = @{}; EntityNameById = @{}; ExistingCandidates = [System.Collections.Generic.List[object]]::new()
                PossibleDuplicates = [System.Collections.Generic.List[object]]::new(); NearGateMinted = 0
            }
        }
    }
    function script:AddCandidate {
        param($State, $Node, $Proposal, [string[]]$Keys = @(), $Probe = $null, [string]$Dolce = 'dolce', [bool]$NearGate = $false, [double]$Within = 0.9, [double]$Link = 0.8)
        InModuleScope AITriad -Parameters @{ S = $State; N = $Node; P = $Proposal; K = $Keys; V = $Probe; D = $Dolce; G = $NearGate; W = $Within; L = $Link } {
            param($S, $N, $P, $K, $V, $D, $G, $W, $L)
            Add-EntityMintCandidate -State $S -Node $N -Proposal $P -Keys $K -ProbeVec $V -Dolce $D -NearGate $G -WithinRunSimilarityThreshold $W -LinkSimilarityThreshold $L
        }
    }
    function script:Prop($Name = 'Acme Corp', $Type = 'Organization', $Aliases = @('Acme'), $Quote = 'the quote', $Conf = 0.9) {
        [PSCustomObject]@{ name = $Name; entity_type = $Type; aliases = $Aliases; quote = $Quote; confidence = $Conf }
    }
    function script:NodeObj($Facts = $null, $Model = 'm-1', $DocIds = @('d1')) {
        $n = [PSCustomObject]@{ NodeId = 'node-1'; DocIds = $DocIds; Model = $Model }
        if ($null -ne $Facts) { $n | Add-Member -NotePropertyName Facts -NotePropertyValue $Facts }
        $n
    }
}

Describe 'ConvertTo-EntityExtractionNode' {
    It 'starts from an empty, unparsed node carrying the item ids and facts' {
        $r = script:Node (script:AiText $script:GoodJson)
        $r.Node.NodeId | Should -Be 'node-1'
        @($r.Node.DocIds) | Should -Be @('d1', 'd2')
        @($r.Node.Facts).Count | Should -Be 0
    }

    It 'carries the facts of an item that has them' {
        $item = [PSCustomObject]@{ NodeId = 'n'; DocIds = @('d1'); FactsText = '- x'; Facts = @(@{ doc_id = 'd1'; claim = 'x' }) }
        $r = script:Node (script:AiText $script:GoodJson) -Item $item
        # A one-fact array unrolls out of the $(if) expression, so the node holds the fact itself.
        @($r.Node.Facts).Count | Should -Be 1
        $r.Node.Facts.claim | Should -Be 'x'
    }

    It 'sends the node id and fact text to the usage' {
        $r = script:Node (script:AiText $script:GoodJson)
        $r.Calls.Count | Should -Be 1
        $r.Calls[0].UsageId | Should -Be 'entity-extraction'
        $r.Calls[0].Values.node_id | Should -Be 'node-1'
        $r.Calls[0].Values.facts | Should -Be '- a fact'
    }

    It 'overrides the usage model only when -Model is given' {
        $r1 = script:Node (script:AiText $script:GoodJson)
        $r1.Calls[0].Override.Count | Should -Be 0
        $r2 = script:Node (script:AiText $script:GoodJson) -Model 'gemini-3.5-flash-lite'
        $r2.Calls[0].Override.model | Should -Be 'gemini-3.5-flash-lite'
    }

    It 'fails the node on a null AI response' {
        $r = script:Node $null
        $r.Fail | Should -Be @('node-1: empty AI response')
        $r.Node.ParseOk | Should -BeFalse
        $r.Node.Model | Should -BeNullOrEmpty
        @($r.Node.Proposals).Count | Should -Be 0
    }

    It 'fails the node on an empty AI text' {
        $r = script:Node (script:AiText '')
        $r.Fail | Should -Be @('node-1: empty AI response')
        $r.Node.ParseOk | Should -BeFalse
    }

    It 'turns a thrown AI error into a failure entry and returns the node unparsed' {
        $r = script:Node $null -Throw 'backend down'
        $r.Fail | Should -Be @('node-1: backend down')
        $r.Node.ParseOk | Should -BeFalse
    }

    It 'parses the response into proposal records and organisation mentions' {
        $r = script:Node (script:AiText $script:GoodJson)
        $r.Node.ParseOk | Should -BeTrue
        @($r.Node.Proposals).Count | Should -Be 1
        $p = $r.Node.Proposals[0]
        $p.name | Should -Be 'Acme Corp'
        $p.entity_type | Should -Be 'Organization'
        $p.confidence | Should -Be 0.9
        @($p.aliases) | Should -Be @('Acme')
        $p.quote | Should -Be 'the Acme Corp appears here'
        @($r.Node.OrgMentions) | Should -Be @('Acme')
        $r.Inv.Count | Should -Be 0
        $r.Fail.Count | Should -Be 0
    }

    It 'strips a json code fence around the response' {
        $r = script:Node (script:AiText ('```json' + "`n" + $script:GoodJson + "`n" + '```'))
        $r.Node.ParseOk | Should -BeTrue
        @($r.Node.Proposals).Count | Should -Be 1
    }

    It 'strips a bare code fence around the response' {
        $r = script:Node (script:AiText ('```' + "`n" + $script:GoodJson + "`n" + '```'))
        $r.Node.ParseOk | Should -BeTrue
        @($r.Node.Proposals).Count | Should -Be 1
    }

    It 'takes the node model from the AI result when it has one, else from -Model' {
        (script:Node (script:AiText $script:GoodJson 'ai-model') -Model 'gemini-3.5-flash-lite').Node.Model | Should -Be 'ai-model'
        (script:Node (script:AiText $script:GoodJson) -Model 'gemini-3.5-flash-lite').Node.Model | Should -Be 'gemini-3.5-flash-lite'
    }

    It 'records a malformed proposal as invalid and keeps the valid ones' {
        $json = '{"proposals":[{"name":"","entity_type":"Person","confidence":0.5},{"name":"Ada Lovelace","entity_type":"Person","confidence":0.8,"quote":"Ada Lovelace wrote it"},{"name":"Zed","entity_type":"Planet","confidence":0.8}],"org_mentions":[]}'
        $r = script:Node (script:AiText $json)
        $r.Inv | Should -Contain 'node-1: missing name'
        ($r.Inv | Where-Object { $_ -like "node-1: entity_type 'Planet' not in*" }).Count | Should -Be 1
        $r.Inv.Count | Should -Be 2
        @($r.Node.Proposals).Count | Should -Be 1
        $r.Node.Proposals[0].name | Should -Be 'Ada Lovelace'
    }

    It 'skips a null proposal without recording it' {
        $r = script:Node (script:AiText '{"proposals":[null,{"name":"Ada Lovelace","entity_type":"Person","confidence":0.8,"quote":"Ada Lovelace wrote it"}],"org_mentions":[]}')
        $r.Inv.Count | Should -Be 0
        @($r.Node.Proposals).Count | Should -Be 1
    }

    It 'treats a response with no proposals field as empty and warns' {
        $r = script:Node (script:AiText '{"org_mentions":[{"name":"Acme"}]}')
        $r.Node.ParseOk | Should -BeTrue
        @($r.Node.Proposals).Count | Should -Be 0
        $r.Warnings | Should -Contain "Invoke-EntityExtraction: node-1: response has no 'proposals'; treating it as empty."
        @($r.Node.OrgMentions) | Should -Be @('Acme')
    }

    It 'treats a response with no org_mentions field as empty and warns' {
        $r = script:Node (script:AiText '{"proposals":[]}')
        $r.Node.ParseOk | Should -BeTrue
        @($r.Node.OrgMentions).Count | Should -Be 0
        $r.Warnings | Should -Contain "Invoke-EntityExtraction: node-1: response has no 'org_mentions'; treating it as empty."
        $r.Fail.Count | Should -Be 0
    }

    It 'keeps only organisation mentions that have a non-empty name' {
        $r = script:Node (script:AiText '{"proposals":[],"org_mentions":[{"name":"Alpha"},{"other":"x"},{"name":""},null,{"name":"Beta"},{"name":7}]}')
        @($r.Node.OrgMentions) | Should -Be @('Alpha', 'Beta', '7')
    }

    It 'fails the node when the response is not JSON at all' {
        $r = script:Node (script:AiText 'this is not json')
        $r.Node.ParseOk | Should -BeFalse
        $r.Fail.Count | Should -Be 1
        $r.Fail[0] | Should -BeLike 'node-1: *'
        @($r.Node.Proposals).Count | Should -Be 0
    }
}

Describe 'Add-EntityMintCandidate' {
    It 'queues one candidate with the proposal and node fields' {
        $state = script:NewState
        $node = script:NodeObj -DocIds @('d1', 'D1', 'd2')
        script:AddCandidate $state $node (script:Prop) -Keys @('acme corp') -Dolce 'org' -NearGate $true
        $state.MintCandidates.Count | Should -Be 1
        $c = $state.MintCandidates[0]
        $c.NodeId | Should -Be 'node-1'
        $c.Name | Should -Be 'Acme Corp'
        $c.EntityType | Should -Be 'Organization'
        $c.Dolce | Should -Be 'org'
        @($c.Aliases) | Should -Be @('Acme')
        $c.Confidence | Should -Be 0.9
        $c.NearGate | Should -BeTrue
        $c.Quote | Should -Be 'the quote'
        $c.Model | Should -Be 'm-1'
        $c.MintedId | Should -BeNullOrEmpty
        @($c.OtherOccurrences).Count | Should -Be 0
    }

    It 'collapses doc ids case-insensitively' {
        $state = script:NewState
        script:AddCandidate $state (script:NodeObj -DocIds @('d1', 'D1', 'd2')) (script:Prop)
        $c = $state.MintCandidates[0]
        $c.DocIdSet.Count | Should -Be 2
        $c.DocIdSet.Contains('D2') | Should -BeTrue
    }

    It 'collects the quote, skipping an empty one' {
        $state = script:NewState
        script:AddCandidate $state (script:NodeObj) (script:Prop -Quote 'the quote')
        script:AddCandidate $state (script:NodeObj) (script:Prop -Quote '')
        @($state.MintCandidates[0].Quotes) | Should -Be @('the quote')
        @($state.MintCandidates[1].Quotes).Count | Should -Be 0
    }

    It 'carries the node facts, or none when the node has no Facts property' {
        $state = script:NewState
        script:AddCandidate $state (script:NodeObj -Facts @(@{ doc_id = 'd1'; claim = 'c1' }, @{ doc_id = 'd2'; claim = 'c2' })) (script:Prop)
        script:AddCandidate $state (script:NodeObj) (script:Prop -Name 'Other')
        @($state.MintCandidates[0].Facts).Count | Should -Be 2
        $state.MintCandidates[0].Facts[1].claim | Should -Be 'c2'
        @($state.MintCandidates[1].Facts).Count | Should -Be 0
    }

    It 'registers the keys first-writer-wins and skips empty keys' {
        $state = script:NewState
        script:AddCandidate $state (script:NodeObj) (script:Prop) -Keys @('acme corp', '', 'acme')
        script:AddCandidate $state (script:NodeObj) (script:Prop -Name 'Acme Inc') -Keys @('acme', 'acme inc')
        $state.MintIndexByKey['acme corp'] | Should -Be 0
        $state.MintIndexByKey['acme'] | Should -Be 0
        $state.MintIndexByKey['acme inc'] | Should -Be 1
        $state.MintIndexByKey.ContainsKey('') | Should -BeFalse
        $state.MintIndexByKey.Count | Should -Be 3
    }

    It 'stores the probe vector under the new index, and none when there is no probe' {
        $state = script:NewState
        script:AddCandidate $state (script:NodeObj) (script:Prop) -Probe @(1.0, 0.0)
        script:AddCandidate $state (script:NodeObj) (script:Prop -Name 'No Vec')
        $state.CandidateVectors.ContainsKey(0) | Should -BeTrue
        @($state.CandidateVectors[0]) | Should -Be @(1.0, 0.0)
        $state.CandidateVectors.ContainsKey(1) | Should -BeFalse
    }

    It 'counts a near-gate mint and not an ordinary one' {
        $state = script:NewState
        script:AddCandidate $state (script:NodeObj) (script:Prop) -NearGate $true
        script:AddCandidate $state (script:NodeObj) (script:Prop -Name 'B') -NearGate $false
        script:AddCandidate $state (script:NodeObj) (script:Prop -Name 'C') -NearGate $true
        $state.NearGateMinted | Should -Be 2
    }

    It 'surfaces a resemblance to an earlier candidate at or above the threshold, as a pair that is never linked' {
        $state = script:NewState
        script:AddCandidate $state (script:NodeObj) (script:Prop -Name 'GPT-4') -Probe @(1.0, 0.0) -Within 0.9
        script:AddCandidate $state (script:NodeObj) (script:Prop -Name 'GPT-4o') -Probe @(1.0, 0.0) -Within 0.9
        $state.PossibleDuplicates.Count | Should -Be 1
        $d = $state.PossibleDuplicates[0]
        $d.NodeId | Should -Be 'node-1'
        $d.NewIndex | Should -Be 1
        $d.MatchedIndex | Should -Be 0
        $d.ProposalName | Should -Be 'GPT-4o'
        $d.MatchedName | Should -Be 'GPT-4'
        $d.Similarity | Should -Be 1
        $state.MintCandidates.Count | Should -Be 2
    }

    It 'rounds the surfaced similarity to 4 places' {
        $state = script:NewState
        script:AddCandidate $state (script:NodeObj) (script:Prop -Name 'A') -Probe @(1.0, 0.0) -Within 0.5
        script:AddCandidate $state (script:NodeObj) (script:Prop -Name 'B') -Probe @(1.0, 0.3) -Within 0.5
        $state.PossibleDuplicates.Count | Should -Be 1
        $state.PossibleDuplicates[0].Similarity | Should -Be 0.9578
    }

    It 'surfaces a similarity exactly at the threshold' {
        $state = script:NewState
        script:AddCandidate $state (script:NodeObj) (script:Prop -Name 'A') -Probe @(1.0, 0.0) -Within 1.0
        script:AddCandidate $state (script:NodeObj) (script:Prop -Name 'B') -Probe @(2.0, 0.0) -Within 1.0
        $state.PossibleDuplicates.Count | Should -Be 1
    }

    It 'surfaces nothing below the threshold' {
        $state = script:NewState
        script:AddCandidate $state (script:NodeObj) (script:Prop -Name 'A') -Probe @(1.0, 0.0) -Within 0.9
        script:AddCandidate $state (script:NodeObj) (script:Prop -Name 'B') -Probe @(0.0, 1.0) -Within 0.9
        $state.PossibleDuplicates.Count | Should -Be 0
    }

    It 'surfaces nothing without a probe vector, or when no earlier candidate has a vector' {
        $state = script:NewState
        script:AddCandidate $state (script:NodeObj) (script:Prop -Name 'A') -Probe @(1.0, 0.0) -Within 0.1
        script:AddCandidate $state (script:NodeObj) (script:Prop -Name 'B') -Within 0.1
        $state.PossibleDuplicates.Count | Should -Be 0
        $fresh = script:NewState
        script:AddCandidate $fresh (script:NodeObj) (script:Prop -Name 'A') -Probe @(1.0, 0.0) -Within 0.1
        $fresh.PossibleDuplicates.Count | Should -Be 0
    }

    It 'queues the nearest existing entities for curation without linking' {
        $state = script:NewState
        $state.EntityVectors['ent-1'] = [double[]]@(1.0, 0.0)
        $state.EntityNameById['ent-1'] = 'Acme Corporation'
        script:AddCandidate $state (script:NodeObj) (script:Prop -Name 'Acme Corp') -Probe @(1.0, 0.0) -Link 0.5
        $state.ExistingCandidates.Count | Should -Be 1
        $e = $state.ExistingCandidates[0]
        $e.NodeId | Should -Be 'node-1'
        $e.NewIndex | Should -Be 0
        $e.ProposalName | Should -Be 'Acme Corp'
        $e.EntityId | Should -Be 'ent-1'
        $e.EntityName | Should -Be 'Acme Corporation'
        $state.MintCandidates.Count | Should -Be 1
    }

    It 'queues no existing entities when there are no entity vectors or no probe' {
        $none = script:NewState
        script:AddCandidate $none (script:NodeObj) (script:Prop) -Probe @(1.0, 0.0)
        $none.ExistingCandidates.Count | Should -Be 0
        $noProbe = script:NewState
        $noProbe.EntityVectors['ent-1'] = [double[]]@(1.0, 0.0)
        script:AddCandidate $noProbe (script:NodeObj) (script:Prop)
        $noProbe.ExistingCandidates.Count | Should -Be 0
    }
}
