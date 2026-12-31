# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.
#
# t/3904: the pieces of Test-AITSourceList. The weekly report and every page it names are UNTRUSTED TEXT:
# nothing here runs, expands or follows anything in them beyond the one guarded fetch of a listed link.
# Only the SOURCES section of the report is read. The rest (the report's email header has the owner's
# address) is never returned, printed or stored. Dot-sourced by AITriad.psm1; do NOT export.

$script:SourceListRegexTimeout = [timespan]::FromSeconds(2)

function ConvertTo-SafeListText {
    # Every string that came from the report or a page passes through here before it is stored or shown.
    [CmdletBinding()]
    [OutputType([string])]
    param([AllowNull()][AllowEmptyString()][string]$Text, [int]$Max = 300)
    if ([string]::IsNullOrEmpty($Text)) { return '' }
    if ($Text.Length -gt 4000) { $Text = $Text.Substring(0, 4000) }          # untrusted: bound the pattern work below
    $email = '[^\s<>()\[\]|,;:"'']+@[^\s<>()\[\]|,;:"'']+\.[A-Za-z]{2,}'
    # An address written percent-encoded ('name%40host', even encoded twice) is still an address.
    $plain = $Text
    for ($i = 0; $i -lt 3; $i++) { $plain = [uri]::UnescapeDataString($plain) }
    $t = if ($plain -match $email) { $plain } else { $Text }
    $t = $t -replace '[\p{C}]+', ' '
    $t = $t -replace $email, '[email removed]'
    $t = $t.Trim()
    if ($t.Length -gt $Max) { $t = $t.Substring(0, $Max) }
    $t
}

function Get-SourceListLink {
    # The address inside a field: a markdown link, <angle brackets> or a bare URL. $null when there is none.
    [CmdletBinding()]
    [OutputType([string])]
    param([AllowEmptyString()][string]$Field)
    $m = [regex]::Match($Field, '\]\((?<u>[^)\s]+)\)', 'None', $script:SourceListRegexTimeout)
    if (-not $m.Success) { $m = [regex]::Match($Field, '(?<u>[A-Za-z][A-Za-z0-9+.-]*://[^\s<>"|\]\)]+)', 'None', $script:SourceListRegexTimeout) }
    if ($m.Success) { $m.Groups['u'].Value.TrimEnd('.', ',', ';') } else { $null }
}

