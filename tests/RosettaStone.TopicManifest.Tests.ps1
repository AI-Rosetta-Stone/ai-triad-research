# Tag: unit (t/2130 slice a)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Test-RSTopicManifest in a clean session with RosettaStone ALONE (AITriad is never imported), against the shared vectors by issue CODE only.
#>

BeforeDiscovery {
    $Path = Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'topic-manifest-cases.json'
    $script:Cases = @((Get-Content -Raw -LiteralPath $Path -Encoding UTF8 | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50)['cases'] |
            ForEach-Object { @{ Case = $_; Name = $_['name'] } })
}

BeforeAll {
    Remove-Module AITriad -Force -ErrorAction SilentlyContinue
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'RosettaStone' 'RosettaStone.psd1') -Force
    $script:Builtin = Join-Path $PSScriptRoot '..' 'lib' 'topic' 'builtin-ai-manifest.json'
}

Describe 'Test-RSTopicManifest against the shared vectors (RosettaStone alone)' -Tag 'unit' {
    It 'AITriad is not loaded' {
        Get-Module AITriad | Should -BeNullOrEmpty
    }

    It '<Name>' -ForEach $script:Cases {
        $R = Test-RSTopicManifest -Manifest $Case['manifest']
        if ($Case['valid']) {
            $R.Ok | Should -BeTrue -Because (($R.Issues | ForEach-Object { "$($_.Code) $($_.Path) $($_.Message)" }) -join '; ')
            $R.Issues.Count | Should -Be 0
            $R.Manifest | Should -Not -BeNullOrEmpty
        } else {
            $R.Ok | Should -BeFalse
            $R.Manifest | Should -BeNullOrEmpty
            $R.Issues[0].Code | Should -Be $Case['errorCode']
        }
    }

    It 'the built-in AI manifest is valid and the returned Manifest is a copy, not the input' {
        $M = Get-Content -Raw -LiteralPath $script:Builtin | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50
        $R = Test-RSTopicManifest -Manifest $M
        $R.Ok | Should -BeTrue
        $R.Manifest['topic']['id'] = 'edited'
        $M['topic']['id'] | Should -Not -Be 'edited'
    }
}

Describe 'Test-RSTopicManifest fails closed on a schema it cannot use' -Tag 'unit' {
    BeforeAll {
        $script:Dir = Join-Path ([System.IO.Path]::GetTempPath()) "rs-schema-$([guid]::NewGuid().ToString('N'))"
        New-Item -ItemType Directory -Path $script:Dir | Out-Null
        $script:Good = Get-Content -Raw -LiteralPath $script:Builtin | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50
    }
    AfterAll { Remove-Item -LiteralPath $script:Dir -Recurse -Force -ErrorAction SilentlyContinue }

    It 'refuses a missing schema file as an install defect (install_file_missing), never a pass' {
        $Err = $null
        try { Test-RSTopicManifest -Manifest $script:Good -SchemaPath (Join-Path $script:Dir 'absent.json') } catch { $Err = $_ }
        $Err | Should -Not -BeNullOrEmpty
        $Err.Exception.Data['TopicCode'] | Should -Be 'install_file_missing'
        $Err.Exception.Message | Should -BeLike '*Goal:*Error:*Location:*Resolve:*'
    }

    It 'refuses a schema that is not JSON (schema_unloadable); Test-Json alone would have returned $true' {
        $Bad = Join-Path $script:Dir 'notjson.json'
        Set-Content -LiteralPath $Bad -Value '{ this is not json'
        $Err = $null
        try { Test-RSTopicManifest -Manifest $script:Good -SchemaPath $Bad } catch { $Err = $_ }
        $Err | Should -Not -BeNullOrEmpty
        $Err.Exception.Data['TopicCode'] | Should -Be 'schema_unloadable'
    }

    It 'refuses a schema that does not compile (bogus type) and one with an unresolved $ref' {
        $Bogus = Join-Path $script:Dir 'bogus.json'
        Set-Content -LiteralPath $Bogus -Value '{"type":"bogus"}'
        $Ref = Join-Path $script:Dir 'ref.json'
        Set-Content -LiteralPath $Ref -Value '{"$schema":"https://json-schema.org/draft/2020-12/schema","$ref":"#/$defs/nope"}'
        foreach ($File in $Bogus, $Ref) {
            $Err = $null
            try { Test-RSTopicManifest -Manifest $script:Good -SchemaPath $File } catch { $Err = $_ }
            $Err | Should -Not -BeNullOrEmpty -Because $File
            $Err.Exception.Data['TopicCode'] | Should -Be 'schema_unloadable'
        }
    }
}

Describe 'RosettaStone declares the minimum PowerShell the 2020-12 schema needs' -Tag 'unit' {
    It 'the psd1 requires 7.4 or later (Test-Json reads draft 2020-12 from 7.4)' {
        $Data = Import-PowerShellDataFile (Join-Path $PSScriptRoot '..' 'scripts' 'RosettaStone' 'RosettaStone.psd1')
        [version]$Data.PowerShellVersion | Should -BeGreaterOrEqual ([version]'7.4')
    }
}
