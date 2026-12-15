# Tag: unit (t/2075 step 2, Test-TaxonomyDir moves to RosettaStone)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Test-RSTaxonomyDir works on a topic context (PA t/2075#7): the taxonomy directory is a context fact, the loader script is platform code,
    and the AITriad wrapper's context agrees with Get-TaxonomyDir for the AI pack.
#>

BeforeAll {
    # t/2238, t/2241: point the data root at a throwaway directory BEFORE anything else, and prove it after the import (a mock that does not take must not reach real data).
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    function script:New-Dir { $d = Join-Path ([System.IO.Path]::GetTempPath()) "rstd-$([guid]::NewGuid().ToString('N').Substring(0,8))"; New-Item -ItemType Directory -Path $d -Force | Out-Null; $d }
    function script:Get-Pack { Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'ai-pack-topic.json') | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50 }
}

AfterAll {
    Exit-IsolatedDataRoot
}

Describe 'TaxonomyDir is a context fact' -Tag 'unit' {
    It 'is PackRoot plus the manifest topic.taxonomyDir; empty without a PackRoot' {
        $m = script:Get-Pack
        $m['topic']['taxonomyDir'] = 'pack/tax'
        (New-RSTopicContext -Manifest $m -DataRoot 'd' -PackRoot 'C:/p').TaxonomyDir | Should -Be ([System.IO.Path]::Combine('C:/p', 'pack/tax'))
        $m['topic']['taxonomyDir'] = 'pack/tax'
        (New-RSTopicContext -Manifest $m -DataRoot 'd').TaxonomyDir | Should -Be ''
        { (New-RSTopicContext -Manifest $m -DataRoot 'd' -PackRoot 'x').TaxonomyDir = 'z' } | Should -Throw
    }

    It 'for the AI pack the wrapper context and Get-TaxonomyDir agree' {
        $root = script:New-Dir
        $r = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            Mock Get-DataRoot { $R }
            @{ Ctx = (Get-AITriadTopicContext -DataRoot $R 3>$null).TaxonomyDir; Dir = (Get-TaxonomyDir) }
        }
        [System.IO.Path]::GetFullPath($r.Ctx).TrimEnd('\', '/') | Should -Be ([System.IO.Path]::GetFullPath($r.Dir).TrimEnd('\', '/'))
    }
}

Describe 'Test-RSTaxonomyDir (t/2075 step 2)' -Tag 'unit' {
    BeforeEach { Use-RSTopic -Clear }
    AfterAll { Use-RSTopic -Clear }

    It 'CONTEXT SWAP: with no -Path it scans the directory the manifest names under the PackRoot, and sees nothing of the AI layout' {
        $pack = script:New-Dir
        New-Item -ItemType Directory -Path (Join-Path $pack 'my-tax') | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $pack 'my-tax' 'red.json'), '{"nodes":[{"id":"rd-1"}]}')
        [System.IO.File]::WriteAllText((Join-Path $pack 'my-tax' 'bad.json'), '{"nodes":[{"node_id":"rd-2"}]}')
        $m = script:Get-Pack
        $m['topic']['taxonomyDir'] = 'my-tax'
        $ctx = New-RSTopicContext -Manifest $m -DataRoot $pack -PackRoot $pack
        $r = Test-RSTaxonomyDir -TopicContext $ctx -PassThru 6>$null
        $r.Directory | Should -Be (Join-Path $pack 'my-tax')
        $r.FileCount | Should -Be 2
        $r.Problems | Should -Be 1
        # the session default works too
        Use-RSTopic -TopicContext $ctx
        (Test-RSTaxonomyDir -PassThru 6>$null).Directory | Should -Be (Join-Path $pack 'my-tax')
    }

    It 'with no context and no session default it refuses; it never falls back to the AI pack' {
        { Test-RSTaxonomyDir -Path $TestDrive } | Should -Throw '*No topic was given and no session topic is set*'
    }

    It 'a missing directory is refused with text that names no AITriad config (the wrapper keeps its own text)' {
        $m = script:Get-Pack
        $ctx = New-RSTopicContext -Manifest $m -DataRoot 'd'
        $err = try { Test-RSTaxonomyDir -TopicContext $ctx } catch { $_ }
        $err.FullyQualifiedErrorId | Should -Be 'ActionableError'
        $err.Exception.Message | Should -BeLike '*Taxonomy directory not found:*'
        $err.Exception.Message | Should -Not -Match 'aitriad\.json|AI_TRIAD'
    }

    It 'finds the loader script next to the module folder, and uses its SKIP_FILES (no AITriad variable involved)' {
        $d = script:New-Dir
        [System.IO.File]::WriteAllText((Join-Path $d 'entity_extraction_log.json'), '{"nodes":[{"node_id":"x"}]}')
        $ctx = New-RSTopicContext -Manifest (script:Get-Pack) -DataRoot 'd'
        $r = Test-RSTaxonomyDir -TopicContext $ctx -Path $d -PassThru 6>$null
        $r.SkipCount | Should -Be 1 -Because 'embed_taxonomy.py lists entity_extraction_log.json'
        $r.Ok | Should -BeTrue
    }
}