function Read-SourceList {
    <#
    .SYNOPSIS
        Reads the SOURCES section: pipe lines (D-352), a markdown table, or bullets.
    .OUTPUTS
        @{ Found; Entries = @(@{ Line; Title; Authors; Publisher; Date; Url; PdfUrl; Cohort; Type }); Unread = @(@{ Line; Text }) }
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Text)

    $lines = $Text -split "`r?`n"
    $start = -1
    for ($i = 0; $i -lt $lines.Count; $i++) {
        if ($lines[$i] -cmatch '^[\s#*_>]*SOURCES[\s*_:]*$') { $start = $i }      # the last one: the list ends the report
    }
    $entries = [System.Collections.Generic.List[object]]::new()
    $unread  = [System.Collections.Generic.List[object]]::new()
    if ($start -lt 0) { return [pscustomobject]@{ Found = $false; Entries = @(); Unread = @() } }

    for ($i = $start + 1; $i -lt $lines.Count; $i++) {
        $line = $lines[$i].Trim()
        if (-not $line) { continue }
        if ($line.Length -gt 4000) { $unread.Add([pscustomobject]@{ Line = $i + 1; Text = 'a line over 4000 characters' }); continue }
        if ($line -match '^#{1,6}\s') { break }                                   # the next section
        if ($line -match '^[|\s:*_-]+$' -or $line -match '^```') { continue }     # table rule, divider, fence
        $body = ($line -replace '^(?:[-*+•]\s+|\d{1,3}[.)]\s+)', '').Trim().Trim('|')
        $f = @($body -split '\|' | ForEach-Object { $_.Trim().Trim('*', '_', ' ') })
        if ($f.Count -gt 1 -and $f[0] -match '^title$') { continue }              # table header
        $e = $null
        if ($f.Count -eq 8) {
            $url = Get-SourceListLink -Field $f[4]
            $title = $f[0] -replace '^\[(.+)\]\([^)]*\)$', '$1'
            if ($url -and $title) {
                $e = @{ Title = $title; Authors = $f[1]; Publisher = $f[2]; Date = $f[3]; Url = $url
                        PdfUrl = Get-SourceListLink -Field $f[5]; Cohort = $f[6]; Type = $f[7] }
            }
        } elseif ($f.Count -eq 1) {
            $m = [regex]::Match($body, '^\**\[(?<t>[^\]]{3,})\]\((?<u>[^)\s]+)\)', 'None', $script:SourceListRegexTimeout)
            if ($m.Success) { $e = @{ Title = $m.Groups['t'].Value; Authors = ''; Publisher = ''; Date = ''; Url = $m.Groups['u'].Value; PdfUrl = $null; Cohort = ''; Type = '' } }
        }
        if ($e) {
            $o = [ordered]@{ Line = $i + 1 }
            foreach ($k in 'Title', 'Authors', 'Publisher', 'Date', 'Cohort', 'Type') { $o[$k] = ConvertTo-SafeListText -Text $e[$k] }
            # The link is used to fetch, so it is kept whole; an address carrying an e-mail is not.
            foreach ($k in 'Url', 'PdfUrl') { $o[$k] = if ($e[$k] -and (ConvertTo-SafeListText -Text $e[$k] -Max 2000) -ceq $e[$k]) { $e[$k] } else { '' } }
            $entries.Add([pscustomobject]$o)
        } else {
            $unread.Add([pscustomobject]@{ Line = $i + 1; Text = ConvertTo-SafeListText -Text $line -Max 160 })
        }
    }
    [pscustomobject]@{ Found = $true; Entries = [object[]]$entries.ToArray(); Unread = [object[]]$unread.ToArray() }
}

function Get-SourcePublisherList {
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([Parameter(Mandatory)][string]$Path)
    try {
        $cfg = Get-Content -LiteralPath $Path -Raw -ErrorAction Stop | ConvertFrom-Json
        $permitted = @($cfg.permitted)
        $refused = @($cfg.refused)
        if ($permitted.Count -eq 0) { throw 'the permitted list is empty' }
        if (@(($permitted + $refused) | Where-Object { -not $_.name -or @($_.domains).Count -eq 0 }).Count -gt 0) { throw 'every entry needs a name and at least one domain' }
        if (@($permitted | Where-Object { $_.kind -notin @($cfg.kinds) }).Count -gt 0) { throw 'every permitted entry needs one of the listed kinds' }
    }
    catch {
        throw (New-ActionableError -PassThru -ErrorType 'PublisherListUnreadable' `
            -Goal 'Check the weekly source list against the permitted publishers' `
            -Problem "The publisher list could not be read: $($_.Exception.Message)" `
            -Location "Get-SourcePublisherList ($Path)" `
            -NextSteps @('Fix the JSON: kinds[], permitted[] (name, kind, domains[], names[], paywalled) and refused[] (name, domains[], why)'))
    }
    [pscustomobject]@{ Permitted = $permitted; Refused = $refused }
}

function Find-SourcePublisher {
    # Decided by the link's HOST, never by the name the report gives. The longest matching domain wins.
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([Parameter(Mandatory)][pscustomobject]$List, [Parameter(Mandatory)][string]$Url)
    $h = ([uri]$Url).IdnHost.ToLowerInvariant().TrimEnd('.')
    $best = $null
    $length = 0
    foreach ($set in 'Refused', 'Permitted') {
        foreach ($p in @($List.$set)) {
            foreach ($d in @($p.domains)) {
                if (($h -eq $d -or $h.EndsWith(".$d")) -and $d.Length -gt $length) {
                    $length = $d.Length
                    $best = [pscustomobject]@{
                        Name      = [string]$p.name
                        Refused   = $set -eq 'Refused'
                        Why       = if ($p.PSObject.Properties['why']) { [string]$p.why } else { '' }
                        Kind      = if ($p.PSObject.Properties['kind']) { [string]$p.kind } else { '' }
                        Names     = @(if ($p.PSObject.Properties['names']) { $p.names })
                        Paywalled = [bool]($p.PSObject.Properties['paywalled'] -and $p.paywalled)
                    }
                }
            }
        }
    }
    $best
}

