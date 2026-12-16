# Tag: unit (t/1973 slice 19, platform separation phase 2 H)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Slice 19: Get-Situation -Camp and Repair-ResolvedBackfill take the camp keys and id prefixes from the active topic's manifest (they were literal hashtables/lists).
    The renamed-pack checks run in a fresh process, because PowerShell caches a ValidateSet generator's values (as in CampValidateSet.CampOrPrefix.Tests.ps1).
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    $script:Dirs = [System.Collections.Generic.List[string]]::new()
    $script:Module = (Resolve-Path (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1')).Path
    Import-Module $script:Module -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    function script:New-Dir { $d = Join-Path ([System.IO.Path]::GetTempPath()) "campvs19-$([guid]::NewGuid().ToString('N').Substring(0,8))"; New-Item -ItemType Directory -Path $d -Force | Out-Null; $script:Dirs.Add($d); $d }
    function script:Get-Pack { Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'ai-pack-topic.json') | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50 }
    # Runs a probe script in a fresh process against a data root; returns its output lines.
    function script:Invoke-Probe([string]$Root, [string]$Body) {
        $file = Join-Path $Root 'probe.ps1'
        [System.IO.File]::WriteAllText($file, "param(`$Module)`nImport-Module `$Module -Force -WarningAction SilentlyContinue`n$Body", [System.Text.UTF8Encoding]::new($false))
        $old = $env:AI_TRIAD_DATA_ROOT
        $env:AI_TRIAD_DATA_ROOT = $Root
        try { @(& pwsh -NoProfile -File $file $script:Module 2>&1 | ForEach-Object { "$_" }) } finally { $env:AI_TRIAD_DATA_ROOT = $old }
    }
}

AfterAll {
    Exit-IsolatedDataRoot
    foreach ($d in $script:Dirs) { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue }
}

Describe 'camp prefixes from the manifest (t/1973 slice 19)' -Tag 'unit' {
    BeforeAll {
        # A renamed pack: camps red/rd, blue/bl, green/gr (the taxonomy files keep their names).
        $script:Root = script:New-Dir
        $m = script:Get-Pack
        $names = @(@('red', 'rd'), @('blue', 'bl'), @('green', 'gr'))
        for ($i = 0; $i -lt 3; $i++) { $m['camps'][$i]['key'] = $names[$i][0]; $m['camps'][$i]['prefix'] = $names[$i][1]; $m['camps'][$i]['label'] = $names[$i][0].ToUpper() }
        [System.IO.File]::WriteAllText((Join-Path $script:Root 'topic.json'), ($m | ConvertTo-Json -Depth 20), [System.Text.UTF8Encoding]::new($false))
        $tax = Join-Path $script:Root 'taxonomy' 'Origin'
        New-Item -ItemType Directory -Path $tax -Force | Out-Null
        New-Item -ItemType Directory -Path (Join-Path $script:Root 'summaries') -Force | Out-Null
        foreach ($f in 'accelerationist', 'safetyist', 'skeptic', 'situations') { '{"nodes":[]}' | Set-Content -LiteralPath (Join-Path $tax "$f.json") }
        '{"nodes":[{"id":"bl-intentions-050"}]}' | Set-Content -LiteralPath (Join-Path $tax 'safetyist.json')
        @{ nodes = @(
            @{ id = 'sit-001'; label = 'One'; linked_nodes = @('rd-beliefs-1', 'bl-beliefs-2') }
            @{ id = 'sit-002'; label = 'Two'; linked_nodes = @('gr-beliefs-3') }
            @{ id = 'sit-003'; label = 'Three'; linked_nodes = @('acc-beliefs-9') }
        ) } | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $tax 'situations.json')
        @{ doc_id = 'd1'; unmapped_concepts = @(@{ concept = 'A fresh concept.'; resolved_node_id = 'bl-intentions-050'; suggested_pov = 'blue'; suggested_label = 'Fresh'; suggested_category = 'Intentions' })
           pov_summaries = @{ blue = @{ key_points = @() } } } | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $script:Root 'summaries' 'd1.json')
    }

    It 'Get-Situation -Camp filters by the renamed camp''s prefix (and the built-in prefix no longer counts)' {
        $out = script:Invoke-Probe $script:Root @'
foreach ($c in 'red', 'blue', 'green') { "$c=>" + ((Get-Situation -Camp $c -RepoRoot $env:AI_TRIAD_DATA_ROOT -WarningAction SilentlyContinue | ForEach-Object Id) -join ',') }
'@
        $text = $out -join "`n"
        $text | Should -BeLike '*red=>sit-001*'
        $text | Should -BeLike '*blue=>sit-001*'
        $text | Should -BeLike '*green=>sit-002*'
        $text | Should -Not -BeLike '*sit-003*' -Because 'acc-* is not a prefix of this topic'
    }

    It 'Repair-ResolvedBackfill backfills a concept whose suggested_pov is a renamed camp, using that camp''s prefix' {
        $out = script:Invoke-Probe $script:Root @'
$r = Repair-ResolvedBackfill -DocId 'd1' -Confirm:$false -WarningAction SilentlyContinue
"BACKFILLED=$($r.Statistics.TotalBackfilled)"
$u = Get-Content -Raw (Join-Path $env:AI_TRIAD_DATA_ROOT 'summaries' 'd1.json') | ConvertFrom-Json
"LINK=$($u.pov_summaries.blue.key_points[0].taxonomy_node_id)"
'@
        $text = $out -join "`n"
        $text | Should -BeLike '*BACKFILLED=1*'
        $text | Should -BeLike '*LINK=bl-intentions-050*'
    }
}
