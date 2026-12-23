# Tag: unit (t/2124: the built package imports and its manifest reader finds its files)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Build-Module.ps1 bundles the RosettaStone folder and the two files the topic manifest reader needs (lib/topic/builtin-ai-manifest.json,
    taxonomy/schemas/topic.schema.json), and the built package imports in a clean session and runs a wrapped command (t/2124, PA t/2075#8).
    A missing install file is reported as an install problem, never as "topic.json is invalid".
#>

BeforeAll {
    $script:Repo = Join-Path $PSScriptRoot '..'
    $script:Out = Join-Path ([System.IO.Path]::GetTempPath()) "pkgbuild-$([guid]::NewGuid().ToString('N').Substring(0,8))"
    $null = & pwsh -NoProfile -NonInteractive -File (Join-Path $script:Repo 'scripts' 'Build-Module.ps1') -OutputDir $script:Out -Clean 2>&1
    $script:Pkg = Join-Path $script:Out 'AITriad'
}

AfterAll { Remove-Item -LiteralPath $script:Out -Recurse -Force -ErrorAction SilentlyContinue }

Describe 'Build-Module package (t/2124)' -Tag 'unit' {
    It 'bundles RosettaStone and the topic reader''s two files' {
        (Join-Path $script:Pkg 'Private' 'AITriadCampValues.cs') | Should -Exist -Because 'the camp ValidateSet generator is compiled from this file at import (t/1973 slice 4)'
        foreach ($rel in 'RosettaStone/RosettaStone.psd1', 'RosettaStone/RosettaStone.psm1', 'RosettaStone/Public/New-RSTopicContext.ps1', 'lib/topic/builtin-ai-manifest.json', 'taxonomy/schemas/topic.schema.json', 'AITriad.psd1', 'RosettaStone/tools/canonical-json.mjs', 'RosettaStone/Public/RSCampDocument.ps1', 'scripts/json-canonical.mjs', 'lib/data-formats/file-writers.json') {
            Test-Path -LiteralPath (Join-Path $script:Pkg $rel) | Should -BeTrue -Because $rel
        }
    }

    It 'a clean session imports the BUILT package, loads RosettaStone, and runs a wrapped command and a manifest read' {
        $data = Join-Path $script:Out 'data'
        New-Item -ItemType Directory -Path (Join-Path $data 'taxonomy' 'Origin') -Force | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $data 'taxonomy' 'Origin' 'a.json'), '{"nodes":[{"id":"x-1"}]}')
        $body = @'
$ErrorActionPreference = 'Stop'
$env:AI_TRIAD_DATA_ROOT = $env:PKG_TEST_DATA
Import-Module (Join-Path $env:PKG_TEST_PKG 'AITriad.psd1') -Force -WarningAction SilentlyContinue
$r = Test-TaxonomyDir -PassThru 3>$null 6>$null
$t = & (Get-Module AITriad) { (Get-AITriadTopicContext 3>$null).TopicId }
$camps = (@((Get-Command Get-Summary).Parameters['Pov'].Attributes | Where-Object { $_ -is [System.Management.Automation.ValidateSetAttribute] })[0].ValidValues) -join ','
$bound = & { param([ValidateSet([AITriadCampValues])][string]$X) $X } 'skeptic'
[pscustomobject]@{ Ok = $r.Ok; Ingest = $r.IngestCount; Topic = $t; RS = [bool](Get-Module RosettaStone); Camps = $camps; Bound = $bound } | ConvertTo-Json -Compress
'@
        $env:PKG_TEST_PKG = $script:Pkg; $env:PKG_TEST_DATA = $data
        try { $out = & pwsh -NoProfile -NonInteractive -Command $body 2>&1 } finally { Remove-Item Env:PKG_TEST_PKG, Env:PKG_TEST_DATA -ErrorAction SilentlyContinue }
        $r = ($out | Select-Object -Last 1) | ConvertFrom-Json
        $r.Ok | Should -BeTrue
        $r.Ingest | Should -Be 1
        $r.Topic | Should -Be 'ai-policy'
        $r.RS | Should -BeTrue
        $r.Camps | Should -Be 'accelerationist,safetyist,skeptic' -Because 'the built package carries the compiled camp generator and a camp parameter binds (t/1973 slice 4, PA t/1973#22)'
        $r.Bound | Should -Be 'skeptic'
    }
}

Describe 'a missing install file is an install problem, not a pack problem (t/2124)' -Tag 'unit' {
    BeforeAll { Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue }

    It 'a missing topic schema is refused with an install message and is NOT turned into "topic.json is invalid"' {
        $root = Join-Path ([System.IO.Path]::GetTempPath()) "nosch-$([guid]::NewGuid().ToString('N').Substring(0,8))"
        New-Item -ItemType Directory -Path $root | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $root 'topic.json'), '{"packFormat":1}')
        $err = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            $script:TopicManifestReadCache = @{}; $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new()
            Mock Get-TopicSchemaPath { Join-Path $R 'no-such-schema.json' }
            try { $null = Get-AITriadTopicManifestForRead -DataRoot $R 3>$null; $null } catch { $_ }
        }
        $err | Should -Not -BeNullOrEmpty -Because 'the read must not hide an install defect behind the built-in manifest'
        $err.Exception.Message | Should -BeLike '*topic schema file is missing from this installation*This is not a problem with topic.json*'
        $err.Exception.Message | Should -Not -BeLike '*is invalid*'
    }

    It 'an unusable topic schema is refused on a read AND on a write, never softened into "topic.json is invalid" (t/2130, PA p/474#69)' {
        $root = Join-Path ([System.IO.Path]::GetTempPath()) "badsch-$([guid]::NewGuid().ToString('N').Substring(0,8))"
        New-Item -ItemType Directory -Path $root | Out-Null
        $manifest = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '..' 'lib' 'topic' 'builtin-ai-manifest.json')
        [System.IO.File]::WriteAllText((Join-Path $root 'topic.json'), $manifest)
        $bad = Join-Path $root 'bogus.schema.json'
        [System.IO.File]::WriteAllText($bad, '{"type":"bogus"}')
        $errs = InModuleScope AITriad -Parameters @{ R = $root; B = $bad } {
            param($R, $B)
            $script:TopicManifestReadCache = @{}; $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new()
            Mock Get-TopicSchemaPath { $B }
            $read = try { $null = Get-AITriadTopicManifestForRead -DataRoot $R 3>$null; $null } catch { $_ }
            $write = try { $null = Get-TopicPovFileMap -DataRoot $R 3>$null; $null } catch { $_ }
            @($read, $write)
        }
        foreach ($e in $errs) {
            $e | Should -Not -BeNullOrEmpty
            $e.Exception.Data['TopicCode'] | Should -Be 'schema_unloadable'
            $e.Exception.Message | Should -BeLike '*This is not a problem with topic.json*'
            $e.Exception.Message | Should -Not -BeLike '*Fix topic.json*'
        }
    }

    It 'a missing built-in manifest is refused as an install problem too' {
        $root = Join-Path ([System.IO.Path]::GetTempPath()) "nobi-$([guid]::NewGuid().ToString('N').Substring(0,8))"
        New-Item -ItemType Directory -Path $root | Out-Null
        $err = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            $script:TopicManifestReadCache = @{}
            $saved = $script:RepoRoot; $script:RepoRoot = $R
            try { $null = Get-AITriadTopicManifestForRead -DataRoot $R 3>$null; $null } catch { $_ } finally { $script:RepoRoot = $saved }
        }
        $err | Should -Not -BeNullOrEmpty
        $err.Exception.Message | Should -BeLike '*builtin-ai-manifest.json not found*'
    }
}
