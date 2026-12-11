# Tag: baseline (t/1953, platform separation phase 0)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Command-output baselines for read-only AI-camp commands, against a small committed-in-code
    fixture data root (deterministic; the live data repo moves hourly, so it cannot be a baseline).
.DESCRIPTION
    Each command runs with $env:AI_TRIAD_DATA_ROOT pointing at a fixture built here, and its
    output (as sorted-key JSON) is compared with tests/snapshots/commands/<name>.json. The set
    covers each hard-coded camp file list and each kind of camp ValidateSet:
      Get-Situation                 situations.json (taxonomy file list)
      Get-Policy -POV skeptic       full-name ValidateSet incl. cross-cutting/situations
      Get-Edge -SourcePov ...       full-name ValidateSet with '' member
      Get-Summary -Pov safetyist    full-name ValidateSet, three-camp subset
      Find-OrganizationByPOV        full-name ValidateSet, pov_alignment keys
      Get-Concept -Camp saf         SHORT-ID ValidateSet (acc/saf/skp)
      Get-LiveBeliefNodeIds         hard-coded accelerationist/safetyist/skeptic .json list
    Refresh after a deliberate change: $env:AITRIAD_UPDATE_SNAPSHOTS = '1', re-run, review the diff.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    $script:SnapDir = Join-Path $PSScriptRoot 'snapshots' 'commands'
    $script:OldRoot = $env:AI_TRIAD_DATA_ROOT

    function script:Write-Fx([string]$Path, $Obj) {
        New-Item -ItemType Directory -Path (Split-Path $Path) -Force | Out-Null
        [System.IO.File]::WriteAllText($Path, ($Obj | ConvertTo-Json -Depth 20), [System.Text.UTF8Encoding]::new($false))
    }

    function script:New-BaselineFixture {
        $root = Join-Path ([System.IO.Path]::GetTempPath()) "t1953-fx-$([guid]::NewGuid().ToString('N').Substring(0,8))"
        $tax = Join-Path $root 'taxonomy/Origin'
        foreach ($c in @(@('accelerationist', 'acc'), @('safetyist', 'saf'), @('skeptic', 'skp'))) {
            $nodes = @(foreach ($cat in 'beliefs', 'desires', 'intentions') {
                    [ordered]@{ id = "$($c[1])-$cat-001"; category = ($cat.Substring(0, 1).ToUpper() + $cat.Substring(1)); label = "$($c[0]) $cat one"; description = "A $($c[0]) $cat statement."; parent_id = $null; children = @() }
                })
            Write-Fx (Join-Path $tax "$($c[0]).json") ([ordered]@{ _schema_version = '1.0.0'; last_modified = '2026-01-01'; nodes = $nodes })
        }
        Write-Fx (Join-Path $tax 'situations.json') ([ordered]@{ _schema_version = '1.0.0'; last_modified = '2026-01-01'; nodes = @(
                    [ordered]@{ id = 'sit-001'; label = 'Alpha timeline'; description = 'Existential risk timelines.'; disagreement_type = 'empirical'; linked_nodes = @('acc-beliefs-001', 'skp-beliefs-001') }
                    [ordered]@{ id = 'sit-002'; label = 'Beta gap'; description = 'No supporting evidence yet.'; linked_nodes = @() }) })
        Write-Fx (Join-Path $tax 'policy_actions.json') ([ordered]@{ policies = @(
                    [ordered]@{ id = 'pol-001'; action = 'Mandatory model evaluations'; source_povs = @('safetyist', 'skeptic'); member_count = 2; tags = @('eval'); status = 'active'; real_world_refs = @([ordered]@{ jurisdiction = 'EU'; instrument = 'AI Act'; status = 'enacted' }) }
                    [ordered]@{ id = 'pol-002'; action = 'Open-weights release norms'; source_povs = @('accelerationist'); member_count = 1; tags = @(); status = 'proposed' }
                    [ordered]@{ id = 'pol-003'; action = 'Audit logging'; source_povs = @('skeptic'); member_count = 1; tags = @('audit'); status = 'active' }) })
        Write-Fx (Join-Path $tax 'edges.json') ([ordered]@{ _schema_version = '1.0.0'; edges = @(
                    [ordered]@{ source = 'acc-beliefs-001'; target = 'saf-beliefs-001'; type = 'CONTRADICTS'; bidirectional = $true; confidence = 0.8; status = 'approved'; rationale = 'Opposed on pace.'; discovered_at = '2026-01-02'; model = 'fixture' }
                    [ordered]@{ source = 'saf-desires-001'; target = 'skp-desires-001'; type = 'SUPPORTS'; bidirectional = $false; confidence = 0.6; status = 'proposed'; rationale = 'Shared aim.'; discovered_at = '2026-01-03'; model = 'fixture' }) })
        Write-Fx (Join-Path $root 'summaries/doc-a.json') ([ordered]@{ doc_id = 'doc-a'; generated_at = '2026-01-04T00:00:00Z'; pov_summaries = [ordered]@{
                    accelerationist = [ordered]@{ key_points = @([ordered]@{ stance = 'supports'; category = 'Beliefs'; taxonomy_node_id = 'acc-beliefs-001'; point = 'Speed matters.' }) }
                    safetyist = [ordered]@{ key_points = @([ordered]@{ stance = 'opposes'; category = 'Beliefs'; taxonomy_node_id = 'saf-beliefs-001'; point = 'Caution matters.' }, [ordered]@{ stance = 'supports'; category = 'Desires'; taxonomy_node_id = 'saf-desires-001'; point = 'Safety first.' }) }
                    skeptic = [ordered]@{ key_points = @() } } })
        Write-Fx (Join-Path $root 'sources/doc-a/metadata.json') ([ordered]@{ title = 'Fixture document A' })
        Write-Fx (Join-Path $tax 'organizations.json') ([ordered]@{ _schema_version = '1.0.0'; org_count = 2; organizations = @(
                    [ordered]@{ id = 'org-001'; name = 'Org One'; type = 'company'; pov_alignment = [ordered]@{ skeptic = [ordered]@{ score = 0.5 }; safetyist = [ordered]@{ score = -0.2 } } }
                    [ordered]@{ id = 'org-002'; name = 'Org Two'; type = 'company'; pov_alignment = [ordered]@{ skeptic = [ordered]@{ score = 0.9 } } }) })
        $std = Join-Path $root 'dictionary/standardized'
        Write-Fx (Join-Path $std 'risk_existential.json') ([ordered]@{ canonical_form = 'risk_existential'; display_form = 'risk (existential)'; definition = 'def-x'; primary_camp_origin = 'safetyist'; coinage_status = 'accepted'; characteristic_phrases = @('x-risk'); see_also = @(); used_by_nodes = @('saf-beliefs-001'); coined_at = '2026-04-28'; coined_by = 'fixture' })
        Write-Fx (Join-Path $std 'governance_adaptive.json') ([ordered]@{ canonical_form = 'governance_adaptive'; display_form = 'governance (adaptive)'; definition = 'def-g'; primary_camp_origin = 'accelerationist'; coinage_status = 'provisional'; characteristic_phrases = @('adaptive rules'); see_also = @(); used_by_nodes = @('acc-beliefs-001'); coined_at = '2026-05-01'; coined_by = 'fixture' })
        return $root
    }

    function script:Assert-Baseline([string]$Name, $Actual) {
        # Hashtable key order is not stable across runs: sort keys recursively before serialising.
        function Sort-Keys($o) {
            if ($null -eq $o -or $o -is [string] -or $o.GetType().IsValueType) { return $o }
            if ($o -is [System.Collections.IDictionary]) { $r = [ordered]@{}; foreach ($k in ($o.Keys | Sort-Object)) { $r[$k] = Sort-Keys $o[$k] }; return $r }
            if ($o -is [System.Collections.IEnumerable]) { return @(foreach ($i in $o) { Sort-Keys $i }) }
            $r = [ordered]@{}; foreach ($pr in ($o.PSObject.Properties | Sort-Object Name)) { $r[$pr.Name] = Sort-Keys $pr.Value }; return $r
        }
        $json = (ConvertTo-Json -InputObject @(Sort-Keys @($Actual)) -Depth 12) -replace "`r`n", "`n"
        $snap = Join-Path $script:SnapDir "$Name.json"
        if ($env:AITRIAD_UPDATE_SNAPSHOTS -eq '1') { [System.IO.File]::WriteAllText($snap, $json, [System.Text.UTF8Encoding]::new($false)) }
        Test-Path -LiteralPath $snap | Should -BeTrue -Because "baseline '$Name' has no snapshot"
        $json | Should -BeExactly (([System.IO.File]::ReadAllText($snap, [System.Text.UTF8Encoding]::new($false))) -replace "`r`n", "`n")
    }
}

