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
    # The built-in manifest now declares a slot on every camp and a compat entry (t/2741, t/2771); the tests that mutate camps start from it without either.
    $script:NoSlotNoCompat = { $m = Get-Content -Raw -LiteralPath $script:Builtin | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50; $m.Remove('compat'); foreach ($c in $m['camps']) { $c.Remove('slot') }; $m }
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

Describe 'Test-RSTopicManifest: the pack-format and schema-mismatch issues, exactly' -Tag 'unit' {
    BeforeAll { $script:Good2 = Get-Content -Raw -LiteralPath $script:Builtin | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50 }

    It 'a non-object is manifest_not_object with an empty path and its message' {
        $i = (Test-RSTopicManifest -Manifest 'x').Issues
        @($i).Count | Should -Be 1
        $i[0].Code | Should -Be 'manifest_not_object'; $i[0].Path | Should -Be ''; $i[0].Message | Should -Be 'the manifest must be a JSON object'
    }
    It 'a manifest without packFormat is pack_format_missing' {
        $i = (Test-RSTopicManifest -Manifest @{}).Issues
        $i[0].Code | Should -Be 'pack_format_missing'; $i[0].Path | Should -Be ''; $i[0].Message | Should -Be 'packFormat is missing'
    }
    It 'packFormat <V> (<T>) is <Want>' -ForEach @(
        @{ V = 0; T = 'int'; Want = 'pack_format_invalid' }
        @{ V = 1.5; T = 'double'; Want = 'pack_format_invalid' }
        @{ V = 'one'; T = 'string'; Want = 'pack_format_invalid' }
        @{ V = 2; T = 'int'; Want = 'pack_format_newer' }
        @{ V = [long]2; T = 'long'; Want = 'pack_format_newer' }
        @{ V = 2.0; T = 'double'; Want = 'pack_format_newer' }
        @{ V = [decimal]2; T = 'decimal'; Want = 'pack_format_newer' }
        @{ V = [int16]2; T = 'int16'; Want = 'pack_format_newer' }
        @{ V = [byte]2; T = 'byte'; Want = 'pack_format_newer' }
    ) {
        $m = @{ packFormat = $V }
        $i = (Test-RSTopicManifest -Manifest $m).Issues
        @($i).Count | Should -Be 1
        $i[0].Code | Should -Be $Want; $i[0].Path | Should -Be ''
        if ($Want -eq 'pack_format_newer') { $i[0].Message | Should -Be "packFormat $V is newer than this build reads (1)" }
        else { $i[0].Message | Should -Be 'packFormat must be a positive integer' }
    }
    It 'packFormat 1 as a double or a long passes the format check (goes on to the schema)' {
        foreach ($v in 1.0, [long]1, [decimal]1) {
            $m = $script:Good2.Clone(); $m['packFormat'] = $v
            (Test-RSTopicManifest -Manifest $m).Ok | Should -BeTrue -Because "$($v.GetType().Name)"
        }
    }
    It 'a schema mismatch is schema_invalid with Test-Json''s own message and an empty path' {
        $m = $script:Good2.Clone(); $m.Remove('license')
        $r = Test-RSTopicManifest -Manifest $m
        $r.Ok | Should -BeFalse
        $r.Issues[0].Code | Should -Be 'schema_invalid'; $r.Issues[0].Path | Should -Be ''
        $r.Issues[0].Message | Should -Not -Be 'the manifest does not match the topic schema'
        $r.Issues[0].Message | Should -Not -BeNullOrEmpty
    }
    It 'a positive Test-Json result that raised a mismatch error is still schema_invalid (a pass counts only when nothing was raised)' {
        $r = InModuleScope RosettaStone {
            Mock Test-Json { Write-Error -Message 'raised anyway' -ErrorId 'InvalidJsonAgainstSchemaDetailed'; $true }
            Test-RSTopicManifest -Manifest @{ packFormat = 1 }
        }
        $r.Ok | Should -BeFalse
        $r.Issues[0].Code | Should -Be 'schema_invalid'
        $r.Issues[0].Message | Should -Be 'raised anyway'
    }
    It 'the schema is looked up in the module''s own schemas folder first' {
        $own = Join-Path (Join-Path (Split-Path -Parent (Get-Module RosettaStone).Path) 'schemas') 'topic.schema.json'
        $made = -not (Test-Path -LiteralPath $own)
        try {
            if ($made) { New-Item -ItemType Directory -Path (Split-Path -Parent $own) -Force | Out-Null; Set-Content -LiteralPath $own -Value '{}' }
            $got = InModuleScope RosettaStone { Get-RSTopicSchemaPath }
            [System.IO.Path]::GetFullPath($got) | Should -Be ([System.IO.Path]::GetFullPath($own))
        }
        finally { if ($made) { Remove-Item -LiteralPath (Split-Path -Parent $own) -Recurse -Force } }
    }
    It 'two schema problems are two issues, each with its own location; the first keeps the code the vectors pin' {
        $m = $script:Good2.Clone(); $m['camps'] = @($m['camps'][0]); $m['topic'] = $m['topic'].Clone(); $m['topic']['taxonomyDir'] = '../elsewhere'
        $r = Test-RSTopicManifest -Manifest $m
        $r.Ok | Should -BeFalse
        @($r.Issues | Where-Object Code -eq 'schema_invalid').Count | Should -Be @($r.Issues).Count
        # Test-Json lists every schema record from PowerShell 7.6; 7.4 stops at the first (DevOps Worker p/274#68: a probe on a simpler schema said 'several' on 7.4.22), so the
        # multi-record assertions are keyed on the version, the same line the module's note uses. 7.4 and 7.5 are held to one issue with its location.
        $multi = ($PSVersionTable.PSVersion -ge [version]'7.6')
        @($r.Issues).Count | Should -BeGreaterOrEqual $(if ($multi) { 2 } else { 1 })
        ($r.Issues.Message -join "`n") | Should -BeLike "*at '/*"
        if ($multi) {
            ($r.Issues.Message -join "`n") | Should -BeLike "*at '/camps'*"
            ($r.Issues.Message -join "`n") | Should -BeLike "*at '/topic/taxonomyDir'*"
        }
    }
    It 'more than ten schema records are capped at ten issues plus one that counts the rest' {
        $r = InModuleScope RosettaStone {
            Mock Test-Json { 1..13 | ForEach-Object { Write-Error -Message "problem $_" -ErrorId 'InvalidJsonAgainstSchemaDetailed' }; $false }
            Test-RSTopicManifest -Manifest @{ packFormat = 1 }
        }
        @($r.Issues).Count | Should -Be 11
        $r.Issues[0].Message | Should -Be 'problem 1'
        $r.Issues[9].Message | Should -Be 'problem 10'
        $r.Issues[10].Code | Should -Be 'schema_invalid'
        $r.Issues[10].Message | Should -Be '3 more schema problem(s) are not listed (the first 10 are shown)'
    }
    It 'exactly ten schema records are all listed, with no count line' {
        $r = InModuleScope RosettaStone {
            Mock Test-Json { 1..10 | ForEach-Object { Write-Error -Message "problem $_" -ErrorId 'InvalidJsonAgainstSchemaDetailed' }; $false }
            Test-RSTopicManifest -Manifest @{ packFormat = 1 }
        }
        @($r.Issues).Count | Should -Be 10
        $r.Issues[9].Message | Should -Be 'problem 10'
    }
    It 'the context refusal lists every schema problem, not only the first' {
        $m = $script:Good2.Clone(); $m['camps'] = @($m['camps'][0]); $m['topic'] = $m['topic'].Clone(); $m['topic']['taxonomyDir'] = '../elsewhere'
        $e = try { $null = New-RSTopicContext -Manifest $m -DataRoot 'd'; $null } catch { $_ }
        # The order of Test-Json's records is not part of its contract (7.6 and 7.7 differ): assert that both are listed, in either order.
        # Test-Json lists every schema record from PowerShell 7.6; 7.4 stops at the first (DevOps Worker p/274#68: a probe on a simpler schema said 'several' on 7.4.22), so the
        # multi-record assertions are keyed on the version, the same line the module's note uses. 7.4 and 7.5 are held to one issue with its location.
        $multi = ($PSVersionTable.PSVersion -ge [version]'7.6')
        $e.Exception.Message | Should -BeLike "*at '/*"
        $e.Exception.Message | Should -BeLike '*alternatives of the schema*'
        if ($multi) {
            $e.Exception.Message | Should -BeLike "*at '/camps'*"
            $e.Exception.Message | Should -BeLike "*at '/topic/taxonomyDir'*"
        }
    }
    It 'the list note says 7.4 and 7.5 may report only the first schema problem, and is empty from 7.6 (TL p/37#1333)' -ForEach @(
        @{ V = '7.4.22'; Note = $true }, @{ V = '7.5.4'; Note = $true }, @{ V = '7.6.0'; Note = $false }, @{ V = '7.7.1'; Note = $false }
    ) {
        $n = InModuleScope RosettaStone -Parameters @{ V = [version]$V } { param($V) Get-RSSchemaListNote -Version $V }
        if ($Note) { $n | Should -BeLike '*PowerShell 7.4 and 7.5 may report only the first schema problem; 7.6 and later list them all*' } else { $n | Should -Be '' }
    }
    It 'on a PowerShell that stops at the first record the context refusal carries the note (a one-problem list is not "only one problem")' {
        if ($PSVersionTable.PSVersion -ge [version]'7.6') { Set-ItResult -Skipped -Because 'the note only appears before 7.6; the version cases above pin its text'; return }
        $m = $script:Good2.Clone(); $m.Remove('license')
        $e = try { $null = New-RSTopicContext -Manifest $m -DataRoot 'd'; $null } catch { $_ }
        $e.Exception.Message | Should -BeLike '*may report only the first schema problem*'
    }
    It 'a negative Test-Json result that raised no error is still schema_invalid, with the generic message' {
        $r = InModuleScope RosettaStone { Mock Test-Json { $false }; Test-RSTopicManifest -Manifest @{ packFormat = 1 } }
        $r.Ok | Should -BeFalse
        $r.Issues[0].Code | Should -Be 'schema_invalid'
        $r.Issues[0].Message | Should -Be 'the manifest does not match the topic schema'
    }
}

