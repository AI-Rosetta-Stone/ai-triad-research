#Requires -Version 7.0
# t/3904: the weekly source list. A made-up report; the fetcher is mocked, so nothing goes on the network.

BeforeAll {
    $ErrorActionPreference = 'Stop'
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psd1') -Force -WarningAction SilentlyContinue
}

Describe 'Test-AITSourceList' {
    BeforeAll {
        $script:Sources = Join-Path $TestDrive 'sources'
        $doc = Join-Path $script:Sources 'held-paper'
        $null = New-Item -ItemType Directory -Path $doc
        Set-Content (Join-Path $doc 'metadata.json') '{"title":"A paper we already hold","url":"https://arxiv.org/abs/1111.0001"}'
        Set-Content (Join-Path $doc 'snapshot.md') 'text'
        $env:AI_TRIAD_SOURCES_ROOT = $script:Sources

        $row = { param($title, $publisher, $date, $url) "$title | A. Author | $publisher | $date | $url | none | safetyist | paper" }
        $script:Report = Join-Path $TestDrive 'report.md'
        Set-Content $script:Report (@(
            'From: owner.person@example.com'
            'To: owner.person@example.com'
            ''
            '# Weekly report'
            'Some prose with a link https://elsewhere.example/not-listed'
            ''
            '## SOURCES'
            (& $row 'Good Paper On Model Oversight' 'arXiv' '2026-12-20' 'https://arxiv.org/abs/2222.0001')
            (& $row 'A paper we already hold' 'arXiv' '2026-12-20' 'http://arxiv.org/abs/1111.0001')
            (& $row 'Invented Title About Something' 'arXiv' '2026-12-20' 'https://arxiv.org/abs/2222.0002')
            (& $row 'Gone' 'arXiv' '2026-12-20' 'https://arxiv.org/abs/2222.0404')
            (& $row 'Blocked Story' 'Lawfare' '2026-12-20' 'https://www.lawfaremedia.org/article/blocked')
            (& $row 'Market Notes' 'MarketScale' '2026-12-20' 'https://marketscale.com/post')
            (& $row 'Paywalled Story' 'Financial Times' '2026-12-20' 'https://www.ft.com/content/abc')
            (& $row 'Good Paper On Model Oversight' 'Nature' '2026-12-20' 'https://arxiv.org/abs/2222.0003')
            (& $row 'Good Paper On Model Oversight' 'Somebody' '2026-12-20' 'https://notarxiv.org/abs/1')
            (& $row 'Good Paper On Model Oversight' 'arXiv' '2026-12-01' 'https://arxiv.org/abs/2222.0004')
            (& $row 'Good Paper On Model Oversight' 'arXiv' '2026-12-20' 'file:///c:/secrets.txt')
            (& $row 'Good Paper On Model Oversight' 'arXiv' '2026-12-20' 'https://arxiv.org/abs/2222.0001')
            (& $row 'Good Paper On Model Oversight' 'arXiv' '2026-12-20' 'https://arxiv.org/abs/2222.0005')
            'sent by owner.person@example.com'
        ) -join "`n")

        Mock -ModuleName AITriad Get-UrlViaSharedFetcher {
            $out = Join-Path $TestDrive ([guid]::NewGuid().ToString('n'))
            $status = 200; $err = $null; $final = $Url
            if ($Url -match '0404') { $status = 404; $err = 'http-error' }
            if ($Url -match 'blocked') { $status = 403; $err = 'http-error' }
            if ($Url -match '0005') { $final = 'https://aitoolsrecap.com/copy' }
            Set-Content -LiteralPath $out '<html><head><title>x</title><meta name="citation_title" content="Good Paper on Model Oversight"><meta name="citation_date" content="2026/12/20"></head></html>'
            [pscustomobject]@{ Status = $status; ContentType = 'text/html; charset=utf-8'; FinalUrl = $final; Error = $err; BodySnippet = ''; OutPath = $out; ExitCode = 0 }
        }
        $script:Result = Test-AITSourceList -Path $script:Report
        $script:By = @{}
        foreach ($s in $script:Result.sources) { $script:By[$s.line] = $s }
    }
    AfterAll { Remove-Item Env:AI_TRIAD_SOURCES_ROOT -ErrorAction SilentlyContinue }

    It 'gives line <Line> the verdict <Status>' -ForEach @(
        @{ Line = 8;  Status = 'accepted';   Reason = 'title and date match; arXiv' }
        @{ Line = 9;  Status = 'refused';    Reason = "already in our sources as 'held-paper'" }
        @{ Line = 10; Status = 'refused';    Reason = 'the title does not match*' }
        @{ Line = 11; Status = 'refused';    Reason = 'the link does not open (404)' }
        @{ Line = 12; Status = 'needs_look'; Reason = 'the link could not be opened (403)' }
        @{ Line = 13; Status = 'refused';    Reason = 'MarketScale is on the refused list*' }
        @{ Line = 14; Status = 'paywalled';  Reason = 'Financial Times is paywalled*' }
        @{ Line = 15; Status = 'needs_look'; Reason = "the report names 'Nature' but the link is arXiv" }
        @{ Line = 16; Status = 'needs_look'; Reason = '*neither publisher list' }
        @{ Line = 17; Status = 'needs_look'; Reason = 'the date differs: the page says 2026-12-20' }
        @{ Line = 18; Status = 'refused';    Reason = '*plain http or https address' }
        @{ Line = 19; Status = 'refused';    Reason = 'same link as line 8' }
        @{ Line = 20; Status = 'refused';    Reason = 'it leads to AIToolsRecap*' }
    ) {
        $script:By[$Line].status | Should -BeExactly $Status
        $script:By[$Line].reason | Should -BeLike $Reason
    }

    It 'never opens a refused or paywalled site, or a non-web link' {
        Should -Invoke -ModuleName AITriad Get-UrlViaSharedFetcher -Times 0 -Exactly -ParameterFilter { $Url -match 'marketscale|ft\.com|^file:|elsewhere|1111' } -Scope Describe
    }
    It 'gives the publisher kind' {
        $script:By[8].kind | Should -BeExactly 'journal'
        $script:By[12].kind | Should -BeExactly 'law'
    }
    It 'lists the line it cannot read, without the address in it' {
        @($script:Result.unread).Count | Should -Be 1
        $script:Result.unread[0].text | Should -BeExactly 'sent by [email removed]'
    }
    It 'writes the result file, and no e-mail address or header gets into it' {
        $out = Join-Path $TestDrive 'report.checked.json'
        $text = Get-Content $out -Raw
        $text | Should -Not -Match 'owner\.person|From:|elsewhere\.example'
        @(($text | ConvertFrom-Json).sources).Count | Should -Be 13
    }
    It 'removes every downloaded page' {
        @(Get-ChildItem $TestDrive -File | Where-Object Name -Match '^[0-9a-f]{32}$').Count | Should -Be 0
    }
    It 'reads a markdown table and a bulleted link' {
        $p = Join-Path $TestDrive 'table.md'
        Set-Content $p "SOURCES:`n| Title | Authors | Publisher | Date | Link | PDF | Cohort | Type |`n|---|---|---|---|---|---|---|---|`n| Good Paper On Model Oversight | A | arXiv | 2026-12-20 | [link](https://arxiv.org/abs/3333.1) | none | skeptic | paper |`n- [Good Paper On Model Oversight](https://arxiv.org/abs/3333.2)"
        $r = Test-AITSourceList -Path $p -WhatIf
        @($r.sources.status) | Should -Be @('accepted', 'needs_look')
        @($r.unread).Count | Should -Be 0
        Test-Path (Join-Path $TestDrive 'table.checked.json') | Should -BeFalse
    }
    It 'does not parse an over-long line' {
        $p = Join-Path $TestDrive 'long.md'
        Set-Content $p "SOURCES`n$('a' * 200000)"
        $r = Test-AITSourceList -Path $p -WhatIf
        $r.unread[0].text | Should -BeExactly 'a line over 4000 characters'
    }
    It 'stops on a report with no SOURCES section' {
        $p = Join-Path $TestDrive 'none.txt'
        Set-Content $p 'no list here'
        { Test-AITSourceList -Path $p } | Should -Throw '*SOURCES*'
    }
    It 'neither stores nor opens a link that carries a percent-encoded e-mail address' {
        $p = Join-Path $TestDrive 'encoded.md'
        Set-Content $p "SOURCES:`n- [Good Paper On Model Oversight](https://arxiv.org/abs/3333.3?u=owner.person%40example.com)`n- [Good Paper On Model Oversight](https://arxiv.org/abs/3333.4?u=owner.person%2540example.com)"
        $r = Test-AITSourceList -Path $p
        @($r.sources.status) | Should -Be @('refused', 'refused')
        Get-Content (Join-Path $TestDrive 'encoded.checked.json') -Raw | Should -Not -Match 'owner\.person'
        Should -Invoke -ModuleName AITriad Get-UrlViaSharedFetcher -Times 0 -Exactly -ParameterFilter { $Url -match 'owner\.person' }
    }
    It 'matches a true subdomain only' {
        InModuleScope AITriad {
            $list = Get-SourcePublisherList -Path (Join-Path $script:ModuleRoot 'curation-publishers.json')
            (Find-SourcePublisher -List $list -Url 'https://pubmed.ncbi.nlm.nih.gov/1').Kind | Should -BeExactly 'journal'
            (Find-SourcePublisher -List $list -Url 'https://www.nist.gov/x').Kind | Should -BeExactly 'government'
            Find-SourcePublisher -List $list -Url 'https://arxiv.org.evil.example/x' | Should -BeNullOrEmpty
            Find-SourcePublisher -List $list -Url 'https://notarxiv.org/x' | Should -BeNullOrEmpty
        }
    }

    # One case each for the behaviours Quality could break with everything else still passing (PR #9254).
    Context 'single cases' {
        BeforeAll {
            $script:Row = { param($url, $title = 'Good Paper On Model Oversight') "$title | A | arXiv | 2026-12-20 | $url | none | safetyist | paper" }
            $script:Check = {
                param([string[]]$Lines, [int]$MaxSources = 60)
                $p = Join-Path $TestDrive "case-$([guid]::NewGuid().ToString('n')).md"
                Set-Content $p ($Lines -join "`n")
                Test-AITSourceList -Path $p -MaxSources $MaxSources -WhatIf
            }
        }
        BeforeEach {
            $script:Reply = @{ Status = 200; Error = $null; Final = $null; Title = 'Good Paper on Model Oversight'; Html = $null }
            Mock -ModuleName AITriad Get-UrlViaSharedFetcher {
                $out = Join-Path $TestDrive ([guid]::NewGuid().ToString('n'))
                $html = if ($script:Reply.Html) { $script:Reply.Html } else { "<html><head><meta name=`"citation_title`" content=`"$($script:Reply.Title)`"><meta name=`"citation_date`" content=`"2026/12/20`"></head></html>" }
                Set-Content -LiteralPath $out $html
                [pscustomobject]@{ Status = $script:Reply.Status; ContentType = 'text/html'; FinalUrl = $(if ($script:Reply.Final) { $script:Reply.Final } else { $Url })
                    Error = $script:Reply.Error; BodySnippet = ''; OutPath = $out; ExitCode = 0 }
            }
        }
        It 'refuses a link the fetcher blocks as <Why>' -ForEach @(@{ Why = 'ssrf-blocked' }, @{ Why = 'protocol' }) {
            $script:Reply.Status = 0; $script:Reply.Error = $Why
            $v = (& $script:Check 'SOURCES', (& $script:Row 'https://arxiv.org/abs/5555.1')).sources[0]
            $v.status | Should -BeExactly 'refused'
            $v.reason | Should -BeExactly "the link does not open ($Why)"
        }
        It 'refuses a link that redirects to a source we already have' {
            $script:Reply.Final = 'https://arxiv.org/abs/1111.0001'
            $v = (& $script:Check 'SOURCES', (& $script:Row 'https://arxiv.org/abs/5555.2')).sources[0]
            $v.status | Should -BeExactly 'refused'
            $v.reason | Should -BeExactly "already in our sources as 'held-paper'"
        }
        It 'calls a link that redirects to a paywalled publisher paywalled' {
            $script:Reply.Final = 'https://www.ft.com/content/xyz'
            (& $script:Check 'SOURCES', (& $script:Row 'https://arxiv.org/abs/5555.3')).sources[0].status | Should -BeExactly 'paywalled'
        }
        It 'refuses a link with user information and does not fetch it' {
            $v = InModuleScope AITriad {
                $list = Get-SourcePublisherList -Path (Join-Path $script:ModuleRoot 'curation-publishers.json')
                $entry = [pscustomobject]@{ Line = 1; Title = 'x'; Publisher = 'arXiv'; Date = '2026-12-20'; Url = 'https://user@arxiv.org/abs/5555.4' }
                Test-SourceListEntry -Entry $entry -Index ([pscustomobject]@{}) -Publishers $list
            }
            $v.Status | Should -BeExactly 'refused'
            Should -Invoke -ModuleName AITriad Get-UrlViaSharedFetcher -Times 0 -Exactly
        }
        It 'refuses a title that shares only some words with the page' {
            $v = (& $script:Check 'SOURCES', (& $script:Row 'https://arxiv.org/abs/5555.5' 'Good Paper On Robot Gardening')).sources[0]
            $v.status | Should -BeExactly 'refused'
            $v.reason | Should -BeExactly 'the title does not match the page'
        }
        It 'accepts a title that matches the page''s <Where>' -ForEach @(
            @{ Where = 'title element'; Head = '<title>Robot Gardening at Scale | Some Site</title>'; Body = '' }
            @{ Where = 'og:title';      Head = '<meta property="og:title" content="Robot Gardening at Scale">'; Body = '' }
            @{ Where = 'h1, with markup inside'; Head = '<title>Some Site</title>'; Body = "<h1 class=`"t`">Robot <em>Gardening</em>`n at Scale</h1>" }
        ) {
            $script:Reply.Html = "<html><head>$Head<meta name=`"citation_date`" content=`"2026/12/20`"></head><body>$Body</body></html>"
            (& $script:Check 'SOURCES', (& $script:Row 'https://arxiv.org/abs/5555.20' 'Robot Gardening at Scale')).sources[0].status | Should -BeExactly 'accepted'
        }
        It 'counts a <What> page as not opened, not as a wrong title' -ForEach @(
            @{ What = 'challenge title'; Html = '<html><head><title>Just a moment...</title></head></html>' }
            @{ What = 'access-denied';   Html = '<html><head><title>Access Denied</title></head></html>' }
            @{ What = 'script-only challenge'; Html = '<html><body><script src="/x/cf_chl_opt.js"></script></body></html>' }
        ) {
            $script:Reply.Html = $Html
            $v = (& $script:Check 'SOURCES', (& $script:Row 'https://arxiv.org/abs/5555.21' 'Robot Gardening at Scale')).sources[0]
            $v.status | Should -BeExactly 'needs_look'
            $v.reason | Should -BeLike 'the link could not be opened*'
        }
        It 'asks for a look, showing the page title, when most of the words are shared' {
            $script:Reply.Title = 'Robot Gardening at Scale: Lessons'
            $v = (& $script:Check 'SOURCES', (& $script:Row 'https://arxiv.org/abs/5555.22' 'Robot Gardening at Scale in Cities')).sources[0]
            $v.status | Should -BeExactly 'needs_look'
            $v.reason | Should -BeExactly "the title differs: the page says 'Robot Gardening at Scale: Lessons'"
        }
        It 'does not count little words toward a near match' {
            $script:Reply.Title = 'The State of the Art in the Kitchen'
            (& $script:Check 'SOURCES', (& $script:Row 'https://arxiv.org/abs/5555.23' 'The Future of the Grid in the West')).sources[0].status | Should -BeExactly 'refused'
        }
        It 'asks for a look at the same title as one of ours under another address' {
            $script:Reply.Title = 'A paper we already hold'
            $v = (& $script:Check 'SOURCES', (& $script:Row 'https://arxiv.org/abs/5555.6' 'A paper we already hold')).sources[0]
            $v.status | Should -BeExactly 'needs_look'
            $v.reason | Should -BeLike "same title as 'held-paper'*"
        }
        It 'reads only the list after the last SOURCES line' {
            $r = & $script:Check 'SOURCES', (& $script:Row 'https://arxiv.org/abs/5555.7'), 'SOURCES', (& $script:Row 'https://arxiv.org/abs/5555.8')
            @($r.sources.url) | Should -Be @('https://arxiv.org/abs/5555.8')
        }
        It 'ends the list at the next heading' {
            $r = & $script:Check 'SOURCES', (& $script:Row 'https://arxiv.org/abs/5555.9'), '## Notes', (& $script:Row 'https://arxiv.org/abs/5555.10'), 'private remark'
            @($r.sources.url) | Should -Be @('https://arxiv.org/abs/5555.9')
            @($r.unread).Count | Should -Be 0
        }
        It 'does not fetch sources over -MaxSources' {
            $r = & $script:Check -Lines 'SOURCES', (& $script:Row 'https://arxiv.org/abs/5555.11'), (& $script:Row 'https://arxiv.org/abs/5555.12') -MaxSources 1
            $r.sources[1].status | Should -BeExactly 'needs_look'
            $r.sources[1].reason | Should -BeLike 'over the limit of 1*'
            Should -Invoke -ModuleName AITriad Get-UrlViaSharedFetcher -Times 1 -Exactly
        }
    }
}
