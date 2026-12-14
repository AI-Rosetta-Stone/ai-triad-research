# Tag: unit (t/1961)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    The PowerShell topic manifest reader, pinned by the shared vectors
    (lib/topic/__fixtures__/topic-manifest-cases.json) that the TypeScript reader also runs.
#>

BeforeDiscovery {
    $Path = Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'topic-manifest-cases.json'
    $script:Cases = @((Get-Content -Raw -LiteralPath $Path -Encoding UTF8 | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50)['cases'] |
            ForEach-Object { @{ Case = $_; Name = $_['name'] } })
}

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
}

Describe 'Test-TopicManifest against the shared vectors' -Tag 'unit' {
    It '<Name>' -ForEach $script:Cases {
        $Issues = @(InModuleScope AITriad -Parameters @{ M = $Case['manifest'] } { param($M) Test-TopicManifest -Manifest $M })
        if ($Case['valid']) {
            $Issues.Count | Should -Be 0 -Because (($Issues | ForEach-Object { "$($_.Code) $($_.Path) $($_.Message)" }) -join '; ')
        } else {
            $Issues.Count | Should -BeGreaterThan 0
            $Issues[0].Code | Should -Be $Case['errorCode']
        }
    }
}

Describe 'Read-TopicManifest and the AI fallback' -Tag 'unit' {
    BeforeAll {
        $script:Dir = Join-Path ([System.IO.Path]::GetTempPath()) "topic-$([guid]::NewGuid().ToString('N').Substring(0,8))"
        New-Item -ItemType Directory -Path $script:Dir | Out-Null
        $Cases = (Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'topic-manifest-cases.json') | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50)['cases']
        $script:Valid = ($Cases | Where-Object { $_['name'] -eq 'the AI pack as it stands' })['manifest']
        function script:Get-Code($Block) { try { & $Block; $null } catch { $_.Exception.Data['TopicCode'] } }
    }
    AfterAll { Remove-Item -LiteralPath $script:Dir -Recurse -Force -ErrorAction SilentlyContinue }

    It 'reads a valid AI manifest' {
        $P = Join-Path $script:Dir 'ok.json'
        ConvertTo-Json -InputObject $script:Valid -Depth 50 | Set-Content -LiteralPath $P -Encoding utf8
        $M = InModuleScope AITriad -Parameters @{ P = $P } { param($P) Read-TopicManifest -Path $P }
        $M['topic']['id'] | Should -Be 'ai-policy'
        @($M['camps']).Count | Should -Be 3
    }
    It 'refuses a missing file with an ActionableError' {
        $c = Get-Code { InModuleScope AITriad -Parameters @{ P = (Join-Path $script:Dir 'nope.json') } { param($P) Read-TopicManifest -Path $P } }
        $c | Should -Be 'manifest_missing'
    }
    It 'refuses an invalid file' {
        $P = Join-Path $script:Dir 'bad.json'
        $bad = [hashtable]($script:Valid | ConvertTo-Json -Depth 50 | ConvertFrom-Json -AsHashtable -Depth 50); $bad.Remove('license')
        ConvertTo-Json -InputObject $bad -Depth 50 | Set-Content -LiteralPath $P -Encoding utf8
        (Get-Code { InModuleScope AITriad -Parameters @{ P = $P } { param($P) Read-TopicManifest -Path $P } }) | Should -Be 'schema_invalid'
    }
    It 'lists every schema problem and says some lines can come from schema alternatives (PA p/474#75)' {
        $P = Join-Path $script:Dir 'two.json'
        $t = [hashtable]($script:Valid | ConvertTo-Json -Depth 50 | ConvertFrom-Json -AsHashtable -Depth 50); $t['camps'] = @($t['camps'][0]); $t['topic']['taxonomyDir'] = '../elsewhere'
        ConvertTo-Json -InputObject $t -Depth 50 | Set-Content -LiteralPath $P -Encoding utf8
        $e = try { InModuleScope AITriad -Parameters @{ P = $P } { param($P) Read-TopicManifest -Path $P }; $null } catch { $_ }
        # The order of Test-Json's records is not part of its contract (7.6 and 7.7 differ): assert that both are listed, in either order.
        # Test-Json reports EVERY schema record from PowerShell 7.5 on; 7.4 stops at the first (DevOps Worker p/274#65). The module lists what Test-Json gives it, so
        # the multi-record assertions run where Test-Json can give several, and 7.4 is held to "at least one issue, with its location".
        $probe = '{"a":1,"b":2}'; $probeSchema = '{"type":"object","properties":{"a":{"type":"string"},"b":{"type":"string"}}}'
        $null = Test-Json -Json $probe -Schema $probeSchema -ErrorAction SilentlyContinue -ErrorVariable probeErrors
        $multi = (@($probeErrors).Count -gt 1)
        $e.Exception.Message | Should -BeLike "*at '/*"
        if ($multi) {
            $e.Exception.Message | Should -BeLike "*at '/camps'*"
            $e.Exception.Message | Should -BeLike "*at '/topic/taxonomyDir'*"
            $e.Exception.Message | Should -BeLike '*some schema lines can come from alternatives of the schema*'
        }
    }
    It 'the reader names the 7.4 and 7.5 limit: Get-TopicSchemaListNote says so before 7.6 and nothing from 7.6 (TL p/37#1333)' -ForEach @(
        @{ V = '7.4.22'; Note = $true }, @{ V = '7.5.4'; Note = $true }, @{ V = '7.6.0'; Note = $false }, @{ V = '7.7.1'; Note = $false }
    ) {
        $n = InModuleScope AITriad -Parameters @{ V = [version]$V } { param($V) Get-TopicSchemaListNote -Version $V }
        if ($Note) { $n | Should -BeLike '*PowerShell 7.4 and 7.5 may report only the first schema problem; 7.6 and later list them all*' } else { $n | Should -Be '' }
    }
    It 'on a PowerShell that stops at the first record the reader line carries the note' {
        if ($PSVersionTable.PSVersion -ge [version]'7.6') { Set-ItResult -Skipped -Because 'the note only appears before 7.6; the version cases above pin its text'; return }
        $P = Join-Path $script:Dir 'one.json'
        $t = [hashtable]($script:Valid | ConvertTo-Json -Depth 50 | ConvertFrom-Json -AsHashtable -Depth 50); $t.Remove('license')
        ConvertTo-Json -InputObject $t -Depth 50 | Set-Content -LiteralPath $P -Encoding utf8
        $e = try { InModuleScope AITriad -Parameters @{ P = $P } { param($P) Read-TopicManifest -Path $P }; $null } catch { $_ }
        $e.Exception.Message | Should -BeLike '*may report only the first schema problem*'
    }
    It 'refuses a newer major' {
        $P = Join-Path $script:Dir 'newer.json'
        $n = [hashtable]($script:Valid | ConvertTo-Json -Depth 50 | ConvertFrom-Json -AsHashtable -Depth 50); $n['packFormat'] = 2
        ConvertTo-Json -InputObject $n -Depth 50 | Set-Content -LiteralPath $P -Encoding utf8
        (Get-Code { InModuleScope AITriad -Parameters @{ P = $P } { param($P) Read-TopicManifest -Path $P } }) | Should -Be 'pack_format_newer'
    }
    It 'falls back to the built-in AI pack with a WARN, and that pack is itself valid' {
        $r = InModuleScope AITriad -Parameters @{ D = $script:Dir } {
            param($D)
            $w = $null
            $m = Get-AITriadTopicManifest -DataRoot $D -WarningVariable w -WarningAction SilentlyContinue
            @{ M = $m; W = "$w"; Issues = @(Test-TopicManifest -Manifest $m) }
        }
        $r.W | Should -BeLike '*topic.json not found*fallback*'
        $r.M['topic']['id'] | Should -Be 'ai-policy'
        $r.Issues.Count | Should -Be 0
    }
    It 'the built-in manifest file is the one the TypeScript side publishes and passes Test-TopicManifest' {
        $File = Join-Path $PSScriptRoot '..' 'lib' 'topic' 'builtin-ai-manifest.json'
        Test-Path -LiteralPath $File | Should -BeTrue
        $Issues = @(InModuleScope AITriad { Test-TopicManifest -Manifest (Get-AITriadDefaultTopicManifest) })
        $Issues.Count | Should -Be 0 -Because (($Issues | ForEach-Object { "$($_.Code) $($_.Path)" }) -join '; ')
    }
}

Describe 'Test-TopicManifest forwards -SchemaPath to the platform validator (t/2130 slice a)' -Tag 'unit' {
    It 'a schema file that cannot load is refused, so the wrapper did pass the path on' {
        $Bad = Join-Path ([System.IO.Path]::GetTempPath()) "wrap-$([guid]::NewGuid().ToString('N')).json"
        Set-Content -LiteralPath $Bad -Value '{"type":"bogus"}'
        try {
            $Code = InModuleScope AITriad -Parameters @{ B = $Bad } { param($B) try { $null = Test-TopicManifest -Manifest @{ packFormat = 1 } -SchemaPath $B; $null } catch { $_.Exception.Data['TopicCode'] } }
            $Code | Should -Be 'schema_unloadable'
        }
        finally { Remove-Item -LiteralPath $Bad -Force -ErrorAction SilentlyContinue }
    }
}
