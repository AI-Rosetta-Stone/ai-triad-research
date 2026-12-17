# Tag: taxonomy (t/1973 slice 25)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Get-TaxonomySnapshot reads the REMOTE repo's topic.json at the same ref as the files (PA ruling t/1973#47 item 3): a valid manifest names the camp files fetched and
    required; a ref with none gets the built-in AI manifest and one WARN naming the ref; an invalid manifest or a non-404 failure is refused.
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    $script:PackJson = Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'ai-pack-topic.json')
    function script:New-RenamedPackJson {
        $m = $script:PackJson | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50
        $files = @('red-file.json', 'blue-file.json', 'green-file.json')
        for ($i = 0; $i -lt 3; $i++) { $m['camps'][$i]['taxonomyFile'] = $files[$i] }
        $m | ConvertTo-Json -Depth 50
    }
    $script:RenamedJson = script:New-RenamedPackJson
}

AfterAll {
    Remove-Module AITriad -Force -ErrorAction SilentlyContinue
    Exit-IsolatedDataRoot
}

Describe 'Get-TaxonomySnapshot reads the remote topic.json (t/1973 slice 25)' -Tag 'taxonomy' {
    BeforeEach {
        $script:Out = Join-Path ([System.IO.Path]::GetTempPath()) "taxsnap-t2-$(Get-Random)"
        $script:Requested = [System.Collections.Generic.List[string]]::new()
        Mock Invoke-GitHubApi -ModuleName AITriad { [pscustomobject]@{ sha = 'abc123' } }
    }
    AfterEach { if (Test-Path $script:Out) { Remove-Item -Recurse -Force $script:Out -ErrorAction SilentlyContinue } }

    It 'a ref whose topic.json is valid and names other camp files: those files are fetched and required, the literal names are not' {
        $json = $script:RenamedJson
        Mock Invoke-WebRequest -ModuleName AITriad {
            param($Uri, $OutFile)
            $script:Requested.Add([string]$Uri)
            if ($Uri -match 'topic\.json$') { Set-Content -LiteralPath $OutFile -Value $json -Encoding utf8NoBOM } else { Set-Content -LiteralPath $OutFile -Value '{"ok":true}' -Encoding utf8NoBOM }
            [pscustomobject]@{ StatusCode = 200 }
        }
        $r = Get-TaxonomySnapshot -OutputPath $script:Out -Branch 'topic-ref' 3>$null
        $r.Valid | Should -BeTrue
        (Get-Content -Raw $r.SnapshotMetaPath | ConvertFrom-Json).topic | Should -BeExactly 'remote'
        $names = @($script:Requested | ForEach-Object { ($_ -split '/')[-1] })
        $names | Should -Contain 'red-file.json'
        $names | Should -Contain 'situations.json'
        $names | Should -Not -Contain 'accelerationist.json'
        (Join-Path $script:Out 'topic.json') | Should -Exist
        ($script:Requested | Where-Object { $_ -match 'topic\.json$' }) | Should -BeLike '*/topic-ref/topic.json' -Because 'the manifest is read at the SAME ref as the files'
    }

    It 'a required camp file that fails to download makes the snapshot invalid, named by the remote''s file name' {
        $json = $script:RenamedJson
        Mock Invoke-WebRequest -ModuleName AITriad {
            param($Uri, $OutFile)
            if ($Uri -match 'blue-file\.json$') { throw [System.Net.WebException]::new('404 not found') }
            if ($Uri -match 'topic\.json$') { Set-Content -LiteralPath $OutFile -Value $json -Encoding utf8NoBOM } else { Set-Content -LiteralPath $OutFile -Value '{"ok":true}' -Encoding utf8NoBOM }
            [pscustomobject]@{ StatusCode = 200 }
        }
        $r = Get-TaxonomySnapshot -OutputPath $script:Out 3>$null
        $r.Valid | Should -BeFalse
        @($r.MissingRequired) | Should -Contain 'blue-file.json'
    }

    It 'a ref with NO topic.json: the built-in AI camp files, ONE warning that names the repo and the ref, no topic.json written' {
        Mock Invoke-WebRequest -ModuleName AITriad {
            param($Uri, $OutFile)
            if ($Uri -match 'topic\.json$') { throw [System.Net.WebException]::new('404 not found') }
            Set-Content -LiteralPath $OutFile -Value '{"ok":true}' -Encoding utf8NoBOM
            [pscustomobject]@{ StatusCode = 200 }
        }
        $w = @()
        $r = Get-TaxonomySnapshot -OutputPath $script:Out -Repo 'Org/some-data' -Branch 'old-ref' -WarningVariable w -WarningAction SilentlyContinue
        $r.Valid | Should -BeTrue
        @($w | Where-Object { "$_" -match 'no topic\.json' }).Count | Should -Be 1
        (@($w | Where-Object { "$_" -match 'no topic\.json' })[0]) | Should -Match 'Org/some-data@old-ref'
        (Get-Content -Raw $r.SnapshotMetaPath | ConvertFrom-Json).topic | Should -BeExactly 'built-in'
        (Join-Path $script:Out 'topic.json') | Should -Not -Exist
        @($r.Files | Where-Object { $_.Url -match 'accelerationist\.json$' }).Count | Should -Be 1
    }

    It 'an invalid remote topic.json is refused, not replaced by the built-in manifest' {
        Mock Invoke-WebRequest -ModuleName AITriad {
            param($Uri, $OutFile)
            if ($Uri -match 'topic\.json$') { Set-Content -LiteralPath $OutFile -Value '{"packFormat": 1, "camps": "nope"}' -Encoding utf8NoBOM } else { Set-Content -LiteralPath $OutFile -Value '{"ok":true}' -Encoding utf8NoBOM }
            [pscustomobject]@{ StatusCode = 200 }
        }
        { Get-TaxonomySnapshot -OutputPath $script:Out 3>$null } | Should -Throw
    }

    It 'a failure that is not a 404 (here a timeout) is refused: it is not evidence that there is no manifest' {
        Mock Invoke-WebRequest -ModuleName AITriad {
            param($Uri, $OutFile)
            if ($Uri -match 'topic\.json$') { throw [System.TimeoutException]::new('the request timed out') }
            Set-Content -LiteralPath $OutFile -Value '{"ok":true}' -Encoding utf8NoBOM
            [pscustomobject]@{ StatusCode = 200 }
        }
        { Get-TaxonomySnapshot -OutputPath $script:Out 3>$null } | Should -Throw '*timed out*'
    }
}
