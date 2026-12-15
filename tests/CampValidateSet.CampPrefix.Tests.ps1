# Tag: unit (t/1973 slice 9, platform separation phase 2 H)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Slice 9: -Camp / -Pov of Get-Concept, Get-NodeTestingRecord, Update-NodeTestingRecord (acc, saf, skp) and of New-SyntheticCorpus /
    Update-SyntheticCorpus (acc, saf, skp, all) take the active topic's camp id prefixes (they were literal lists), and the prefix is mapped to the
    camp key by the manifest (Resolve-CampKeyFromPrefix; it was a literal hashtable in three of the commands).
#>

BeforeAll {
    # t/2238, t/2241: point the data root at a throwaway directory BEFORE anything else, and prove it after the import.
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    $script:Dirs = [System.Collections.Generic.List[string]]::new()
    function script:New-Dir { $d = Join-Path ([System.IO.Path]::GetTempPath()) "campvs9-$([guid]::NewGuid().ToString('N').Substring(0,8))"; New-Item -ItemType Directory -Path $d -Force | Out-Null; $script:Dirs.Add($d); $d }
    function script:Get-Pack { Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'ai-pack-topic.json') | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50 }
    function script:Write-Topic([string]$Dir, $Manifest) { [System.IO.File]::WriteAllText((Join-Path $Dir 'topic.json'), ($Manifest | ConvertTo-Json -Depth 20), [System.Text.UTF8Encoding]::new($false)) }
    function script:Get-Set([string]$Cmd, [string]$Param) {
        $p = (Get-Command $Cmd).Parameters
        $a = @($p[$Param].Attributes | Where-Object { $_ -is [System.Management.Automation.ValidateSetAttribute] })[0]
        @($a.ValidValues)
    }
    function script:Get-RenamedPack {
        $m = script:Get-Pack
        $names = @(@('red', 'rd'), @('blue', 'bl'), @('green', 'gr'))
        for ($i = 0; $i -lt 3; $i++) { $m['camps'][$i]['key'] = $names[$i][0]; $m['camps'][$i]['prefix'] = $names[$i][1]; $m['camps'][$i]['label'] = $names[$i][0].ToUpper() }
        $m
    }
}

AfterAll {
    Exit-IsolatedDataRoot
    foreach ($d in $script:Dirs) { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue }
}