function Test-SourcePublisherName {
    # $false: the report names one publisher and the link belongs to another.
    [CmdletBinding()]
    [OutputType([bool])]
    param([AllowEmptyString()][string]$Reported, [Parameter(Mandatory)][pscustomobject]$Publisher)
    if (-not $Reported -or @($Publisher.Names).Count -eq 0) { return $true }
    foreach ($n in $Publisher.Names) {
        if ($Reported -match "(?<![\p{L}\p{Nd}])$([regex]::Escape($n))(?![\p{L}\p{Nd}])") { return $true }
    }
    $false
}

function Get-SourcePageFact {
    # Titles and publication dates a page states about itself.
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Html)
    if ($Html.Length -gt 1MB) { $Html = $Html.Substring(0, 1MB) }
    $titles = [System.Collections.Generic.List[string]]::new()
    $dates  = [System.Collections.Generic.List[string]]::new()
    $all = { param($pattern) [regex]::Matches($Html, $pattern, 'IgnoreCase', $script:SourceListRegexTimeout) }
    try {
        foreach ($tag in (& $all '<meta\b[^<>]{0,2000}>')) {
            $key = [regex]::Match($tag.Value, '\b(?:name|property|itemprop)\s*=\s*["'']([^"'']+)["'']', 'IgnoreCase', $script:SourceListRegexTimeout)
            $val = [regex]::Match($tag.Value, '\bcontent\s*=\s*(?:"([^"]*)"|''([^'']*)'')', 'IgnoreCase', $script:SourceListRegexTimeout)
            if (-not $key.Success -or -not $val.Success) { continue }
            $v = [System.Net.WebUtility]::HtmlDecode($val.Groups[1].Value + $val.Groups[2].Value)
            switch -Regex ($key.Groups[1].Value) {
                '^(citation_title|og:title|twitter:title|dc\.title)$' { $titles.Add($v) }
                '^(citation_publication_date|citation_date|citation_online_date|article:published_time|datepublished|date|dc\.date)$' { $dates.Add($v) }
            }
        }
        foreach ($m in (& $all '<title\b[^<>]{0,200}>([^<]{0,500})</title>')) { $titles.Add([System.Net.WebUtility]::HtmlDecode($m.Groups[1].Value)) }
        foreach ($m in (& $all '<h1\b[^<>]{0,500}>((?s:.){0,1000}?)</h1>')) {
            $heading = [System.Net.WebUtility]::HtmlDecode(($m.Groups[1].Value -replace '<[^<>]{0,500}>', ' ')).Trim()
            if ($heading) { $titles.Add($heading) }
        }
        foreach ($m in (& $all '"datePublished"\s{0,5}:\s{0,5}"([^"]{4,40})"')) { $dates.Add($m.Groups[1].Value) }
    }
    catch [System.Text.RegularExpressions.RegexMatchTimeoutException] {
        Write-Warning 'Get-SourcePageFact: a page took too long to read; what was found before that is used.'
    }
    $days = foreach ($d in $dates) {
        $m = [regex]::Match($d, '(\d{4})[-/](\d{1,2})[-/](\d{1,2})')
        if ($m.Success) { '{0}-{1:00}-{2:00}' -f $m.Groups[1].Value, [int]$m.Groups[2].Value, [int]$m.Groups[3].Value }
    }
    [pscustomobject]@{ Titles = [string[]]$titles.ToArray(); Dates = [string[]]@($days | Select-Object -Unique) }
}

function Test-SourceTitleMatch {
    # The report's title is on the page: all but a few of its words, in one of the page's titles.
    [CmdletBinding()]
    [OutputType([bool])]
    param([Parameter(Mandatory)][string]$Title, [string[]]$PageTitles)
    (Get-SourceTitleShare -Title $Title -PageTitles $PageTitles).Share -ge 0.8
}

