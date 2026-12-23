# t/3028: the scan tries only the aliases whose first word is in the text. Its hits must equal those of trying every alias.

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psd1') -Force -WarningAction SilentlyContinue
}

Describe 'Get-EmiContainerScan alias selection (t/3028)' {
    It 'finds the same hits as trying every alias against every container' {
        InModuleScope AITriad {
            $surfaces = @('FAIR', 'fair use', 'Scale AI', 'EU AI Act', 'Act', '.NET', '(ISC)2', 'C++', '++', 'GPT-4', 'GPT', 'Claude', 'open-weight model', 'snake_case', 'Zürich', 'O''Neil', 'SAF', 'Polis platform')
            $policy = Get-EntityAliasPolicy
            $entries = [System.Collections.Generic.List[object]]::new()
            $n = 0
            foreach ($s in $surfaces) {
                $m = New-EntityAliasMatcher -Surface $s -Policy $policy
                if ($null -ne $m) { $entries.Add([pscustomobject]@{ EntityRef = "ent-$((++$n))"; Regex = $m.Regex; Mode = $m.Mode; Surface = $s; Key = $m.Key }) }
            }
            $words = $surfaces + @('fair', 'gpt', 'claude', 'acts', 'xNET', 'ai', 'scale', 'the', 'ZÜRICH', 'snake', 'case', 'open', 'weight', 'model', 'saf-beliefs-039', 'ISC', 'C', '.', ',', '-', '(', ')', '/')
            $rng = [System.Random]::new(3028)
            $containers = [ordered]@{}
            for ($i = 0; $i -lt 300; $i++) {
                $containers["c$i"] = -join @(for ($k = $rng.Next(1, 14); $k -gt 0; $k--) { $words[$rng.Next($words.Count)] + @(' ', '  ', '', '-', "`n")[$rng.Next(5)] })
            }
            $keyless = [System.Collections.Generic.List[object]]::new()
            foreach ($e in $entries) { $keyless.Add([pscustomobject]@{ EntityRef = $e.EntityRef; Regex = $e.Regex; Mode = $e.Mode; Surface = $e.Surface }) }
            $fast = Get-EmiContainerScan -Containers $containers -AliasEntries $entries
            $all = Get-EmiContainerScan -Containers $containers -AliasEntries $keyless
            $render = { param($scan, $cid) (@($scan[$cid].Candidates | ForEach-Object { "$($_.Offset)/$($_.Length)/$($_.EntityRef)/$($_.Quote)" }) | Sort-Object) -join ';' }
            $hits = 0
            $differs = @(foreach ($cid in $containers.Keys) {
                    $a = & $render $all $cid
                    if ($a) { $hits++ }
                    if ((& $render $fast $cid) -cne $a) { "$cid : $($containers[$cid])" }
                })
            $differs | Should -BeNullOrEmpty
            $hits | Should -BeGreaterThan 100 -Because 'the comparison must cover texts that match'
            @($entries | Where-Object { -not $_.Key }).Count | Should -BeGreaterThan 0 -Because 'a surface with no word character must be in the set'
        }
    }
}
