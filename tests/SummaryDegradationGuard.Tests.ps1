# t/2947: a summary write that drops every key point or every factual claim is refused.

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
}

Describe 'summary writers refuse a content-losing overwrite (t/2947)' {
    BeforeEach {
        $dir = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $null = New-Item -ItemType Directory -Path $dir
        $path = Join-Path $dir 'doc.json'
        $full = '{"pov_summaries":{"safetyist":{"key_points":[{"point":"a"}]}},"factual_claims":[{"claim":"c"}]}'
        Set-Content -LiteralPath $path -Value $full -Encoding utf8NoBOM
    }

    It 'Write-SummaryDocument refuses when <Case>, and leaves the file as it was' -ForEach @(
        @{ Case = 'key points go to none'; Points = @(); Claims = @(@{ claim = 'c' }); Word = 'key point' }
        @{ Case = 'claims go to none'; Points = @(@{ point = 'a' }); Claims = @(); Word = 'factual claim' }
    ) {
        InModuleScope AITriad -Parameters @{ dir = $dir; path = $path; points = $Points; claims = $Claims; word = $Word; full = $full } {
            $doc = [ordered]@{ pov_summaries = @{ safetyist = @{ key_points = @($points) } }; factual_claims = @($claims) }
            $result = Write-SummaryDocument -SummariesDir $dir -DocId 'doc' -Document $doc 6>$null
            $result.Success | Should -BeFalse
            $result.Error | Should -BeLike "*$word*-AllowEmptySummary*"
            (Get-Content -LiteralPath $path -Raw).Trim() | Should -BeExactly $full
        }
    }

    It 'writes a new summary with nothing in it, and one that keeps some content' {
        InModuleScope AITriad -Parameters @{ dir = $dir } {
            $empty = [ordered]@{ pov_summaries = @{}; factual_claims = @() }
            Write-SummaryDocument -SummariesDir $dir -DocId 'new' -Document $empty | Should -BeNullOrEmpty
            $kept = [ordered]@{ pov_summaries = @{ skeptic = @{ key_points = @(@{ point = 'b' }) } }; factual_claims = @(@{ claim = 'd' }) }
            Write-SummaryDocument -SummariesDir $dir -DocId 'doc' -Document $kept | Should -BeNullOrEmpty
        }
    }

    It 'Write-POVSummaryFile throws, and -AllowEmptySummary writes with a WARN naming the file' {
        InModuleScope AITriad -Parameters @{ path = $path; full = $full } {
            $arguments = @{ Path = $path; DocId = 'doc'; TaxonomyVersion = '1'; ModelInfo = @{}; ContextRotObj = $null
                SummaryObject = [pscustomobject]@{ pov_summaries = [pscustomobject]@{} } }
            { Write-POVSummaryFile @arguments 6>$null } | Should -Throw '*1 key point*'
            (Get-Content -LiteralPath $path -Raw).Trim() | Should -BeExactly $full
            $warnings = Write-POVSummaryFile @arguments -AllowEmptySummary 3>&1 6>$null
            "$warnings" | Should -BeLike "*$path*"
            (Get-Content -LiteralPath $path -Raw) | Should -Not -BeLike '*"point"*'
        }
    }
}
