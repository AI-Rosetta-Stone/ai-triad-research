#Requires -Modules Pester

# t/3406: a printed web page's teasers for other articles are cut from what a model is given. No model calls.

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: no AI data; the built-in AI topic on an empty root
    $null = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue

    # One printed page: the running header, the body, the URL and the page counter.
    function script:New-Page {
        param([int]$N, [string[]]$Body)
        (@('4/27/26, 6:51 PM', '', 'The article | Site', '') + $Body + @('', 'https://example.com/a-long/article', '', "$N/9", '', '')) -join "`n"
    }
    function script:New-Card { param([int]$N, [string]$Title = 'Another story raises $28 million') script:New-Page $N @($Title, 'A short blurb about it', 'Some Author', 'April 9, 2026') }
    $script:Article = (script:New-Page 1 @('The real article begins here.', 'It has a finding of 40 percent.')) + (script:New-Page 2 @('It ends here.', 'Published April 1, 2026 by the author.'))
    $script:Cards = (script:New-Card 3) + (script:New-Card 4) + (script:New-Card 5)

    function script:Invoke-Tail {
        param([string]$Text)
        & (Get-Module AITriad) { param($t) Remove-PrintedTeaserTail -Text $t } $Text
    }
}

Describe 'Remove-PrintedTeaserTail (t/3406)' -Tag 'summarization' {

    It 'cuts from the first of three teaser cards to the end, keeping the article as an exact prefix' {
        $r = script:Invoke-Tail ($script:Article + $script:Cards + (script:New-Page 6 @('Privacy Policy')))
        $r.Text.TrimEnd() | Should -BeExactly $script:Article.TrimEnd()
        $script:Article.StartsWith($r.Text) | Should -BeTrue
        $r.FirstPage | Should -Be 3
        $r.StrippedChars | Should -BeGreaterThan 0
    }

    It 'does the same with Windows line endings' {
        $crlf = ($script:Article + $script:Cards).Replace("`n", "`r`n")
        $r = script:Invoke-Tail $crlf
        $r.Text.TrimEnd() | Should -BeExactly $script:Article.Replace("`n", "`r`n").TrimEnd()
    }

    It 'keeps two cards: that is not enough to call it a teaser tail' {
        $text = $script:Article + (script:New-Card 3) + (script:New-Card 4)
        (script:Invoke-Tail $text).Text | Should -BeExactly $text
    }

    It 'keeps three cards that are not consecutive' {
        $text = $script:Article + (script:New-Card 3) + (script:New-Card 4) + (script:New-Page 5 @('More of the article.')) + (script:New-Card 6)
        (script:Invoke-Tail $text).Text | Should -BeExactly $text
    }

    It 'keeps full pages that end in a date' {
        $long = @(1..12 | ForEach-Object { "Line $_ of real text." }) + 'April 9, 2026'
        $text = $script:Article + (script:New-Page 3 $long) + (script:New-Page 4 $long) + (script:New-Page 5 $long)
        (script:Invoke-Tail $text).Text | Should -BeExactly $text
    }

    It 'does not count the running header toward a card''s length' {
        $body = @(1..11 | ForEach-Object { "Blurb line $_" }) + 'April 9, 2026'
        $text = $script:Article + (script:New-Page 3 $body) + (script:New-Page 4 $body) + (script:New-Page 5 $body)
        (script:Invoke-Tail $text).FirstPage | Should -Be 3
    }

    It 'keeps a document whose cards start on the first page' {
        (script:Invoke-Tail $script:Cards).Text | Should -BeExactly $script:Cards
    }

    It 'leaves text with no page footers alone, the empty string included' {
        $text = "A title`nAn author`nApril 9, 2026`n" * 3
        (script:Invoke-Tail $text).Text | Should -BeExactly $text
        (script:Invoke-Tail '').Text | Should -BeExactly ''
    }
}

Describe 'the teaser tail never reaches a model (t/3406)' -Tag 'summarization' {

    It 'Read-SnapshotForModel cuts it, WARNs with the caller, and does not change the file' {
        $path = Join-Path $TestDrive 'snapshot.md'
        Set-Content -LiteralPath $path -Value ($script:Article + $script:Cards) -NoNewline -Encoding utf8
        $hash = (Get-FileHash -LiteralPath $path).Hash
        $out = & (Get-Module AITriad) { param($p) Read-SnapshotForModel -Path $p -CallerName 'Caller-X' 3>&1 } $path
        $warn = @($out | Where-Object { $_ -is [System.Management.Automation.WarningRecord] })
        $text = @($out | Where-Object { $_ -is [string] })[0]
        $text.TrimEnd() | Should -BeExactly $script:Article.TrimEnd()
        "$($warn[0])" | Should -Match '^Caller-X: cut \d+ chars of teasers for other articles, from printed page 3 on'
        (Get-FileHash -LiteralPath $path).Hash | Should -Be $hash
    }

    It 'the claim segment store holds nothing from the teasers, and the kept offsets do not move' {
        $r = & (Get-Module AITriad) {
            param($all, $article)
            [pscustomobject]@{
                All     = Convert-SnapshotToSegmentStore -Text $all -DocId 'd1' -WarningAction SilentlyContinue
                Article = Convert-SnapshotToSegmentStore -Text $article -DocId 'd1'
            }
        } ($script:Article + $script:Cards) $script:Article
        @($r.All.segments | Where-Object { $_.text -match '28 million' }).Count | Should -Be 0
        ($r.All.segments | ConvertTo-Json -Depth 5) | Should -BeExactly ($r.Article.segments | ConvertTo-Json -Depth 5)
        @($r.All.log) -join ';' | Should -Match 'teasers cut from printed page 3'
    }
}
