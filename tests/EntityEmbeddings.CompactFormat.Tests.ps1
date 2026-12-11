# Tag: unit (t/1844)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    t/1844 format C: entity_embeddings.json is written with every vector on ONE line, each number the shortest decimal that round-trips to the same float32.
    Pins the lossless parity (every decoded value equals the float32 of the old value), that only arrays of plain numbers are touched, and that the
    entities envelope (no `vectors`) is written exactly as before.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
}

Describe 'ConvertTo-CompactVectorJson (t/1844)' -Tag 'unit' {
    It 'puts a number array on one line and keeps everything else as ConvertTo-Json wrote it' {
        InModuleScope AITriad {
            $o = [ordered]@{ name = 'a b'; tags = @('x', 'y'); v = @(0.5, -0.25, 3); empty = @(); nested = [ordered]@{ w = @(1.5, 2.5) } }
            $j = $o | ConvertTo-Json -Depth 5
            $c = ConvertTo-CompactVectorJson -Json $j
            $c | Should -Match '"v": \[0\.5,-0\.25,3\]'
            $c | Should -Match '"w": \[1\.5,2\.5\]'
            $c | Should -Match '(?s)"tags": \[\s+"x",\s+"y"\s+\]'     # an array of strings is untouched
            $c | Should -Match '"empty": \[\s*\]'
            ($c | ConvertFrom-Json).name | Should -Be 'a b'
        }
    }
    It 'writes each float32-origin value as its shortest round-trip digits, and every decoded value equals the float32 of the old one (0 differences)' {
        InModuleScope AITriad {
            $rnd = [System.Random]::new(1844)
            $vals = @(foreach ($i in 1..400) { [double][single](($rnd.NextDouble() - 0.5) * 0.3) }) + @(0.0, [double][single]1e-10, [double][single]3.4e30, [double][single]-0.039654883009365385, 1.0, -1.0)
            $j = [ordered]@{ v = $vals } | ConvertTo-Json -Depth 3
            $c = ConvertTo-CompactVectorJson -Json $j
            $back = @(($c | ConvertFrom-Json).v)
            $back.Count | Should -Be $vals.Count
            $diff = 0; for ($i = 0; $i -lt $vals.Count; $i++) { if ([single][double]$back[$i] -ne [single]$vals[$i]) { $diff++ } }
            $diff | Should -Be 0
            $c.Length | Should -BeLessThan ($j.Length / 2)
            ([regex]::Matches($c, '\d{11,}')).Count | Should -Be 0 -Because 'no value keeps 17 digits: float32 needs at most 9 significant digits'
        }
    }
    It 'refuses a nonzero number that underflows to 0 as a float32 (no silent precision loss), but keeps a real 0' {
        InModuleScope AITriad {
            { ConvertTo-CompactVectorJson -Json '{ "v": [1e-50] }' } | Should -Throw
            (ConvertTo-CompactVectorJson -Json '{ "v": [0, 0.0, 0.5] }') | Should -Match '\[0,0,0\.5\]'
        }
    }
    It 'is culture-proof: under de-DE (comma decimal) it still reads 0.5 and writes 0.5' {
        InModuleScope AITriad {
            $old = [System.Threading.Thread]::CurrentThread.CurrentCulture
            try {
                [System.Threading.Thread]::CurrentThread.CurrentCulture = [System.Globalization.CultureInfo]::GetCultureInfo('de-DE')
                (ConvertTo-CompactVectorJson -Json '{ "v": [0.5, -0.25, 1.5e-05] }') | Should -Match '\[0\.5,-0\.25,1\.5E-05\]'
            } finally { [System.Threading.Thread]::CurrentThread.CurrentCulture = $old }
        }
    }
    It 'refuses a number that does not fit a float32' {
        InModuleScope AITriad {
            { ConvertTo-CompactVectorJson -Json '{ "v": [1e300] }' } | Should -Throw
        }
    }
}

Describe 'Write-EntityStoreAtomic writes the embeddings envelope in format C (t/1844)' -Tag 'unit' {
    It 'one line per vector, same ids and order, parity with the old pretty file, and the entities envelope is unchanged' {
        InModuleScope AITriad {
            $rnd = [System.Random]::new(7)
            $mk = { [double[]]@(1..384 | ForEach-Object { [double][single](($rnd.NextDouble() - 0.5) * 0.2) }) }
            $store = [PSCustomObject]@{ _schema_version = '2.0.0'; model = 'all-MiniLM-L6-v2'; dim = 384; vectors = [ordered]@{
                'ent-001' = [PSCustomObject]@{ name_vector = (& $mk); description_vector = (& $mk) }
                'ent-002' = [PSCustomObject]@{ name_vector = (& $mk) } } }
            $old = $store | ConvertTo-Json -Depth 12
            $path = Join-Path $TestDrive 'entity_embeddings.json'
            Write-EntityStoreAtomic -Store $store -Path $path
            $new = [System.IO.File]::ReadAllText($path)
            @($new -split "`n" | Where-Object { $_ -match '"(name|description)_vector"' }).Count | Should -Be 3
            foreach ($l in @($new -split "`n" | Where-Object { $_ -match '_vector"' })) { $l | Should -Match '^\s+"(name|description)_vector": \[[-\d.eE+,]+\],?\s*$' }
            $new.Length | Should -BeLessThan ($old.Length / 2)
            $o = $old | ConvertFrom-Json; $n = $new | ConvertFrom-Json
            @($n.vectors.PSObject.Properties.Name) | Should -Be @('ent-001', 'ent-002')
            foreach ($id in 'ent-001', 'ent-002') {
                foreach ($f in 'name_vector', 'description_vector') {
                    if (-not $o.vectors.$id.PSObject.Properties[$f]) { $n.vectors.$id.PSObject.Properties[$f] | Should -BeNullOrEmpty; continue }
                    $a = @($o.vectors.$id.$f); $b = @($n.vectors.$id.$f); $b.Count | Should -Be 384
                    $d = 0; for ($i = 0; $i -lt 384; $i++) { if ([single][double]$a[$i] -ne [single][double]$b[$i]) { $d++ } }; $d | Should -Be 0
                }
            }
            $n._schema_version | Should -Be '2.0.0'; $n.dim | Should -Be 384
        }
    }
    It 'leaves the entities envelope exactly as ConvertTo-Json writes it' {
        InModuleScope AITriad {
            $store = [PSCustomObject]@{ _schema = 'v1'; entities = @([PSCustomObject]@{ id = 'ent-001'; name = 'N'; aliases = @('a', 'b'); source_refs = @('d'); confidence = @(0.5, 0.25) }) }
            $path = Join-Path $TestDrive 'entities.json'
            Write-EntityStoreAtomic -Store $store -Path $path
            $raw = [System.IO.File]::ReadAllText($path)
            $raw | Should -Match '(?s)"confidence": \[\s+0\.5,\s+0\.25\s+\]'
        }
    }
}