function Get-SourceTitleShare {
    # The page title holding most of the report title's words, and what share of them it holds. -Content leaves out
    # the little words, so two unrelated titles don't look alike through 'the' and 'of'.
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([Parameter(Mandatory)][string]$Title, [string[]]$PageTitles, [switch]$Content)
    $little = if ($Content) { 'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'how', 'in', 'is', 'it', 'its', 'of', 'on', 'or', 'the', 'to', 'what', 'why', 'with' } else { @() }
    $words = { param($s) @(($s.ToLowerInvariant() -split '[^\p{L}\p{Nd}]+') | Where-Object { $_ -and $_ -notin $little }) }
    $want = @(& $words $Title | Select-Object -Unique)
    $best = [pscustomobject]@{ Share = 0.0; PageTitle = '' }
    if ($want.Count -eq 0) { return $best }
    foreach ($p in @($PageTitles)) {
        $have = [System.Collections.Generic.HashSet[string]]::new([string[]]@(& $words $p))
        $share = @($want | Where-Object { $have.Contains($_) }).Count / $want.Count
        if ($share -gt $best.Share) { $best = [pscustomobject]@{ Share = $share; PageTitle = $p } }
    }
    $best
}

function Test-SourceBlockPage {
    # A page a site serves instead of the article to a reader it takes for a robot.
    [CmdletBinding()]
    [OutputType([bool])]
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Html, [string[]]$PageTitles)
    $pattern = '^\s*(just a moment|attention required|access (to this page )?(has been )?denied|are you a robot|verify(ing)? (that )?you are( a)? human|security (check|verification)|robot check|request blocked|403 forbidden|pardon our interruption|one moment,? please)'
    if (@($PageTitles | Where-Object { $_ -match $pattern }).Count -gt 0) { return $true }
    $Html -match 'cf_chl_opt|cf-browser-verification|px-captcha'
}

function Test-SourceHostExists {
    [CmdletBinding()]
    [OutputType([bool])]
    param([Parameter(Mandatory)][string]$Url)
    try { $null = [System.Net.Dns]::GetHostAddresses(([uri]$Url).IdnHost); $true }
    catch [System.Net.Sockets.SocketException] {
        if ($_.Exception.SocketErrorCode -eq 'HostNotFound') { return $false }
        Write-Warning "Test-SourceHostExists: the name lookup failed ($($_.Exception.SocketErrorCode)); the site is not taken to be missing."
        $true
    }
}