Describe 'the AITriad wrapper keeps its output (PA t/2075#9)' -Tag 'unit' {
    BeforeAll {
        function script:New-TaxDir { $d = script:New-Dir; [System.IO.File]::WriteAllText((Join-Path $d 'a.json'), '{"nodes":[{"id":"x-1"}]}'); $d }
        $script:WantProps = @('Ok', 'Directory', 'FileCount', 'IngestCount', 'SkipCount', 'Problems', 'Details')
    }

    It 'the platform -PassThru object carries TopicId, and the wrapper strips it: exactly the old properties, in the old order' {
        $d = script:New-TaxDir
        $ctx = New-RSTopicContext -Manifest (script:Get-Pack) -DataRoot 'x'
        $p = Test-RSTaxonomyDir -TopicContext $ctx -Path $d -PassThru 6>$null
        $p.TopicId | Should -Be 'ai-policy'
        $w = Test-TaxonomyDir -Path $d -PassThru 3>$null 6>$null
        @($w.PSObject.Properties.Name) | Should -Be $script:WantProps
        $w.PSObject.Properties['TopicId'] | Should -BeNullOrEmpty
        @($w.PSObject.TypeNames) | Should -Be @('System.Management.Automation.PSCustomObject', 'System.Object') -Because 'the strip is in place: no Selected.* re-typing, so a format view still applies'
        @($w.PSObject.TypeNames) | Should -Be @($p.PSObject.TypeNames)
        ($w | ConvertTo-Json -Depth 5 -Compress) | Should -Not -Match 'TopicId'
        $w.Ok | Should -BeTrue
    }

    It '<State> topic.json: the wrapper output and the messages it adds' -ForEach @(
        @{ State = 'valid'; Warns = 0; Match = $null }
        @{ State = 'absent'; Warns = 1; Match = 'topic.json not found at *' }
        @{ State = 'invalid'; Warns = 1; Match = 'ERROR: topic.json at * is invalid *' }
    ) {
        $root = script:New-Dir
        $tax = Join-Path $root 'taxonomy' 'Origin'
        New-Item -ItemType Directory -Path $tax -Force | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $tax 'a.json'), '{"nodes":[{"id":"x-1"}]}')
        if ($State -eq 'valid') { [System.IO.File]::WriteAllText((Join-Path $root 'topic.json'), ((script:Get-Pack) | ConvertTo-Json -Depth 20)) }
        if ($State -eq 'invalid') { [System.IO.File]::WriteAllText((Join-Path $root 'topic.json'), '{ "packFormat": 1') }
        $r = InModuleScope AITriad -Parameters @{ R = $root; T = $tax } {
            param($R, $T)
            $script:TopicManifestReadCache = @{}; $script:TopicNodePrefixCache = @{}; $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new()
            Mock Get-DataRoot { $R }
            $out = @(Test-TaxonomyDir -Path $T -PassThru 3>&1 6>$null)
            @{ Warns = @($out | Where-Object { $_ -is [System.Management.Automation.WarningRecord] } | ForEach-Object { $_.Message })
               Result = @($out | Where-Object { $_ -isnot [System.Management.Automation.WarningRecord] }) }
        }
        @($r.Result).Count | Should -Be 1
        @($r.Result[0].PSObject.Properties.Name) | Should -Be $script:WantProps
        $r.Result[0].Ok | Should -BeTrue
        @($r.Warns | Where-Object { $_ -notlike 'Test-TaxonomyDir: could not parse*' }).Count | Should -Be $Warns
        if ($Match) { @($r.Warns | Where-Object { $_ -like $Match }).Count | Should -Be 1 }
    }

    It 'a warning the platform command raised BEFORE it threw is not lost, and keeps the wrapper name' {
        $d = script:New-TaxDir
        $empty = script:New-Dir
        $rs = Get-Module RosettaStone
        $r = InModuleScope AITriad -Parameters @{ D = $d; E = $empty; RS = $rs } {
            param($D, $E, $RS)
            $saved = & $RS { $script:ModuleParent }
            & $RS { param($v) $script:ModuleParent = $v } $E
            Mock Get-ChildItem -ModuleName RosettaStone { throw 'listing failed' }
            $err = $null; $wv = $null
            try { Test-TaxonomyDir -Path $D -WarningVariable wv 3>$null 6>$null } catch { $err = $_ } finally { & $RS { param($v) $script:ModuleParent = $v } $saved }
            @{ Err = $err; Out = @($wv) }
        }
        $r.Err | Should -Not -BeNullOrEmpty
        $r.Err.Exception.Message | Should -Match 'listing failed'
        $renamed = @($r.Out | ForEach-Object { "$_" } | Where-Object { $_ -like 'Test-TaxonomyDir: could not parse SKIP_FILES from *' })
        $renamed.Count | Should -Be 1 -Because 'the warning raised before the throw must still arrive, under the wrapper''s name'
    }
}

