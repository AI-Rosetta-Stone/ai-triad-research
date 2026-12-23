# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

<#
.SYNOPSIS
Read-only counts and dates for blobs under `users/*/brief-templates/` in ONE brief-exports container (t/2172#45, TL p/45#1642).

.DESCRIPTION
Why: templates live in `brief-exports`, whose lifecycle rule deletes a blob 30 days after its last change. This says how many are
there, when the next one is due, and how many are already gone but recoverable.

What it prints: COUNTS, DATES and DAY NUMBERS only. No blob name, user id or content is printed, logged or returned (D-34): names
are used only to group entries in memory, and errors are reduced to an HTTP status.
  current templates      blobs, distinct users, oldest and newest last-modified (UTC), oldest + 30 days
  gone but listed        names with no current blob: how many are non-current versions only, how many soft-deleted only,
                         distinct users, and the smallest/largest remaining soft-delete days
How it reads: REST GET `comp=list&include=versions,deleted&prefix=users/` with the signed-in user's storage token. It writes
nothing. It needs a named, time-boxed Storage Blob Data Reader grant on that ONE container (posted on t/2172 BEFORE it is made);
this script does not make or remove the grant: run it inside a window held by Grant-TimedBlobRole.ps1.

-SelfTest runs the counting on a built-in synthetic listing and reads nothing.

Read by Security before it runs (AGENTS.md, deploy/azure).
#>
[CmdletBinding()]
param(
    [ValidateSet('brief-exports', 'staging-brief-exports')] [string] $Container = 'brief-exports',
    [ValidatePattern('^[a-z0-9]{3,24}$')] [string] $Account = 'staitriadkvwl3nywge4iw',
    [int] $MaxPages = 200,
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

# Adds one listing page's entries to $State (name -> facts). Only template blobs are kept.
function Add-ListingPage {
    param([xml] $Xml, [hashtable] $State)
    foreach ($b in $Xml.SelectNodes('//Blobs/Blob')) {
        $name = Get-ChildText $b 'Name'
        if ($name -notmatch '^users/([^/]+)/brief-templates/') { continue }
        $user = $Matches[1]
        if (-not $State.ContainsKey($name)) { $State[$name] = @{ User = $user; Current = $null; NonCurrent = 0; SoftDeleted = 0; Remaining = [System.Collections.Generic.List[int]]::new() } }
        $s = $State[$name]
        $deleted = (Get-ChildText $b 'Deleted') -eq 'true'
        $versionId = Get-ChildText $b 'VersionId'
        $isCurrent = (Get-ChildText $b 'IsCurrentVersion') -eq 'true'
        if ($deleted) {
            $s.SoftDeleted++
            $days = Get-ChildText $b 'Properties/RemainingRetentionDays'
            if ($days) { $s.Remaining.Add([int]$days) }
        }
        elseif ($isCurrent -or -not $versionId) {
            # A blob written before versioning has no VersionId and no IsCurrentVersion: it is the current one.
            $s.Current = [datetimeoffset]::Parse((Get-ChildText $b 'Properties/Last-Modified'), [cultureinfo]::InvariantCulture).UtcDateTime
        }
        else { $s.NonCurrent++ }
    }
}

function Get-Report {
    param([hashtable] $State, [string] $Label)
    $current = @($State.Values | Where-Object { $null -ne $_.Current })
    $gone = @($State.Values | Where-Object { $null -eq $_.Current })
    $lines = @("container ${Label}: current templates = $($current.Count) blob(s), $(@($current | ForEach-Object { $_.User } | Sort-Object -Unique).Count) user(s)")
    if ($current.Count) {
        $dates = @($current.Current | Sort-Object)
        $lines += "  oldest last-modified {0:yyyy-MM-dd HH:mm}Z, newest {1:yyyy-MM-dd HH:mm}Z, oldest + 30 days = {2:yyyy-MM-dd}" -f $dates[0], $dates[-1], $dates[0].AddDays(30)
    }
    $lines += "  gone (no current blob) = $($gone.Count), $(@($gone | ForEach-Object { $_.User } | Sort-Object -Unique).Count) user(s)"
    if ($gone.Count) {
        $versionsOnly = @($gone | Where-Object { $_.NonCurrent -gt 0 }).Count
        $softOnly = @($gone | Where-Object { $_.NonCurrent -eq 0 -and $_.SoftDeleted -gt 0 }).Count
        $rem = @($gone | ForEach-Object { $_.Remaining } | Sort-Object)
        $range = if ($rem.Count) { "$($rem[0]) to $($rem[-1])" } else { 'none listed' }
        $lines += "  of those: with a non-current version = $versionsOnly, soft-deleted only = $softOnly, remaining soft-delete days: $range"
    }
    return $lines
}

if ($SelfTest) {
    $xml = [xml]@'
<EnumerationResults><Blobs>
<Blob><Name>users/a/brief-templates/1.json</Name><VersionId>v2</VersionId><IsCurrentVersion>true</IsCurrentVersion><Properties><Last-Modified>Tue, 01 Dec 2026 10:00:00 GMT</Last-Modified></Properties></Blob>
<Blob><Name>users/a/brief-templates/1.json</Name><VersionId>v1</VersionId><Properties><Last-Modified>Sun, 01 Nov 2026 10:00:00 GMT</Last-Modified></Properties></Blob>
<Blob><Name>users/b/brief-templates/2.json</Name><Properties><Last-Modified>Thu, 10 Dec 2026 10:00:00 GMT</Last-Modified></Properties></Blob>
<Blob><Name>users/b/brief-templates/3.json</Name><VersionId>v1</VersionId><Properties><Last-Modified>Sun, 01 Nov 2026 10:00:00 GMT</Last-Modified></Properties></Blob>
<Blob><Name>users/c/brief-templates/4.json</Name><Deleted>true</Deleted><VersionId>v1</VersionId><Properties><RemainingRetentionDays>12</RemainingRetentionDays></Properties></Blob>
<Blob><Name>users/c/brief-exports/5.pdf</Name><Properties><Last-Modified>Thu, 10 Dec 2026 10:00:00 GMT</Last-Modified></Properties></Blob>
</Blobs><NextMarker /></EnumerationResults>
'@
    $state = @{}
    Add-ListingPage -Xml $xml -State $state
    Get-Report -State $state -Label 'SELFTEST'
    Get-Report -State @{} -Label 'SELFTEST-EMPTY'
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

Get-Report -State $state -Label $Container
if (-not $complete) { Write-Output "  STOPPED at $MaxPages pages: every count is a lower bound" }