Describe 'Command-output baselines (t/1953)' -Tag 'baseline' {
    BeforeAll {
        $script:Fx = New-BaselineFixture
        $env:AI_TRIAD_DATA_ROOT = $script:Fx
    }
    AfterAll {
        $env:AI_TRIAD_DATA_ROOT = $script:OldRoot
        if ($script:Fx) { Remove-Item -LiteralPath $script:Fx -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'Get-Situation' { Assert-Baseline 'Get-Situation' (Get-Situation -RepoRoot $script:Fx | Sort-Object Id) }
    It 'Get-Policy -POV skeptic' { Assert-Baseline 'Get-Policy-skeptic' (Get-Policy -POV skeptic) }
    It 'Get-Edge -SourcePov accelerationist' { Assert-Baseline 'Get-Edge-acc-source' (Get-Edge -SourcePov accelerationist) }
    It 'Get-Summary -Pov safetyist -Detailed' { Assert-Baseline 'Get-Summary-safetyist' (Get-Summary -Pov safetyist -Detailed) }
    It 'Find-OrganizationByPOV -Pov skeptic' { Assert-Baseline 'Find-OrganizationByPOV-skeptic' (Find-OrganizationByPOV -Pov skeptic) }
    It 'Get-Concept -Camp saf' { Assert-Baseline 'Get-Concept-saf' (Get-Concept -Camp saf -DictionaryRoot (Join-Path $script:Fx 'dictionary')) }
    It 'Get-LiveBeliefNodeIds' {
        $r = InModuleScope AITriad -Parameters @{ T = (Join-Path $script:Fx 'taxonomy/Origin') } {
            param($T)
            $x = Get-LiveBeliefNodeIds -TaxonomyDir $T
            [ordered]@{ Live = @($x.Live | Sort-Object); All = @($x.All | Sort-Object) }
        }
        Assert-Baseline 'Get-LiveBeliefNodeIds' $r
    }
    It 'rejects a non-camp value for each ValidateSet kind' {
        { Get-Policy -POV nonsense } | Should -Throw
        { Get-Summary -Pov nonsense } | Should -Throw
        { Get-Concept -Camp accelerationist } | Should -Throw   # short ids only
    }
}
