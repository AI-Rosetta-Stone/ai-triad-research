# Tag: taxonomy (t/2620, t/2541 step 3)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    AITriad's Invoke-ProposalApply as a wrapper over RosettaStone's Invoke-RSProposalApply (PA criteria 8 and 11, t/2541#3): its object
    has today's properties and PSCustomObject's type names, with no TopicId (t/2075#10); the platform's warnings reach the caller in
    their order, as warnings, and a platform-named one is renamed in place (t/2075#8); and the read, the write and the policy recount
    stay the wrapper's. The handlers' own behaviour is pinned by the #7720 byte baseline and the equivalence suite.
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot

    $script:TaxDir = Join-Path ([System.IO.Path]::GetTempPath()) "proposalapply-wrap-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
    New-Item -ItemType Directory -Path $script:TaxDir -Force | Out-Null
    foreach ($f in 'accelerationist.json', 'safetyist.json', 'skeptic.json', 'situations.json') { Set-Content -Path (Join-Path $script:TaxDir $f) -Value '{}' }

    $global:PaWrap = @{}
    Mock -ModuleName AITriad Get-TaxonomyDir { $script:TaxDir }
    Mock -ModuleName AITriad Get-TopicPovFileMap { [ordered]@{ accelerationist = 'accelerationist.json'; safetyist = 'safetyist.json'; skeptic = 'skeptic.json'; situations = 'situations.json' } }
    Mock -ModuleName AITriad Read-PovTaxonomyFile { $global:PaWrap.Steps += , 'read'; if ($global:PaWrap.ReadThrow) { throw $global:PaWrap.ReadThrow }; $global:PaWrap.Doc }
    Mock -ModuleName AITriad Get-RSCampDocumentPath { $ExpectedPath }
    Mock -ModuleName AITriad Save-RSCampDocument { $global:PaWrap.Steps += , 'write'; if ($global:PaWrap.WriteThrow) { throw $global:PaWrap.WriteThrow }; $global:PaWrap.Written = $Document }
    Mock -ModuleName AITriad Set-NodeAphorism { if ($global:PaWrap.AphThrow) { throw $global:PaWrap.AphThrow } }
    Mock -ModuleName AITriad Invoke-PovTagsValidation { }
    Mock -ModuleName AITriad Invoke-NodePolicyRegistration { $global:PaWrap.Steps += , "recount $(@($NodeId) -join ',') | $(@($PriorPolicyIds) -join ',') | $Caller" }

    $script:Doc = @'
{ "last_modified": "2026-01-01", "nodes": [
  { "id": "acc-beliefs-001", "category": "Beliefs", "label": "Root", "description": "Root d", "parent_id": null, "children": [], "situation_refs": [], "pov_tags": ["alpha"], "graph_attributes": { "policy_actions": [ { "policy_id": "pol-001" } ] } },
  { "id": "acc-beliefs-002", "category": "Beliefs", "label": "Two", "description": "Two d", "parent_id": null, "children": [], "situation_refs": [], "pov_tags": ["beta"], "graph_attributes": { "policy_actions": [ { "policy_id": "pol-002" } ] } }
] }
'@

    function script:Invoke-Wrapped([string]$ProposalJson, [hashtable]$Opts = @{}) {
        $global:PaWrap = @{ Doc = ($script:Doc | ConvertFrom-Json); Written = $null; Steps = @(); AphThrow = $Opts.AphThrow; ReadThrow = $Opts.ReadThrow; WriteThrow = $Opts.WriteThrow }
        $p = $ProposalJson | ConvertFrom-Json
        & (Get-Module AITriad) {
            param($P)
            # 3>&1 keeps each warning in its place among the other records.
            $records = @(Invoke-ProposalApply -Proposal $P 3>&1)
            [pscustomobject]@{
                Warnings = @($records | Where-Object { $_ -is [System.Management.Automation.WarningRecord] } | ForEach-Object { $_.Message })
                Result   = @($records | Where-Object { $_ -isnot [System.Management.Automation.WarningRecord] })
            }
        } $p
    }

    $script:Merge = '{ "pov": "accelerationist", "action": "MERGE", "surviving_node_id": "acc-beliefs-001", "merge_node_ids": ["acc-beliefs-001", "acc-beliefs-002"], "label": "Merged", "description": "Merged d" }'
}

AfterAll {
    Remove-Item -LiteralPath $script:TaxDir -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Variable -Name PaWrap -Scope Global -ErrorAction SilentlyContinue
    Exit-IsolatedDataRoot
}

Describe 'Invoke-ProposalApply delegates to Invoke-RSProposalApply (t/2620)' -Tag 'taxonomy' {
    It 'on success: one object, exactly Success, Error and PovTagReview, typed as a plain PSCustomObject, with no TopicId' {
        $o = script:Invoke-Wrapped $script:Merge
        $o.Result.Count | Should -Be 1
        $r = $o.Result[0]
        $r.Success | Should -BeTrue -Because $r.Error
        ($r.PSObject.Properties.Name -join ',') | Should -BeExactly 'Success,Error,PovTagReview'
        ($r.PSTypeNames -join ',') | Should -BeExactly 'System.Management.Automation.PSCustomObject,System.Object'
        ($r | ConvertTo-Json -Depth 5) | Should -Not -Match 'TopicId'
        @($r.PovTagReview | ForEach-Object { "$($_.NodeId)=$($_.Tags -join ',')/$($_.Reason)" }) | Should -Be @('acc-beliefs-001=alpha,beta/merge-union')
        ($r.PovTagReview[0].PSObject.Properties.Name -join ',') | Should -BeExactly 'NodeId,Tags,Reason'
    }

    It 'on a platform refusal: exactly Success and Error, typed as a plain PSCustomObject, and nothing is written' {
        $o = script:Invoke-Wrapped '{ "pov": "accelerationist", "action": "FLARG" }'
        $r = $o.Result[0]
        ($r.PSObject.Properties.Name -join ',') | Should -BeExactly 'Success,Error'
        ($r.PSTypeNames -join ',') | Should -BeExactly 'System.Management.Automation.PSCustomObject,System.Object'
        $r.Error | Should -BeExactly 'Unknown action: FLARG'
        $global:PaWrap.Steps | Should -Be @('read')
    }

    It 'reads, writes, then recounts the merged-away policies, as before (criterion 8)' {
        $null = script:Invoke-Wrapped $script:Merge
        $global:PaWrap.Steps | Should -Be @('read', 'write', 'recount acc-beliefs-001,acc-beliefs-002 | pol-002 | Invoke-ProposalApply')
        $global:PaWrap.Written.last_modified | Should -BeExactly ((Get-Date).ToString('yyyy-MM-dd'))
    }

    It 'passes the platform warnings through in order, as warnings, before its result' {
        $o = script:Invoke-Wrapped $script:Merge
        $o.Warnings | Should -Be @(
            "MERGE: unioned pov_tags onto survivor 'acc-beliefs-001': alpha, beta"
            'Merged nodes removed: acc-beliefs-002. Summaries and edges referencing these IDs may need updating.'
        )
    }

    # The wrapper's own refusals, before and after the platform call (the mutation gate at 704b78b00 found them unpinned; they are main's, unchanged).
    It 'refuses a camp whose file is missing, naming the file, and reads nothing' {
        $missing = Join-Path $script:TaxDir 'safetyist.json'
        Remove-Item -LiteralPath $missing
        try {
            $o = script:Invoke-Wrapped '{ "pov": "safetyist", "action": "NEW", "suggested_id": "saf-beliefs-001", "category": "Beliefs", "label": "L", "description": "D" }'
        } finally { Set-Content -LiteralPath $missing -Value '{}' }
        $r = $o.Result[0]
        $r.Success | Should -BeFalse
        $r.Error | Should -BeExactly 'Taxonomy file not found: safetyist.json'
        ($r.PSObject.Properties.Name -join ',') | Should -BeExactly 'Success,Error'
        @($global:PaWrap.Steps).Count | Should -Be 0
    }

    It 'refuses a file that cannot be read, with the reader''s message, and writes nothing' {
        $o = script:Invoke-Wrapped $script:Merge @{ ReadThrow = 'bad json at 3:7' }
        $r = $o.Result[0]
        $r.Success | Should -BeFalse
        $r.Error | Should -BeExactly 'Failed to parse accelerationist.json: bad json at 3:7'
        ($r.PSObject.Properties.Name -join ',') | Should -BeExactly 'Success,Error'
        $global:PaWrap.Steps | Should -Be @('read')
    }

    It 'reports a failed write, with the writer''s message, and recounts nothing' {
        $o = script:Invoke-Wrapped $script:Merge @{ WriteThrow = 'disk full' }
        $r = $o.Result[0]
        $r.Success | Should -BeFalse
        $r.Error | Should -BeExactly 'Failed to write accelerationist.json — disk full'
        ($r.PSObject.Properties.Name -join ',') | Should -BeExactly 'Success,Error'
        $global:PaWrap.Steps | Should -Be @('read', 'write')
    }

    It 'runs under strict mode: a proposal with no pov is an error, not an unknown POV' {
        { script:Invoke-Wrapped '{ "action": "NEW" }' } | Should -Throw -ExpectedMessage "*'pov'*"
        @($global:PaWrap.Steps).Count | Should -Be 0
    }

    It 'renames a warning that names the platform command, in place' {
        $o = script:Invoke-Wrapped $script:Merge @{ AphThrow = 'model down' }
        # The survivor's text (and its aphorism) is updated before the pov_tags union, so the renamed warning is first, in its own place.
        $o.Warnings[0] | Should -BeExactly "Invoke-ProposalApply: the -Aphorism callback failed for node 'acc-beliefs-001' (proposal-MERGE), so it has no new aphorism: model down"
        $o.Warnings[1] | Should -BeExactly 'MERGE: unioned pov_tags onto survivor ''acc-beliefs-001'': alpha, beta'
        $o.Warnings[2] | Should -BeExactly 'Merged nodes removed: acc-beliefs-002. Summaries and edges referencing these IDs may need updating.'
        $o.Result[0].Success | Should -BeTrue
    }
}
