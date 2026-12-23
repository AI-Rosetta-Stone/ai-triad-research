# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

<#
.SYNOPSIS
INCIDENT t/2970: read-only counts and dates for debate comments, glossary and `debate-undefined.json` blobs under `users/` in ONE
user-content container (TL t/2970#2 item 2).

.DESCRIPTION
Why: a listing path moved `debate-*.json` files without an `id` to `debate-undefined.json` and deleted the original. This says how
many deleted files are still recoverable and when the first one expires for good.

What it prints: COUNTS, DATES and DAY NUMBERS only. No blob name, user id, debate id or content is printed, logged or returned
(D-34): names are used only to group entries in memory, and errors are reduced to an HTTP status.

How it reads: REST GET `comp=list&include=versions,deleted&prefix=users/` with the signed-in user's storage token. It lists; it
never downloads a blob, and it writes nothing (no undelete, no copy, no retention change). It needs a named, time-boxed Storage
Blob Data Reader grant on that ONE container (posted on t/2970 BEFORE it is made); run it inside a Grant-TimedBlobRole.ps1 window.

"Expires for good" is computed for the NEWEST listed copy of a file that has no current blob:
  soft-deleted copy      today + its remaining soft-delete days (from the service)
  non-current version    the lifecycle rule removes it once it is older than -VersionDays (not before tomorrow's run), and soft
                         delete then keeps it -SoftDeleteDays more
The second is an estimate (the lifecycle run time is not known); the first is the service's own number.

-SelfTest runs the counting on a built-in synthetic listing and reads nothing.

Read by Security before it runs (AGENTS.md, deploy/azure).
#>
[CmdletBinding()]
param(
    [ValidateSet('user-content', 'staging-user-content')] [string] $Container = 'user-content',
    [ValidatePattern('^[a-z0-9]{3,24}$')] [string] $Account = 'staitriadkvwl3nywge4iw',
    [int] $VersionDays = 30,
    [int] $SoftDeleteDays = 30,
    [int] $MaxPages = 1000,
    [switch] $SelfTest
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-ChildText {
    param($Node, [string] $XPath)
    $n = $Node.SelectSingleNode($XPath)
    if ($n) { return [string]$n.InnerText }
    return ''
}

function ConvertTo-Utc {
    param([string] $Text)
    if (-not $Text) { return $null }
    return [datetimeoffset]::Parse($Text, [cultureinfo]::InvariantCulture).UtcDateTime
}

# Adds one listing page's entries to $State (name -> facts). Only the three kinds are kept.
function Add-ListingPage {
    param([xml] $Xml, [hashtable] $State)
    foreach ($b in $Xml.SelectNodes('//Blobs/Blob')) {
        $name = Get-ChildText $b 'Name'
        if ($name -notmatch '^users/([^/]+)/') { continue }
        $user = $Matches[1]
        $kind = if ($name -match '/debate-undefined\.json$') { 'undefined' }
        elseif ($name -match '/debate-[^/]+-comments\.json$') { 'comments' }
        elseif ($name -match '/debate-[^/]+-glossary\.json$') { 'glossary' }
        else { continue }
        if (-not $State.ContainsKey($name)) { $State[$name] = @{ Kind = $kind; User = $user; Current = $null; Copies = [System.Collections.Generic.List[object]]::new() } }
        $s = $State[$name]
        $deleted = (Get-ChildText $b 'Deleted') -eq 'true'
        $versionId = Get-ChildText $b 'VersionId'
        $isCurrent = (Get-ChildText $b 'IsCurrentVersion') -eq 'true'
        $written = ConvertTo-Utc $(if ($versionId) { $versionId } else { Get-ChildText $b 'Properties/Last-Modified' })
        if (-not $deleted -and ($isCurrent -or -not $versionId)) {
            $s.Current = ConvertTo-Utc (Get-ChildText $b 'Properties/Last-Modified')
            continue
        }
        $days = Get-ChildText $b 'Properties/RemainingRetentionDays'
        $s.Copies.Add([pscustomobject]@{
                Written     = $written
                SoftDeleted = $deleted
                DeletedOn   = ConvertTo-Utc (Get-ChildText $b 'Properties/DeletedTime')
                Remaining   = if ($days) { [int]$days } else { $null }
            })
    }
}

function Get-Span {
    param($Dates)
    $d = @($Dates | Where-Object { $null -ne $_ } | Sort-Object)
    if (-not $d.Count) { return 'none' }
    return "{0:yyyy-MM-dd HH:mm}Z to {1:yyyy-MM-dd HH:mm}Z" -f $d[0], $d[-1]
}

# The day the newest listed copy of a gone file stops being recoverable, or $null when the listing cannot say.
function Get-Expiry {
    param($Copies, [datetime] $Now)
    $newest = @($Copies | Where-Object { $null -ne $_.Written } | Sort-Object Written)
    if (-not $newest.Count) { return $null }
    $c = $newest[-1]
    if ($c.SoftDeleted) { if ($null -eq $c.Remaining) { return $null }; return $Now.Date.AddDays($c.Remaining) }
    $removed = $c.Written.Date.AddDays($VersionDays + 1)
    if ($removed -lt $Now.Date.AddDays(1)) { $removed = $Now.Date.AddDays(1) }
    return $removed.AddDays($SoftDeleteDays)
}

function Get-Report {
    param([hashtable] $State, [string] $Label, [datetime] $Now)
    $lines = @("container ${Label}, listed $($Now.ToString('yyyy-MM-dd HH:mm'))Z")
    foreach ($kind in 'undefined', 'comments', 'glossary') {
        $all = @($State.Values | Where-Object { $_.Kind -eq $kind })
        $live = @($all | Where-Object { $null -ne $_.Current })
        $gone = @($all | Where-Object { $null -eq $_.Current })
        $lines += "[$kind] live files = $($live.Count), $(@($live | ForEach-Object { $_.User } | Sort-Object -Unique).Count) user(s); last-modified $(Get-Span @($live | ForEach-Object { $_.Current }))"
        if ($kind -eq 'undefined' -and $all.Count) {
            $per = @($all | ForEach-Object { $_.Copies.Count } | Sort-Object)
            $lines += "  older copies per file: min $($per[0]), max $($per[-1]), total $(($per | Measure-Object -Sum).Sum); written $(Get-Span @($all | ForEach-Object { $_.Copies } | ForEach-Object { $_.Written }))"
        }
        $soft = @($gone | Where-Object { $_.Copies.Count -and -not @($_.Copies | Where-Object { -not $_.SoftDeleted }).Count })
        $lines += "  gone (no current file) but listed = $($gone.Count), $(@($gone | ForEach-Object { $_.User } | Sort-Object -Unique).Count) user(s); with a non-current version = $($gone.Count - $soft.Count), soft-deleted only = $($soft.Count)"
        if (-not $gone.Count) { continue }
        $lines += "  newest content written $(Get-Span @($gone | ForEach-Object { $_.Copies | Sort-Object Written | Select-Object -Last 1 } | ForEach-Object { $_.Written })); deletion times the service records $(Get-Span @($gone | ForEach-Object { $_.Copies } | ForEach-Object { $_.DeletedOn }))"
        $rem = @($gone | ForEach-Object { $_.Copies } | Where-Object { $null -ne $_.Remaining } | ForEach-Object { $_.Remaining } | Sort-Object)
        if ($rem.Count) { $lines += "  remaining soft-delete days, all soft-deleted copies: $($rem[0]) to $($rem[-1])" }
        $exp = @($gone | ForEach-Object { Get-Expiry -Copies $_.Copies -Now $Now } | Where-Object { $null -ne $_ } | Sort-Object)
        if ($exp.Count) { $lines += "  EARLIEST a gone file expires for good: {0:yyyy-MM-dd} ({1} file(s) that day; latest {2:yyyy-MM-dd})" -f $exp[0], @($exp | Where-Object { $_ -eq $exp[0] }).Count, $exp[-1] }
        if ($exp.Count -lt $gone.Count) { $lines += "  no expiry date computable for $($gone.Count - $exp.Count) gone file(s)" }
    }
    return $lines
}

if ($SelfTest) {
    $xml = [xml]@'
<EnumerationResults><Blobs>
<Blob><Name>users/a/debates/debate-1-comments.json</Name><VersionId>2026-12-20T10:00:00.0000000Z</VersionId><Properties /></Blob>
<Blob><Name>users/a/debates/debate-1-comments.json</Name><VersionId>2026-10-01T10:00:00.0000000Z</VersionId><Deleted>true</Deleted><Properties><RemainingRetentionDays>3</RemainingRetentionDays></Properties></Blob>
<Blob><Name>users/b/debates/debate-2-comments.json</Name><VersionId>2026-09-01T10:00:00.0000000Z</VersionId><Deleted>true</Deleted><Properties><DeletedTime>Thu, 10 Dec 2026 10:00:00 GMT</DeletedTime><RemainingRetentionDays>17</RemainingRetentionDays></Properties></Blob>
<Blob><Name>users/b/debates/debate-3-glossary.json</Name><VersionId>2026-12-01T10:00:00.0000000Z</VersionId><IsCurrentVersion>true</IsCurrentVersion><Properties><Last-Modified>Tue, 01 Dec 2026 10:00:00 GMT</Last-Modified></Properties></Blob>
<Blob><Name>users/b/debates/debate-undefined.json</Name><VersionId>2026-12-15T10:00:00.0000000Z</VersionId><IsCurrentVersion>true</IsCurrentVersion><Properties><Last-Modified>Tue, 15 Dec 2026 10:00:00 GMT</Last-Modified></Properties></Blob>
<Blob><Name>users/b/debates/debate-undefined.json</Name><VersionId>2026-12-10T10:00:00.0000000Z</VersionId><Properties /></Blob>
<Blob><Name>users/b/debates/debate-4.json</Name><Properties><Last-Modified>Tue, 15 Dec 2026 10:00:00 GMT</Last-Modified></Properties></Blob>
</Blobs><NextMarker /></EnumerationResults>
'@
    $state = @{}
    Add-ListingPage -Xml $xml -State $state
    $at = [datetime]::new(2026, 12, 23, 10, 0, 0, [System.DateTimeKind]::Utc)
    Get-Report -State $state -Label 'SELFTEST' -Now $at
    Get-Report -State @{} -Label 'SELFTEST-EMPTY' -Now $at
    return
}

$token = (& az account get-access-token --resource https://storage.azure.com/ --query accessToken -o tsv --only-show-errors)
if (-not $token) { throw 'No storage token from az (is the sign-in current?). Nothing was read.' }
$headers = @{ Authorization = "Bearer $token"; 'x-ms-version' = '2023-11-03' }

$state = @{}
$marker = ''
$complete = $false
for ($page = 1; $page -le $MaxPages; $page++) {
    $uri = "https://$Account.blob.core.windows.net/${Container}?restype=container&comp=list&maxresults=5000&include=versions,deleted&prefix=users%2F"
    if ($marker) { $uri += '&marker=' + [uri]::EscapeDataString($marker) }
    try { $resp = Invoke-WebRequest -Uri $uri -Headers $headers -Method Get -UseBasicParsing }
    catch {
        # The error text could carry the request URI (a marker is a blob name): print the status only.
        $status = if ($_.Exception.PSObject.Properties['Response'] -and $_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { 'no response' }
        throw "listing $Container failed on page $page (HTTP $status). Check the grant is live. Nothing was printed from the listing."
    }
    try { $xml = [xml]($resp.Content -replace '^\W+<\?', '<?') }
    catch { throw "page $page of $Container did not parse as XML. Nothing was printed from the listing." }
    Add-ListingPage -Xml $xml -State $state
    $next = $xml.SelectSingleNode('//NextMarker')
    $marker = if ($next) { [string]$next.InnerText } else { '' }
    if (-not $marker) { $complete = $true; break }
}

Get-Report -State $state -Label $Container -Now ([datetime]::UtcNow)
if (-not $complete) { Write-Output "  STOPPED at $MaxPages pages: every count is a lower bound" }
