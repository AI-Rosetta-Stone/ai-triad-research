# Tag: ingestion (t/1265)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    The file Export-ClaimSegmentStore writes (t/1265 follow-up, Quality p/43#342, TL p/37#668): raw bytes have no BOM,
    LF-only line endings and exactly one trailing newline, and the file round-trips through ConvertFrom-Json.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
}

Describe 'Export-ClaimSegmentStore output file' -Tag 'ingestion' {
    BeforeAll {
        $script:Src = Join-Path $TestDrive 'sources'
        $script:Out = Join-Path $TestDrive 'out'
        $doc = Join-Path $script:Src 'doc-one'
        New-Item -ItemType Directory -Force -Path $doc | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $doc ('snap' + 'shot.md')), "# Heading`r`n`r`nFirst sentence here. Second sentence follows.`r`n`r`nA third paragraph.`r`n")
        [System.IO.File]::WriteAllText((Join-Path $doc 'metadata.json'), '{"title":"A Title","source_type":"pdf"}')
        $script:Store = Export-ClaimSegmentStore -DocId 'doc-one' -OutDir $script:Out -SourcesDir $script:Src -PassThru
        $script:Path = Join-Path (Join-Path $script:Out 'doc-one') ($script:Store.parse_version + '.json')
        $script:Bytes = [System.IO.File]::ReadAllBytes($script:Path)
    }
    It 'writes <parse_version>.json under OutDir/<doc>' {
        Test-Path -LiteralPath $script:Path -PathType Leaf | Should -BeTrue
    }
    It 'has no byte order mark' {
        ($script:Bytes.Length -ge 3 -and $script:Bytes[0] -eq 0xEF -and $script:Bytes[1] -eq 0xBB -and $script:Bytes[2] -eq 0xBF) | Should -BeFalse
    }
    It 'has LF-only line endings' {
        @($script:Bytes | Where-Object { $_ -eq 13 }).Count | Should -Be 0
    }
    It 'ends with exactly one trailing newline' {
        $script:Bytes[-1] | Should -Be 10
        $script:Bytes[-2] | Should -Not -Be 10
    }
    It 'writes canonical.txt whose bytes hash to canonical_sha256, and every segment indexes it (t/1412)' {
        $cp = Join-Path (Join-Path $script:Out 'doc-one') 'canonical.txt'
        $cb = [System.IO.File]::ReadAllBytes($cp)
        (-join ([System.Security.Cryptography.SHA256]::HashData($cb) | ForEach-Object { $_.ToString('x2') })) | Should -Be $script:Store.canonical_sha256
        $canon = [System.Text.Encoding]::UTF8.GetString($cb)
        $back = [System.Text.Encoding]::UTF8.GetString($script:Bytes) | ConvertFrom-Json
        $back.PSObject.Properties['canonical_text'] | Should -BeNullOrEmpty
        $back.canonical_sha256 | Should -Be $script:Store.canonical_sha256
        foreach ($g in $back.segments) { $canon.Substring($g.start, $g.end - $g.start) | Should -BeExactly $g.text }
    }
    It 'round-trips through ConvertFrom-Json to the same store' {
        $back = [System.Text.Encoding]::UTF8.GetString($script:Bytes) | ConvertFrom-Json
        $back.parse_version | Should -Be $script:Store.parse_version
        @($back.segments).Count | Should -Be @($script:Store.segments).Count
    }
}

Describe 'Export-ClaimSegmentStore refuses an -OutDir inside the data root (t/2040, TL ruling t/2040#3)' -Tag 'ingestion' {
    BeforeAll {
        $script:Src = Join-Path $TestDrive 'sources2'
        $doc = Join-Path $script:Src 'doc-one'
        New-Item -ItemType Directory -Force -Path $doc | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $doc ('snap' + 'shot.md')), "# Heading`r`n`r`nFirst sentence here. Second sentence follows.`r`n")
        [System.IO.File]::WriteAllText((Join-Path $doc 'metadata.json'), '{"title":"A Title","source_type":"pdf"}')
        $script:DataRoot = Join-Path $TestDrive 'data'
        New-Item -ItemType Directory -Force -Path $script:DataRoot | Out-Null
        $script:SavedRoot = $env:AI_TRIAD_DATA_ROOT
        $env:AI_TRIAD_DATA_ROOT = $script:DataRoot
    }
    AfterAll { $env:AI_TRIAD_DATA_ROOT = $script:SavedRoot }

    It 'refuses an -OutDir inside the data root, names the root, and writes nothing' {
        $out = Join-Path $script:DataRoot 'segments'
        $err = try { Export-ClaimSegmentStore -DocId 'doc-one' -OutDir $out -SourcesDir $script:Src; $null } catch { $_ }
        $err | Should -Not -BeNullOrEmpty
        $err.Exception.Message | Should -BeLike "*$($script:DataRoot)*"
        $err.Exception.Message | Should -BeLike '*outside the data root*'
        Test-Path -LiteralPath $out | Should -BeFalse
    }
    It 'refuses an -OutDir equal to the data root (also with a trailing slash and a different case)' {
        foreach ($o in $script:DataRoot, ($script:DataRoot + [System.IO.Path]::DirectorySeparatorChar)) {
            { Export-ClaimSegmentStore -DocId 'doc-one' -OutDir $o -SourcesDir $script:Src } | Should -Throw '*is inside the data root*'
        }
        if ($IsWindows) { { Export-ClaimSegmentStore -DocId 'doc-one' -OutDir $script:DataRoot.ToUpperInvariant() -SourcesDir $script:Src } | Should -Throw '*is inside the data root*' }
    }
    It 'refuses a path that reaches the data root through ..' {
        $out = Join-Path (Join-Path $TestDrive 'elsewhere') '..' 'data' 'x'
        { Export-ClaimSegmentStore -DocId 'doc-one' -OutDir $out -SourcesDir $script:Src } | Should -Throw '*is inside the data root*'
    }
    It 'allows an -OutDir outside the data root, including a sibling that only shares the name prefix' {
        foreach ($name in 'out-elsewhere', 'data-other') {
            $out = Join-Path $TestDrive $name
            $s = Export-ClaimSegmentStore -DocId 'doc-one' -OutDir $out -SourcesDir $script:Src -PassThru
            Test-Path -LiteralPath (Join-Path (Join-Path $out 'doc-one') 'canonical.txt') | Should -BeTrue -Because $name
        }
    }
}