Describe 'Test-RSTopicManifest: each cross-field rule reports its code, path and message exactly' -Tag 'unit' {
    BeforeDiscovery {
        $script:Rules = @(
            @{ Name = 'reserved camp key'; Edit = { param($m) $m['camps'][0]['key'] = 'user' }; Want = @("camp_key_reserved|camps[0].key|camp key 'user' is reserved by the platform") }
            @{ Name = 'reserved camp prefix'; Edit = { param($m) $m['camps'][0]['prefix'] = 'sit' }; Want = @("camp_prefix_reserved|camps[0].prefix|camp prefix 'sit' is reserved by the platform") }
            @{ Name = 'duplicate camp key'; Edit = { param($m) $m['camps'][1]['key'] = $m['camps'][0]['key'] }; Want = @('camp_key_duplicate|camps[1].key|two camps share a key') }
            @{ Name = 'duplicate camp prefix'; Edit = { param($m) $m['camps'][1]['prefix'] = $m['camps'][0]['prefix'] }; Want = @('camp_prefix_duplicate|camps[1].prefix|two camps share a prefix') }
            @{ Name = 'duplicate camp label (any case)'; Edit = { param($m) $m['camps'][1]['label'] = $m['camps'][0]['label'].ToUpper() }; Want = @('camp_label_duplicate|camps[1].label|two camps share a label') }
            @{ Name = 'two camps, one file (any case)'; Edit = { param($m) $m['camps'][1]['taxonomyFile'] = 'ACCELERATIONIST.json' }; Want = @("camp_file_duplicate|camps[1].taxonomyFile|file name 'ACCELERATIONIST.json' is used twice in the taxonomy directory") }
            @{ Name = 'situations file is a camp file'; Edit = { param($m) $m['situations']['file'] = $m['camps'][0]['taxonomyFile'] }; Want = @("camp_file_duplicate|situations.file|file name 'accelerationist.json' is used twice in the taxonomy directory") }
            @{ Name = 'fallback file is a camp file'; Edit = { param($m) $m['situations']['fallbackFile'] = $m['camps'][0]['taxonomyFile'] }; Want = @("camp_file_duplicate|situations.fallbackFile|file name 'accelerationist.json' is used twice in the taxonomy directory") }
            @{ Name = 'enabled policy file is a camp file'; Edit = { param($m) $m['modules']['policyActions']['file'] = $m['camps'][0]['taxonomyFile'] }; Want = @("camp_file_duplicate|modules.policyActions.file|file name 'accelerationist.json' is used twice in the taxonomy directory") }
            @{ Name = 'a DISABLED policy file may share a name'; Edit = { param($m) $m['modules']['policyActions']['enabled'] = $false; $m['modules']['policyActions']['file'] = $m['camps'][0]['taxonomyFile'] }; Want = @() }
            @{ Name = 'two camps, one persona'; Edit = { param($m) $m['camps'][1]['persona'] = $m['camps'][0]['persona'] }; Want = @("path_duplicate|camps[1].persona|pack path 'personas/accelerationist.soul.json' is used twice") }
            @{ Name = 'a variant persona equals its camp persona'; Edit = { param($m) $m['camps'][0]['variants'] = @(@{ id = 'v1'; label = 'V'; description = 'd'; persona = $m['camps'][0]['persona'] }) }; Want = @("path_duplicate|camps[0].variants[0].persona|pack path 'personas/accelerationist.soul.json' is used twice") }
            @{ Name = 'the examples file equals a persona'; Edit = { param($m) $m['topic']['framing']['examples'] = $m['camps'][0]['persona'] }; Want = @("path_duplicate|topic.framing.examples|pack path 'personas/accelerationist.soul.json' is used twice") }
            @{ Name = 'a device-name taxonomy file'; Edit = { param($m) $m['camps'][0]['taxonomyFile'] = 'con.json' }; Want = @("path_reserved_name|camps[0].taxonomyFile|'con.json' has a Windows device name (con, prn, aux, nul, com1-9, lpt1-9) as a path segment") }
            @{ Name = 'a device-name persona'; Edit = { param($m) $m['camps'][0]['persona'] = 'personas/NUL.soul.json' }; Want = @("path_reserved_name|camps[0].persona|'personas/NUL.soul.json' has a Windows device name (con, prn, aux, nul, com1-9, lpt1-9) as a path segment") }
            @{ Name = 'a device-name taxonomy directory'; Edit = { param($m) $m['topic']['taxonomyDir'] = 'taxonomy/com1' }; Want = @("path_reserved_name|topic.taxonomyDir|'taxonomy/com1' has a Windows device name (con, prn, aux, nul, com1-9, lpt1-9) as a path segment") }
            @{ Name = 'two variants share an id'; Edit = { param($m) $m['camps'][0]['variants'] = @(@{ id = 'v1'; label = 'A'; description = 'd'; persona = 'p/a.soul.json' }, @{ id = 'v1'; label = 'B'; description = 'd'; persona = 'p/b.soul.json' }) }; Want = @('variant_id_duplicate|camps[0].variants[1].id|two variants of a camp share an id') }
        )
    }
    It '<Name>' -ForEach $script:Rules {
        $m = & $script:NoSlotNoCompat
        & $Edit $m
        $r = Test-RSTopicManifest -Manifest $m
        $got = @($r.Issues | ForEach-Object { "$($_.Code)|$($_.Path)|$($_.Message)" })
        $got | Should -Be $Want
        $r.Ok | Should -Be ($Want.Count -eq 0)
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

Describe 'New-RSTopicContext is built only from a valid manifest (t/2130 slice b, PA t/2130#6)' -Tag 'unit' {
    BeforeAll { function script:Get-M { & $script:NoSlotNoCompat } }

    It 'a valid manifest gives a valid context' {
        $c = New-RSTopicContext -Manifest (script:Get-M) -DataRoot 'd'
        $c.IsValid | Should -BeTrue
        $c.ValidityProblem | Should -Be ''
    }
    It 'an invalid manifest is refused with every problem code in the message, the first code in Data[TopicCode], and no context' {
        $m = script:Get-M; $m['camps'][1]['key'] = $m['camps'][0]['key']; $m['camps'][1]['prefix'] = $m['camps'][0]['prefix']
        $e = try { $null = New-RSTopicContext -Manifest $m -DataRoot 'd'; $null } catch { $_ }
        $e | Should -Not -BeNullOrEmpty
        $e.Exception.Message.Contains('not a valid topic manifest (2 problem(s) [camp_key_duplicate, camp_prefix_duplicate])') | Should -BeTrue
        $e.Exception.Message.Contains('camps[1].key: two camps share a key; camps[1].prefix: two camps share a prefix') | Should -BeTrue
        $e.Exception.Data['TopicCode'] | Should -Be 'camp_key_duplicate'
        $e.FullyQualifiedErrorId | Should -Be 'ActionableError'
    }
    It 'the refusal states its goal, location, count, codes and both next steps' {
        $m = script:Get-M; $m.Remove('license')
        $e = try { $null = New-RSTopicContext -Manifest $m -DataRoot 'd'; $null } catch { $_ }
        $t = $e.Exception.Message
        $t | Should -BeLike '*Goal:     Build a topic context*'
        $t | Should -BeLike '*Location: New-RSTopicContext*'
        $t.Contains('The manifest is not a valid topic manifest (') | Should -BeTrue
        $t.Contains('problem(s) [schema_invalid]): ') | Should -BeTrue
        $t | Should -BeLike '*Fix the manifest (see the topic schema, topic.schema.json)*'
        $t | Should -BeLike '*Or pass a valid fallback manifest together with -ValidityProblem, so the context is marked invalid for writes*'
    }
    It 'a manifest without a taxonomyDir gives the schema default, PackRoot plus taxonomy (as the TypeScript reader does); with one, PackRoot plus it; without a PackRoot, empty' {
        $m = script:Get-M; $m['topic'].Remove('taxonomyDir')
        (New-RSTopicContext -Manifest $m -DataRoot 'd' -PackRoot 'C:/p').TaxonomyDir | Should -Be ([System.IO.Path]::Combine('C:/p', 'taxonomy'))
        (New-RSTopicContext -Manifest $m -DataRoot 'd').TaxonomyDir | Should -Be ''
        $m['topic']['taxonomyDir'] = 'a/b'
        (New-RSTopicContext -Manifest $m -DataRoot 'd' -PackRoot 'C:/p').TaxonomyDir | Should -Be ([System.IO.Path]::Combine('C:/p', 'a/b'))
        (New-RSTopicContext -Manifest $m -DataRoot 'd').TaxonomyDir | Should -Be ''
    }
    It 'the default directory is the one the topic schema declares, so a PowerShell and a TypeScript reader agree (t/2220)' {
        $schema = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '..' 'taxonomy' 'schemas' 'topic.schema.json') | ConvertFrom-Json -AsHashtable -Depth 30
        $default = $schema['properties']['topic']['properties']['taxonomyDir']['default']
        $default | Should -Be 'taxonomy'
        $m = script:Get-M; $m['topic'].Remove('taxonomyDir')
        (New-RSTopicContext -Manifest $m -DataRoot 'd' -PackRoot 'C:/p').TaxonomyDir | Should -Be ([System.IO.Path]::Combine('C:/p', $default))
    }
    It 'a ConflictsDir that escapes the pack is refused naming the parameter and the command' {
        $e = try { $null = New-RSTopicContext -Manifest (script:Get-M) -DataRoot 'd' -PackRoot 'C:/p' -ConflictsDir '../x'; $null } catch { $_ }
        $e.Exception.Message | Should -BeLike "*ConflictsDir '../x'*"
        $e.Exception.Message | Should -BeLike '*Location: New-RSTopicContext (ConflictsDir)*'
    }
    It 'defence in depth: a taxonomyDir the containment check refuses is named even if the manifest check were bypassed' {
        $e = InModuleScope RosettaStone -Parameters @{ M = (script:Get-M) } {
            param($M)
            Mock Test-RSTopicManifest { [pscustomobject]@{ Ok = $true; Issues = @(); Manifest = $null } }
            $M['topic']['taxonomyDir'] = '-bad'
            try { $null = New-RSTopicContext -Manifest $M -DataRoot 'd' -PackRoot 'C:/p'; $null } catch { $_ }
        }
        $e.Exception.Message | Should -BeLike "*topic.taxonomyDir '-bad'*"
        $e.Exception.Message | Should -BeLike '*Location: New-RSTopicContext (topic.taxonomyDir)*'
    }
    It 'the refusal shows at most ten problems and counts all of them' {
        $e = InModuleScope RosettaStone -Parameters @{ M = (script:Get-M) } {
            param($M)
            Mock Test-RSTopicManifest { [pscustomobject]@{ Ok = $false; Manifest = $null; Issues = @(1..12 | ForEach-Object { [pscustomobject]@{ Code = 'schema_invalid'; Path = "p$_"; Message = "m$_" } }) } }
            try { $null = New-RSTopicContext -Manifest $M -DataRoot 'd'; $null } catch { $_ }
        }
        $e.Exception.Message.Contains('(12 problem(s)') | Should -BeTrue
        $e.Exception.Message.Contains('p10: m10') | Should -BeTrue
        $e.Exception.Message.Contains('p11') | Should -BeFalse
    }
    It 'a four-problem refusal shows all four' {
        $e = InModuleScope RosettaStone -Parameters @{ M = (script:Get-M) } {
            param($M)
            Mock Test-RSTopicManifest { [pscustomobject]@{ Ok = $false; Manifest = $null; Issues = @(1..4 | ForEach-Object { [pscustomobject]@{ Code = 'schema_invalid'; Path = "p$_"; Message = "m$_" } }) } }
            try { $null = New-RSTopicContext -Manifest $M -DataRoot 'd'; $null } catch { $_ }
        }
        $e.Exception.Message.Contains('p4: m4') | Should -BeTrue
    }
    It 'a schema-invalid manifest is refused too' {
        $m = script:Get-M; $m.Remove('license')
        { New-RSTopicContext -Manifest $m -DataRoot 'd' } | Should -Throw '*not a valid topic manifest*schema_invalid*'
    }
    It '-ValidityProblem with a VALID fallback manifest makes the context invalid (IsValid false, the text kept); that is the only way to an invalid context' {
        $c = New-RSTopicContext -Manifest (script:Get-M) -DataRoot 'd' -ValidityProblem 'topic.json was unusable'
        $c.IsValid | Should -BeFalse
        $c.ValidityProblem | Should -Be 'topic.json was unusable'
    }
    It '-ValidityProblem does not excuse an invalid manifest: the fallback itself must be valid' {
        $m = script:Get-M; $m.Remove('license')
        { New-RSTopicContext -Manifest $m -DataRoot 'd' -ValidityProblem 'x' } | Should -Throw '*not a valid topic manifest*'
    }
    It 'an ordered manifest is validated (not refused for its type)' {
        $o = [ordered]@{}; foreach ($k in (script:Get-M).Keys) { $o[$k] = (script:Get-M)[$k] }
        (New-RSTopicContext -Manifest $o -DataRoot 'd').IsValid | Should -BeTrue
    }
}


Describe 'camp palette slot rules (t/2740#7, ahead of the shared vectors)' -Tag 'unit' {
    BeforeAll {
        $script:Base = { & $script:NoSlotNoCompat }
    }
    It 'no camp declares a slot: valid (the AI manifest today)' {
        $M = & $script:Base
        (Test-RSTopicManifest -Manifest $M).Ok | Should -BeTrue
    }
    It 'every camp declares a different slot: valid' {
        $M = & $script:Base
        $slots = 'orange', 'blue', 'purple', 'rose', 'olive'
        for ($i = 0; $i -lt $M['camps'].Count; $i++) { $M['camps'][$i]['slot'] = $slots[$i] }
        $R = Test-RSTopicManifest -Manifest $M
        $R.Ok | Should -BeTrue -Because (($R.Issues | ForEach-Object { "$($_.Code) $($_.Path)" }) -join '; ')
    }
    It 'two camps sharing a slot: camp_slot_duplicate at the second' {
        $M = & $script:Base
        $M['camps'][0]['slot'] = 'orange'; $M['camps'][1]['slot'] = 'orange'; $M['camps'][2]['slot'] = 'blue'
        $R = Test-RSTopicManifest -Manifest $M
        $R.Ok | Should -BeFalse
        $R.Issues[0].Code | Should -Be 'camp_slot_duplicate'
        $R.Issues[0].Path | Should -Be 'camps[1].slot'
    }
    It 'some camps declare a slot and others do not: camp_slot_partial at the first without one' {
        $M = & $script:Base
        $M['camps'][0]['slot'] = 'orange'
        $R = Test-RSTopicManifest -Manifest $M
        $R.Ok | Should -BeFalse
        $R.Issues[0].Code | Should -Be 'camp_slot_partial'
        $R.Issues[0].Path | Should -Be 'camps[1].slot'
    }
}

Describe 'compat.campFields rules (ADR-0005 section 7, t/2771 and t/2781, ahead of the shared vectors)' -Tag 'unit' {
    BeforeAll {
        $script:Base2 = { & $script:NoSlotNoCompat }
        $script:Names = { param($M, $Prefix) $h = [ordered]@{}; foreach ($c in $M['camps']) { $h[[string]$c['key']] = "$Prefix$($c['key'])" }; $h }
    }
    It 'no compat: valid; a complete valid entry: valid' {
        $M = & $script:Base2
        (Test-RSTopicManifest -Manifest $M).Ok | Should -BeTrue
        $M['compat'] = @{ campFields = @{ 'organization.pov_alignment_derived' = (& $script:Names $M 'Alpha') } }
        $R = Test-RSTopicManifest -Manifest $M
        $R.Ok | Should -BeTrue -Because (($R.Issues | ForEach-Object { "$($_.Code) $($_.Path)" }) -join '; ')
    }
    It '<Name>' -ForEach @(
        @{ Name = '(1) compat is not an object'; Path = 'compat'; SchemaLevel = $true; Mutate = { param($M) $M['compat'] = 'x' } },
        @{ Name = '(1) campFields is not an object'; Path = 'compat.campFields'; SchemaLevel = $true; Mutate = { param($M) $M['compat'] = @{ campFields = @('x') } } },
        @{ Name = '(1) a name with a bad character'; SchemaLevel = $true; Path = 'compat.campFields.organization.pov_alignment_derived.accelerationist'; Mutate = { param($M) $n = & $script:Names $M 'Alpha'; $n['accelerationist'] = '9bad!'; $M['compat'] = @{ campFields = @{ 'organization.pov_alignment_derived' = $n } } } },
        @{ Name = '(2) an unknown record id'; Path = 'compat.campFields.node.unknown'; Mutate = { param($M) $M['compat'] = @{ campFields = @{ 'node.unknown' = (& $script:Names $M 'Alpha') } } } },
        @{ Name = '(3) a key that is not a camp key'; Path = 'compat.campFields.organization.pov_alignment_derived.nope'; Mutate = { param($M) $n = & $script:Names $M 'Alpha'; $n['nope'] = 'Zed'; $M['compat'] = @{ campFields = @{ 'organization.pov_alignment_derived' = $n } } } },
        @{ Name = '(4) a camp without a name'; Path = 'compat.campFields.organization.pov_alignment_derived'; Mutate = { param($M) $n = & $script:Names $M 'Alpha'; $n.Remove('skeptic'); $M['compat'] = @{ campFields = @{ 'organization.pov_alignment_derived' = $n } } } },
        @{ Name = '(5) two camps with one name, any case'; Path = 'compat.campFields.organization.pov_alignment_derived.safetyist'; Mutate = { param($M) $n = & $script:Names $M 'Alpha'; $n['accelerationist'] = 'Same'; $n['safetyist'] = 'SAME'; $M['compat'] = @{ campFields = @{ 'organization.pov_alignment_derived' = $n } } } }
    ) {
        $M = & $script:Base2
        & $Mutate $M
        $R = Test-RSTopicManifest -Manifest $M
        $R.Ok | Should -BeFalse
        $R.Issues[0].Code | Should -Be 'schema_invalid'
        if ($SchemaLevel) { $R.Issues[0].Message | Should -Not -BeNullOrEmpty } else { $R.Issues[0].Path | Should -Be $Path }
    }
    It 'the slot rules come before the compat rules' {
        $M = & $script:Base2
        $M['camps'][0]['slot'] = 'orange'; $M['camps'][1]['slot'] = 'orange'; $M['camps'][2]['slot'] = 'blue'
        $n = & $script:Names $M 'Alpha'; $n['nope'] = 'Zed'; $M['compat'] = @{ campFields = @{ 'organization.pov_alignment_derived' = $n } }
        (Test-RSTopicManifest -Manifest $M).Issues[0].Code | Should -Be 'camp_slot_duplicate'
    }
}