Describe 'Test-RSTaxonomyDir pins from the Quality review (p/43#662)' -Tag 'unit' {
    BeforeEach { Use-RSTopic -Clear }
    AfterAll { Use-RSTopic -Clear }

    It 'the default path is the context TaxonomyDir (PackRoot + taxonomyDir), not the PackRoot: a bad file in the PackRoot is not scanned, and another taxonomyDir scans another folder' {
        $pack = script:New-Dir
        foreach ($sub in 'tax-a', 'tax-b') { New-Item -ItemType Directory -Path (Join-Path $pack $sub) | Out-Null }
        [System.IO.File]::WriteAllText((Join-Path $pack 'stray-bad.json'), '{"nodes":[{"node_id":"x"}]}')
        [System.IO.File]::WriteAllText((Join-Path $pack 'tax-a' 'a1.json'), '{"nodes":[{"id":"a-1"}]}')
        [System.IO.File]::WriteAllText((Join-Path $pack 'tax-b' 'b1.json'), '{"nodes":[{"id":"b-1"}]}')
        [System.IO.File]::WriteAllText((Join-Path $pack 'tax-b' 'b2.json'), '{"nodes":[{"id":"b-2"}]}')
        $ra = $null; $rb = $null
        foreach ($t in @(@('tax-a', [ref]$ra), @('tax-b', [ref]$rb))) {
            $m = script:Get-Pack; $m['topic']['taxonomyDir'] = $t[0]
            $t[1].Value = Test-RSTaxonomyDir -TopicContext (New-RSTopicContext -Manifest $m -DataRoot $pack -PackRoot $pack) -PassThru 6>$null
        }
        $ra.Directory | Should -Be (Join-Path $pack 'tax-a')
        $ra.FileCount | Should -Be 1
        $rb.Directory | Should -Be (Join-Path $pack 'tax-b')
        $rb.FileCount | Should -Be 2
        $ra.Ok | Should -BeTrue -Because 'stray-bad.json sits in the PackRoot, not in the taxonomy directory'
    }

    It 'a taxonomyDir outside the pack never becomes a context: the manifest check refuses it first (t/2130 slice b)' -ForEach @(
        @{ V = '/etc/tax' }, @{ V = 'C:/tax' }, @{ V = 'C:	ax' }, @{ V = '../x' }, @{ V = 'a/../../x' }, @{ V = 'a\b' }, @{ V = '..' }, @{ V = './x' }, @{ V = 'a//b' }, @{ V = 'a/b/' }, @{ V = "a/b`n" }, @{ V = 'a/b/c/d/e/f/g' }, @{ V = '-x' }, @{ V = 'a/-b' }, @{ V = 'con' }, @{ V = 'a/NUL.d' }, @{ V = 'a/com1' }
    ) {
        $m = script:Get-Pack; $m['topic']['taxonomyDir'] = $V
        foreach ($pr in @('C:/p', $null)) {
            $e = try { if ($pr) { $null = New-RSTopicContext -Manifest $m -DataRoot 'd' -PackRoot $pr } else { $null = New-RSTopicContext -Manifest $m -DataRoot 'd' }; $null } catch { $_ }
            $e | Should -Not -BeNullOrEmpty -Because "'$V' escapes or breaks the pack"
            $e.Exception.Message | Should -BeLike '*not a valid topic manifest*'
        }
    }

    It 'Resolve-RSPackRelativeDir itself still refuses what the schema would (defence in depth, for the ConflictsDir parameter): naming the value and the label' -ForEach @(
        @{ V = '/etc/tax' }, @{ V = 'C:/tax' }, @{ V = 'C:	ax' }, @{ V = '../x' }, @{ V = 'a/../../x' }, @{ V = 'a\b' }, @{ V = '..' }, @{ V = './x' }, @{ V = 'a//b' }, @{ V = 'a/b/' }, @{ V = "a/b`n" }, @{ V = 'a/b/c/d/e/f/g' },
        @{ V = '-x' }, @{ V = 'a/-b' }, @{ V = '-' }, @{ V = 'con' }, @{ V = 'a/NUL.d' }, @{ V = 'a/com1' }, @{ V = 'lpt9/x' }, @{ V = 'AUX' }
    ) {
        $e = InModuleScope RosettaStone -Parameters @{ V = $V } { param($V) try { $null = Resolve-RSPackRelativeDir -Value $V -PackRoot 'C:/p' -Label 'ConflictsDir' -Location 'T'; $null } catch { $_ } }
        $e | Should -Not -BeNullOrEmpty -Because "'$V'"
        $e.Exception.Message | Should -BeLike "*ConflictsDir '$V'*"
    }

    It 'Resolve-RSPackRelativeDir''s refusal states its goal and its two next steps' {
        $e = InModuleScope RosettaStone { try { $null = Resolve-RSPackRelativeDir -Value '../x' -PackRoot 'C:/p' -Label 'ConflictsDir' -Location 'Loc'; $null } catch { $_ } }
        $e.FullyQualifiedErrorId | Should -Be 'ActionableError'
        $e.Exception.Message | Should -BeLike '*Goal:     Build a topic context*'
        $e.Exception.Message | Should -BeLike '*Location: Loc*'
        $e.Exception.Message | Should -BeLike '*Name the directory relative to the pack root, for example taxonomy/Origin*'
        $e.Exception.Message | Should -BeLike '*Validate the manifest against taxonomy/schemas/topic.schema.json*'
    }

    It 'Resolve-RSPackRelativeDir applies the segment rules to EVERY segment, not only the last (Quality p/43#701)' -ForEach @(
        @{ V = '-x/y'; Why = 'a leading dash on the first segment' }
        @{ V = 'a/-x/y'; Why = 'a leading dash on a middle segment' }
        @{ V = ('a' * 61) + '/y'; Why = 'a 61-character first segment' }
        @{ V = 'y/' + ('a' * 61); Why = 'a 61-character last segment' }
        @{ V = 'y/' + ('a' * 61) + '/z'; Why = 'a 61-character middle segment' }
        @{ V = 'con/y'; Why = 'a device name as the first segment' }
    ) {
        $e = InModuleScope RosettaStone -Parameters @{ V = $V } { param($V) try { $null = Resolve-RSPackRelativeDir -Value $V -PackRoot 'C:/p' -Label 'L' -Location 'T'; $null } catch { $_ } }
        $e | Should -Not -BeNullOrEmpty -Because $Why
    }
    It 'Resolve-RSPackRelativeDir accepts a 60-character segment anywhere and six segments in all' {
        foreach ($v in (('a' * 60) + '/y'), ('y/' + ('a' * 60)), ('y/' + ('a' * 60) + '/z'), 'a/b/c/d/e/f') {
            $r = InModuleScope RosettaStone -Parameters @{ V = $v } { param($V) Resolve-RSPackRelativeDir -Value $V -PackRoot 'C:/p' -Label 'L' -Location 'T' }
            $r | Should -Be ([System.IO.Path]::Combine('C:/p', $v))
        }
    }

    It 'Resolve-RSPackRelativeDir accepts names the schema accepts, including a device-name prefix and a leading underscore' -ForEach @(
        @{ V = 'conflicts' }, @{ V = 'a_b/c-d/e' }, @{ V = '_x' }, @{ V = 'console/x' }, @{ V = 'com10' }, @{ V = 'a/b/c/d/e/f' }, @{ V = 'x-' }
    ) {
        $r = InModuleScope RosettaStone -Parameters @{ V = $V } { param($V) Resolve-RSPackRelativeDir -Value $V -PackRoot 'C:/p' -Label 'ConflictsDir' -Location 'T' }
        $r | Should -Be ([System.IO.Path]::Combine('C:/p', $V))
    }

    It 'a taxonomyDir the schema accepts is kept (nested, hyphen, underscore)' {
        $m = script:Get-Pack; $m['topic']['taxonomyDir'] = 'a_b/c-d/e'
        (New-RSTopicContext -Manifest $m -DataRoot 'd' -PackRoot 'C:/p').TaxonomyDir | Should -Be ([System.IO.Path]::Combine('C:/p', 'a_b/c-d/e'))
    }

    It 'the skip list and the embeddings- prefix are case-insensitive, as the old function was' {
        $d = script:New-Dir
        [System.IO.File]::WriteAllText((Join-Path $d 'EDGES.json'), '{"nodes":{}}')
        [System.IO.File]::WriteAllText((Join-Path $d 'Embeddings-x.json'), '{"nodes":{}}')
        [System.IO.File]::WriteAllText((Join-Path $d 'ok.json'), '{"nodes":[{"id":"o-1"}]}')
        $r = Test-RSTaxonomyDir -TopicContext (New-RSTopicContext -Manifest (script:Get-Pack) -DataRoot 'd') -Path $d -PassThru 6>$null
        $r.SkipCount | Should -Be 2
        $r.Ok | Should -BeTrue
    }

    It 'Details are in file-name order, not length or write order' {
        $d = script:New-Dir
        # different byte sizes in the opposite order of the names (zz smallest, a-long-name largest), so a size or write-order sort would differ
        [System.IO.File]::WriteAllText((Join-Path $d 'zz.json'), '{"nodes":[{"id":"x"}]}')
        [System.IO.File]::WriteAllText((Join-Path $d 'm.json'), '{"nodes":[{"id":"x"},{"id":"y"}]}')
        [System.IO.File]::WriteAllText((Join-Path $d 'a-long-name.json'), '{"nodes":[{"id":"x"},{"id":"y"},{"id":"z"},{"id":"w"}]}')
        $r = Test-RSTaxonomyDir -TopicContext (New-RSTopicContext -Manifest (script:Get-Pack) -DataRoot 'd') -Path $d -PassThru 6>$null
        @($r.Details | ForEach-Object File) | Should -Be @('a-long-name.json', 'm.json', 'zz.json')
    }

    It 'the loader script beside the RosettaStone folder decides the skip list (a SKIP_FILES entry that is not in the default list is skipped, and a default one is not)' {
        $base = script:New-Dir
        Copy-Item (Join-Path $PSScriptRoot '..' 'scripts' 'RosettaStone') (Join-Path $base 'RosettaStone') -Recurse
        # A package carries the topic schema inside the RosettaStone folder (Build-Module); this copy stands in for the package.
        New-Item -ItemType Directory -Path (Join-Path $base 'RosettaStone' 'schemas') -Force | Out-Null
        Copy-Item (Join-Path $PSScriptRoot '..' 'taxonomy' 'schemas' 'topic.schema.json') (Join-Path $base 'RosettaStone' 'schemas' 'topic.schema.json')
        [System.IO.File]::WriteAllText((Join-Path $base 'embed_taxonomy.py'), "SKIP_FILES = {`"only-here.json`"}`n")
        $d = script:New-Dir
        [System.IO.File]::WriteAllText((Join-Path $d 'only-here.json'), '{"nodes":[{"node_id":"x"}]}')
        [System.IO.File]::WriteAllText((Join-Path $d 'edges.json'), '{"nodes":[{"node_id":"x"}]}')
        $body = @'
Import-Module (Join-Path $env:RS_TEST_BASE 'RosettaStone' 'RosettaStone.psd1') -Force
$m = Get-Content -Raw $env:RS_TEST_PACK | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50
$r = Test-RSTaxonomyDir -TopicContext (New-RSTopicContext -Manifest $m -DataRoot 'd') -Path $env:RS_TEST_DIR -PassThru 6>$null 3>$null
[pscustomobject]@{ Skipped = @($r.Details | Where-Object Action -eq 'Skip' | ForEach-Object File); Problems = $r.Problems } | ConvertTo-Json -Compress
'@
        $env:RS_TEST_BASE = $base; $env:RS_TEST_DIR = $d; $env:RS_TEST_PACK = (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'ai-pack-topic.json')
        try { $out = & pwsh -NoProfile -NonInteractive -Command $body 2>&1 } finally { Remove-Item Env:RS_TEST_BASE, Env:RS_TEST_DIR, Env:RS_TEST_PACK -ErrorAction SilentlyContinue }
        $r = ($out | Select-Object -Last 1) | ConvertFrom-Json
        @($r.Skipped) | Should -Be @('only-here.json') -Because 'the parsed list has only-here.json; edges.json is in the default list but not in this parsed one'
        $r.Problems | Should -Be 1
    }

    It 'a context with no PackRoot (so no TaxonomyDir; a manifest that names none now gets the schema default, taxonomy, t/2220) and no -Path: the refusal gives the actionable text' {
        $m = script:Get-Pack; $m['topic'].Remove('taxonomyDir')
        $ctx = New-RSTopicContext -Manifest $m -DataRoot 'd'
        $ctx.TaxonomyDir | Should -Be ''
        $err = try { Test-RSTaxonomyDir -TopicContext $ctx } catch { $_ }
        $err.FullyQualifiedErrorId | Should -Be 'ActionableError'
        $err.Exception.Message | Should -BeLike '*Taxonomy directory not found:*'
        $err.Exception.Message | Should -BeLike '*Pass an explicit -Path to the taxonomy directory, or use a topic context whose manifest names one.*'
    }
}

Describe 'Test-RSTaxonomyDir golden report (CI mutation gate pins, t/2075 step 2)' -Tag 'unit' {
    BeforeAll {
        function script:Invoke-Golden([string]$Dir, [string]$ModuleParentDir) {
            $rs = Get-Module RosettaStone
            & $rs {
                param($D, $MP, $Ctx)
                $saved = $script:ModuleParent
                if ($MP) { $script:ModuleParent = $MP }
                $script:HostLog = [System.Collections.Generic.List[string]]::new()
                Mock Write-Host { $script:HostLog.Add("$($PesterBoundParameters['Object'])|$($PesterBoundParameters['ForegroundColor'])") }
                $w = $null
                try { $r = Test-RSTaxonomyDir -TopicContext $Ctx -Path $D -PassThru -WarningVariable w -WarningAction SilentlyContinue }
                finally { $script:ModuleParent = $saved }
                @{ Result = $r; Host = @($script:HostLog); Warn = @($w | ForEach-Object { "$_" }) }
            } $Dir $ModuleParentDir (New-RSTopicContext -Manifest (script:Get-Pack) -DataRoot 'd')
        }
    }

    It 'classifies every kind of file, and the report text, colours and counts are exact' {
        $d = script:New-Dir
        $w = { param($n, $t) [System.IO.File]::WriteAllText((Join-Path $d $n), $t) }
        & $w 'agood.json' '{"nodes":[{"id":"a-1"},{"id":"a-2"}]}'
        & $w 'bbad.json' '{ "nodes": '
        & $w 'cnone.json' '{"x":1}'
        & $w 'ddict.json' '{"nodes":{"k":1}}'
        & $w 'enoid.json' '{"nodes":[{"nid":1},{"x":1},7]}'
        & $w 'fnoidplain.json' '{"nodes":[{"x":1}]}'
        & $w 'edges.json' '{}'
        & $w 'embeddings-ix.json' '{}'
        $empty = script:New-Dir
        $g = script:Invoke-Golden $d $empty
        $r = $g.Result
        $r.Ok | Should -BeFalse
        $r.FileCount | Should -Be 8
        $r.IngestCount | Should -Be 6
        $r.SkipCount | Should -Be 2
        $r.Problems | Should -Be 4
        $r.Directory | Should -Be $d
        $r.TopicId | Should -Be 'ai-policy'
        $by = @{}; foreach ($x in $r.Details) { $by[$x.File] = $x }
        @($r.Details | ForEach-Object File) | Should -Be @('agood.json', 'bbad.json', 'cnone.json', 'ddict.json', 'edges.json', 'embeddings-ix.json', 'enoid.json', 'fnoidplain.json')
        $by['agood.json'] | ForEach-Object { $_.Action | Should -Be 'Ingest'; $_.Severity | Should -Be 'Ok'; $_.NodeCount | Should -Be 2; $_.Reason | Should -Be 'valid POV nodes' }
        $by['bbad.json'] | ForEach-Object { $_.Action | Should -Be 'Ingest'; $_.Severity | Should -Be 'Error'; $_.NodeCount | Should -BeNullOrEmpty; $_.Reason | Should -BeLike 'invalid JSON: *' }
        $by['cnone.json'] | ForEach-Object { $_.Action | Should -Be 'Ingest'; $_.Severity | Should -Be 'Warning'; $_.NodeCount | Should -Be 0; $_.Reason | Should -Be "no 'nodes' array (ingested but contributes 0 nodes)" }
        $by['ddict.json'] | ForEach-Object { $_.Action | Should -Be 'Ingest'; $_.Severity | Should -Be 'Error'; $_.NodeCount | Should -BeNullOrEmpty; $_.Reason | Should -Be "'nodes' is an object, not an array of node dicts" }
        $by['enoid.json'] | ForEach-Object { $_.Action | Should -Be 'Ingest'; $_.Severity | Should -Be 'Error'; $_.NodeCount | Should -Be 3; $_.Reason | Should -Be "3 of 3 'nodes' entries lack an 'id' field (entries carry 'nid' instead of 'id') $([char]0x2014) this crashes the embedding run" }
        $by['fnoidplain.json'] | ForEach-Object { $_.Reason | Should -Be "1 of 1 'nodes' entries lack an 'id' field $([char]0x2014) this crashes the embedding run" }
        $by['edges.json'] | ForEach-Object { $_.Action | Should -Be 'Skip'; $_.Severity | Should -Be 'Info'; $_.NodeCount | Should -BeNullOrEmpty; $_.Reason | Should -Be 'in SKIP_FILES' }
        $by['embeddings-ix.json'] | ForEach-Object { $_.Action | Should -Be 'Skip'; $_.Severity | Should -Be 'Info'; $_.Reason | Should -Be "embedding-index artifact ('embeddings-*')" }
        $h = $g.Host
        $h[0] | Should -Be '|'
        $h[1] | Should -Be '=== Taxonomy Directory Pre-Validation ===|Cyan'
        $h[2] | Should -Be "  Directory:   $d|White"
        $h[3] | Should -Be '  JSON files:  8|White'
        $h[4] | Should -Be '  Would ingest: 6    Would skip: 2|White'
        $h[5] | Should -Be '  Problems:    4|Red'
        $h[6] | Should -Be '|'
        $h[7] | Should -Be '  [INGEST] agood.json: valid POV nodes|Green'
        $h[8] | Should -Match ('^' + [regex]::Escape('  [INGEST] bbad.json: invalid JSON: ') + '.*\|Red$')
        $h[9] | Should -Be "  [INGEST] cnone.json: no 'nodes' array (ingested but contributes 0 nodes)|Yellow"
        $h[10] | Should -Be "  [INGEST] ddict.json: 'nodes' is an object, not an array of node dicts|Red"
        $h[11] | Should -Be '  [SKIP  ] edges.json: in SKIP_FILES|DarkGray'
        $h[12] | Should -Be "  [SKIP  ] embeddings-ix.json: embedding-index artifact ('embeddings-*')|DarkGray"
        $h[13] | Should -Match ('^' + [regex]::Escape('  [INGEST] enoid.json: 3 of 3') + '.*\|Red$')
        $h[14] | Should -Match ('^' + [regex]::Escape('  [INGEST] fnoidplain.json: 1 of 1') + '.*\|Red$')
        $h[15] | Should -Be '|'
        $h[16] | Should -Be "  4 file(s) would crash or degrade the embedding run. Fix or add to SKIP_FILES in embed_taxonomy.py before embedding.|Red"
        $h[17] | Should -Be '|'
        $h.Count | Should -Be 18
    }

    It 'a clean directory: Ok, the green summary, and the safe-to-run line' {
        $d = script:New-Dir
        [System.IO.File]::WriteAllText((Join-Path $d 'a.json'), '{"nodes":[{"id":"a-1"}]}')
        $g = script:Invoke-Golden $d (script:New-Dir)
        $g.Result.Ok | Should -BeTrue
        $g.Result.Problems | Should -Be 0
        $g.Host[5] | Should -Be '  Problems:    0|Green'
        $g.Host[7] | Should -Be '  [INGEST] a.json: valid POV nodes|Green'
        $g.Host[9] | Should -Be "  No ingest-blocking problems found $([char]0x2014) safe to run Update-TaxEmbeddings.|Green"
    }

    It 'no loader script: warns once, names the path, and skips exactly the six built-in names' {
        $d = script:New-Dir
        $names = 'embeddings.json', 'edges.json', 'policy_actions.json', 'lineage_categories.json', '_archived_edges.json', 'interpretation_embeddings.json', 'other.json'
        foreach ($n in $names) { [System.IO.File]::WriteAllText((Join-Path $d $n), '{"nodes":[{"id":"x"}]}') }
        $mp = script:New-Dir
        $g = script:Invoke-Golden $d $mp
        $g.Result.SkipCount | Should -Be 6
        $g.Result.IngestCount | Should -Be 1
        @($g.Result.Details | Where-Object Action -eq 'Skip' | ForEach-Object File | Sort-Object) | Should -Be @('_archived_edges.json', 'edges.json', 'embeddings.json', 'interpretation_embeddings.json', 'lineage_categories.json', 'policy_actions.json')
        $g.Warn.Count | Should -Be 1
        $g.Warn[0] | Should -Be "Test-RSTaxonomyDir: could not parse SKIP_FILES from '$(Join-Path $mp 'embed_taxonomy.py')' $([char]0x2014) using the built-in default. If the loader's skip list has changed, results may be stale."
    }

    It 'a parsed loader skip list replaces the built-in one (an EMPTY set falls back to it)' {
        $d = script:New-Dir
        foreach ($n in 'only.json', 'edges.json') { [System.IO.File]::WriteAllText((Join-Path $d $n), '{"nodes":[{"id":"x"}]}') }
        $mp = script:New-Dir
        [System.IO.File]::WriteAllText((Join-Path $mp 'embed_taxonomy.py'), "SKIP_FILES = {`"only.json`"}`n")
        $g = script:Invoke-Golden $d $mp
        $g.Warn.Count | Should -Be 0
        @($g.Result.Details | Where-Object Action -eq 'Skip' | ForEach-Object File) | Should -Be @('only.json')
        $mp2 = script:New-Dir
        [System.IO.File]::WriteAllText((Join-Path $mp2 'embed_taxonomy.py'), "SKIP_FILES = {x}`n")
        $g2 = script:Invoke-Golden $d $mp2
        $g2.Warn.Count | Should -Be 1
        @($g2.Result.Details | Where-Object Action -eq 'Skip' | ForEach-Object File) | Should -Be @('edges.json')
    }
}