function Test-SourceListEntry {
    <#
    .SYNOPSIS
        The verdict for one listed source: accepted, refused, needs_look or paywalled, with the reason and the publisher's kind.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][pscustomobject]$Entry,
        [Parameter(Mandatory)][pscustomobject]$Index,
        [Parameter(Mandatory)][pscustomobject]$Publishers
    )
    $kind = ''
    $verdict = { param($status, $reason) [pscustomobject]@{ Status = $status; Reason = $reason; Kind = $kind } }
    $isWeb = { param($u) $x = $null; [uri]::TryCreate($u, 'Absolute', [ref]$x) -and $x.Scheme -in 'http', 'https' -and -not $x.UserInfo }

    if (-not $Entry.Url -or -not (& $isWeb $Entry.Url)) { return & $verdict 'refused' 'the link is not a plain http or https address' }

    $dup = Find-SourceDuplicate -Index $Index -Url $Entry.Url -Title $Entry.Title
    if ($dup.Strong) { return & $verdict 'refused' "already in our sources as '$($dup.Strong.DocId)'" }

    $publisher = Find-SourcePublisher -List $Publishers -Url $Entry.Url
    if ($publisher) { $kind = $publisher.Kind }
    if ($publisher -and $publisher.Refused) { return & $verdict 'refused' "$($publisher.Name) is on the refused list ($($publisher.Why))" }
    if ($publisher -and $publisher.Paywalled) { return & $verdict 'paywalled' "$($publisher.Name) is paywalled; listed, not fetched" }

    $page = $null
    try {
        $page = Get-UrlViaSharedFetcher -Url $Entry.Url -TimeoutMs 30000 -MaxBytes 5MB
        if ($page.Status -ne 200) {
            $why = ConvertTo-SafeListText -Text ([string]$page.Error) -Max 120
            $shown = if ($page.Status) { "$($page.Status)" } else { $why }
            if ($page.Status -in 404, 410 -or $why -match 'ssrf|protocol') { return & $verdict 'refused' "the link does not open ($shown)" }
            if (-not $page.Status -and $why -eq 'network' -and -not (Test-SourceHostExists -Url $Entry.Url)) { return & $verdict 'refused' 'the site does not exist' }
            return & $verdict 'needs_look' "the link could not be opened ($shown)"
        }
        if ($page.FinalUrl -and $page.FinalUrl -ne $Entry.Url) {
            if (-not (& $isWeb $page.FinalUrl)) { return & $verdict 'refused' 'the link redirects to an address that is not http or https' }
            $dup2 = Find-SourceDuplicate -Index $Index -Url $page.FinalUrl
            if ($dup2.Strong) { return & $verdict 'refused' "already in our sources as '$($dup2.Strong.DocId)'" }
            $publisher = Find-SourcePublisher -List $Publishers -Url $page.FinalUrl
            $kind = if ($publisher) { $publisher.Kind } else { '' }
            if ($publisher -and $publisher.Refused) { return & $verdict 'refused' "it leads to $($publisher.Name), on the refused list ($($publisher.Why))" }
            if ($publisher -and $publisher.Paywalled) { return & $verdict 'paywalled' "$($publisher.Name) is paywalled" }
        }

        $isPage = $page.ContentType -match 'html'
        $html = if ($isPage) { [System.IO.File]::ReadAllText($page.OutPath) } else { '' }
        $fact = if ($isPage) { Get-SourcePageFact -Html $html }
    }
    catch {
        Write-Warning "Test-SourceListEntry: line $($Entry.Line) could not be checked: $(ConvertTo-SafeListText -Text $_.Exception.Message)"
        return & $verdict 'needs_look' 'the check itself failed; see the warning'
    }
    finally {
        if ($page -and $page.OutPath -and (Test-Path -LiteralPath $page.OutPath)) { Remove-Item -LiteralPath $page.OutPath -Force -WhatIf:$false -Confirm:$false }
    }

    # A wrong title refuses the source whoever published it; everything else off the list is for a person.
    # A block page says nothing about the article, and a title that is partly right may be the same work (t/3904#14).
    if ($isPage -and -not (Test-SourceTitleMatch -Title $Entry.Title -PageTitles $fact.Titles)) {
        if (Test-SourceBlockPage -Html $html -PageTitles $fact.Titles) { return & $verdict 'needs_look' 'the link could not be opened (the site served a block or challenge page)' }
        if (@($fact.Titles).Count -gt 0) {
            $near = Get-SourceTitleShare -Title $Entry.Title -PageTitles $fact.Titles -Content
            if ($near.Share -gt 0.5) { return & $verdict 'needs_look' "the title differs: the page says '$(ConvertTo-SafeListText -Text $near.PageTitle -Max 160)'" }
            return & $verdict 'refused' 'the title does not match the page'
        }
    }
    if (-not $publisher) { return & $verdict 'needs_look' 'opens, but the site is on neither publisher list' }
    if (-not (Test-SourcePublisherName -Reported $Entry.Publisher -Publisher $publisher)) { return & $verdict 'needs_look' "the report names '$($Entry.Publisher)' but the link is $($publisher.Name)" }
    if (-not $isPage) { return & $verdict 'needs_look' 'opens, but title and date cannot be checked (not a web page)' }
    if (@($fact.Titles).Count -eq 0) { return & $verdict 'needs_look' 'the page states no title' }
    if (@($fact.Dates).Count -eq 0) { return & $verdict 'needs_look' 'the page states no publication date' }
    if ($Entry.Date -notin $fact.Dates) { return & $verdict 'needs_look' "the date differs: the page says $(@($fact.Dates) -join ', ')" }
    if (@($dup.Weak).Count -gt 0) { return & $verdict 'needs_look' "same title as '$(@($dup.Weak[0].DocIds) -join ', ')' under another address" }
    & $verdict 'accepted' "title and date match; $($publisher.Name)"
}
