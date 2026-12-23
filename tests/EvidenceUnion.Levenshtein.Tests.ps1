# t/3028: the compiled edit distance must answer exactly as the PowerShell program it replaced.

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psd1') -Force -WarningAction SilentlyContinue
}

Describe 'Get-EvidenceLevenshtein (t/3028)' {
    It 'uses the compiled kernel' {
        InModuleScope AITriad { Initialize-EvidenceKernelType } | Should -Not -BeNullOrEmpty
    }

    It 'gives the known distance: <A> / <B>' -ForEach @(
        @{ A = ''; B = ''; Expected = 0 }
        @{ A = ''; B = 'abc'; Expected = 3 }
        @{ A = 'abc'; B = ''; Expected = 3 }
        @{ A = 'kitten'; B = 'sitting'; Expected = 3 }
        @{ A = 'abc'; B = 'ABC'; Expected = 3 }
    ) {
        InModuleScope AITriad -Parameters @{ A = $A; B = $B } { Get-EvidenceLevenshtein -A $A -B $B } | Should -Be $Expected
    }

    It 'matches the PowerShell program on seeded random strings, non-ASCII and surrogate pairs included' {
        InModuleScope AITriad {
            $rng = [System.Random]::new(3028)
            $alphabet = @('a', 'b', 'c', 'A', ' ', [string][char]0xE9, [string][char]0x131, [char]::ConvertFromUtf32(0x1F600))
            $next = { -join @(for ($n = $rng.Next(0, 30); $n -gt 0; $n--) { $alphabet[$rng.Next($alphabet.Count)] }) }
            $differs = @(for ($i = 0; $i -lt 300; $i++) {
                    $a = & $next; $b = & $next
                    if ((Get-EvidenceLevenshtein -A $a -B $b) -ne (Get-EvidenceLevenshteinFallback -A $a -B $b)) { "$a|$b" }
                })
            $differs | Should -BeNullOrEmpty
        }
    }
}