Describe 'camp id prefix parameters (t/1973 slice 9)' -Tag 'unit' {
    It 'characterisation: the three prefix-only parameters accept the AI pack prefixes, in order' {
        (script:Get-Set 'Get-Concept' 'Camp') | Should -Be @('acc', 'saf', 'skp')
        (script:Get-Set 'Get-NodeTestingRecord' 'Pov') | Should -Be @('acc', 'saf', 'skp')
        (script:Get-Set 'Update-NodeTestingRecord' 'Pov') | Should -Be @('acc', 'saf', 'skp')
    }
    It 'characterisation: the two synthetic-corpus parameters accept the prefixes then all' {
        (script:Get-Set 'New-SyntheticCorpus' 'Pov') | Should -Be @('acc', 'saf', 'skp', 'all')
        (script:Get-Set 'Update-SyntheticCorpus' 'Pov') | Should -Be @('acc', 'saf', 'skp', 'all')
    }
    It 'characterisation: the refusal text lists the values, and a full camp name is still refused' {
        $e = try { Get-Concept -Camp accelerationist -ErrorAction Stop; $null } catch { $_.Exception.Message }
        $e | Should -BeLike '*does not belong to the set "acc,saf,skp" specified by the ValidateSet attribute*'
    }
    It 'characterisation: Resolve-CampKeyFromPrefix maps each prefix to its camp key' {
        $r = InModuleScope AITriad { @{ acc = Resolve-CampKeyFromPrefix -Prefix acc; saf = Resolve-CampKeyFromPrefix -Prefix saf; skp = Resolve-CampKeyFromPrefix -Prefix skp } }
        $r.acc | Should -Be 'accelerationist'
        $r.saf | Should -Be 'safetyist'
        $r.skp | Should -Be 'skeptic'
    }

    It 'CONTEXT SWAP: renamed prefixes are accepted and mapped; the old ones are refused' {
        $root = script:New-Dir
        script:Write-Topic $root (script:Get-RenamedPack)
        $r = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            $script:TopicManifestReadCache = @{}; $script:TopicNodePrefixCache = @{}
            Mock Get-DataRoot { $R }
            $probe = { param([ValidateSet([AITriadCampPrefixValues])][string]$X) $X }
            $probeAll = { param([ValidateSet([AITriadCampPrefixOrAllValues])][string]$X) $X }
            @{
                Values = @((New-Object AITriadCampPrefixValues).GetValidValues())
                ValuesAll = @((New-Object AITriadCampPrefixOrAllValues).GetValidValues())
                Old = $(try { & $probe 'acc'; $null } catch { $_.Exception.Message })
                Key = $(try { & $probe 'red'; 'allowed' } catch { 'refused' })
                New = (& $probe 'bl'); All = (& $probeAll 'all')
                Map = Resolve-CampKeyFromPrefix -Prefix 'gr'
                MapOld = $(try { Resolve-CampKeyFromPrefix -Prefix 'acc'; 'allowed' } catch { $_.Exception.Message })
            }
        }
        $r.Values | Should -Be @('rd', 'bl', 'gr')
        $r.ValuesAll | Should -Be @('rd', 'bl', 'gr', 'all')
        $r.Old | Should -BeLike '*does not belong to the set "rd,bl,gr"*'
        $r.Key | Should -Be 'refused' -Because 'the prefix-only set does not take the camp key'
        $r.New | Should -Be 'bl'
        $r.All | Should -Be 'all'
        $r.Map | Should -Be 'green'
        $r.MapOld | Should -BeLike "*'acc' is not an id prefix of the active topic (prefixes: rd, bl, gr)*"
        $r.MapOld | Should -BeLike '*Goal:     Name a camp by its id prefix*'
        $r.MapOld | Should -BeLike '*Location: Resolve-CampKeyFromPrefix*'
        $r.MapOld | Should -BeLike '*Use one of the prefixes listed*'
        $r.MapOld | Should -BeLike '*Check the camps in topic.json (Get-AITriadTopicManifest)*'
    }

    It 'THROUGH Update-NodeTestingRecord: a renamed prefix reaches its camp file, and the default walks every camp key (a fresh process, because PowerShell caches a ValidateSet generator''s values)' {
        $root = script:New-Dir
        script:Write-Topic $root (script:Get-RenamedPack)
        $tax = Join-Path $root 'taxonomy' 'Origin'
        $null = New-Item -ItemType Directory -Path $tax -Force
        foreach ($k in 'red', 'blue', 'green') {
            $node = @{ id = "$k-beliefs-001"; graph_attributes = @{ debate_tested = @{ record = @(); revisions = @(); tier = 'stale'; sort_key = 99 } } }
            [System.IO.File]::WriteAllText((Join-Path $tax "$k.json"), (@{ nodes = @($node) } | ConvertTo-Json -Depth 10), [System.Text.UTF8Encoding]::new($false))
        }
        $module = (Resolve-Path (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1')).Path
        $script = @'
param($Module)
Import-Module $Module -Force -WarningAction SilentlyContinue
"ONE=$(@(Update-NodeTestingRecord -Pov bl -RecomputeOnly -WhatIf | ForEach-Object { $_.Pov }) -join ',')"
"ALL=$(@(Update-NodeTestingRecord -RecomputeOnly -WhatIf | ForEach-Object { $_.Pov }) -join ',')"
'@
        $scriptFile = Join-Path $root 'probe.ps1'
        [System.IO.File]::WriteAllText($scriptFile, $script, [System.Text.UTF8Encoding]::new($false))
        $old = $env:AI_TRIAD_DATA_ROOT
        $env:AI_TRIAD_DATA_ROOT = $root
        try { $out = @(& pwsh -NoProfile -File $scriptFile $module 2>&1 | ForEach-Object { "$_" }) } finally { $env:AI_TRIAD_DATA_ROOT = $old }
        $text = $out -join "`n"
        $text | Should -Match '(?m)^ONE=blue\s*$' -Because 'the prefix bl reaches the camp key blue'
        $text | Should -Match '(?m)^ALL=red,blue,green\s*$' -Because 'with no -Pov every camp key of the manifest is walked'
    }

    It 'FALLBACK: no topic.json and an invalid topic.json both serve the built-in prefixes' {
        $none = script:New-Dir
        $bad = script:New-Dir
        [System.IO.File]::WriteAllText((Join-Path $bad 'topic.json'), '{ "packFormat": 1', [System.Text.UTF8Encoding]::new($false))
        $r = InModuleScope AITriad -Parameters @{ N = $none; B = $bad } {
            param($N, $B)
            $out = @{}
            foreach ($d in @(@('None', $N), @('Bad', $B))) {
                $script:TopicManifestReadCache = @{}; $script:TopicNodePrefixCache = @{}
                $root = $d[1]
                Mock Get-DataRoot { $root }
                $out[$d[0]] = @((New-Object AITriadCampPrefixOrAllValues).GetValidValues() 3>$null)
            }
            $out
        }
        $r.None | Should -Be @('acc', 'saf', 'skp', 'all')
        $r.Bad | Should -Be @('acc', 'saf', 'skp', 'all')
    }

    It 'a failing manifest read names the cause and never gives an empty set' {
        $r = InModuleScope AITriad {
            Mock Get-TopicNodePrefixMap { throw 'cannot read the topic' }
            try { $null = (New-Object AITriadCampPrefixValues).GetValidValues(); 'no error' } catch { $_.Exception.Message }
        }
        $r | Should -BeLike '*AITriad could not read the active topic*'
    }
}

Describe 'camp id prefixes reach the manifest camps through the commands (t/1973 slice 9)' -Tag 'unit' {
    BeforeAll {
        $root = script:New-Dir
        script:Write-Topic $root (script:Get-RenamedPack)
        $utf8 = [System.Text.UTF8Encoding]::new($false)
        # Get-Concept: one standardized term per renamed camp.
        $std = Join-Path $root 'dictionary' 'standardized'
        $null = New-Item -ItemType Directory -Path $std -Force
        foreach ($k in 'red', 'blue', 'green') {
            [System.IO.File]::WriteAllText((Join-Path $std "$k-term.json"), (@{ canonical_form = "term_$k"; primary_camp_origin = $k; coinage_status = 'accepted' } | ConvertTo-Json), $utf8)
        }
        # Get-NodeTestingRecord: one node per renamed camp file.
        $tax = Join-Path $root 'taxonomy' 'Origin'
        $null = New-Item -ItemType Directory -Path $tax -Force
        foreach ($c in @(@('red', 'rd'), @('blue', 'bl'), @('green', 'gr'))) {
            $node = @{ id = "$($c[1])-beliefs-001"; category = 'Beliefs'; label = "L $($c[0])"; description = "D $($c[0])"; parent_id = $null; children = @(); graph_attributes = @{} }
            [System.IO.File]::WriteAllText((Join-Path $tax "$($c[0]).json"), (@{ pov = $c[0]; nodes = @($node) } | ConvertTo-Json -Depth 10), $utf8)
            # Update-SyntheticCorpus: a corpus file per prefix holding one entry that is not in the (empty) hash list, so it is an orphan to be removed.
            $syn = Join-Path $tax 'synthetic'
            $null = New-Item -ItemType Directory -Path $syn -Force
            [System.IO.File]::WriteAllText((Join-Path $syn "corpus_$($c[1]).json"), (@{ entry_count = 1; entries = @(@{ node_id = "$($c[1])-gone-001" }) } | ConvertTo-Json -Depth 10), $utf8)
        }
        $module = (Resolve-Path (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1')).Path
        $script = @'
param($Module)
Import-Module $Module -Force -WarningAction SilentlyContinue
$dict = Join-Path $env:AI_TRIAD_DATA_ROOT 'dictionary'
"CONCEPT=$(@(Get-Concept -Camp bl -DictionaryRoot $dict | ForEach-Object { $_.CanonicalForm }) -join ',')"
"RECORD=$(@(Get-NodeTestingRecord -Pov gr | ForEach-Object { $_.NodeId }) -join ',')"
& (Get-Module AITriad) { function script:python { '{}' } }
$global:LASTEXITCODE = 0
$null = Update-SyntheticCorpus -Pov all 6>&1
$syn = Join-Path $env:AI_TRIAD_DATA_ROOT 'taxonomy' 'Origin' 'synthetic'
foreach ($p in 'rd', 'bl', 'gr') { "CORPUS_$p=$((Get-Content -Raw (Join-Path $syn "corpus_$p.json") | ConvertFrom-Json).entry_count)" }
'@
        $scriptFile = Join-Path $root 'probe.ps1'
        [System.IO.File]::WriteAllText($scriptFile, $script, $utf8)
        $old = $env:AI_TRIAD_DATA_ROOT
        $env:AI_TRIAD_DATA_ROOT = $root
        try { $script:Out = (@(& pwsh -NoProfile -File $scriptFile $module 2>&1 | ForEach-Object { "$_" }) -join "`n") } finally { $env:AI_TRIAD_DATA_ROOT = $old }
    }

    It 'Get-Concept -Camp <prefix> returns only that camp''s concepts (the prefix is mapped to the camp key before it filters)' {
        $script:Out | Should -Match '(?m)^CONCEPT=term_blue\s*$'
    }
    It 'Get-NodeTestingRecord -Pov <prefix> returns only that camp''s nodes (the prefix is mapped to the camp key)' {
        $script:Out | Should -Match '(?m)^RECORD=gr-beliefs-001\s*$'
    }
    It 'Update-SyntheticCorpus -Pov all walks the manifest''s prefixes: every renamed camp''s corpus file was cleaned' {
        foreach ($p in 'rd', 'bl', 'gr') { $script:Out | Should -Match "(?m)^CORPUS_$p=0\s*$" }
    }
}
